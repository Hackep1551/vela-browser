//! Rust session for Vela Android. Only the packaged shell submits typed commands.
//! Guest WebViews have no bridge. Script results use single-use callbacks.
#[path = "../../../browser/src/assistant.rs"]
mod assistant;
mod browser;
#[path = "../../../browser/src/devices/mod.rs"]
mod devices;
#[path = "../../../browser/src/extensions/mod.rs"]
mod extensions;
#[path = "../../../browser/src/forms.rs"]
mod forms;
#[path = "../../../browser/src/guide.rs"]
mod guide;
#[path = "../../../browser/src/installer.rs"]
mod installer;
mod platform_update;
#[path = "../../../browser/src/privacy/mod.rs"]
mod privacy;
#[path = "../../../browser/src/protocol.rs"]
mod protocol;
#[path = "platform.rs"]
mod secrets;
#[path = "../../../browser/src/shield.rs"]
mod shield;
#[path = "../../../browser/src/suggestions.rs"]
mod suggestions;
#[path = "../../../browser/src/updates.rs"]
mod updates;
#[path = "../../../browser/src/vault_store.rs"]
mod vault_store;
#[path = "../../../browser/src/wallet/mod.rs"]
mod wallet;

use browser::{Message, Tx};
use jni::{
    JNIEnv,
    objects::{JObject, JString},
    sys::{jboolean, jint, jlong, jstring},
};
use protocol::{Command, Id, Layout, VERSION, web_url};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        mpsc::{self, Receiver},
    },
    time::{Duration, Instant},
};
use zeroize::{Zeroize, Zeroizing};

type Callback = Box<dyn FnOnce(String) + Send>;
struct Job {
    script: Zeroizing<String>,
    callback: Option<Callback>,
}
pub struct WebView {
    at: String,
    id: Id,
    key: u64,
    pending: RefCell<Vec<Job>>,
}
impl WebView {
    fn url(&self) -> Result<String, ()> {
        web_url(&self.at).ok_or(())
    }
    fn evaluate_script(&self, script: &str) -> Result<(), ()> {
        self.pending.borrow_mut().push(Job {
            script: Zeroizing::new(script.to_owned()),
            callback: None,
        });
        Ok(())
    }
    fn evaluate_script_with_callback(
        &self,
        script: &str,
        callback: impl FnOnce(String) + Send + 'static,
    ) -> Result<(), ()> {
        self.pending.borrow_mut().push(Job {
            script: Zeroizing::new(script.to_owned()),
            callback: Some(Box::new(callback)),
        });
        Ok(())
    }
    fn page(&self, layout: &Layout) -> Option<guide::Page<'_>> {
        if self.id == 0
            || self.key == 0
            || self.at.is_empty()
            || layout.id != Some(self.id)
            || layout.private
            || layout.covered
            || !layout.masks.is_empty()
        {
            return None;
        }
        Some(guide::Page {
            id: self.id,
            key: self.key,
            view: self,
        })
    }
}
struct Session {
    tx: Tx,
    inbox: Receiver<Message>,
    assistant: assistant::Assistant,
    plan_changed: bool,
    wallet: wallet::Wallet,
    devices: devices::Hub,
    forms: forms::Forms,
    guide: guide::Driver,
    protected: bool,
    network: privacy::Network,
    suggestions: suggestions::Service,
    layout: Layout,
    serial: u64,
    callbacks: HashMap<u64, (Instant, Callback)>,
    updates: bool,
    updater: installer::Updater,
    extensions: extensions::Manager,
    cache: PathBuf,
    foreground: bool,
    startup: Option<String>,
    out: Vec<Value>,
    testing: bool,
}
impl Session {
    fn new(
        peer: std::sync::Arc<secrets::Peer>,
        root: PathBuf,
        cache: PathBuf,
        startup: Option<String>,
        testing: bool,
        protected: bool,
    ) -> Self {
        let (pipe, inbox) = mpsc::channel();
        let tx = Tx { pipe, peer };
        let wallet = wallet::Wallet::new(&root, testing, tx.clone());
        let devices = devices::Hub::new(&root, testing, wallet.clone(), tx.clone());
        Self {
            protected,
            network: privacy::Network::new(&root),
            suggestions: Default::default(),
            wallet,
            devices,
            extensions: extensions::Manager::new(&root),
            assistant: assistant::Assistant::new(root, testing),
            plan_changed: false,
            forms: forms::Forms::new(testing),
            guide: guide::Driver::default(),
            layout: Layout::default(),
            tx,
            inbox,
            serial: 0,
            callbacks: HashMap::new(),
            updates: false,
            updater: Default::default(),
            cache,
            foreground: true,
            startup,
            out: Vec::new(),
            testing,
        }
    }
    fn emit(&mut self, value: Option<Value>) {
        if let Some(msg) = value {
            self.out.push(json!({"channel":"ui","message":msg}))
        }
    }
    fn reset(&mut self, nav: bool) {
        let reply = self.forms.reset();
        self.emit(reply);
        let reply = self.guide.reset(None, nav);
        self.emit(reply);
        self.callbacks.clear();
    }
    fn lock(&mut self) {
        self.suggestions.cancel();
        self.reset(false);
        self.assistant.cancel();
        self.wallet.enqueue(wallet::Task::Lock);
    }
    fn host_value(&mut self, value: Value) -> Option<Value> {
        self.out.push(json!({"channel":"host","command":value}));
        None
    }
    fn host(&mut self, data: &str) {
        if let Ok(value) = serde_json::from_str::<Value>(data) {
            self.out.push(json!({"channel":"host","command":value}));
        }
    }
    fn sync_extensions(&mut self) {
        let policies = self.extensions.policies();
        let filtering = !policies.is_empty();
        if let Ok(mut slot) = FILTERS.write() {
            *slot = policies;
        }
        self.host_value(json!({"cmd":"extensionScripts","scripts":self.extensions.scripts(),"filtering":filtering}));
    }
    fn extension_effect(&mut self, effect: extensions::Effect) -> Option<Value> {
        match effect {
            extensions::Effect::Reply(reply) => Some(reply),
            extensions::Effect::Pending => None,
            extensions::Effect::Panel(panel) => self.host_value(panel),
            extensions::Effect::Scripts(reply) => {
                self.sync_extensions();
                Some(reply)
            }
        }
    }

