//! Secrets stay off the shell's history, model context, logs and profile JSON.
//! A single worker serializes key derivation, writes, imports and idle locking.
mod csv_import;
mod sealed;
#[cfg(test)]
mod tests;
#[cfg(not(target_os = "android"))]
mod transfer;

use crate::{
    browser::{Message, Tx, send},
    protocol::web_url,
    vault_store::Store,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fmt,
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};
use zeroize::{ZeroizeOnDrop, Zeroizing};

type Result<T> = std::result::Result<T, &'static str>;
const MAX_ITEMS: usize = 10_000;
const TIMEOUT: Duration = Duration::from_secs(300);
const LOCKED: &str = "Хранилище заблокировано. Введите мастер-пароль.";
const MISSING: &str = "Запись недоступна. Откройте список заново.";
const INVALID: &str = "Проверьте данные для сохранения.";
const INVALID_IMPORT: &str = "Выберите файл заново. Предпросмотр истёк.";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Card,
    Login,
}

#[derive(Serialize, Deserialize, Clone, ZeroizeOnDrop, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Secret {
    Card {
        number: String,
        expiry: String,
    },
    Login {
        origin: String,
        username: String,
        password: String,
    },
}

fn login_origin(raw: &str) -> Option<String> {
    let url = web_url(raw)?;
    let origin = url::Url::parse(&url).ok()?.origin().ascii_serialization();
    (origin.len() <= 300).then_some(origin)
}
fn valid_card(number: &str, expiry: &str) -> bool {
    if !expiry.is_empty() {
        let p = expiry.as_bytes();
        if p.len() != 5
            || p[2] != b'/'
            || !p[..2].iter().all(u8::is_ascii_digit)
            || !p[3..].iter().all(u8::is_ascii_digit)
            || !(1..=12).contains(&expiry[..2].parse::<u8>().unwrap_or(0))
        {
            return false;
        }
    }
    if !(12..=19).contains(&number.len())
        || !number.bytes().all(|b| b.is_ascii_digit())
        || number.bytes().all(|b| b == number.as_bytes()[0])
    {
        return false;
    }
    let total = number
        .bytes()
        .rev()
        .enumerate()
        .map(|(i, b)| {
            let digit = (b - b'0') as u32;
            if i % 2 == 0 {
                digit
            } else if digit > 4 {
                2 * digit - 9
            } else {
                2 * digit
            }
        })
        .sum::<u32>();
    total.is_multiple_of(10)
}
impl Secret {
    pub fn kind(&self) -> Kind {
        match self {
            Self::Login { .. } => Kind::Login,
            Self::Card { .. } => Kind::Card,
        }
    }
    fn matches_site(&self, origin: &str) -> bool {
        match self {
            Self::Card { .. } => true,
            Self::Login { origin: at, .. } => at == origin,
        }
    }
    fn same_entry(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Card { number, .. }, Self::Card { number: other, .. }) => number == other,
            (
                Self::Login {
                    origin, username, ..
                },
                Self::Login {
                    origin: site,
                    username: user,
                    ..
                },
            ) => origin == site && username == user,
            _ => false,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    uid: String,
    secret: Secret,
}
impl Record {
    fn new(mut secret: Secret) -> Result<Self> {
        match &mut secret {
            Secret::Card { number, .. } => number.retain(|c| !matches!(c, ' ' | '-' | '\u{a0}')),
            Secret::Login { origin, .. } => *origin = login_origin(origin).ok_or(INVALID)?,
        }
        Ok(Self {
            uid: format!("{:032x}", u128::from_le_bytes(sealed::random()?)),
            secret,
        })
    }
    fn valid(&self) -> bool {
        self.uid.len() == 32
            && self.uid.bytes().all(|b| b.is_ascii_hexdigit())
            && match &self.secret {
                Secret::Login {
                    origin,
                    username,
                    password,
                } => {
                    login_origin(origin).as_ref() == Some(origin)
                        && username.len() <= 512
                        && !username.chars().any(char::is_control)
                        && !password.is_empty()
                        && password.len() <= 4096
                        && !password.contains('\0')
                }
                Secret::Card { number, expiry } => valid_card(number, expiry),
            }
    }
    fn summary(&self) -> Value {
        match &self.secret {
            Secret::Card { number, expiry } => {
                json!({"uid":self.uid,"kind":"card","last4":&number[number.len()-4..],"expiry":expiry})
            }
            Secret::Login {
                origin, username, ..
            } => json!({"uid":self.uid,"kind":"login","origin":origin,"username":username}),
        }
    }
}

