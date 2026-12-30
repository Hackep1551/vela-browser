//! ChatGPT plan use is independent from user-entered API keys. A selection
//! refers only to a verified local registration, never to a credential in the UI.
mod oauth;
mod responses;
#[cfg(test)]
mod tests;
use super::{Answer, Deserialize, Event, Message, Serialize, Tx, Url, Value, json, send};
use crate::vault_store::Store;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

const STORAGE: &str = "Не удалось открыть защищённое хранилище ChatGPT на этом устройстве.";
const REAUTHORIZE: &str = "Снова войдите в ChatGPT. Запросы к API-ключу не перенаправлялись.";
const BROWSER: &str = "Не удалось открыть системный браузер.";
const API: &str = "https://api.openai.com/v1";
const CHOSEN: &str = "chatgpt-active-v1";
const BUSY: &str = "Дождитесь завершения операции с ChatGPT.";

#[derive(Default, Deserialize, Serialize, zeroize::ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
struct Credential {
    client: String,
    sub: String,
    email: String,
    scope: String,
    expires: u64,
    access: String,
    refresh: String,
    identity: String,
    model: String,
    label: String,
    enabled: bool,
    welcomed: bool,
}
#[derive(Clone)]
pub(super) struct Storage {
    root: PathBuf,
    db: Store,
}
impl Storage {
    fn lock(&self) -> Answer<std::fs::File> {
        let f = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.root.join("chatgpt.lock"))
            .map_err(|_| STORAGE)?;
        fs2::FileExt::try_lock_exclusive(&f).map_err(|_| BUSY)?;
        Ok(f)
    }
    // Only a mode flag. Missing or unreadable secrets must never turn an
    // explicitly selected plan into a metered API request.
    fn choose(&self, enabled: bool) -> Answer<()> {
        let path = self.root.join(CHOSEN);
        if enabled {
            std::fs::write(path, []).map_err(|_| STORAGE)
        } else {
            match std::fs::remove_file(path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(STORAGE),
            }
        }
    }
    fn chosen(&self) -> bool {
        self.root.join(CHOSEN).try_exists().unwrap_or(true)
    }
    fn get(&self) -> Answer<Credential> {
        let raw = self.db.load().map_err(|_| STORAGE)?;
        if raw.is_empty() {
            Ok(Credential::default())
        } else {
            serde_json::from_slice(&raw).map_err(|_| STORAGE)
        }
    }
    fn save(&self, account: &Credential) -> Answer<()> {
        let bytes = Zeroizing::new(serde_json::to_vec(account).map_err(|_| STORAGE)?);
        self.db.replace(&bytes).map_err(|_| STORAGE)
    }
    pub(super) async fn complete(
        &self,
        lines: Vec<Value>,
        tools: bool,
        tx: &Tx,
        revision: u64,
    ) -> Answer<Value> {
        let mut account = {
            let _lock = self.lock()?;
            let mut account = self.get()?;
            if !account.enabled || !account.welcomed || account.model.is_empty() {
                return Err(REAUTHORIZE);
            }
            oauth::session(self, &mut account).await?;
            account
        };
        let token = Zeroizing::new(std::mem::take(&mut account.access));
        let slug = std::mem::take(&mut account.model);
        drop(account);
        responses::complete(&slug, &token, lines, tools, tx, revision).await
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Action {
    Check,
    Login {
        #[serde(default)]
        other: bool,
    },
    Models,
    Use {
        model: String,
    },
    Api,
    Logout,
    Cancel,
}
#[derive(Clone, Serialize, Default)]
struct Model {
    slug: String,
    label: String,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Public {
    email: String,
    connected: bool,
    registered: bool,
    active: bool,
    selected: Model,
    models: Vec<Model>,
    welcome: bool,
    notice: Option<&'static str>,
}
impl Public {
    fn from(c: &Credential) -> Self {
        let connected = !c.access.is_empty() && !c.sub.is_empty();
        Self {
            email: c.email.clone(),
            connected,
            registered: !c.client.is_empty(),
            active: connected && c.enabled && c.welcomed && !c.model.is_empty(),
            selected: Model {
                slug: c.model.clone(),
                label: c.label.clone(),
            },
            welcome: connected && !c.welcomed,
            ..Default::default()
        }
    }
}
enum Job {
    Check,
    Login(bool),
    Models,
    Use(Model),
    Api,
    Logout,
}
impl Job {
    async fn run(self, store: &Storage, tx: &Tx, rev: u64) -> Answer<Public> {
        let _lock = store.lock()?;
        let mut c = store.get()?;
        match self {
            Self::Check => {
                if store.chosen() && !Public::from(&c).active {
                    return Err(REAUTHORIZE);
                }
            }
            Self::Use(model) => {
                if c.access.is_empty() || model.slug.is_empty() {
                    return Err(REAUTHORIZE);
                }
                store.choose(true)?;
                c.enabled = true;
                c.welcomed = true;
                c.model = model.slug;
                c.label = model.label;
                store.save(&c)?;
            }
            Self::Api => {
                c.enabled = false;
                store.save(&c)?;
                store.choose(false)?;
            }
            Self::Logout => {
                let confirmed = oauth::revoke(&c).await;
                use zeroize::Zeroize;
                c.refresh.zeroize();
                c.access.zeroize();
                c.identity.zeroize();
                c.email.zeroize();
                c.scope.clear();
                c.expires = 0;
                c.enabled = false;
                c.model.clear();
                c.label.clear();
                store.save(&c)?;
                store.choose(false)?;
                let mut info = Public::from(&c);
                if !confirmed {
                    info.notice = Some(
                        "Данные входа удалены на устройстве. Отзыв сессии не подтверждён. Отключите Vela в настройках ChatGPT.",
                    );
                }
                return Ok(info);
            }
            Self::Login(_) | Self::Models => {
                if let Self::Login(other) = self {
                    if other && !c.refresh.is_empty() {
                        return Err("Сначала выйдите из текущего аккаунта ChatGPT.");
                    }
                    c = oauth::login(store, &c, other, tx, rev).await?;
                    store.save(&c)?;
                }
                oauth::session(store, &mut c).await?;
                let mut info = Public::from(&c);
                match responses::models(&c.access).await {
                    Ok(models) => {
                        info.models = models;
                    }
                    Err(message) => {
                        info.notice = Some(message);
                    }
                }
                return Ok(info);
            }
        }
        Ok(Public::from(&c))
    }
}
pub(super) struct Manager {
    storage: Storage,
    testing: bool,
    load: bool,
    checking: bool,
    blocked: bool,
    info: Public,
    version: u64,
    running: Option<oneshot::Sender<()>>,
    signing: bool,
}
impl Manager {
    pub fn new(root: &Path, testing: bool) -> Self {
        Self {
            storage: Storage {
                root: root.to_path_buf(),
                db: Store::named(root, testing, "chatgpt"),
            },
            load: !testing
                && (root.join("chatgpt-host-v1").is_file()
                    || root.join(CHOSEN).try_exists().unwrap_or(true)),
            checking: false,
            testing,
            blocked: false,
            info: Public::default(),
            version: 0,
            running: None,
            signing: false,
        }
    }
    pub fn status(&self) -> Value {
        json!({"info":self.info,"load":self.load,"blocked":self.blocked,"busy":self.running.is_some(),"signing":self.signing})
    }
    pub fn config(&self) -> Option<Value> {
        self.info.active.then(|| {
            json!({"provider":"chatgpt","base":API,"model":self.info.selected.slug,
            "display":self.info.selected.label,"hasKey":false})
        })
    }
    pub fn storage(&self) -> Option<Storage> {
        self.info.active.then(|| self.storage.clone())
    }
    pub fn pending(&self) -> bool {
        self.blocked || self.running.is_some() || self.load
    }
    #[cfg(target_os = "android")]
    pub(crate) fn opening(&self, rev: u64) -> bool {
        self.version == rev && self.signing
    }
    pub fn cancel_login(&mut self) -> bool {
        if self.signing {
            self.version = self.version.wrapping_add(1);
            if let Some(cancel) = self.running.take() {
                let _ = cancel.send(());
            }
            self.signing = false;
            return true;
        }
        false
    }
    pub fn request(&mut self, action: Action, tx: &Tx) -> Answer<()> {
        if matches!(action, Action::Cancel) {
            self.cancel_login();
            return Ok(());
        }
        if self.running.is_some() {
            return Err(BUSY);
        }
        if self.testing {
            return Err("В тестовом профиле вход в ChatGPT отключён.");
        }
        let job = match action {
            Action::Check => Job::Check,
            Action::Login { other } => Job::Login(other),
            Action::Models => Job::Models,
            Action::Api => Job::Api,
            Action::Logout => Job::Logout,
            Action::Use { model } => {
                let item = self
                    .info
                    .models
                    .iter()
                    .chain(std::iter::once(&self.info.selected))
                    .find(|item| !model.is_empty() && item.slug == model)
                    .ok_or("Обновите список моделей ChatGPT.")?;
                Job::Use(item.clone())
            }
            Action::Cancel => unreachable!(),
        };
        self.version = self.version.wrapping_add(1);
        let rev = self.version;
        let tx = tx.clone();
        let store = self.storage.clone();
        let (stop, cancel) = oneshot::channel();
        let signing = matches!(job, Job::Login(_));
        let checking = matches!(job, Job::Check);
        std::thread::Builder::new()
            .name("vela-plan".into())
            .spawn(move || {
                let result = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(runtime) => runtime.block_on(async {
                        tokio::select! {
                            biased;
                            _=cancel=>Err("Вход отменён."),
                            answer=job.run(&store,&tx,rev)=>answer,
                        }
                    }),
                    Err(_) => Err(STORAGE),
                };
                send(&tx, Message::Assistant(Event::Plan(rev, Box::new(result))));
            })
            .map_err(|_| STORAGE)?;
        self.running = Some(stop);
        self.signing = signing;
        self.checking = checking;
        self.load = false;
        self.info.notice = None;
        Ok(())
    }
    pub fn finish(&mut self, rev: u64, out: Answer<Public>) -> bool {
        if self.version != rev || self.running.is_none() {
            return false;
        }
        self.running.take();
        self.signing = false;
        if out.is_ok() {
            self.blocked = false;
        } else if self.checking || (self.storage.chosen() && !self.info.active) {
            self.blocked = true;
        }
        self.checking = false;
        match out {
            Ok(info) => self.info = info,
            Err(message) => self.info.notice = Some(message),
        }
        true
    }
}
