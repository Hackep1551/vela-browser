//! Versioned, authenticated local file. Only the encrypted form reaches the filesystem.
use super::{Record, Result};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine, engine::general_purpose::STANDARD};
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce, aead::AeadInPlace};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

const HEADER: &[u8; 8] = b"VELOWN01";
const NAME: &str = "autofill.vault";
const MAX: usize = 12 * 1024 * 1024;
const FAILED: &str = "Не удалось прочитать хранилище. Файл не изменён.";
const WRITE: &str = "Не удалось записать изменения. Проверьте доступ к папке профиля.";
const CHANGED: &str = "Хранилище изменилось в другом окне. Заблокируйте и откройте его заново.";
const WRONG: &str = "Не удалось открыть хранилище. Проверьте мастер-пароль и целостность файла.";
const BUSY: &str = "Хранилище занято в другом окне. Повторите попытку.";
const NO_KEY: &str = "Быстрый доступ недоступен. Введите мастер-пароль.";
type Key = Zeroizing<[u8; 32]>;
type Salt = [u8; 16];
type Nonce = [u8; 24];

pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut array = [0; N];
    getrandom::fill(&mut array).map_err(|_| WRITE)?;
    Ok(array)
}
fn derive(phrase: &str, salt: &Salt) -> Result<Key> {
    if phrase.is_empty() || phrase.len() > 1024 {
        return Err(WRONG);
    }
    let params = Params::new(64 * 1024, 3, 1, Some(32)).map_err(|_| FAILED)?;
    let kdf = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Key::default();
    kdf.hash_password_into(phrase.as_bytes(), salt, &mut *key)
        .map_err(|_| FAILED)?;
    Ok(key)
}
fn restricted(path: &Path, exclusive: bool) -> Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).create_new(exclusive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).map_err(|_| WRITE)
}
fn salt_nonce(data: &[u8]) -> Result<(Salt, Nonce)> {
    if data.len() < 64 || !data.starts_with(HEADER) {
        return Err(FAILED);
    }
    Ok((
        data[8..24].try_into().map_err(|_| FAILED)?,
        data[24..48].try_into().map_err(|_| FAILED)?,
    ))
}
fn read(path: &Path) -> Result<Vec<u8>> {
    let stat = fs::symlink_metadata(path).map_err(|_| FAILED)?;
    if !stat.is_file() || stat.len() > MAX as u64 {
        return Err(FAILED);
    }
    let mut data = Vec::new();
    File::open(path)
        .map_err(|_| FAILED)?
        .take(MAX as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| FAILED)?;
    if data.len() > MAX {
        return Err(FAILED);
    }
    Ok(data)
}

