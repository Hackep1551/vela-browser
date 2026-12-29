//! Windows user-scoped storage. Assistant credentials and the quick-unlock key are sealed separately.
#[cfg(windows)]
mod windows_store {
    use std::{fs, io, path::Path, slice};
    use windows::{
        Win32::{
            Foundation::{HLOCAL, LocalFree},
            Security::Cryptography::{
                CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
            },
        },
        core::w,
    };
    use zeroize::{Zeroize, Zeroizing};

    const NAME: &str = "assistant-v1.dpapi";
    const MAX: usize = 24 * 1024;

    pub(crate) fn dpapi(
        data: &[u8],
        protect: bool,
        wallet: bool,
    ) -> io::Result<Zeroizing<Vec<u8>>> {
        if data.is_empty() || data.len() > MAX {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr().cast_mut(),
        };
        let mut output = CRYPT_INTEGER_BLOB::default();
        let domain = b"Vela Browser Autofill v1";
        let entropy = CRYPT_INTEGER_BLOB {
            cbData: domain.len() as u32,
            pbData: domain.as_ptr().cast_mut(),
        };
        let extra = wallet.then_some(std::ptr::from_ref(&entropy));
        // CryptProtectData is called without CRYPTPROTECT_LOCAL_MACHINE. Only the
        // current Windows user can normally open this blob. No UI on worker errors.
        unsafe {
            let result = if protect {
                CryptProtectData(
                    &input,
                    if wallet {
                        w!("Vela Wallet v1")
                    } else {
                        w!("Vela Assistant v1")
                    },
                    extra,
                    None,
                    None,
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output,
                )
            } else {
                CryptUnprotectData(
                    &input,
                    None,
                    extra,
                    None,
                    None,
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut output,
                )
            };
            result.map_err(|_| io::Error::from(io::ErrorKind::InvalidData))?;
            if output.pbData.is_null() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let memory = slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
            let copy = Zeroizing::new(memory.to_vec());
            memory.zeroize();
            let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
            Ok(copy)
        }
    }
    pub fn load(root: &Path) -> io::Result<Zeroizing<Vec<u8>>> {
        let path = root.join(NAME);
        if fs::metadata(&path)?.len() > MAX as u64 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        dpapi(&fs::read(path)?, false, false)
    }
    pub fn save(root: &Path, data: &[u8]) -> io::Result<()> {
        let encrypted = dpapi(data, true, false)?;
        let temp = root.join(format!("assistant-{}.tmp", std::process::id()));
        fs::write(&temp, encrypted.as_slice())?;
        fs::rename(temp, root.join(NAME))
    }
    pub fn clear(root: &Path) -> io::Result<()> {
        match fs::remove_file(root.join(NAME)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn encrypted_profile_round_trip() {
            let root = std::env::temp_dir().join(format!("Vela-Dpapi-Test-{}", std::process::id()));
            fs::create_dir_all(&root).unwrap();
            let dummy = b"local synthetic test value";
            save(&root, dummy).unwrap();
            assert!(
                !fs::read(root.join(NAME))
                    .unwrap()
                    .windows(dummy.len())
                    .any(|part| part == dummy)
            );
            assert_eq!(load(&root).unwrap().as_slice(), dummy);
            clear(&root).unwrap();
            let _ = fs::remove_dir(root);
        }
    }
}
#[cfg(windows)]
pub(crate) use windows_store::dpapi;
#[cfg(windows)]
pub use windows_store::{clear, load, save};