#[derive(Deserialize, ZeroizeOnDrop)]
#[serde(transparent)]
pub struct Sensitive(String);

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status {},
    Unlock {
        master: Sensitive,
        create: bool,
        remember: bool,
    },
    Quick {},
    ForgetDevice {},
    Lock {},
    List {
        kind: Kind,
        origin: Option<String>,
        query: Option<String>,
        offset: Option<usize>,
    },
    Reveal {
        uid: String,
        master: Sensitive,
    },
    Remove {
        uid: String,
    },
    Save {
        item: Secret,
    },
    CsvBegin {},
    CsvPart {
        data: Sensitive,
    },
    CsvPreview {},
    CsvImport {},
    CancelImport {},
    ExportVault {},
    ImportVault {
        data: Sensitive,
        master: Sensitive,
    },
    #[cfg(not(target_os = "android"))]
    Profiles {},
    #[cfg(not(target_os = "android"))]
    Profile {
        index: usize,
        bookmarks: bool,
        history: bool,
    },
}
impl fmt::Debug for Request {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("WalletRequest(redacted)")
    }
}
pub enum Event {
    Reply { call: u64, result: Value },
    Fill { ticket: u64, item: Secret },
    Saved { message: &'static str },
    Locked,
}
impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("WalletEvent(redacted)")
    }
}
pub enum Task {
    Shell {
        call: u64,
        request: Request,
    },
    Fill {
        ticket: u64,
        uid: String,
        kind: Kind,
        origin: String,
    },
    Capture(Secret),
    Lock,
}
struct Worker {
    root: PathBuf,
    cache: Store,
    open: Option<sealed::Open>,
    #[cfg(not(target_os = "android"))]
    profile_list: Vec<transfer::Profile>,
    #[cfg(not(target_os = "android"))]
    sandbox: bool,
    touched: Instant,
    upload: Option<Zeroizing<Vec<u8>>>,
    preview: Option<(Instant, csv_import::Preview)>,
}
impl Worker {
    fn new(root: &Path, sandbox: bool) -> Self {
        Self {
            root: root.into(),
            cache: Store::new(root, sandbox),
            open: None,
            #[cfg(not(target_os = "android"))]
            profile_list: vec![],
            #[cfg(not(target_os = "android"))]
            sandbox,
            touched: Instant::now(),
            upload: None,
            preview: None,
        }
    }
    fn lock(&mut self) {
        self.open = None;
        self.upload = None;
        self.preview = None;
        #[cfg(not(target_os = "android"))]
        self.profile_list.clear();
    }
    fn active(&mut self) -> Result<&mut sealed::Open> {
        if self.touched.elapsed() >= TIMEOUT {
            self.lock()
        }
        self.touched = Instant::now();
        self.open.as_mut().ok_or(LOCKED)
    }
    fn status(&self) -> Value {
        let mut counts = [0u64; 2];
        if let Some(open) = &self.open {
            for item in &open.records {
                counts[usize::from(item.secret.kind() == Kind::Login)] += 1
            }
        }
        json!({"exists":sealed::Open::exists(&self.root),"unlocked":self.open.is_some(),
            "cards":counts[0],"logins":counts[1],"quick":self.root.join("wallet-device").is_file()})
    }
    fn save(&mut self, source: Secret) -> Result<Value> {
        let item = Record::new(source)?;
        if !item.valid() {
            return Err(match item.secret {
                Secret::Card { .. } => "Проверьте номер карты и срок действия.",
                Secret::Login { .. } => INVALID,
            });
        }
        let db = self.active()?;
        let mut next = db.records.clone();
        let updated =
            if let Some(existing) = next.iter_mut().find(|v| v.secret.same_entry(&item.secret)) {
                existing.secret = item.secret;
                true
            } else {
                next.push(item);
                false
            };
        db.write(next)?;
        self.preview = None;
        Ok(json!({"updated":updated}))
    }
    fn request(&mut self, request: Request) -> Result<Value> {
        match request {
            Request::Status {} => Ok(self.status()),
            Request::Unlock {
                master,
                create,
                remember,
            } => {
                let data = if create {
                    sealed::Open::create(&self.root, &master.0)?
                } else {
                    sealed::Open::unlock(&self.root, &master.0)?
                };
                let mut warning = None;
                if remember {
                    if self.cache.replace(data.quick_key().as_bytes()).is_err() {
                        warning =
                            Some("Системное хранилище недоступно. Используйте мастер-пароль.");
                    } else if std::fs::write(self.root.join("wallet-device"), b"1").is_err() {
                        let _ = self.cache.replace(&[]);
                        warning = Some("Быстрый доступ недоступен на этом устройстве.");
                    }
                }
                self.open = Some(data);
                self.touched = Instant::now();
                let mut status = self.status();
                status["warning"] = json!(warning);
                Ok(status)
            }
            Request::Quick {} => {
                if !self.root.join("wallet-device").is_file() {
                    return Err(LOCKED);
                }
                let key = self.cache.load().map_err(|_| LOCKED)?;
                self.open = Some(sealed::Open::fast(&self.root, &key)?);
                self.touched = Instant::now();
                Ok(self.status())
            }
            Request::ForgetDevice {} => {
                self.cache.replace(&[]).map_err(
                    |_| "Не удалось отключить быстрый доступ. Проверьте системное хранилище.",
                )?;
                let _ = std::fs::remove_file(self.root.join("wallet-device"));
                Ok(self.status())
            }
            Request::Lock {} => {
                self.lock();
                Ok(self.status())
            }
            Request::List {
                kind,
                origin,
                query,
                offset,
            } => {
                let text = query.unwrap_or_default().to_lowercase();
                let mut matches = self
                    .active()?
                    .records
                    .iter()
                    .filter(|r| {
                        if r.secret.kind() != kind
                            || origin.as_ref().is_some_and(|s| !r.secret.matches_site(s))
                        {
                            return false;
                        }
                        text.is_empty()
                            || match &r.secret {
                                Secret::Card { number, .. } => {
                                    number[number.len() - 4..].contains(&text)
                                }
                                Secret::Login {
                                    origin, username, ..
                                } => {
                                    origin.to_lowercase().contains(&text)
                                        || username.to_lowercase().contains(&text)
                                }
                            }
                    })
                    .peekable();
                let mut rows = vec![];
                let offset = offset.unwrap_or_default().min(MAX_ITEMS);
                let mut count = 0;
                for item in &mut matches {
                    if count >= offset && rows.len() < 40 {
                        rows.push(item.summary())
                    }
                    count += 1;
                }
                Ok(json!({"rows":rows,"count":count}))
            }
            Request::Reveal { uid, master } => {
                self.active()?;
                // Even an unlocked session or a device key cannot request a visible password.
                let verified = sealed::Open::unlock(&self.root, &master.0)?;
                let rec = verified
                    .records
                    .iter()
                    .find(|i| i.uid == uid)
                    .ok_or(MISSING)?;
                if let Secret::Login { password, .. } = &rec.secret {
                    Ok(json!({"password":password}))
                } else {
                    Err(MISSING)
                }
            }
            Request::Remove { uid } => {
                let db = self.active()?;
                let mut next = db.records.clone();
                next.retain(|r| r.uid != uid);
                if next.len() == db.records.len() {
                    return Err(MISSING);
                }
                db.write(next)?;
                self.preview = None;
                Ok(self.status())
            }
            Request::Save { item } => self.save(item),
            Request::CsvBegin {} => {
                self.active()?;
                self.preview = None;
                self.upload = Some(Zeroizing::new(Vec::new()));
                Ok(Value::Null)
            }
            Request::CsvPart { data } => {
                self.active()?;
                let target = self.upload.as_mut().ok_or(INVALID_IMPORT)?;
                let part = Zeroizing::new(STANDARD.decode(&data.0).map_err(|_| INVALID_IMPORT)?);
                if part.len() > 128 * 1024 || target.len() + part.len() > csv_import::LIMIT {
                    self.upload = None;
                    return Err("Размер CSV не должен превышать 10 МБ.");
                }
                target.extend_from_slice(&part);
                Ok(Value::Null)
            }
            Request::CsvPreview {} => {
                let bytes = self.upload.take().ok_or(INVALID_IMPORT)?;
                let preview = csv_import::parse(&bytes, &self.active()?.records)?;
                let json = json!({"count":preview.rows.len(),"duplicates":preview.duplicates,"rejected":preview.rejected});
                self.preview = Some((Instant::now(), preview));
                Ok(json)
            }
            Request::CsvImport {} => {
                let (time, preview) = self.preview.take().ok_or(INVALID_IMPORT)?;
                if time.elapsed() > Duration::from_secs(120) || preview.rows.is_empty() {
                    return Err(INVALID_IMPORT);
                }
                let db = self.active()?;
                let mut all = db.records.clone();
                let added = preview.rows.len();
                all.extend(preview.rows);
                db.write(all)?;
                Ok(json!({"added":added}))
            }
            Request::CancelImport {} => {
                self.upload = None;
                self.preview = None;
                Ok(Value::Null)
            }
            Request::ExportVault {} => {
                self.active()?;
                let bytes = sealed::Open::encrypted(&self.root)?;
                Ok(json!({"schema":1,"vault":STANDARD.encode(bytes)}))
            }
            Request::ImportVault { data, master } => {
                let bytes = STANDARD.decode(&data.0).map_err(|_| INVALID_IMPORT)?;
                let opened = sealed::Open::import(&self.root, &bytes, &master.0)?;
                self.open = Some(opened);
                self.upload = None;
                self.preview = None;
                let _ = self.cache.replace(&[]);
                let _ = std::fs::remove_file(self.root.join("wallet-device"));
                Ok(self.status())
            }
            #[cfg(not(target_os = "android"))]
            Request::Profiles {} => {
                self.profile_list = if self.sandbox {
                    vec![]
                } else {
                    transfer::profiles()
                };
                Ok(
                    json!({"rows":self.profile_list.iter().map(transfer::Profile::description).collect::<Vec<_>>() }),
                )
            }
            #[cfg(not(target_os = "android"))]
            Request::Profile {
                index,
                bookmarks,
                history,
            } => self
                .profile_list
                .get(index)
                .ok_or("Выберите профиль браузера.")?
                .read(bookmarks, history),
        }
    }
    // Background exchange never unlocks the wallet or extends its idle timeout.
    fn exchange(
        &mut self,
        logins: bool,
        cards: bool,
        incoming: Option<Vec<Secret>>,
    ) -> Option<Shared> {
        if self.touched.elapsed() >= TIMEOUT {
            return None;
        }
        let db = self.open.as_mut()?;
        let allowed = |s: &Secret| {
            if s.kind() == Kind::Login {
                logins
            } else {
                cards
            }
        };
        let Some(incoming) = incoming else {
            return Some(Shared {
                items: db
                    .records
                    .iter()
                    .filter(|r| allowed(&r.secret))
                    .map(|r| r.secret.clone())
                    .collect(),
                ..Default::default()
            });
        };
        if incoming.len() > 128 || !incoming.iter().all(allowed) {
            return None;
        }
        let mut next = db.records.clone();
        let mut changes = Shared::default();
        for item in incoming {
            let record = Record::new(item).ok()?;
            if !record.valid() {
                return None;
            }
            if let Some(known) = next.iter().find(|r| r.secret.same_entry(&record.secret)) {
                changes.conflicts += usize::from(known.secret != record.secret);
            } else {
                if next.len() >= MAX_ITEMS {
                    return None;
                }
                next.push(record);
                changes.added += 1;
            }
        }
        if changes.added > 0 {
            db.write(next).ok()?;
        }
        Some(changes)
    }
    fn work(&mut self, task: Task) -> Event {
        match task {
            Task::Shell { call, request } => Event::Reply {
                call,
                result: match self.request(request) {
                    Ok(reply) => json!({"data":reply}),
                    Err(error) => json!({"error":error,"locked":self.open.is_none()}),
                },
            },
            Task::Capture(item) => {
                let kind = item.kind();
                let message = match self.save(item) {
                    Ok(_) if kind == Kind::Card => "Карта сохранена в Vela",
                    Ok(_) => "Пароль сохранён в Vela",
                    Err(error) => error,
                };
                Event::Saved { message }
            }
            Task::Fill {
                ticket,
                uid,
                origin,
                kind,
            } => {
                let record = self.active().and_then(|db| {
                    db.records
                        .iter()
                        .find(|v| {
                            v.uid == uid
                                && v.secret.kind() == kind
                                && v.secret.matches_site(&origin)
                        })
                        .ok_or(MISSING)
                });
                match record {
                    Ok(item) => Event::Fill {
                        ticket,
                        item: item.secret.clone(),
                    },
                    Err(message) => Event::Saved { message },
                }
            }
            Task::Lock => {
                self.lock();
                Event::Locked
            }
        }
    }
}

