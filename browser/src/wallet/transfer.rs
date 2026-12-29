//! Explicitly selected, read-only imports. The shell receives opaque list indices,
//! never a filesystem API. Only bookmarks and visit history are opened.
use super::{Result, web_url};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
};
const BAD: &str =
    "Не удалось прочитать профиль. Закройте исходный браузер или выберите экспортированный файл.";
const LARGE: &str = "Слишком большой профиль. Выберите часть закладок через экспорт в HTML.";
const MAX_BOOKMARKS: usize = 6000;
const MAX_HISTORY: usize = 2000;
pub struct Profile {
    folder: PathBuf,
    label: String,
    places: bool,
    bookmarks: bool,
    history: bool,
}

fn file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

fn discover(base: &Path, name: &str, places: bool, profiles: &mut Vec<Profile>) {
    if !fs::symlink_metadata(base).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let mut folders = vec![base.to_path_buf()];
    if let Ok(items) = fs::read_dir(base) {
        for entry in items.flatten().take(300) {
            let label = entry.file_name();
            let part = label.to_string_lossy();
            if !(places
                || part == "Default"
                || part.starts_with("Profile ")
                || part.starts_with("Profile_"))
            {
                continue;
            }
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                folders.push(entry.path())
            }
        }
    }
    folders.sort();
    for folder in folders {
        let bookmarks = file(&folder.join(if places { "places.sqlite" } else { "Bookmarks" }));
        let history = file(&folder.join(if places { "places.sqlite" } else { "History" }));
        if !(bookmarks || history) || profiles.iter().any(|p| p.folder == folder) {
            continue;
        }
        let n = profiles
            .iter()
            .filter(|p| p.label.starts_with(name))
            .count()
            + 1;
        let suffix = if folder == base || folder.ends_with("Default") {
            "Основной".into()
        } else if places {
            format!("Профиль {n}")
        } else {
            folder
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == ' ')
                .take(30)
                .collect()
        };
        profiles.push(Profile {
            folder,
            label: format!("{name} · {suffix}"),
            places,
            bookmarks,
            history,
        });
        if profiles.len() >= 80 {
            break;
        }
    }
}

