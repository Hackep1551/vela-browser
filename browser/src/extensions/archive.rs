use super::{Error, crx, manifest};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    io::{Cursor, Read},
};

pub(super) const ARCHIVE_LIMIT: usize = 24 * 1024 * 1024;
const TOTAL: usize = 48 * 1024 * 1024;
const FILES: usize = 2500;
const BAD: &str = "Выберите ZIP с manifest.json или подписанный пакет CRX3.";
const PATH: &str = "Пакет содержит недопустимый путь, ссылку или повторяющийся файл.";
pub(super) const LIMIT: &str =
    "Слишком большой пакет. До 24 МБ в архиве, 48 МБ после распаковки и 2500 файлов.";

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Archive,
    Folder,
}

pub type Files = BTreeMap<String, Vec<u8>>;
pub struct Bundle {
    pub files: Files,
    pub signer: Option<Vec<u8>>,
}

pub struct Upload {
    format: Format,
    files: Files,
    size: usize,
}

fn component(s: &str) -> bool {
    if s.is_empty()
        || s.len() > 170
        || s.ends_with(['.', ' '])
        || s.starts_with('.')
        || s.chars()
            .any(|c| c.is_control() || "<>:\"\\|?*".contains(c))
    {
        return false;
    }
    let base = s
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    !["COM", "LPT"].iter().any(|start| {
        base.strip_prefix(start)
            .is_some_and(|n| n.chars().count() == 1 && n.chars().any(|c| c.is_numeric()))
    })
}

pub fn valid(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 320
        && path.split('/').count() <= 22
        && path.split('/').all(component)
}

impl Upload {
    pub fn new(format: Format) -> Self {
        Self {
            format,
            files: Files::new(),
            size: 0,
        }
    }
    pub fn push(&mut self, path: String, offset: usize, chunk: String) -> Result<(), Error> {
        if !valid(&path) || (self.format == Format::Archive && path != "package") {
            return Err(PATH);
        }
        if chunk.len() > 256 * 1024 || self.files.len() >= FILES && !self.files.contains_key(&path)
        {
            return Err(LIMIT);
        }
        let data = STANDARD.decode(chunk).map_err(|_| BAD)?;
        let max = if self.format == Format::Archive {
            ARCHIVE_LIMIT
        } else {
            TOTAL
        };
        if data.len() > max - self.size {
            return Err(LIMIT);
        }
        let v = self.files.entry(path).or_default();
        if v.len() != offset {
            return Err(BAD);
        }
        self.size += data.len();
        v.extend_from_slice(&data);
        Ok(())
    }
    pub fn finish(mut self) -> Result<Bundle, Error> {
        let mut signer = None;
        let entries = if self.format == Format::Folder {
            self.files
        } else {
            let file = self.files.remove("package").ok_or(BAD)?;
            let bytes = if file.starts_with(b"Cr24") {
                let verified = crx::verified(&file).ok_or("Проверка подписи CRX3 не пройдена. Нужен оригинальный пакет с поддерживаемой подписью.")?;
                signer = Some(verified.developer);
                verified.zip
            } else if file.starts_with(b"PK\x03\x04") {
                &file
            } else {
                return Err(BAD);
            };
            unzip(bytes)?
        };
        normalize(entries, signer)
    }
}

/// A store URL can never take the local ZIP/CRX fallback, even if the
/// response is a perfectly valid self-signed extension.
pub(super) fn from_store(file: &[u8], id: &str) -> Result<Bundle, Error> {
    if file.len() > ARCHIVE_LIMIT {
        return Err(LIMIT);
    }
    let verified = crx::verified(file).filter(|v| v.publisher).ok_or(
        "Не удалось проверить подписи Chrome Web Store и разработчика. Установка отменена.",
    )?;
    if manifest::chrome_id(&Sha256::digest(&verified.developer)) != id {
        return Err("Пакет не соответствует странице расширения. Установка отменена.");
    }
    let entries = unzip(verified.zip)?;
    if !entries.contains_key("manifest.json") {
        return Err(BAD);
    }
    normalize(entries, Some(verified.developer))
}

