//! Portable app replacement. Both files stay on the same volume. There is no
//! installer command or destination path supplied by the UI or by a release.
use fs2::FileExt;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};
use tempfile::TempDir;

pub const ASSET: Option<&str> = if cfg!(all(windows, target_arch = "x86_64")) {
    Some("Vela-windows-x64.exe")
} else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    Some("Vela-linux-x86_64.tar.gz")
} else {
    None
};

#[derive(Debug)]
pub struct Prepared {
    folder: TempDir,
    executable: PathBuf,
    hash: [u8; 32],
}

#[cfg(target_os = "linux")]
fn executable(archive: Vec<u8>) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let invalid = || io::Error::other("No Vela executable");
    let mut tar =
        tar::Archive::new(flate2::read::GzDecoder::new(archive.as_slice()).take(128 * 1024 * 1024));
    for item in tar.entries()? {
        let mut item = item?;
        if item.path_bytes().as_ref() != b"vela" {
            continue;
        }
        if !item.header().entry_type().is_file() || item.size() > 96 * 1024 * 1024 {
            return Err(invalid());
        }
        let mut data = Vec::new();
        item.read_to_end(&mut data)?;
        if data.len() as u64 != item.size() || !data.starts_with(b"\x7fELF") {
            return Err(invalid());
        }
        return Ok(data);
    }
    Err(invalid())
}

pub fn stage(_: PathBuf, _: &str, bytes: Vec<u8>) -> io::Result<Prepared> {
    #[cfg(target_os = "linux")]
    let bytes = executable(bytes)?;
    #[cfg(windows)]
    if !bytes.starts_with(b"MZ") {
        return Err(io::Error::other("Invalid application"));
    }
    prepare(std::env::current_exe()?, &bytes)
}

const PREFIX: &str = ".vela-install-";
const ARG: &str = "--vela-updated=";

fn prepare(executable: PathBuf, data: &[u8]) -> io::Result<Prepared> {
    let parent = executable
        .parent()
        .ok_or_else(|| io::Error::other("Missing parent"))?;
    let folder = tempfile::Builder::new()
        .prefix(PREFIX)
        .rand_bytes(24)
        .tempdir_in(parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(folder.path(), fs::Permissions::from_mode(0o700))?;
    }
    let mut file = File::create_new(folder.path().join("next"))?;
    file.write_all(data)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o755))?;
    }
    file.sync_all()?;
    Ok(Prepared {
        folder,
        executable,
        hash: Sha256::digest(data).into(),
    })
}

impl Prepared {
    pub fn apply(self) -> io::Result<()> {
        self.replace(|exe, arg| Command::new(exe).arg(arg).spawn().map(|_| ()))
    }

    fn replace(self, launch: impl FnOnce(&Path, &str) -> io::Result<()>) -> io::Result<()> {
        let Self {
            folder,
            executable: exe,
            hash,
        } = self;
        let dir = folder.path();
        let next = dir.join("next");
        let prev = dir.join("previous");
        let lock = File::create_new(dir.join("handoff"))?;
        FileExt::try_lock_exclusive(&lock)?;
        let marker = dir
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| io::Error::other("Invalid path"))?;
        let arg = format!("{ARG}{marker}");
        if !fs::symlink_metadata(&next)?.is_file()
            || <[u8; 32]>::from(Sha256::digest(fs::read(&next)?)) != hash
        {
            return Err(io::Error::other("Staged file changed"));
        }
        // Unix allows atomic rename over a running executable. Windows allows
        // moving the old image aside, but won't overwrite a loaded binary.
        #[cfg(unix)]
        fs::hard_link(&exe, &prev)?;
        #[cfg(windows)]
        fs::rename(&exe, &prev)?;
        let result = fs::rename(&next, &exe).and_then(|_| launch(&exe, &arg));
        if let Err(error) = result {
            if fs::rename(&prev, &exe).is_err() {
                // Keep the recovery copy when the operating system refuses a rollback.
                let _ = folder.keep();
            }
            return Err(error);
        }
        let _ = folder.keep();
        // The new process waits until the old browser has released its WebViews.
        std::mem::forget(lock);
        Ok(())
    }
}

// Accept only a generated sibling name, never a path. Do not recursively remove
// directories. The only files retired here are the old image and handoff lock.
pub fn finish(args: &[String]) {
    let Some(name) = args.first().and_then(|s| s.strip_prefix(ARG)) else {
        return;
    };
    if !name
        .strip_prefix(PREFIX)
        .is_some_and(|id| id.len() == 24 && id.bytes().all(|b| b.is_ascii_alphanumeric()))
    {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(parent) = exe.parent() else { return };
    let dir = parent.join(name);
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let file = dir.join("handoff");
    if !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file() && m.len() == 0) {
        return;
    }
    let Ok(lock) = fs::OpenOptions::new().write(true).open(&file) else {
        return;
    };
    let start = Instant::now();
    while FileExt::try_lock_exclusive(&lock).is_err() {
        if start.elapsed() > Duration::from_secs(10) {
            return;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    drop(lock);
    let prev = dir.join("previous");
    for _ in 0..20 {
        if fs::remove_file(&prev).is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = fs::remove_file(file);
    let _ = fs::remove_dir(dir);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn can_replace_a_running_copy() {
        const MODE: &str = "VELA_TEST_SELF_UPDATE";
        let old = std::env::current_exe().unwrap();
        let path = old.parent().unwrap();
        let run = |exe: &Path, mode: &str| {
            Command::new(exe)
                .args([
                    "--exact",
                    "platform_update::tests::can_replace_a_running_copy",
                ])
                .env(MODE, mode)
                .status()
                .unwrap()
                .success()
        };
        match std::env::var(MODE).as_deref() {
            Ok("new") if path.join("vela-test-copy").exists() => {
                fs::write(path.join("started"), b"ok").unwrap();
            }
            Ok("old") if path.join("vela-test-copy").exists() => {
                let next = fs::read(&old).unwrap();
                let update = prepare(old, &next).unwrap();
                update
                    .replace(|exe, _| {
                        if run(exe, "new") {
                            Ok(())
                        } else {
                            Err(io::Error::other("restart failed"))
                        }
                    })
                    .unwrap();
            }
            _ => {
                let root = tempfile::tempdir().unwrap();
                let exe = root.path().join("Portable Vela.exe");
                fs::write(root.path().join("vela-test-copy"), b"").unwrap();
                fs::copy(old, &exe).unwrap();
                assert!(run(&exe, "old"));
                assert_eq!(fs::read(root.path().join("started")).unwrap(), b"ok")
            }
        }
    }

    #[test]
    fn failed_launch_restores_the_old_binary() {
        let root = tempfile::tempdir().unwrap();
        let exe = root.path().join("browser.exe");
        fs::write(&exe, "old").unwrap();
        let update = prepare(exe.clone(), b"new").unwrap();
        update
            .replace(|target, _| {
                assert_eq!(fs::read(target).unwrap(), b"new");
                Err(io::Error::other("test"))
            })
            .unwrap_err();
        assert_eq!(fs::read(&exe).unwrap(), b"old");
    }
    #[test]
    fn rejects_file_changed_after_staging() {
        let root = tempfile::tempdir().unwrap();
        let exe = root.path().join("browser.exe");
        fs::write(&exe, "original").unwrap();
        let update = prepare(exe.clone(), b"new").unwrap();
        fs::write(update.folder.path().join("next"), b"modified").unwrap();
        update.replace(|_, _| panic!()).unwrap_err();
        assert_eq!(fs::read(&exe).unwrap(), b"original");
    }
}