#[derive(Default)]
pub struct Shared {
    pub items: Vec<Secret>,
    pub added: usize,
    pub conflicts: usize,
}
enum Job {
    Local(Task),
    Peer {
        logins: bool,
        cards: bool,
        incoming: Option<Vec<Secret>>,
        reply: tokio::sync::oneshot::Sender<Option<Shared>>,
    },
}
#[derive(Clone)]
pub struct Wallet {
    queue: mpsc::SyncSender<Job>,
}
impl Wallet {
    pub fn new(root: &Path, sandbox: bool, tx: Tx) -> Self {
        let (queue, inbox) = mpsc::sync_channel(8);
        let mut worker = Worker::new(root, sandbox);
        let _ = std::thread::Builder::new()
            .name("vela-wallet".into())
            .spawn(move || {
                loop {
                    let timeout = if worker.open.is_some() {
                        TIMEOUT.saturating_sub(worker.touched.elapsed())
                    } else {
                        Duration::from_secs(3600)
                    };
                    if timeout.is_zero() {
                        worker.lock();
                        send(&tx, Message::Wallet(Event::Locked));
                        continue;
                    }
                    match inbox.recv_timeout(timeout) {
                        Ok(Job::Local(task)) => send(&tx, Message::Wallet(worker.work(task))),
                        Ok(Job::Peer {
                            logins,
                            cards,
                            incoming,
                            reply,
                        }) => {
                            if !reply.is_closed() {
                                let _ = reply.send(worker.exchange(logins, cards, incoming));
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            if worker.open.is_some() {
                                worker.lock();
                                send(&tx, Message::Wallet(Event::Locked))
                            }
                        }
                    }
                }
            });
        Self { queue }
    }
    pub fn enqueue(&self, task: Task) -> bool {
        self.queue.try_send(Job::Local(task)).is_ok()
    }
    pub async fn peer(
        &self,
        logins: bool,
        cards: bool,
        incoming: Option<Vec<Secret>>,
    ) -> Option<Shared> {
        let (reply, rx) = tokio::sync::oneshot::channel();
        self.queue
            .try_send(Job::Peer {
                logins,
                cards,
                incoming,
                reply,
            })
            .ok()?;
        rx.await.ok()?
    }
}