fn normalize(entries: Files, signer: Option<Vec<u8>>) -> Result<Bundle, Error> {
    let prefix = prefix(&entries)?;
    let mut files = Files::new();
    let mut names = HashSet::new();
    for (path, data) in entries {
        let name = path.strip_prefix(&prefix).ok_or(PATH)?;
        if name.starts_with("_metadata/") {
            continue;
        }
        if !valid(name) || !names.insert(name.to_lowercase()) {
            return Err(PATH);
        }
        files.insert(name.into(), data);
    }
    Ok(Bundle { files, signer })
}

fn prefix(files: &Files) -> Result<String, Error> {
    if files.contains_key("manifest.json") {
        return Ok(String::new());
    }
    let mut parts = files
        .keys()
        .filter_map(|path| path.strip_suffix("/manifest.json"));
    let root = parts.next().ok_or("В пакете нет manifest.json.")?;
    if parts.next().is_some() || !valid(root) {
        return Err("В архиве должно быть одно расширение.");
    }
    Ok(format!("{root}/"))
}

fn unzip(bytes: &[u8]) -> Result<Files, Error> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| BAD)?;
    if archive.len() > FILES {
        return Err(LIMIT);
    }
    let mut files = Files::new();
    let mut remaining = TOTAL;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|_| BAD)?;
        let name = std::str::from_utf8(entry.name_raw())
            .map_err(|_| PATH)?
            .to_owned();
        if entry.encrypted() || entry.is_symlink() || entry.enclosed_name().is_none() {
            return Err(PATH);
        }
        if name.starts_with("__MACOSX/") || name.rsplit('/').next() == Some(".DS_Store") {
            continue;
        }
        if entry.is_dir() {
            if !valid(name.trim_end_matches('/')) {
                return Err(PATH);
            }
            continue;
        }
        if !valid(&name)
            || entry
                .unix_mode()
                .is_some_and(|m| !matches!(m & 0o170000, 0 | 0o100000))
        {
            return Err(PATH);
        }
        let size = entry.size();
        if size > remaining as u64 {
            return Err(LIMIT);
        }
        let mut data = Vec::new();
        entry
            .take(size + 1)
            .read_to_end(&mut data)
            .map_err(|_| BAD)?;
        if data.len() as u64 != size {
            return Err(BAD);
        }
        remaining -= data.len();
        if files.insert(name, data).is_some() {
            return Err(PATH);
        }
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    fn zip(files: &[&str]) -> Upload {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in files {
            w.start_file(*name, zip::write::SimpleFileOptions::default())
                .unwrap();
            w.write_all(b"{}").unwrap();
        }
        let raw = w.finish().unwrap().into_inner();
        let mut upload = Upload::new(Format::Archive);
        for (i, b) in raw.chunks(73).enumerate() {
            upload
                .push("package".into(), i * 73, STANDARD.encode(b))
                .unwrap();
        }
        upload
    }
    #[test]
    fn strips_single_wrapper_and_rejects_ambiguous_roots() {
        assert_eq!(
            zip(&["ext/manifest.json", "ext/js/file.js"])
                .finish()
                .unwrap()
                .files
                .len(),
            2
        );
        assert!(zip(&["other.js", "ext/manifest.json"]).finish().is_err());
        assert!(zip(&["manifest.json", "Manifest.JSON"]).finish().is_err());
        assert!(
            zip(&["a/manifest.json", "b/manifest.json"])
                .finish()
                .is_err()
        );
        assert!(zip(&["a/file.js"]).finish().is_err());
    }
    #[test]
    fn refuses_unsafe_component_names_and_out_of_order_writes() {
        for name in [
            "",
            ".",
            "..",
            "/index.js",
            "../start",
            "a/../b",
            "a//b",
            r"\share\path",
            r"c:\temp",
            "NUL.js",
            "aux",
            "CON .txt",
            "file:stream",
            "x/y. ",
            ".git/config",
            "a\0b",
            "lpt1.ttf",
        ] {
            assert!(!valid(name), "{name}")
        }
        let mut upload = Upload::new(Format::Folder);
        assert!(upload.push("file".into(), 1, "".into()).is_err());
        assert!(upload.push("file".into(), 0, "?".into()).is_err());
    }
}
