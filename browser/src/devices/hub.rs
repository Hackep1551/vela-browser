use super::{
    data::{Options, Page},
    session::{Control, Start},
    *,
};
use crate::{
    assistant::{Assistant, Connection},
    browser::Tx,
    vault_store::Store,
    wallet::Wallet,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fmt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio::sync::{mpsc, oneshot};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    Invite,
    Join {
        code: String,
    },
    Cancel,
    Confirm {
        code: u32,
    },
    Settings {
        options: Options,
    },
    Refresh,
    NetworkReady,
    Changed,
    Forget,
    Pages {
        call: u64,
        pages: Vec<Page>,
        last: bool,
    },
    Stored {
        call: u64,
        ok: bool,
        added: usize,
    },
}
impl fmt::Debug for Request {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DeviceRequest")
    }
}

pub(super) struct Snapshot {
    pub pages: Vec<Page>,
    pub key: Option<Connection>,
}
pub(super) type Applied = Option<(usize, usize)>;
pub(super) enum Notice {
    Ui(Value),
    Collect {
        options: Options,
        incremental: bool,
        reply: oneshot::Sender<Snapshot>,
    },
    Apply {
        pages: Vec<Page>,
        reply: oneshot::Sender<Applied>,
    },
    AcceptKey {
        key: Connection,
        reply: oneshot::Sender<Applied>,
    },
}
pub struct Event(pub(super) u64, pub(super) Notice);
impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DeviceEvent")
    }
}
struct Running {
    stop: oneshot::Sender<()>,
    actions: mpsc::Sender<Control>,
}
pub(super) struct Storage {
    pub root: PathBuf,
    pub store: Store,
    pub guard: Arc<Mutex<u64>>,
    pub generation: u64,
}
impl Storage {
    pub fn marker(&self) -> PathBuf {
        self.root.join("device-paired-v1")
    }
    pub fn book(&self) -> PathBuf {
        self.root.join("device-receipts-v1")
    }
    pub fn save(&self, profile: &wire::Profile) -> Result<()> {
        let guard = self.guard.lock().map_err(|_| FAILED)?;
        if *guard != self.generation {
            return Err(FAILED);
        }
        let bytes = zeroize::Zeroizing::new(serde_json::to_vec(profile).map_err(|_| FAILED)?);
        self.store.replace(&bytes).map_err(|_| STORE_ERROR)?;
        if !self.marker().is_file() {
            std::fs::write(self.marker(), b"1").map_err(|_| FAILED)?;
        }
        Ok(())
    }
    pub fn erase(&self) -> Result<()> {
        let guard = self.guard.lock().map_err(|_| FAILED)?;
        if *guard != self.generation {
            return Err(FAILED);
        }
        self.store.replace(&[]).map_err(|_| STORE_ERROR)?;
        for file in [self.marker(), self.book()] {
            if let Err(e) = std::fs::remove_file(file)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                return Err(FAILED);
            }
        }
        Ok(())
    }
}
pub struct Hub {
    root: PathBuf,
    store: Store,
    guard: Arc<Mutex<u64>>,
    generation: u64,
    running: Option<Running>,
    private: bool,
    paired: bool,
    isolated: bool,
    last: Value,
    call: u64,
    collecting: Option<(u64, Snapshot, oneshot::Sender<Snapshot>)>,
    storing: Option<(u64, oneshot::Sender<Applied>)>,
    wallet: Wallet,
    tx: Tx,
}
fn off() -> Value {
    json!({"kind":"devices","stage":"off"})
}
fn error(message: &str) -> Value {
    json!({"kind":"devices","stage":"error","message":message})
}
impl Hub {
    pub fn new(root: &Path, isolated: bool, wallet: Wallet, tx: Tx) -> Self {
        Self {
            root: root.to_path_buf(),
            store: Store::named(root, isolated, "devices"),
            guard: Default::default(),
            generation: 0,
            running: None,
            private: false,
            paired: root.join("device-paired-v1").is_file(),
            isolated,
            last: off(),
            call: 0,
            collecting: None,
            storing: None,
            wallet,
            tx,
        }
    }
    fn stop(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if let Ok(mut n) = self.guard.lock() {
            *n = self.generation;
        }
        if let Some(run) = self.running.take() {
            let _ = run.stop.send(());
        }
        self.collecting = None;
        self.storing = None;
    }
    fn start(&mut self, mode: Start) -> Value {
        self.stop();
        let storage = Storage {
            root: self.root.clone(),
            store: self.store.clone(),
            guard: self.guard.clone(),
            generation: self.generation,
        };
        let (tx, rx) = mpsc::channel(16);
        let (stop, done) = oneshot::channel();
        let worker = session::Worker::new(
            storage,
            self.wallet.clone(),
            self.tx.clone(),
            self.isolated,
            rx,
        );
        if std::thread::Builder::new()
            .name("vela-link".into())
            .spawn(move || worker.run(mode, done))
            .is_err()
        {
            return error(FAILED);
        }
        self.running = Some(Running { stop, actions: tx });
        self.last = json!({"kind":"devices","stage":"starting","paired":self.paired});
        self.last.clone()
    }
    pub fn protect(&mut self, private: bool) {
        if self.private == private {
            return;
        }
        self.private = private;
        self.stop();
        self.last = off();
        self.paired = self.root.join("device-paired-v1").is_file();
        if !private && self.paired {
            self.start(Start::Restore);
        }
    }
    fn command(&self, c: Control) {
        if !self.private
            && let Some(r) = &self.running
        {
            let _ = r.actions.try_send(c);
        }
    }
    pub fn changed(&self) {
        self.command(Control::Changed);
    }
    pub fn request(&mut self, request: Request) -> Option<Value> {
        if self.private {
            return None;
        }
        match request {
            Request::Status => {
                if self.paired && self.running.is_none() {
                    return Some(self.start(Start::Restore));
                }
                return Some(self.last.clone());
            }
            Request::Invite if !self.paired => return Some(self.start(Start::Invite)),
            Request::Join { code } if !self.paired && code.len() <= 110 => {
                return Some(self.start(Start::Join(code)));
            }
            Request::Confirm { code } if !self.paired => self.command(Control::Confirm(code)),
            Request::Cancel if !self.paired => {
                self.stop();
                self.paired = self.root.join("device-paired-v1").is_file();
                if self.paired {
                    return Some(self.start(Start::Restore));
                }
                self.last = off();
                return Some(self.last.clone());
            }
            Request::Forget if self.paired => return Some(self.start(Start::Forget)),
            Request::Settings { options } if self.paired => {
                self.command(Control::Settings(options))
            }
            Request::Refresh if self.paired => {
                if self.running.is_none() {
                    return Some(self.start(Start::Restore));
                }
                self.command(Control::Refresh);
            }
            Request::NetworkReady if self.paired => self.command(Control::NetworkReady),
            Request::Changed => self.command(Control::Pages),
            Request::Pages { call, pages, last } => {
                if let Some((n, snapshot, _)) = &mut self.collecting
                    && *n == call
                {
                    if snapshot.pages.len() + pages.len() > 8400 {
                        self.collecting = None;
                        return None;
                    }
                    snapshot.pages.extend(pages);
                    if last && let Some((_, s, r)) = self.collecting.take() {
                        let _ = r.send(s);
                    }
                }
            }
            Request::Stored { call, ok, added } => {
                if self.storing.as_ref().is_some_and(|(n, _)| *n == call)
                    && let Some((_, r)) = self.storing.take()
                {
                    let _ = r.send(ok.then_some((added, 0)));
                }
            }
            _ => {}
        }
        None
    }
    pub fn event(&mut self, Event(n, notice): Event, ai: &mut Assistant) -> Option<Value> {
        if n != self.generation || self.private {
            return None;
        }
        self.call += 1;
        match notice {
            Notice::Ui(mut v) => {
                if v["kind"] == "devices" {
                    if matches!(v["stage"].as_str(), Some("off" | "error")) {
                        self.stop();
                        self.paired = self.root.join("device-paired-v1").is_file();
                    }
                    if v["paired"] == true {
                        self.paired = true;
                    }
                    v["paired"] = json!(self.paired);
                    self.last = v.clone();
                }
                Some(v)
            }
            Notice::Collect {
                options,
                incremental,
                reply,
            } if self.paired && !reply.is_closed() => {
                let key = if options.api { ai.share_key() } else { None };
                self.collecting = Some((self.call, Snapshot { pages: vec![], key }, reply));
                Some(
                    json!({"kind":"deviceCollect","options":options,"incremental":incremental,"call":self.call}),
                )
            }
            Notice::Apply { pages, reply } if self.paired && !reply.is_closed() => {
                self.storing = Some((self.call, reply));
                Some(json!({"kind":"deviceApply","call":self.call,"pages":pages}))
            }
            Notice::AcceptKey { key, reply } if self.paired && !reply.is_closed() => {
                let result = ai.receive_key(key);
                let _ = reply.send(result);
                (result == Some((1, 0))).then(|| ai.status())
            }
            _ => None,
        }
    }
}
impl Drop for Hub {
    fn drop(&mut self) {
        self.stop();
    }
}
