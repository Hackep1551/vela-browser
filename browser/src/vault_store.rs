//! Optional OS protection of the quick-unlock key. No master password or credential records.
//! OS service calls are made off the browser thread. Never fall back to plain files.
use std::{io, path::Path};
use zeroize::Zeroizing;

pub type Bytes = Zeroizing<Vec<u8>>;

#[derive(Clone)]
pub struct Store {
    #[cfg(windows)]
    root: std::path::PathBuf,
    #[cfg(not(windows))]
    isolated: Option<std::sync::Arc<std::sync::Mutex<Bytes>>>,
}

impl Store {
    pub fn new(root: &Path, isolated: bool) -> Self {
        #[cfg(windows)]
        {
            // Checks use a disposable profile including its own DPAPI file.
            let _ = isolated;
            Self {
                root: root.to_owned(),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = root;
            Self {
                isolated: isolated.then(Default::default),
            }
        }
    }

    pub fn load(&self) -> io::Result<Bytes> {
        #[cfg(windows)]
        {
            let path = self.root.join("wallet-key-v1.dpapi");
            let metadata = match std::fs::symlink_metadata(&path) {
                Ok(value) => value,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Bytes::default()),
                Err(e) => return Err(e),
            };
            if !metadata.is_file() || metadata.len() > 24 * 1024 {
                return Err(io::ErrorKind::InvalidData.into());
            }
            crate::secrets::dpapi(&std::fs::read(path)?, false, true)
        }
        #[cfg(not(windows))]
        {
            if let Some(cell) = &self.isolated {
                return Ok(cell.lock().map_err(|_| io::ErrorKind::Other)?.clone());
            }
            native::load()
        }
    }

    pub fn replace(&self, data: &[u8]) -> io::Result<()> {
        #[cfg(windows)]
        {
            use std::io::Write;
            let path = self.root.join("wallet-key-v1.dpapi");
            if data.is_empty() {
                return match std::fs::remove_file(path) {
                    Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                    other => other,
                };
            }
            let cipher = crate::secrets::dpapi(data, true, true)?;
            let temp = self
                .root
                .join(format!("wallet-key-{}.tmp", std::process::id()));
            let mut f = std::fs::File::create_new(&temp)?;
            let outcome = (|| {
                f.write_all(&cipher)?;
                f.sync_all()?;
                drop(f);
                std::fs::rename(&temp, path)
            })();
            if outcome.is_err() {
                let _ = std::fs::remove_file(temp);
            }
            outcome
        }
        #[cfg(not(windows))]
        {
            if let Some(cell) = &self.isolated {
                *cell.lock().map_err(|_| io::ErrorKind::Other)? = Zeroizing::new(data.to_vec());
                return Ok(());
            }
            native::replace(data)
        }
    }
}

#[cfg(target_os = "android")]
mod native {
    use super::*;
    pub fn load() -> io::Result<Bytes> {
        crate::secrets::read("wallet")
    }
    pub fn replace(data: &[u8]) -> io::Result<()> {
        crate::secrets::write("wallet", data)
    }
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    const SERVICE: &str = "local.vela.browser.autofill";
    const ITEM: &str = "local-v1";
    const NOT_FOUND: i32 = -25300;
    pub fn load() -> io::Result<Bytes> {
        match get_generic_password(SERVICE, ITEM) {
            Ok(data) => Ok(Zeroizing::new(data)),
            Err(err) if err.code() == NOT_FOUND => Ok(Bytes::default()),
            Err(_) => Err(io::ErrorKind::PermissionDenied.into()),
        }
    }
    pub fn replace(data: &[u8]) -> io::Result<()> {
        if data.is_empty() {
            match delete_generic_password(SERVICE, ITEM) {
                Ok(()) => Ok(()),
                Err(err) if err.code() == NOT_FOUND => Ok(()),
                Err(_) => Err(io::ErrorKind::PermissionDenied.into()),
            }
        } else {
            set_generic_password(SERVICE, ITEM, data)
                .map_err(|_| io::ErrorKind::PermissionDenied.into())
        }
    }
}

#[cfg(target_os = "linux")]
mod native {
    use super::*;
    use gtk::glib::ffi::{GError, g_error_free};
    use std::ffi::{CStr, c_char, c_int, c_void};
    use std::ptr::{null, null_mut};

