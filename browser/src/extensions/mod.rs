//! User-selected MV3 packages. Nothing runs before a second, explicit approval.
//! The website never has a command bridge, including when a script is installed.
mod archive;
mod crx;
mod manifest;
#[cfg(any(target_os = "android", test))]
pub mod rules;
mod store;
#[cfg(windows)]
pub mod windows;

use crate::browser::{Message, Tx, send};
use archive::{Format, Upload};
use manifest::Details;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::TempDir;
use tokio::sync::Notify;

pub type Error = &'static str;
const STORE: Error = "Не удалось сохранить расширение. Проверьте доступ к папке профиля.";
const BUSY: Error = "Дождитесь завершения предыдущей операции.";
const MISSING: Error = "Расширение не найдено. Обновите список.";
const MAX_EXTENSIONS: usize = 32;
const MAX_SCRIPTS: usize = 8 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    List,
    Begin {
        format: Format,
    },
    Part {
        path: String,
        offset: usize,
        data: String,
    },
    Inspect,
    Store {
        id: String,
        #[serde(default)]
        major: u16,
    },
    Cancel,
    Install {
        id: String,
    },
    Set {
        id: String,
        enabled: bool,
    },
    Remove {
        id: String,
    },
    #[cfg(any(windows, target_os = "android"))]
    Open {
        id: String,
        options: bool,
    },
}

#[derive(Debug)]
pub enum Event {
    Inspected {
        call: u64,
        cancel: Arc<Notify>,
        outcome: Result<Box<Staged>, Error>,
    },
    #[cfg(windows)]
    Native {
        call: u64,
        outcome: Result<windows::ResultData, Error>,
    },
}

pub enum Effect {
    Reply(Value),
    Pending,
    #[cfg(windows)]
    Native(u64, windows::Op),
    #[cfg(windows)]
    Panel(u64, windows::Panel),
    #[cfg(target_os = "android")]
    Panel(Value),
    #[cfg(not(windows))]
    Scripts(Value),
}

pub fn error(call: u64, reason: Error) -> Value {
    json!({"kind":"extensions","call":call,"error":reason})
}

fn reply(call: u64, data: Value) -> Effect {
    Effect::Reply(json!({"kind":"extensions","call":call,"data":data}))
}

#[derive(Debug)]
pub struct Staged {
    folder: TempDir,
    details: Details,
    script: Option<String>,
    #[cfg(target_os = "android")]
    policy: Option<std::sync::Arc<rules::Policy>>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Record {
    details: Details,
    #[serde(default)]
    engine: Option<String>,
    enabled: bool,
    #[serde(skip)]
    script: Option<String>,
    #[cfg(target_os = "android")]
    #[serde(skip)]
    policy: Option<std::sync::Arc<rules::Policy>>,
}

#[cfg(windows)]
enum Change {
    Install(String),
    Remove(String),
    Set(String, bool),
    List,
}

#[cfg(not(windows))]
#[derive(Serialize)]
pub struct Script<'a> {
    pub id: &'a str,
    pub code: &'a str,
    pub sites: &'a [String],
    #[cfg(target_os = "android")]
    pub storage: bool,
}

pub struct Manager {
    root: PathBuf,
    records: BTreeMap<String, Record>,
    upload: Option<Upload>,
    staged: Option<Box<Staged>>,
    busy: Option<u64>,
    inspection: Option<Arc<Notify>>,
    #[cfg(windows)]
    change: Option<Change>,
}

pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|c| (b'a'..=b'p').contains(&c))
}

fn save(folder: &Path, record: &Record) -> Result<(), Error> {
    let mut data = tempfile::NamedTempFile::new_in(folder).map_err(|_| STORE)?;
    serde_json::to_writer(&mut data, record).map_err(|_| STORE)?;
    data.as_file_mut().sync_all().map_err(|_| STORE)?;
    data.persist(folder.join("details.json"))
        .map_err(|_| STORE)?;
    Ok(())
}

enum Source {
    Local(Upload),
    Store { id: String, major: u16 },
}

