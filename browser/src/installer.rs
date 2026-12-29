//! Release artifacts are selected locally. Neither GitHub metadata nor the shell supplies
//! a URL, file path, command, public key, or expected digest.
use crate::{
    browser::{Message, Tx, send},
    platform_update::{self, Prepared},
    protocol::VERSION,
    updates,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::{Client, Url, redirect};
use semver::Version;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

const REPOSITORY: &str = "https://github.com/Hackep1551/vela-browser/releases/download";
const LIMIT: usize = 96 * 1024 * 1024;
const PUBLIC: &str = include_str!("update.pub");

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    app: String,
    tag: String,
    files: HashMap<String, FileInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileInfo {
    size: usize,
    sha256: String,
}

impl FileInfo {
    fn matches(&self, bytes: &[u8]) -> bool {
        self.size == bytes.len() && format!("{:x}", Sha256::digest(bytes)) == self.sha256
    }
}

fn newer(tag: &str, version: &str) -> bool {
    let Ok(current) = Version::parse(version) else {
        return false;
    };
    tag.len() <= 64
        && tag
            .strip_prefix('v')
            .and_then(|s| Version::parse(s).ok())
            .is_some_and(|v| {
                v > current && v.build.is_empty() && v.pre.is_empty() && format!("v{v}") == tag
            })
}

fn verify(
    bytes: &[u8],
    signature: &[u8],
    tag: &str,
    asset: &str,
    key: &VerifyingKey,
) -> Option<FileInfo> {
    key.verify_strict(bytes, &Signature::from_slice(signature).ok()?)
        .ok()?;
    let mut manifest: Manifest = serde_json::from_slice(bytes).ok()?;
    if manifest.schema != 1 || manifest.app != "app.vela.browser" || manifest.tag != tag {
        return None;
    }
    let file = manifest.files.remove(asset)?;
    (file.size > 0
        && file.size <= LIMIT
        && file.sha256.len() == 64
        && file.sha256.bytes().all(|b| b.is_ascii_hexdigit()))
    .then_some(file)
}

fn production_key() -> Option<VerifyingKey> {
    let key = STANDARD.decode(PUBLIC.trim()).ok()?;
    VerifyingKey::from_bytes(&key.try_into().ok()?).ok()
}

fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

#[derive(Debug)]
pub enum Event {
    Progress(u8),
    Failed(&'static str),
    Ready(Prepared),
}

pub enum Step {
    Ignore,
    Notify(Value),
    Apply(Prepared),
}

#[derive(Default)]
struct Cancellation {
    requested: AtomicBool,
    interrupt: tokio::sync::Notify,
}
type Cancel = Arc<Cancellation>;

async fn interruptible<T>(
    cancel: &Cancel,
    request: impl Future<Output = Result<T, Failure>>,
) -> Result<T, Failure> {
    stopped(cancel)?;
    tokio::select! {
        biased;
        _ = cancel.interrupt.notified() => Err(CANCELED),
        result = request => result,
    }
}
type Failure = &'static str;
const NETWORK: Failure = "network";
const INVALID: Failure = "invalid";
const CANCELED: Failure = "canceled";

fn stopped(cancel: &Cancel) -> Result<(), Failure> {
    if cancel.requested.load(Ordering::Acquire) {
        Err(CANCELED)
    } else {
        Ok(())
    }
}

async fn download(
    client: &Client,
    tag: &str,
    name: &str,
    limit: usize,
    cancel: &Cancel,
    mut progress: impl FnMut(u8),
) -> Result<Vec<u8>, Failure> {
    stopped(cancel)?;
    let mut response = client
        .get(format!("{REPOSITORY}/{tag}/{name}"))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(NETWORK);
    }
    if response.content_length().is_some_and(|n| n > limit as u64) {
        return Err(INVALID);
    }
    let mut bytes = Vec::with_capacity(limit);
    let mut percent = 0;
    while let Some(part) = response.chunk().await.map_err(|_| NETWORK)? {
        stopped(cancel)?;
        if part.len() > limit - bytes.len() {
            return Err(INVALID);
        }
        bytes.extend_from_slice(&part);
        let next = (bytes.len() * 100 / limit) as u8;
        if next > percent {
            percent = next;
            progress(percent);
        }
    }
    stopped(cancel)?;
    Ok(bytes)
}

async fn package(
    tag: &str,
    asset: &str,
    cancel: &Cancel,
    progress: impl FnMut(u8),
) -> Result<Vec<u8>, Failure> {
    let client = Client::builder()
        .https_only(true)
        .user_agent("Vela-Browser")
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(300))
        .referer(false)
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 4 && allowed(attempt.url()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)?;
    let bytes = download(&client, tag, "vela-update.json", 16 * 1024, cancel, |_| {}).await?;
    let sig = download(&client, tag, "vela-update.sig", 64, cancel, |_| {}).await?;
    let info =
        verify(&bytes, &sig, tag, asset, &production_key().ok_or(INVALID)?).ok_or(INVALID)?;
    let data = download(&client, tag, asset, info.size, cancel, progress).await?;
    if !info.matches(&data) {
        return Err(INVALID);
    }
    Ok(data)
}

#[derive(Default)]
pub struct Updater {
    active: Option<Cancel>,
}

pub fn failure(reason: &str) -> Value {
    json!({"kind":"installation","status":"failed","reason":reason})
}