    // The library is part of the WebKitGTK runtime. No secret is passed in
    // command-line arguments, environment variables, labels or lookup attributes.
    #[link(name = "libsecret-1.so.0", kind = "dylib", modifiers = "+verbatim")]
    unsafe extern "C" {
        fn secret_schema_new(name: *const c_char, flags: c_int, ...) -> *mut c_void;
        fn secret_schema_unref(schema: *mut c_void);
        fn secret_password_lookup_nonpageable_sync(
            schema: *const c_void,
            cancel: *mut c_void,
            error: *mut *mut GError,
            ...
        ) -> *mut c_char;
        fn secret_password_free(data: *mut c_char);
        fn secret_password_store_sync(
            schema: *const c_void,
            collection: *const c_char,
            label: *const c_char,
            password: *const c_char,
            cancel: *mut c_void,
            error: *mut *mut GError,
            ...
        ) -> c_int;
        fn secret_password_clear_sync(
            schema: *const c_void,
            cancel: *mut c_void,
            error: *mut *mut GError,
            ...
        ) -> c_int;
    }

    const KEY: *const c_char = c"profile".as_ptr();
    const PROFILE: *const c_char = c"local-v1".as_ptr();
    const END: *const c_char = null();
    struct Schema(*mut c_void);
    impl Schema {
        fn new() -> io::Result<Self> {
            // SECRET_SCHEMA_NONE and SECRET_SCHEMA_ATTRIBUTE_STRING are both zero.
            let ptr = unsafe {
                secret_schema_new(c"local.vela.browser.Autofill".as_ptr(), 0, KEY, 0_i32, END)
            };
            if ptr.is_null() {
                Err(io::ErrorKind::Unsupported.into())
            } else {
                Ok(Self(ptr))
            }
        }
    }
    impl Drop for Schema {
        fn drop(&mut self) {
            unsafe { secret_schema_unref(self.0) }
        }
    }

    pub fn load() -> io::Result<Bytes> {
        let schema = Schema::new()?;
        let mut error = null_mut();
        // The schema and all strings outlive the synchronous calls. A null
        // response with no error means that this user's item does not exist.
        unsafe {
            let ptr = secret_password_lookup_nonpageable_sync(
                schema.0,
                null_mut(),
                &mut error,
                KEY,
                PROFILE,
                END,
            );
            if !error.is_null() {
                g_error_free(error);
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            if ptr.is_null() {
                return Ok(Bytes::default());
            }
            let bytes = Zeroizing::new(CStr::from_ptr(ptr).to_bytes().to_vec());
            secret_password_free(ptr);
            Ok(bytes)
        }
    }
    pub fn replace(data: &[u8]) -> io::Result<()> {
        let schema = Schema::new()?;
        let mut error = null_mut();
        if data.contains(&0) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut text = Zeroizing::new(Vec::with_capacity(data.len() + 1));
        text.extend_from_slice(data);
        text.push(0);
        // Secret Service accepts UTF-8. The JSON encoder escapes embedded NUL.
        unsafe {
            let ok = if data.is_empty() {
                secret_password_clear_sync(schema.0, null_mut(), &mut error, KEY, PROFILE, END)
            } else {
                secret_password_store_sync(
                    schema.0,
                    null(),
                    c"Vela Browser".as_ptr(),
                    text.as_ptr().cast(),
                    null_mut(),
                    &mut error,
                    KEY,
                    PROFILE,
                    END,
                )
            };
            if !error.is_null() {
                g_error_free(error)
            }
            if ok != 0 && error.is_null() {
                Ok(())
            } else {
                Err(io::ErrorKind::PermissionDenied.into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_in_an_isolated_profile() {
        let dir = std::env::temp_dir().join(format!("Vela-Vault-Test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::new(&dir, true);
        let bytes = b"synthetic isolated payment test, no real credentials";
        assert!(store.load().unwrap().is_empty());
        store.replace(bytes).unwrap();
        assert_eq!(store.load().unwrap().as_slice(), bytes);
        #[cfg(windows)]
        {
            let raw = std::fs::read(dir.join("wallet-key-v1.dpapi")).unwrap();
            assert!(!raw.windows(bytes.len()).any(|x| x == bytes));
            assert!(crate::secrets::dpapi(&raw, false, false).is_err());
        }
        store.replace(b"replacement").unwrap();
        assert_eq!(store.load().unwrap().as_slice(), b"replacement");
        store.replace(&[]).unwrap();
        assert!(store.load().unwrap().is_empty());
        let _ = std::fs::remove_dir(dir);
    }
}
