//! Password exports are parsed locally. Rows and cell contents never reach the preview.
use super::{MAX_ITEMS, Record, Result, Secret, login_origin};
use std::collections::HashSet;
use zeroize::{Zeroize, Zeroizing};

pub const LIMIT: usize = 10 * 1024 * 1024;
const BAD: &str = "Не удалось прочитать CSV. Нужны столбцы сайта, логина и пароля.";
pub struct Preview {
    pub rows: Vec<Record>,
    pub duplicates: usize,
    pub rejected: usize,
}
pub fn parse(data: &[u8], existing: &[Record]) -> Result<Preview> {
    if data.is_empty() || data.len() > LIMIT {
        return Err(BAD);
    }
    let src = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(data);
    let mut records = existing
        .iter()
        .filter_map(|r| match &r.secret {
            Secret::Login {
                origin, username, ..
            } => Some((origin.clone(), username.clone())),
            _ => None,
        })
        .collect::<HashSet<_>>();
    let mut result = Preview {
        rows: vec![],
        duplicates: 0,
        rejected: 0,
    };
    let mut csv = None;
    for &delimiter in b",;\t" {
        let mut reader = csv::ReaderBuilder::new()
            .delimiter(delimiter)
            .flexible(true)
            .from_reader(src);
        let Ok(header) = reader.headers() else {
            continue;
        };
        let names = header
            .iter()
            .map(|f| f.trim().to_lowercase())
            .collect::<Vec<_>>();
        let index = |choices: &[&str]| names.iter().position(|f| choices.contains(&f.as_str()));
        if let (Some(url), Some(name), Some(password)) = (
            index(&[
                "url",
                "website",
                "origin",
                "hostname",
                "login_uri",
                "website url",
                "сайт",
                "адрес",
                "адрес сайта",
                "url-адрес",
            ]),
            index(&[
                "username",
                "login",
                "login_username",
                "user name",
                "имя пользователя",
                "логин",
            ]),
            index(&["password", "login_password", "пароль"]),
        ) {
            csv = Some((reader, url, name, password));
            break;
        }
    }
    let (mut reader, site, user, pass) = csv.ok_or(BAD)?;
    for row in reader.records() {
        let Ok(row) = row else {
            result.rejected += 1;
            continue;
        };
        let mut cols = Zeroizing::new(row.into_iter().map(str::to_owned).collect::<Vec<_>>());
        if cols.len() <= site.max(user).max(pass) {
            result.rejected += 1;
            continue;
        }
        let Some(origin) = login_origin(cols[site].trim()) else {
            result.rejected += 1;
            continue;
        };
        let username = std::mem::take(&mut cols[user]);
        let password = std::mem::take(&mut cols[pass]);
        cols.zeroize();
        let entry = Record::new(Secret::Login {
            origin,
            username,
            password,
        })?;
        if !entry.valid() {
            result.rejected += 1;
            continue;
        }
        if let Secret::Login {
            origin, username, ..
        } = &entry.secret
            && !records.insert((origin.clone(), username.clone()))
        {
            result.duplicates += 1;
            continue;
        }
        result.rows.push(entry);
        if result.rows.len() + existing.len() > MAX_ITEMS {
            return Err("Слишком много строк. Разделите CSV на файлы поменьше.");
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_export_dialects_and_preserves_significant_characters() {
        for csv in [
            "\u{feff}name,url,username,password,note\r\nSite,https://example.org/a?x,reader,\" a,b;\"\"! \",note",
            "url;login;password\nhttps://example.org;reader;\" a,b;\"\"! \"",
            "url,username,password,httpRealm,formActionOrigin,guid\nhttps://example.org/,reader,\" a,b;\"\"! \",,,",
            "Title,URL,Username,Password,Notes,OTPAuth\nSite,https://example.org/,reader,\" a,b;\"\"! \",,",
            "Сайт\tЛогин\tПароль\nhttps://example.org/\treader\t\" a,b;\"\"! \"",
        ] {
            let one = parse(csv.as_bytes(), &[]).unwrap();
            assert_eq!(one.rows.len(), 1);
            let Secret::Login {
                origin,
                username,
                password,
            } = &one.rows[0].secret
            else {
                panic!()
            };
            assert_eq!(origin, "https://example.org");
            assert_eq!(username, "reader");
            assert_eq!(password, " a,b;\"! ");
            let preview = parse(csv.as_bytes(), &one.rows).unwrap();
            assert_eq!(preview.duplicates, 1);
            assert!(preview.rows.is_empty());
        }
    }
    #[test]
    fn filters_bad_rows_and_preserves_existing_accounts() {
        let csv=b"url,username,password\nhttps://a.example/path,b,x\nhttps://a.example/other,b,y\ndata:bad,b,x\nhttps://no.example/,,\nhttps://a.example:9000/,b,z";
        let result = parse(csv, &[]).unwrap();
        assert_eq!(
            (result.rows.len(), result.duplicates, result.rejected),
            (2, 1, 2)
        );
        assert!(parse(b"foo,name,bar\n1,2,3", &[]).is_err());
    }
}