    fn command(&mut self, raw: &str, view: &WebView) {
        let Some(command) = protocol::parse(raw) else {
            return;
        };
        let private = self.protected || self.layout.private || !self.foreground;
        let page = view.page(&self.layout);
        let reply = match command {
            Command::Ready {} => {
                self.updater.cancel();
                self.extensions.clear_preview();
                self.network.stop(None);
                if !self.protected {
                    self.sync_extensions();
                }
                let url = self.startup.take();
                self.emit(Some(
                    json!({"kind":"ready","android":true,"windows":false,"version":VERSION,
                    "url":url,"testing":self.testing,"tor":true,"protected":self.protected,"inAppUpdate":!self.protected}),
                ));
                (!self.protected).then(|| self.assistant.status())
            }
            Command::Show { layout } => {
                if self.protected && !layout.private {
                    return;
                }
                if layout.id != self.layout.id || layout.private {
                    self.suggestions.cancel();
                }
                if layout.private && !self.layout.private {
                    self.updater.cancel();
                    self.extensions.clear_preview();
                    self.lock()
                } else if layout.id != self.layout.id {
                    self.reset(false)
                }
                if layout.private&&!self.layout.private && self.assistant.protect(){self.plan_changed=true;}
                self.devices.protect(layout.private||self.protected||!self.foreground);
                self.layout = layout;
                if self.plan_changed && !self.protected && self.foreground && !self.layout.private{self.plan_changed=false;self.emit(Some(self.assistant.status()));}
                self.host(raw);
                None
            }
            Command::Suggest { call, engine, text } if !private => {
                self.suggestions.suggest(&self.tx, call, engine, text);
                None
            }
            Command::CancelSuggestions {} => {
                self.suggestions.cancel();
                None
            }
            Command::LaunchProtected {
                proxy,
                url,
                skin,
                engine,
            } if !self.protected => {
                let url = url.and_then(|u| privacy::address(&u, Some(proxy.is_none())));
                if proxy.as_ref().is_some_and(|s| s.len() > 280) || engine.len() > 24 {
                    return;
                }
                self.host_value(json!({"cmd":"launchProtected","proxy":proxy,"url":url,"skin":skin,"engine":engine}))
            }
            Command::LeaveProtected {} if self.protected => {
                self.host_value(json!({"cmd":"leaveProtected"}))
            }
            Command::StartRoute { token, proxy } if self.protected => {
                self.network.start(&self.tx, token, proxy)
            }
            Command::StopRoute { token } if self.protected => {
                self.network.stop(Some(token));
                self.host_value(json!({"cmd":"stopRoute","token":token}))
            }
            Command::Open {
                id,
                url,
                private,
                route,
            } => {
                let tor = route.and_then(|t| self.network.endpoint(t)).map(|e| e.tor);
                if self.protected == route.is_some()
                    && (!self.protected || (private && tor.is_some()))
                    && let Some(url) = privacy::address(&url, tor)
                {
                    self.out.push(json!({"channel":"host","command":{"cmd":"open","id":id,"url":url,"private":private,"route":route}}));
                    None
                } else {
                    Some(json!({"kind":"error","id":id,"message":"Адрес недоступен"}))
                }
            }
            Command::Settings { passwords, cards } => self.forms.settings(passwords, cards),
            Command::Shield{enabled,exceptions} if !private && shield::configure(enabled,exceptions.clone()) =>
                self.host_value(json!({"cmd":"shield","enabled":enabled})),
            Command::ScanPair{gallery} if !private=>self.host_value(json!({"cmd":"scanPair","gallery":gallery})),
            Command::Devices{request} if !private=>self.devices.request(*request),
            Command::Assistant { request } => {
                let modified=matches!(&*request,assistant::Request::Configure{..}|assistant::Request::Disconnect{});
                let reply=self.assistant.request(*request,&self.tx,private);
                if modified&&!private{self.devices.changed();}
                reply
            }
            Command::Guide { request } if !private => self.guide.request(request, page, &self.tx),
            Command::Form { request } if !private && !self.layout.covered => {
                self.forms.request(request, page, &self.wallet, &self.tx)
            }
            Command::Wallet { call, request } => {
                if private {
                    Some(json!({"kind":"wallet","call":call,"error":"Хранилище недоступно."}))
                } else if !self.wallet.enqueue(wallet::Task::Shell {
                    call,
                    request: *request,
                }) {
                    Some(json!({"kind":"wallet","call":call,"error":"Хранилище занято."}))
                } else {
                    None
                }
            }
            Command::Extensions { call, request } => {
                if private {
                    Some(extensions::error(
                        call,
                        "В приватной вкладке расширения выключены.",
                    ))
                } else {
                    let removing = match request.as_ref() {
                        extensions::Request::Remove { id } => Some(id.clone()),
                        _ => None,
                    };
                    let effect = self.extensions.request(call, *request, &self.tx, &view.at);
                    if let Some(id) = removing
                        && matches!(effect, extensions::Effect::Scripts(_))
                    {
                        self.host_value(json!({"cmd":"extensionForget","id":id}));
                    }
                    self.extension_effect(effect)
                }
            }
            Command::InstallUpdate { tag } => {
                self.updater
                    .begin(&self.tx, tag, self.cache.clone(), private || self.testing)
            }
            Command::CancelUpdate {} => {
                self.updater.cancel();
                None
            }
            Command::CheckUpdates {} if !private && !self.updates => {
                self.updates = true;
                updates::start(&self.tx, self.testing);
                None
            }
            Command::Frame { skin, horizontal } => {
                self.host_value(json!({"cmd":"frame","skin":skin,"horizontal":horizontal}))
            }
            Command::PageTool{id,action,call} if !private && action.permits(self.layout.id==Some(id),self.layout.beside.is_some_and(|p|p.id==id)) =>
                self.host_value(json!({"cmd":"pageTool","id":id,"call":call,"action":action,"script":action.script()})),
            Command::Close { id } => self.host_value(json!({"cmd":"close","id":id})),
            Command::Navigate { id, action } => {
                self.host_value(json!({"cmd":"navigate","id":id,"action":action}))
            }
            Command::Zoom { id, scale } => {
                self.host_value(json!({"cmd":"zoom","id":id,"scale":scale}))
            }
            Command::Focus {} | Command::Downloads {} | Command::ClearCache {} => {
                self.host(raw);
                None
            }
            _ => None,
        };
        self.emit(reply);
    }
    fn receive(&mut self, view: &WebView) {
        while let Ok(msg) = self.inbox.try_recv() {
            let private = self.protected || self.layout.private || !self.foreground;
            let page = view.page(&self.layout);
            let result = match msg {
                Message::Suggestions(reply) if !private => Some(reply),
                Message::Route(event) => {
                    if let Some(value) = self.network.event(event) {
                        if let Some(token) = value["token"].as_u64()
                            && let Some(endpoint) = self.network.endpoint(token)
                        {
                            self.host_value(json!({"cmd":"configureRoute","token":token,"port":endpoint.port,"marker":endpoint.marker,"tor":endpoint.tor,"probe":privacy::TEST_URL}))
                        } else {
                            Some(value)
                        }
                    } else {
                        None
                    }
                }
                Message::Devices(event) if !private => {
                    self.devices.event(event, &mut self.assistant)
                }
                Message::Wallet(event) if !private => {
                    self.devices.changed();
                    use wallet::Event;
                    match event {
                        Event::Reply { call, mut result } => {
                            result["kind"] = json!("wallet");
                            result["call"] = json!(call);
                            Some(result)
                        }
                        Event::Locked => Some(json!({"kind":"walletLocked"})),
                        Event::Saved { message } => {
                            self.forms.cancel_fill();
                            Some(json!({"kind":"toast","message":message}))
                        }
                        Event::Fill { ticket, item } => {
                            self.forms.fill(ticket, item, page, &self.tx)
                        }
                    }
                }
                Message::Assistant(assistant::Event::Authorize(rev, url))
                    if !private && self.assistant.opening(rev) =>
                {
                    self.host_value(json!({"cmd":"openChatGpt","url":url}))
                }
                Message::Assistant(event @ assistant::Event::Plan(..)) => {
                    let reply = self.assistant.event(event);
                    if private {
                        self.plan_changed |= reply.is_some();
                        None
                    } else {
                        reply
                    }
                }
                Message::Assistant(event) if !private => self.assistant.event(event),
                Message::Guide(event) if !private => self.guide.event(event, page),
                Message::Form(event) if !private && !self.layout.covered => {
                    self.forms.event(event, page, &self.wallet)
                }
                Message::Extensions(event) => {
                    let effect = self.extensions.event(event);
                    if private {
                        self.extensions.clear_preview();
                        None
                    } else {
                        self.extension_effect(effect)
                    }
                }
                Message::Install(event) => match self.updater.receive(event, private) {
                    installer::Step::Notify(msg) => Some(msg),
                    installer::Step::Ignore => None,
                    installer::Step::Apply(file) => match file.accept() {
                        Ok((tag, hash)) => {
                            self.host_value(json!({"cmd":"installApk","tag":tag,"hash":hash}))
                        }
                        Err(_) => Some(installer::failure("disk")),
                    },
                },
                Message::Release(result) => {
                    self.updates = false;
                    Some(json!({"kind":"release","result":result}))
                }
                _ => None,
            };
            self.emit(result);
        }
    }
    fn transact(&mut self, kind: i32, raw: &str, ticket: u64, view: WebView) -> Zeroizing<String> {
        match kind {
            0 => self.command(raw, &view),
            1 => {
                if let Some((_, cb)) = self.callbacks.remove(&ticket) {
                    cb(raw.to_string());
                }
            }
            2 => self.reset(true),
            3 => {
                self.foreground = false;
                self.devices.protect(true);
                self.lock();
                self.emit(Some(json!({"kind":"aiSuspended"})));
                self.emit(Some(json!({"kind":"walletLocked"})));
            }
            4 => {
                self.foreground = true;
                self.devices.protect(self.protected || self.layout.private);
                if self.plan_changed && !self.protected && !self.layout.private {
                    self.plan_changed = false;
                    self.emit(Some(self.assistant.status()));
                }
            }
            6 if self.foreground && !self.protected && !self.layout.private => {
                self.devices.request(devices::Request::NetworkReady);
            }
            _ => {}
        }
        self.receive(&view);
        self.callbacks
            .retain(|_, (time, _)| time.elapsed() < Duration::from_secs(30));
        for job in view.pending.into_inner() {
            self.serial += 1;
            if let Some(cb) = job.callback {
                if self.callbacks.len() >= 32 {
                    cb(String::new());
                    continue;
                }
                self.callbacks.insert(self.serial, (Instant::now(), cb));
            }
            self.out.push(
                json!({"channel":"guest","script":job.script.as_str(),"ticket":self.serial,
                "id":view.id,"key":view.key,"at":view.at}),
            );
        }
        let result =
            Zeroizing::new(serde_json::to_string(&self.out).unwrap_or_else(|_| "[]".to_owned()));
        for mut item in self.out.drain(..) {
            if let Some(Value::String(script)) = item.get_mut("script") {
                script.zeroize()
            }
            if let Some(Value::String(password)) = item.pointer_mut("/message/data/password") {
                password.zeroize()
            }
        }
        result
    }
}