pub struct Open {
    path: PathBuf,
    salt: Salt,
    nonce: Option<Nonce>,
    key: Key,
    pub records: Vec<Record>,
}
impl Open {
    pub fn exists(root: &Path) -> bool {
        root.join(NAME).try_exists().unwrap_or(true)
    }
    pub fn create(root: &Path, phrase: &str) -> Result<Self> {
        if phrase.trim().chars().count() < 10 || phrase.len() > 1024 {
            return Err("Используйте не меньше 10 символов для мастер-пароля.");
        }
        if Self::exists(root) {
            return Err(CHANGED);
        }
        let salt = random()?;
        let key = derive(phrase, &salt)?;
        let mut opened = Self {
            path: root.join(NAME),
            salt,
            nonce: None,
            key,
            records: vec![],
        };
        opened.write(vec![])?;
        Ok(opened)
    }
    pub fn unlock(root: &Path, phrase: &str) -> Result<Self> {
        Self::decrypt(root, |salt| derive(phrase, salt))
    }
    pub fn fast(root: &Path, encoded: &[u8]) -> Result<Self> {
        let bytes = Zeroizing::new(STANDARD.decode(encoded).map_err(|_| NO_KEY)?);
        Self::decrypt(root, |salt| {
            if bytes.len() != 48 || &bytes[..16] != salt {
                return Err(NO_KEY);
            }
            let mut key = Key::default();
            key.copy_from_slice(&bytes[16..]);
            Ok(key)
        })
        .map_err(|_| NO_KEY)
    }
    pub fn quick_key(&self) -> Zeroizing<String> {
        let mut bytes = Zeroizing::new([0u8; 48]);
        bytes[..16].copy_from_slice(&self.salt);
        bytes[16..].copy_from_slice(self.key.as_slice());
        Zeroizing::new(STANDARD.encode(bytes.as_slice()))
    }
    fn decrypt_bytes(
        path: PathBuf,
        bytes: &[u8],
        credential: impl FnOnce(&Salt) -> Result<Key>,
    ) -> Result<Self> {
        let (salt, nonce) = salt_nonce(bytes)?;
        let key = credential(&salt)?;
        let mut plain = Zeroizing::new(bytes[48..].to_vec());
        XChaCha20Poly1305::new((&*key).into())
            .decrypt_in_place(XNonce::from_slice(&nonce), &bytes[..48], &mut *plain)
            .map_err(|_| WRONG)?;
        let records: Vec<Record> = serde_json::from_slice(&plain).map_err(|_| FAILED)?;
        if records.len() > super::MAX_ITEMS || !records.iter().all(Record::valid) {
            return Err(FAILED);
        }
        Ok(Self {
            path,
            salt,
            nonce: Some(nonce),
            key,
            records,
        })
    }
    fn decrypt(root: &Path, credential: impl FnOnce(&Salt) -> Result<Key>) -> Result<Self> {
        let path = root.join(NAME);
        let bytes = read(&path)?;
        Self::decrypt_bytes(path, &bytes, credential)
    }
    pub fn encrypted(root: &Path) -> Result<Vec<u8>> {
        let bytes = read(&root.join(NAME))?;
        salt_nonce(&bytes)?;
        Ok(bytes)
    }
    pub fn import(root: &Path, bytes: &[u8], phrase: &str) -> Result<Self> {
        if bytes.len() > MAX {
            return Err(FAILED);
        }
        let path = root.join(NAME);
        let opened = Self::decrypt_bytes(path.clone(), bytes, |salt| derive(phrase, salt))?;
        let lock = restricted(&path.with_extension("lock"), false)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_| BUSY)?;
        let tmp = path.with_extension(format!("import-{}.tmp", u64::from_le_bytes(random()?)));
        let mut file = restricted(&tmp, true)?;
        let result = (|| -> std::io::Result<()> {
            file.write_all(bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, &path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
            return Err(WRITE);
        }
        Ok(opened)
    }
    pub fn write(&mut self, records: Vec<Record>) -> Result<()> {
        if records.len() > super::MAX_ITEMS || !records.iter().all(Record::valid) {
            return Err("Проверьте записи и размер хранилища.");
        }
        let lock = restricted(&self.path.with_extension("lock"), false)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_| BUSY)?;
        if let Some(last) = self.nonce {
            let known = salt_nonce(&read(&self.path)?)?;
            if (self.salt, last) != known {
                return Err(CHANGED);
            }
        } else if self.path.try_exists().map_err(|_| WRITE)? {
            return Err(CHANGED);
        }
        let nonce: Nonce = random()?;
        let mut head = Vec::with_capacity(48);
        head.extend_from_slice(HEADER);
        head.extend_from_slice(&self.salt);
        head.extend_from_slice(&nonce);
        let mut bytes = Zeroizing::new(serde_json::to_vec(&records).map_err(|_| WRITE)?);
        if bytes.len() + 64 > MAX {
            return Err("Слишком много данных. Выберите файл поменьше.");
        }
        bytes.reserve(16);
        XChaCha20Poly1305::new((&*self.key).into())
            .encrypt_in_place(XNonce::from_slice(&nonce), &head, &mut *bytes)
            .map_err(|_| WRITE)?;
        let tmp = self
            .path
            .with_extension(format!("{}.tmp", u64::from_le_bytes(random()?)));
        let mut file = restricted(&tmp, true)?;
        let result = (|| -> std::io::Result<()> {
            file.write_all(&head)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, &self.path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
            return Err(WRITE);
        }
        self.nonce = Some(nonce);
        self.records = records;
        Ok(())
    }
}