fn inspect(root: &Path, source: Source, cancel: &Notify) -> Result<Box<Staged>, Error> {
    let web_store = matches!(source, Source::Store { .. });
    let mut bundle = match source {
        Source::Local(upload) => upload.finish()?,
        Source::Store { id, major } => store::download(&id, major, cancel)?,
    };
    let mut parsed = manifest::parse(&mut bundle, cfg!(windows))?;
    parsed.details.web_store = web_store;
    fs::create_dir_all(root).map_err(|_| STORE)?;
    let folder = tempfile::Builder::new()
        .prefix(".preview-")
        .tempdir_in(root)
        .map_err(|_| STORE)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(folder.path(), fs::Permissions::from_mode(0o700)).map_err(|_| STORE)?;
    }
    if let Some(script) = &parsed.script {
        fs::write(folder.path().join("content.js"), script).map_err(|_| STORE)?;
    }
    #[cfg(target_os = "android")]
    if let Some(policy) = &parsed.policy {
        fs::write(folder.path().join("network.json"), policy.encode()?).map_err(|_| STORE)?;
    }
    let dest = folder.path().join("package");
    for (path, data) in bundle.files {
        let target = dest.join(path);
        fs::create_dir_all(target.parent().ok_or(STORE)?).map_err(|_| STORE)?;
        File::create_new(target)
            .and_then(|mut f| f.write_all(&data))
            .map_err(|_| STORE)?;
    }
    Ok(Box::new(Staged {
        folder,
        details: parsed.details,
        script: parsed.script,
        #[cfg(target_os = "android")]
        policy: parsed.policy.map(std::sync::Arc::new),
    }))
}

// Portable profiles persist the compiled script. Keep older packages
// working across an upgrade while applying the current store exclusion.
fn cached_script(code: String) -> String {
    if code.is_empty() || code.starts_with(include_str!("scope.js").trim().trim_end_matches(';')) {
        code
    } else {
        format!(
            "if(location.hostname!=='chromewebstore.google.com' && !(location.hostname==='chrome.google.com' && location.pathname.startsWith('/webstore'))){{\n{code}\n}}"
        )
    }
}

fn read_record(folder: &Path, id: &str) -> Option<Record> {
    if !valid_id(id) || !fs::symlink_metadata(folder).ok()?.is_dir() {
        return None;
    }
    let path = folder.join("details.json");
    let info = fs::symlink_metadata(&path).ok()?;
    if !info.is_file() || info.len() > 1024 * 1024 {
        return None;
    }
    let mut record: Record = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if record.details.id != id || record.engine.as_deref().is_some_and(|n| !valid_id(n)) {
        return None;
    }
    if !cfg!(windows) {
        let script = folder.join("content.js");
        let info = fs::symlink_metadata(&script).ok()?;
        if !info.is_file() || info.len() > manifest::MAX_CODE as u64 {
            return None;
        }
        record.script = Some(cached_script(fs::read_to_string(script).ok()?));
    }
    #[cfg(target_os = "android")]
    if record.details.network_rules > 0 {
        let file = folder.join("network.json");
        let info = fs::symlink_metadata(&file).ok()?;
        if !info.is_file() || info.len() > 2 * rules::MAX_BYTES as u64 {
            return None;
        }
        let policy = rules::Policy::decode(&fs::read(&file).ok()?).ok()?;
        if policy.count() != record.details.network_rules {
            return None;
        }
        record.policy = Some(std::sync::Arc::new(policy));
    }
    Some(record)
}

impl Manager {
    pub fn new(profile: &Path) -> Self {
        let root = profile.join("Extensions");
        let mut records = BTreeMap::new();
        let mut bytes = 0;
        if let Ok(dirs) = fs::read_dir(&root) {
            for dir in dirs.flatten() {
                let id = dir.file_name().to_string_lossy().into_owned();
                if let Some(record) = read_record(&dir.path(), &id) {
                    bytes += record.script.as_ref().map_or(0, String::len);
                    if bytes > MAX_SCRIPTS || records.len() >= MAX_EXTENSIONS {
                        break;
                    }
                    records.insert(id, record);
                }
            }
        }
        Self {
            root,
            records,
            upload: None,
            staged: None,
            busy: None,
            inspection: None,
            #[cfg(windows)]
            change: None,
        }
    }