// Request matching runs on WebView I/O threads. Never lock the UI session here.
static FILTERS: std::sync::RwLock<Vec<std::sync::Arc<extensions::rules::Policy>>> =
    std::sync::RwLock::new(Vec::new());
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
fn string(env: &mut JNIEnv, value: &JString) -> String {
    env.get_string(value).map(Into::into).unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_start(
    mut env: JNIEnv,
    obj: JObject,
    root: JString,
    cache: JString,
    start: JString,
    testing: jboolean,
    protected: jboolean,
) -> jboolean {
    let dir = PathBuf::from(string(&mut env, &root));
    let cache = PathBuf::from(string(&mut env, &cache));
    if !cache.is_absolute() || !cache.is_dir() {
        return 0;
    }
    let initial = web_url(&string(&mut env, &start));
    if !dir.is_absolute() || !dir.is_dir() {
        return 0;
    }
    let Ok(peer) = secrets::Peer::new(&mut env, obj) else {
        return 0;
    };
    let Ok(mut session) = SESSION.lock() else {
        return 0;
    };
    *session = Some(Session::new(
        peer,
        dir,
        cache,
        initial,
        testing != 0,
        protected != 0,
    ));
    1
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_close(_env: JNIEnv, _obj: JObject) {
    if let Ok(mut rules) = FILTERS.write() {
        rules.clear();
    }
    if let Ok(mut session) = SESSION.lock()
        && let Some(mut session) = session.take()
    {
        session.lock();
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_allowed(
    mut env: JNIEnv,
    _obj: JObject,
    address: JString,
    protected: jboolean,
    tor: jboolean,
) -> jboolean {
    u8::from(
        privacy::address(
            &string(&mut env, &address),
            (protected != 0).then_some(tor != 0),
        )
        .is_some(),
    )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_watch(
    env: JNIEnv,
    _obj: JObject,
    testing: jboolean,
) -> jstring {
    env.new_string(forms::watch(testing != 0))
        .map(JString::into_raw)
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_exchange(
    mut env: JNIEnv,
    _obj: JObject,
    kind: jint,
    data: JString,
    ticket: jlong,
    at: JString,
    id: jlong,
    key: jlong,
) -> jstring {
    let input = Zeroizing::new(string(&mut env, &data));
    let view = WebView {
        at: string(&mut env, &at),
        id: id as u64,
        key: key as u64,
        pending: RefCell::new(vec![]),
    };
    let Ok(mut session) = SESSION.lock() else {
        return std::ptr::null_mut();
    };
    let Some(session) = session.as_mut() else {
        return std::ptr::null_mut();
    };
    let json = session.transact(kind, &input, ticket as u64, view);
    env.new_string(json.as_str())
        .map(JString::into_raw)
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_app_vela_browser_NativeBridge_blocked(
    mut env: JNIEnv,
    _obj: JObject,
    address: JString,
    initiator: JString,
    kind: JString,
    method: JString,
    site: JString,
) -> jboolean {
    let address = string(&mut env, &address);
    if address.len() > 16384 {
        return 0;
    }
    let Ok(mut url) = url::Url::parse(&address) else {
        return 0;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return 0;
    }
    url.set_fragment(None);
    let Some(domain) = url.host_str() else {
        return 0;
    };
    let origin = string(&mut env, &initiator).to_ascii_lowercase();
    let resource = string(&mut env, &kind);
    if resource != "main_frame"
        && shield::blocks(domain, &string(&mut env, &site).to_ascii_lowercase())
    {
        return 1;
    }
    let verb = string(&mut env, &method).to_ascii_lowercase();
    let Ok(policies) = FILTERS.read() else {
        return 0;
    };
    u8::from(
        policies
            .iter()
            .any(|p| p.blocks(url.as_str(), domain, &origin, &resource, &verb)),
    )
}