pub fn profiles() -> Vec<Profile> {
    let mut list = Vec::new();
    let path = |name: &str| {
        env::var_os(name)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    let home = path("HOME");
    let local = path("LOCALAPPDATA");
    let roaming = path("APPDATA");
    let linux = path("XDG_CONFIG_HOME").or_else(|| home.as_ref().map(|p| p.join(".config")));
    let mac = home.as_ref().map(|p| p.join("Library/Application Support"));
    let windows = cfg!(windows);
    let apple = cfg!(target_os = "macos");
    let Some(base) = (if windows {
        local
    } else if apple {
        mac
    } else {
        linux
    }) else {
        return list;
    };
    for (name, win, mac, linux) in [
        (
            "Google Chrome",
            "Google/Chrome/User Data",
            "Google/Chrome",
            "google-chrome",
        ),
        (
            "Microsoft Edge",
            "Microsoft/Edge/User Data",
            "Microsoft Edge",
            "microsoft-edge",
        ),
        (
            "Яндекс Браузер",
            "Yandex/YandexBrowser/User Data",
            "Yandex/YandexBrowser",
            "yandex-browser",
        ),
        (
            "Brave",
            "BraveSoftware/Brave-Browser/User Data",
            "BraveSoftware/Brave-Browser",
            "BraveSoftware/Brave-Browser",
        ),
        ("Vivaldi", "Vivaldi/User Data", "Vivaldi", "vivaldi"),
        ("Chromium", "Chromium/User Data", "Chromium", "chromium"),
    ] {
        let path = if windows {
            win
        } else if apple {
            mac
        } else {
            linux
        };
        discover(&base.join(path), name, false, &mut list);
    }
    if windows {
        if let Some(roam) = roaming {
            discover(
                &roam.join("Mozilla/Firefox/Profiles"),
                "Firefox",
                true,
                &mut list,
            );
            discover(
                &roam.join("Opera Software/Opera Stable"),
                "Opera",
                false,
                &mut list,
            );
            discover(
                &roam.join("Opera Software/Opera GX Stable"),
                "Opera GX",
                false,
                &mut list,
            );
        }
    } else if apple {
        discover(&base.join("Firefox/Profiles"), "Firefox", true, &mut list);
        discover(
            &base.join("com.operasoftware.Opera"),
            "Opera",
            false,
            &mut list,
        );
    } else if let Some(home) = home {
        discover(&home.join(".mozilla/firefox"), "Firefox", true, &mut list);
        discover(
            &home.join("snap/firefox/common/.mozilla/firefox"),
            "Firefox",
            true,
            &mut list,
        );
        discover(&base.join("opera"), "Opera", false, &mut list);
        discover(
            &base.join("yandex-browser-beta"),
            "Яндекс Браузер",
            false,
            &mut list,
        );
    }
    list
}
fn append(out: &mut Vec<Value>, raw: &str, title: &str) {
    if let Some(url) = web_url(raw) {
        out.push(json!({"url":url,"title":crate::protocol::title(title)}))
    }
}
fn collect(out: &mut Vec<Value>, entry: &Value) -> Result<()> {
    if entry["type"] == "url" {
        if out.len() >= MAX_BOOKMARKS {
            return Err(LARGE);
        }
        append(
            out,
            entry["url"].as_str().unwrap_or_default(),
            entry["name"].as_str().unwrap_or_default(),
        )
    } else if let Some(children) = entry["children"].as_array() {
        for child in children {
            collect(out, child)?
        }
    }
    Ok(())
}
fn chromium(file_path: &Path) -> Result<Vec<Value>> {
    if !file(file_path) || fs::metadata(file_path).map_err(|_| BAD)?.len() > 25 * 1024 * 1024 {
        return Err(BAD);
    }
    let parsed: Value =
        serde_json::from_slice(&fs::read(file_path).map_err(|_| BAD)?).map_err(|_| BAD)?;
    let roots = parsed["roots"].as_object().ok_or(BAD)?;
    let mut rows = Vec::new();
    for node in roots.values() {
        collect(&mut rows, node)?
    }
    Ok(rows)
}
fn query(file_path: &Path, sql: &str, limit: usize) -> Result<Vec<Value>> {
    if !file(file_path) {
        return Err(BAD);
    }
    let mut wal = file_path.as_os_str().to_owned();
    wal.push("-wal");
    if fs::metadata(wal).is_ok_and(|m| m.len() > 0) {
        return Err(BAD);
    }
    let mut uri = url::Url::from_file_path(file_path).map_err(|_| BAD)?;
    uri.set_query(Some("mode=ro&immutable=1"));
    let con = Connection::open_with_flags(
        uri.as_str(),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| BAD)?;
    con.execute_batch("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;")
        .map_err(|_| BAD)?;
    let mut stmt = con.prepare(sql).map_err(|_| BAD)?;
    let mut rows = stmt.query([limit as i64]).map_err(|_| BAD)?;
    let mut items = vec![];
    while let Some(row) = rows.next().map_err(|_| BAD)? {
        if let Ok(url) = row.get::<_, String>(0) {
            append(
                &mut items,
                &url,
                &row.get::<_, String>(1).unwrap_or_default(),
            );
        }
    }
    Ok(items)
}
impl Profile {
    pub fn description(&self) -> Value {
        json!({"label":self.label,"bookmarks":self.bookmarks,"history":self.history})
    }
    pub fn read(&self, bookmarks: bool, history: bool) -> Result<Value> {
        if (!bookmarks && !history) || !fs::symlink_metadata(&self.folder).is_ok_and(|m| m.is_dir())
        {
            return Err(BAD);
        }
        let db = self.folder.join("places.sqlite");
        let saved = if bookmarks && self.bookmarks {
            if self.places {
                let items = query(
                    &db,
                    "SELECT p.url, substr(b.title,1,210) FROM moz_bookmarks b JOIN moz_places p ON p.id=b.fk WHERE b.type=1 AND length(p.url)<=8192 ORDER BY b.dateAdded DESC LIMIT ?1",
                    MAX_BOOKMARKS + 1,
                )?;
                if items.len() > MAX_BOOKMARKS {
                    return Err(LARGE);
                }
                items
            } else {
                chromium(&self.folder.join("Bookmarks"))?
            }
        } else {
            vec![]
        };
        let visits = if history && self.history {
            if self.places {
                query(
                    &db,
                    "SELECT url,substr(title,1,210) FROM moz_places WHERE visit_count>0 AND length(url)<=8192 ORDER BY last_visit_date DESC LIMIT ?1",
                    MAX_HISTORY,
                )?
            } else {
                query(
                    &self.folder.join("History"),
                    "SELECT url,substr(title,1,210) FROM urls WHERE visit_count>0 AND length(url)<=8192 ORDER BY last_visit_time DESC LIMIT ?1",
                    MAX_HISTORY,
                )?
            }
        } else {
            vec![]
        };
        let result = json!({"bookmarks":saved,"history":visits});
        if result.to_string().len() > 4_000_000 {
            return Err(LARGE);
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profiles_are_read_only_and_limited_to_web_pages() {
        let root = std::env::temp_dir().join(format!("Vela-Import-{}", std::process::id()));
        let path = root.join("Default");
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("Bookmarks"),br#"{"roots":{"bookmark_bar":{"children":[{"type":"url","url":"javascript:void(0)"},{"type":"folder","children":[{"type":"url","url":"https://example.com/one","name":"News"}]}]}}}"#).unwrap();
        let db = path.join("History");
        Connection::open(&db).unwrap().execute_batch("CREATE TABLE urls(url TEXT,title TEXT,last_visit_time INTEGER,visit_count INTEGER); INSERT INTO urls VALUES ('https://example.com/history','Recent',123,1),('file:///private','local',1,1);").unwrap();
        let before = fs::read(&db).unwrap();
        let mut rows = Vec::new();
        discover(&root, "Chrome", false, &mut rows);
        assert_eq!(rows.len(), 1);
        let data = rows[0].read(true, true).unwrap();
        assert_eq!(data["bookmarks"].as_array().unwrap().len(), 1);
        assert_eq!(data["history"].as_array().unwrap().len(), 1);
        assert_eq!(data["history"][0]["title"], "Recent");
        assert_eq!(fs::read(&db).unwrap(), before);
        fs::remove_file(&db).unwrap();
        fs::remove_file(path.join("Bookmarks")).unwrap();
        let fx = path.join("places.sqlite");
        Connection::open(&fx).unwrap().execute_batch("CREATE TABLE moz_places(id INTEGER,url TEXT,title TEXT,last_visit_date INTEGER,visit_count INTEGER);CREATE TABLE moz_bookmarks(fk INTEGER,title TEXT,type INTEGER,dateAdded INTEGER);INSERT INTO moz_places VALUES (1,'https://example.org/page','Old',9,1);INSERT INTO moz_bookmarks VALUES (1,'Firefox link',1,9);").unwrap();
        let mut profiles = Vec::new();
        discover(&root, "Firefox", true, &mut profiles);
        assert_eq!(
            profiles[0].read(true, false).unwrap()["bookmarks"][0]["title"],
            "Firefox link"
        );
        assert_eq!(
            profiles[0].read(false, true).unwrap()["history"][0]["title"],
            "Old"
        );
        fs::remove_file(fx).unwrap();
        fs::remove_dir(path).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