    #[cfg(not(windows))]
    pub fn scripts(&self) -> Vec<Script<'_>> {
        self.records
            .values()
            .filter(|r| r.enabled)
            .filter_map(|r| {
                Some(Script {
                    id: &r.details.id,
                    code: r.script.as_deref()?,
                    sites: &r.details.sites,
                    #[cfg(target_os = "android")]
                    storage: r.details.content_storage(),
                })
            })
            .collect()
    }
    #[cfg(target_os = "android")]
    pub fn policies(&self) -> Vec<std::sync::Arc<rules::Policy>> {
        self.records
            .values()
            .filter(|r| r.enabled)
            .filter_map(|r| r.policy.clone())
            .collect()
    }
    pub fn clear_preview(&mut self) {
        if let Some(cancel) = self.inspection.take() {
            cancel.notify_one();
            self.busy = None;
        }
        self.upload = None;
        self.staged = None;
    }

    /// The shell knows the selected ID, but only the host knows which URL
    /// the guest has actually committed. Bind both download and approval.
    fn listing_matches(&self, request: &Request, at: &str) -> bool {
        match request {
            Request::Store { id, .. } => store::listing(at).as_ref() == Some(id),
            Request::Install { id }
                if self.staged.as_ref().is_some_and(|v| v.details.web_store) =>
            {
                store::listing(at).as_ref() == Some(id)
            }
            _ => true,
        }
    }

    pub fn request(&mut self, call: u64, request: Request, tx: &Tx, at: &str) -> Effect {
        if matches!(request, Request::Cancel) {
            self.clear_preview();
            return reply(call, Value::Null);
        }
        if self.busy.is_some() {
            return Effect::Reply(error(call, BUSY));
        }
        if !self.listing_matches(&request, at) {
            self.clear_preview();
            return Effect::Reply(error(
                call,
                "Страница изменилась. Откройте нужное расширение в Chrome Web Store ещё раз.",
            ));
        }
        self.run(call, request, tx)
            .unwrap_or_else(|reason| Effect::Reply(error(call, reason)))
    }

    fn preview(&mut self, call: u64, source: Source, tx: &Tx) -> Result<Effect, Error> {
        self.clear_preview();
        let root = self.root.clone();
        let sender = tx.clone();
        let cancel = Arc::new(Notify::new());
        let worker = cancel.clone();
        std::thread::Builder::new()
            .name("extension-preview".into())
            .spawn(move || {
                let outcome = inspect(&root, source, &worker);
                send(
                    &sender,
                    Message::Extensions(Event::Inspected {
                        call,
                        cancel: worker,
                        outcome,
                    }),
                );
            })
            .map_err(|_| BUSY)?;
        self.busy = Some(call);
        self.inspection = Some(cancel);
        Ok(Effect::Pending)
    }

    fn run(&mut self, call: u64, request: Request, tx: &Tx) -> Result<Effect, Error> {
        match request {
            Request::Begin { format } => {
                self.clear_preview();
                self.upload = Some(Upload::new(format));
            }
            Request::Part { path, offset, data } => {
                self.upload
                    .as_mut()
                    .ok_or(MISSING)?
                    .push(path, offset, data)?;
            }
            Request::Cancel => self.clear_preview(),
            Request::Inspect => {
                let upload = self.upload.take().ok_or(MISSING)?;
                return self.preview(call, Source::Local(upload), tx);
            }
            Request::Store { id, major } => {
                self.clear_preview();
                if !valid_id(&id) {
                    return Err(MISSING);
                }
                if self.records.contains_key(&id) || self.root.join(&id).exists() {
                    return Err("Это расширение уже установлено.");
                }
                if self.records.len() >= MAX_EXTENSIONS {
                    return Err("Сначала удалите одно из установленных расширений.");
                }
                return self.preview(call, Source::Store { id, major }, tx);
            }
            Request::Install { id } => {
                let staged = self.staged.take().ok_or(MISSING)?;
                if staged.details.id != id || !valid_id(&id) {
                    return Err(MISSING);
                }
                if self.records.contains_key(&id) || self.root.join(&id).exists() {
                    return Err("Это расширение уже установлено.");
                }
                if self.records.len() >= MAX_EXTENSIONS {
                    return Err("Сначала удалите одно из установленных расширений.");
                }
                let size = self
                    .records
                    .values()
                    .filter_map(|r| r.script.as_ref())
                    .map(String::len)
                    .sum::<usize>();
                if size + staged.script.as_ref().map_or(0, String::len) > MAX_SCRIPTS {
                    return Err("Превышен общий объём сценариев. Удалите одно из расширений.");
                }
                #[cfg(target_os = "android")]
                if staged.details.network_rules
                    + self
                        .records
                        .values()
                        .map(|r| r.details.network_rules)
                        .sum::<usize>()
                    > rules::MAX_RULES
                {
                    return Err("Превышен общий лимит правил фильтрации. Удалите один из наборов.");
                }
                let record = Record {
                    details: staged.details,
                    script: staged.script,
                    enabled: true,
                    engine: None,
                    #[cfg(target_os = "android")]
                    policy: staged.policy,
                };
                save(staged.folder.path(), &record)?;
                let dest = self.root.join(&id);
                fs::rename(staged.folder.path(), &dest).map_err(|_| STORE)?;
                let _ = staged.folder.keep();
                self.records.insert(id.clone(), record);
                #[cfg(windows)]
                return Ok(self.native(
                    call,
                    Change::Install(id),
                    windows::Op::Add(dest.join("package")),
                ));
                #[cfg(not(windows))]
                return Ok(self.changed(call));
            }
            Request::List => {
                #[cfg(windows)]
                return Ok(self.native(call, Change::List, windows::Op::List));
                #[cfg(not(windows))]
                return Ok(reply(call, self.list()));
            }
            Request::Set { id, enabled } => {
                if !valid_id(&id) {
                    return Err(MISSING);
                }
                #[cfg(windows)]
                return Ok(self.native(
                    call,
                    Change::Set(id.clone(), enabled),
                    windows::Op::Enable(id, enabled),
                ));
                #[cfg(not(windows))]
                {
                    let entry = self.records.get_mut(&id).ok_or(MISSING)?;
                    let was = entry.enabled;
                    entry.enabled = enabled;
                    if let Err(reason) = save(&self.root.join(&id), entry) {
                        entry.enabled = was;
                        return Err(reason);
                    }
                    return Ok(self.changed(call));
                }
            }
            Request::Remove { id } => {
                if !valid_id(&id) {
                    return Err(MISSING);
                }
                #[cfg(windows)]
                return Ok(self.native(call, Change::Remove(id.clone()), windows::Op::Remove(id)));
                #[cfg(not(windows))]
                {
                    self.forget(&id)?;
                    return Ok(self.changed(call));
                }
            }
            #[cfg(any(windows, target_os = "android"))]
            Request::Open { id, options } => {
                if !valid_id(&id) {
                    return Err(MISSING);
                }
                #[cfg(windows)]
                let record = self
                    .records
                    .values()
                    .find(|r| r.engine.as_ref() == Some(&id) && r.enabled)
                    .ok_or(MISSING)?;
                #[cfg(target_os = "android")]
                let record = self.records.get(&id).filter(|r| r.enabled).ok_or(MISSING)?;
                let details = &record.details;
                let path = if options {
                    &details.options
                } else {
                    &details.popup
                };
                let file = path
                    .as_deref()
                    .filter(|s| archive::valid(s))
                    .ok_or(MISSING)?;
                #[cfg(target_os = "android")]
                return Ok(Effect::Panel(
                    json!({"cmd":"extensionPanel","id":id,"name":details.name,"file":file,"call":call,"options":options,"storage":details.permissions.iter().any(|p|p=="storage")}),
                ));
                #[cfg(windows)]
                return Ok(Effect::Panel(
                    call,
                    windows::Panel {
                        id,
                        name: details.name.clone(),
                        file: file.to_string(),
                        options,
                    },
                ));
            }
        }
        Ok(reply(call, Value::Null))
    }

    fn forget(&mut self, id: &str) -> Result<(), Error> {
        if !valid_id(id) || !self.records.contains_key(id) {
            return Err(MISSING);
        }
        let source = self.root.join(id);
        let trash = tempfile::Builder::new()
            .prefix(".removed-")
            .tempdir_in(&self.root)
            .map_err(|_| STORE)?;
        fs::rename(&source, trash.path().join("old")).map_err(|_| STORE)?;
        self.records.remove(id);
        Ok(())
    }

    #[cfg(not(windows))]
    fn list(&self) -> Value {
        Value::Array(
            self.records
                .values()
                .map(
                    |item| json!({"info":item.details,"id":item.details.id,"enabled":item.enabled}),
                )
                .collect(),
        )
    }
    #[cfg(not(windows))]
    fn changed(&self, call: u64) -> Effect {
        Effect::Scripts(json!({"kind":"extensions","call":call,"data":self.list()}))
    }

    pub fn event(&mut self, event: Event) -> Effect {
        match event {
            Event::Inspected {
                call,
                cancel,
                outcome,
            } => {
                // A reloaded shell can reuse a call number. A late worker
                // must never restore the canceled preview over a later one.
                if self.busy != Some(call)
                    || !self
                        .inspection
                        .as_ref()
                        .is_some_and(|current| Arc::ptr_eq(current, &cancel))
                {
                    return Effect::Pending;
                }
                self.inspection = None;
                self.busy = None;
                match outcome {
                    Ok(stage) => {
                        let result = reply(call, json!(stage.details));
                        self.staged = Some(stage);
                        result
                    }
                    Err(reason) => {
                        let mut data = error(call, reason);
                        if store::retryable(reason) {
                            data["retryable"] = json!(true);
                        }
                        Effect::Reply(data)
                    }
                }
            }
            #[cfg(windows)]
            Event::Native { call, outcome } => self.complete(call, outcome),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "abcdefghijklmnopefghefghijklabcd";

    #[test]
    fn old_cached_scripts_gain_a_store_guard_without_rewriting_new_ones() {
        let new = format!(
            "{}(test);",
            include_str!("scope.js").trim().trim_end_matches(';')
        );
        assert_eq!(cached_script(new.clone()), new);
        assert!(cached_script(String::new()).is_empty());
        let old = cached_script("previousScope();".into());
        assert!(old.starts_with("if(location.hostname!=='chromewebstore.google.com'"));
        assert!(old.contains("previousScope();"));
    }

    fn staged(web_store: bool) -> Box<Staged> {
        Box::new(Staged {
            folder: tempfile::tempdir().unwrap(),
            details: Details {
                id: ID.into(),
                web_store,
                ..Default::default()
            },
            script: None,
            #[cfg(target_os = "android")]
            policy: None,
        })
    }

    #[test]
    fn both_store_steps_require_the_active_listing_but_local_files_do_not() {
        let root = tempfile::tempdir().unwrap();
        let mut manager = Manager::new(root.path());
        let store = Request::Store {
            id: ID.into(),
            major: 149,
        };
        let approve = Request::Install { id: ID.into() };
        let good = format!("https://chromewebstore.google.com/detail/name/{ID}?hl=ru");
        assert!(manager.listing_matches(&store, &good));
        assert!(manager.listing_matches(&approve, ""));
        manager.staged = Some(staged(true));
        assert!(manager.listing_matches(&approve, &good));
        for at in [
            "",
            "https://example.org/",
            "https://chromewebstore.google.com/detail/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ] {
            assert!(!manager.listing_matches(&store, at));
            assert!(!manager.listing_matches(&approve, at));
        }
        manager.staged = Some(staged(false));
        assert!(manager.listing_matches(&approve, "https://example.org/"));
        assert!(
            serde_json::from_value::<Request>(json!({"op":"store","id":ID,"url":good})).is_err()
        );
    }

    #[test]
    fn a_late_preview_cannot_win_after_cancel_or_reuse_of_a_call_number() {
        let root = tempfile::tempdir().unwrap();
        let mut manager = Manager::new(root.path());
        let old = Arc::new(Notify::new());
        manager.busy = Some(7);
        manager.inspection = Some(old.clone());
        manager.clear_preview();
        assert!(manager.busy.is_none());
        let new = Arc::new(Notify::new());
        manager.busy = Some(7);
        manager.inspection = Some(new.clone());
        let previous = staged(true);
        let old_path = previous.folder.path().to_owned();
        assert!(matches!(
            manager.event(Event::Inspected {
                call: 7,
                cancel: old,
                outcome: Ok(previous)
            }),
            Effect::Pending
        ));
        assert!(!old_path.exists());
        assert!(manager.staged.is_none());
        assert_eq!(manager.busy, Some(7));
        let now = staged(true);
        let path = now.folder.path().to_owned();
        assert!(matches!(
            manager.event(Event::Inspected {
                call: 7,
                cancel: new,
                outcome: Ok(now)
            }),
            Effect::Reply(_)
        ));
        assert!(path.is_dir());
        assert!(manager.staged.is_some());
        manager.clear_preview();
        assert!(!path.exists());
    }
}