impl Updater {
    pub fn begin(&mut self, tx: &Tx, tag: String, root: PathBuf, blocked: bool) -> Option<Value> {
        if self.active.is_some() {
            return None;
        }
        let Some(asset) = platform_update::ASSET else {
            return Some(failure("unsupported"));
        };
        if blocked || !newer(&tag, VERSION) {
            return Some(failure(INVALID));
        }
        let sender = tx.clone();
        let cancel = Cancel::default();
        let flag = cancel.clone();
        if std::thread::Builder::new().name("release-install".into()).spawn(move || {
            let install = || {
                let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|_| NETWORK)?;
                // Recheck after the user's confirmation, including offers restored from disk.
                let bytes = runtime.block_on(interruptible(&flag, async {
                let state = updates::latest().await.ok_or(NETWORK)?;
                if !matches!(state,updates::ResultState::Available{tag:ref current} if *current==tag) {
                    return Err("changed");
                }
                package(&tag, asset, &flag, |n| {
                    send(&sender, Message::Install(Event::Progress(n)))
                }).await
                }))?;
                stopped(&flag)?;
                platform_update::stage(root,&tag,bytes).map_err(|_|"disk")
            };
            let result = install().map(Event::Ready).unwrap_or_else(Event::Failed);
            send(&sender, Message::Install(result));
        }).is_err() { return Some(failure(NETWORK)) }
        self.active = Some(cancel);
        None
    }

    pub fn cancel(&self) {
        if let Some(c) = &self.active {
            c.requested.store(true, Ordering::Release);
            c.interrupt.notify_one();
        }
    }

    pub fn receive(&mut self, event: Event, blocked: bool) -> Step {
        let Some(cancel) = &self.active else {
            return Step::Ignore;
        };
        let canceled = blocked || stopped(cancel).is_err();
        if let Event::Progress(n) = event {
            return if canceled {
                Step::Ignore
            } else {
                Step::Notify(json!({"kind":"installation","status":"progress","percent":n}))
            };
        }
        self.active = None;
        if canceled {
            return Step::Notify(failure(CANCELED));
        }
        match event {
            Event::Failed(reason) => Step::Notify(failure(reason)),
            Event::Ready(file) => Step::Apply(file),
            Event::Progress(_) => unreachable!(),
        }
    }
}

impl Drop for Updater {
    fn drop(&mut self) {
        self.cancel()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn only_newer_stable_versions_and_github_redirects() {
        assert!(newer("v0.10.0", "0.9.8"));
        for tag in [
            "v0.7.0",
            "v0.6.9",
            "v0.8.0-alpha",
            "v0.8.0+1",
            "1.1.1",
            "v1.1.1/..",
            "v1.1.1?x",
            "v1.1.1\n",
        ] {
            assert!(!newer(tag, "0.7.0"))
        }
        assert!(allowed(
            &Url::parse("https://release-assets.githubusercontent.com/example").unwrap()
        ));
        for url in [
            "http://github.com/",
            "https://github.com.evil.example/",
            "https://github.com:8443/",
            "https://example.com@github.com/",
            "file:///tmp/vela",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()))
        }
        assert!(production_key().is_some())
    }

    #[tokio::test(flavor = "current_thread")]
    async fn cancel_interrupts_a_stalled_connection_and_suppresses_late_progress() {
        let flag = Cancel::default();
        let mut app = Updater {
            active: Some(flag.clone()),
        };
        let pending = interruptible(&flag, std::future::pending::<Result<(), Failure>>());
        tokio::pin!(pending);
        tokio::select! {
            biased;
            _=&mut pending=>panic!("canceled before user request"),
            _=tokio::task::yield_now()=>app.cancel(),
        };
        let result = tokio::time::timeout(Duration::from_secs(1), pending)
            .await
            .unwrap();
        assert_eq!(result, Err(CANCELED));
        assert!(matches!(
            app.receive(Event::Progress(96), false),
            Step::Ignore
        ));
        let Step::Notify(reply) = app.receive(Event::Failed(NETWORK), false) else {
            panic!()
        };
        assert_eq!(reply, failure(CANCELED));
        assert!(app.active.is_none());
    }

    #[test]
    fn signature_binds_tag_platform_size_and_hash() {
        let mut seed = [0; 32];
        getrandom::fill(&mut seed).unwrap();
        let sk = SigningKey::from_bytes(&seed);
        let key = sk.verifying_key();
        let payload = b"mock";
        let body = serde_json::to_vec(&json!({
           "app":"app.vela.browser","schema":1,"tag":"v1.0.0",
           "files":{"test":{"size":4,"sha256":format!("{:x}",Sha256::digest(payload))}}
        }))
        .unwrap();
        let sig = sk.sign(&body).to_bytes();
        let file = verify(&body, &sig, "v1.0.0", "test", &key).unwrap();
        assert!(file.matches(payload));
        assert!(!file.matches(b"edit"));
        assert!(!file.matches(b"mock!"));
        assert!(verify(&body, &sig, "v1.0.1", "test", &key).is_none());
        assert!(verify(&body, &sig, "v1.0.0", "other", &key).is_none());
        assert!(verify(&body, &sig, "v1.0.0", "test", &production_key().unwrap()).is_none());
        let mut changed = body.clone();
        changed.push(b' ');
        assert!(verify(&changed, &sig, "v1.0.0", "test", &key).is_none());
        assert!(verify(&body, &sig[..63], "v1.0.0", "test", &key).is_none());
        let mut bad = sig;
        bad[1] ^= 1;
        assert!(verify(&body, &bad, "v1.0.0", "test", &key).is_none());
    }

    #[test]
    #[ignore = "downloads public signed packages from GitHub"]
    fn verifies_published_packages() {
        let tag = format!("v{VERSION}");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for asset in [
            "Vela-windows-x64.exe",
            "Vela-android.apk",
            "Vela-linux-x86_64.tar.gz",
        ] {
            let data = rt
                .block_on(package(&tag, asset, &Arc::default(), |_| {}))
                .unwrap();
            assert!(!data.is_empty())
        }
    }
}
