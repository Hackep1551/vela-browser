//! Start a separate Tor Browser with its own engine, profile and privacy settings.
//! No proxy fallback. Do not forward a URL, referrer, cookies or command-line data.
use std::{
    path::PathBuf,
    process::{Command, Stdio},
};

#[cfg(windows)]
fn desktop() -> Option<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_Desktop, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath},
    };
    unsafe {
        let path = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DONT_VERIFY, None).ok()?;
        let dir = path.to_string().ok().map(PathBuf::from);
        CoTaskMemFree(Some(path.0.cast()));
        dir
    }
}

#[derive(Debug)]
pub struct Launcher {
    exe: PathBuf,
    base: PathBuf,
}

#[cfg(windows)]
fn locate() -> Option<Launcher> {
    [
        desktop(),
        std::env::var_os("LOCALAPPDATA").map(PathBuf::from),
        std::env::var_os("ProgramFiles").map(PathBuf::from),
    ]
    .into_iter()
    .flatten()
    .filter(|p| p.is_absolute())
    .find_map(|folder| {
        let base = folder.join("Tor Browser");
        let exe = base.join("Browser/firefox.exe");
        let tor = base.join("Browser/TorBrowser/Tor");
        (exe.is_file() && tor.join("tor.exe").is_file() && tor.join("geoip").is_file())
            .then_some(Launcher { exe, base })
    })
}
#[cfg(target_os = "macos")]
fn locate() -> Option<Launcher> {
    [
        Some(PathBuf::from("/Applications")),
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Applications")),
    ]
    .into_iter()
    .flatten()
    .filter(|p| p.is_absolute())
    .find_map(|folder| {
        let base = folder.join("Tor Browser.app");
        let exe = base.join("Contents/MacOS/firefox");
        (exe.is_file() && base.join("Contents/Info.plist").is_file())
            .then_some(Launcher { exe, base })
    })
}
#[cfg(target_os = "linux")]
fn locate() -> Option<Launcher> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    if let Some(home) = home {
        for folder in [
            "tor-browser",
            "Desktop/tor-browser",
            "Applications/tor-browser",
            ".local/opt/tor-browser",
        ] {
            let base = home.join(folder).join("Browser");
            let exe = base.join("start-tor-browser");
            if exe.is_file() && base.join("TorBrowser/Tor/tor").is_file() {
                return Some(Launcher { exe, base });
            }
        }
    }
    let exe = PathBuf::from("/usr/bin/torbrowser-launcher");
    exe.is_file().then(|| Launcher {
        exe,
        base: PathBuf::from("/usr/bin"),
    })
}

pub fn available() -> bool {
    locate().is_some()
}
pub fn launch() -> std::io::Result<()> {
    let app = locate().ok_or(std::io::ErrorKind::NotFound)?;
    let mut cmd = Command::new(app.exe);
    cmd.current_dir(app.base)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = cmd.spawn()?;
    #[cfg(not(windows))]
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    #[cfg(windows)]
    let _ = child.try_wait()?;
    Ok(())
}
