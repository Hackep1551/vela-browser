use crate::{
    engine::{self, Engines, Host},
    privacy,
    protocol::{Command, Id, Layout, MAX_TABS, Navigation, PageAction, VERSION},
};
#[cfg(windows)]
use crate::{fullscreen::Fullscreen, windows_host};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tao::event_loop::EventLoopProxy;
use wry::{WebContext, WebView};

pub type Tx = EventLoopProxy<Message>;
pub fn send(proxy: &Tx, message: Message) {
    let _ = proxy.send_event(message);
}

#[derive(Debug)]
pub enum Message {
    Command(Command),
    Page(u64, Signal),
    PageResult(PageResult),
    Route(crate::privacy::Event),
    Suggestions(Value),
    Wallet(crate::wallet::Event),
    Form(crate::forms::Event),
    Release(crate::updates::ResultState),
    Install(crate::installer::Event),
    Extensions(crate::extensions::Event),
    #[cfg(windows)]
    ExtensionPanel(u64, crate::extensions::windows::Panel),
    Updated,
    Cleared {
        logins: bool,
        ok: bool,
    },
    TestResult(bool),
    Assistant(crate::assistant::Event),
    Devices(crate::devices::Event),
    Guide(crate::guide::Event),
}
#[derive(Debug)]
pub enum Signal {
    Starting(String),
    Changed,
    Finished(Option<&'static str>),
    Blocked,
    #[cfg(any(windows, target_os = "linux"))]
    Canceled,
    Title(String),
    #[cfg(windows)]
    Icon(String),
    #[cfg(windows)]
    Fullscreen(bool),
    Popup(String, bool),
    Preview(String),
    Download(String, bool),
    Key(&'static str),
    #[cfg(any(windows, target_os = "linux"))]
    Focus,
    #[cfg(any(windows, target_os = "linux"))]
    Crashed,
}

struct Probe {
    deadline: Instant,
    marker: String,
    verified: bool,
    loaded: bool,
}

pub struct PageResult {
    key: u64,
    document: u64,
    id: Id,
    call: u32,
    action: PageAction,
    data: Value,
}
impl std::fmt::Debug for PageResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PageResult")
    }
}

struct Guest {
    filter: crate::shield::Filter,
    document: u64,
    route: Option<u64>,
    tor: Option<bool>,
    probe: Option<Probe>,
    #[cfg(not(windows))]
    user_scripts: crate::user_scripts::UserScripts,
    key: u64, // unique to this renderer, even if a closed tab ID is reused
    view: WebView,
    private: bool,
    url: String,
    title: String,
    loading: bool,
    error: Option<&'static str>,
    last: Option<Value>,
    last_popup: Option<Instant>,
}
impl Guest {
    fn snapshot(&self, id: Id) -> Value {
        json!({"kind":"state","id":id,"url":self.url,"title":self.title,"loading":self.loading,
            "error":self.error,"back":self.view.can_go_back().unwrap_or(false),
            "forward":self.view.can_go_forward().unwrap_or(false)})
    }
    fn refresh_address(&mut self) {
        // WebKit can report the last committed URL (even the local probe)
        // while a protected request is pending or has just been refused.
        if self.route.is_some() && (self.loading || self.error.is_some()) {
            return;
        }
        if let Some(url) = self
            .view
            .url()
            .ok()
            .and_then(|s| privacy::address(&s, self.tor))
        {
            self.url = url;
        }
    }
}

fn guide_page<'a>(
    guests: &'a HashMap<Id, Guest>,
    visible: Option<Id>,
    layout: &Layout,
) -> Option<crate::guide::Page<'a>> {
    let id = visible?;
    let g = guests.get(&id)?;
    if layout.private
        || layout.covered
        || layout.id != visible
        || !layout.masks.is_empty()
        || g.private
        || g.loading
        || g.error.is_some()
    {
        return None;
    }
    Some(crate::guide::Page {
        id,
        key: g.key,
        view: &g.view,
    })
}

pub struct Profile {
    root: PathBuf,
    testing: bool,
    extensions: crate::extensions::Manager,
    assistant: crate::assistant::Assistant,
}

impl Profile {
    pub fn load(root: PathBuf, testing: bool) -> Self {
        Self {
            extensions: crate::extensions::Manager::new(&root),
            assistant: crate::assistant::Assistant::new(
                root.clone(),
                testing || cfg!(feature = "ui-test"),
            ),
            root,
            testing,
        }
    }
}

pub struct Browser {
    pub ui: WebView,
    #[cfg(windows)]
    pub extension_panel: Option<crate::extensions::windows::PanelView>,
    extensions: crate::extensions::Manager,
    guests: HashMap<Id, Guest>,
    spare: Option<Guest>,
    #[cfg(windows)]
    warm: Option<(u64, Instant)>,
    engines: Engines,
    _interface: WebContext,
    pub host: Host,
    tx: Tx,
    generation: u64,
    suggestions: crate::suggestions::Service,
    network: crate::privacy::Network,
    placement: Layout,
    visible: Option<Id>,
    startup: Option<String>,
    testing: bool,
    forms: crate::forms::Forms,
    wallet: crate::wallet::Wallet,
    ready: bool,
    maximized: bool,
    #[cfg(windows)]
    fullscreen: Option<Fullscreen>,
    #[cfg(windows)]
    dark_sites: bool,
    checking_updates: bool,
    updater: crate::installer::Updater,
    pending_update: Option<crate::platform_update::Prepared>,
    assistant: crate::assistant::Assistant,
    devices: crate::devices::Hub,
    guide: crate::guide::Driver,
}
impl Browser {
    pub fn new(
        host: Host,
        ui: WebView,
        interface: WebContext,
        profile: Profile,
        tx: Tx,
        startup: Option<String>,
    ) -> Self {
        let Profile {
            root,
            testing,
            extensions,
            assistant,
        } = profile;
        let wallet =
            crate::wallet::Wallet::new(&root, testing || cfg!(feature = "ui-test"), tx.clone());
        Self {
            devices: crate::devices::Hub::new(
                &root,
                testing || cfg!(feature = "ui-test"),
                wallet.clone(),
                tx.clone(),
            ),
            wallet,
            host,
            ui,
            tx,
            #[cfg(windows)]
            extension_panel: None,
            extensions,
            engines: Engines::new(root.join("Sites")),
            guide: crate::guide::Driver::default(),
            assistant,
            _interface: interface,
            guests: HashMap::new(),
            spare: None,
            #[cfg(windows)]
            warm: None,
            placement: Layout::default(),
            network: crate::privacy::Network::new(&root),
            suggestions: Default::default(),
            visible: None,
            startup,
            testing,
            ready: false,
            maximized: false,
            #[cfg(windows)]
            fullscreen: None,
            #[cfg(windows)]
            dark_sites: false,
            checking_updates: false,
            updater: Default::default(),
            pending_update: None,
            forms: crate::forms::Forms::new(testing),
            generation: 0,
        }
    }
    pub fn ready(&mut self) {
        if self.ready {
            self.updater.cancel();
            self.pending_update = None;
            self.guide.reset(None, false);
            #[cfg(windows)]
            self.leave_fullscreen();
            self.guests.clear();
            self.suggestions.cancel();
            self.network.stop(None);
            self.engines.release_protected();
            self.visible = None;
            self.placement = Layout::default();
            self.host.window.set_title("Vela");
        }
        self.assistant.cancel();
        self.extensions.clear_preview();
        self.forms.reset();
        if self.ready {
            self.wallet.enqueue(crate::wallet::Task::Lock);
        }
        self.ready = true;
        let url = self.startup.take();
        self.push(json!({"kind":"ready","version":VERSION,"testing":self.testing || cfg!(feature="ui-test"),"windows":cfg!(windows),"inAppUpdate":crate::platform_update::ASSET.is_some(),"isolatedScripts":true,"tor":crate::privacy::supported(),"mac":cfg!(target_os="macos"),"frame":true,"maximized":self.host.window.is_maximized(),"url":url}));
        self.push(self.assistant.status());
        if !self.testing || cfg!(target_os = "linux") {
            self.host.window.set_visible(true);
            let _ = self.ui.focus();
        }
        // An empty home does not need a second WebView2 environment.
    }
    pub fn resize(&mut self) {
        let maximized = self.host.window.is_maximized();
        if maximized != self.maximized {
            self.maximized = maximized;
            if self.ready {
                self.push(json!({"kind":"maximized","value":maximized}));
            }
        }
        let area = self.host.full();
        if area.w > 1 && area.h > 1 {
            let _ = self.ui.set_bounds(area.rect());
            self.arrange(self.placement.clone(), true);
        }
    }
    pub fn pair_ready(&self) -> bool {
        let Some(other) = self.placement.beside else {
            return false;
        };
        let Some(left) = self.visible_view() else {
            return false;
        };
        let Some(right) = self.guests.get(&other.id) else {
            return false;
        };
        !right.private
            && !right.loading
            && !self.placement.covered
            && left
                .bounds()
                .ok()
                .zip(right.view.bounds().ok())
                .is_some_and(|(a, b)| a.position != b.position)
    }

    pub fn visible_view(&self) -> Option<&WebView> {
        self.visible
            .and_then(|id| self.guests.get(&id))
            .map(|g| &g.view)
    }
    pub fn sender(&self) -> Tx {
        self.tx.clone()
    }
    #[cfg(windows)]
    pub fn native_prompts_off(&self) -> bool {
        !self.guests.is_empty()
            && self.guests.values().all(|guest| {
                windows_host::password_prompts_enabled(&guest.view).ok() == Some(false)
            })
    }
    #[cfg(windows)]
    pub fn password_prompts(&self) -> bool {
        self.forms.passwords && !self.placement.private
    }
    pub fn page_count(&self) -> usize {
        self.guests.len()
    }
    pub fn push(&self, event: Value) {
        // JSON is serialized as data. Never interpolate page-controlled strings as code.
        let script = format!("window.__vela?.({event})");
        let _ = self.ui.evaluate_script(&script);
    }
    fn error(&self, id: Id, message: &str) {
        self.push(json!({"kind":"error","id":id,"message":message}));
    }
    fn toast(&self, message: &str) {
        self.push(json!({"kind":"toast","message":message}));
    }
    pub fn check_routes(&mut self) -> Option<Instant> {
        let mut next = None;
        #[cfg(windows)]
        if let Some((key, deadline)) = self.warm {
            if !self.spare.as_ref().is_some_and(|g| g.key == key) {
                self.warm = None;
            } else if deadline <= Instant::now() {
                self.warm = None;
                self.spare = None;
            } else {
                next = Some(deadline);
            }
        }
        let mut expired = Vec::new();
        for (&id, tab) in &self.guests {
            if let Some(probe) = &tab.probe {
                if probe.deadline <= Instant::now() {
                    expired.push(id)
                } else {
                    next = Some(next.map_or(probe.deadline, |t: Instant| t.min(probe.deadline)));
                }
            }
        }
        for id in expired {
            self.guests.remove(&id);
            if self.visible == Some(id) {
                self.visible = None;
            }
            self.error(
                id,
                "Веб-движок не подтвердил работу прокси. Сайт не загружался.",
            );
        }
        next
    }
    fn build(&mut self, private: bool, route: Option<u64>) -> engine::Result<Guest> {
        self.generation += 1;
        let key = self.generation;
        let endpoint = match route {
            Some(token) => Some(self.network.endpoint(token).ok_or("Route unavailable")?),
            None => None,
        };
        let view = self
            .engines
            .make(&self.host, &self.tx, key, private, self.testing, endpoint)?;
        #[cfg(not(windows))]
        let user_scripts = {
            let mut scripts = crate::user_scripts::UserScripts::default();
            if !private {
                scripts.update(&view, &self.extensions.scripts())
            }
            scripts
        };
        #[cfg(windows)]
        windows_host::dark_sites(&view, self.dark_sites);
        let mut filter = crate::shield::Filter::default();
        if !private {
            filter.apply(&view);
        }
        Ok(Guest {
            filter,
            document: 0,
            route,
            tor: endpoint.map(|e| e.tor),
            probe: endpoint.map(|e| Probe {
                deadline: Instant::now() + Duration::from_secs(12),
                marker: e.marker.clone(),
                verified: false,
                loaded: false,
            }),
            #[cfg(not(windows))]
            user_scripts,
            view,
            key,
            private,
            url: String::new(),
            title: String::new(),
            loading: false,
            error: None,
            last: None,
            last_popup: None,
        })
    }
    fn open(&mut self, id: Id, url: &str, private: bool, route: Option<u64>) {
        let tor = route
            .and_then(|token| self.network.endpoint(token))
            .map(|e| e.tor);
        if route.is_some() && (!private || tor.is_none()) {
            self.error(id, "Защищённое соединение недоступно. Сайт не загружался.");
            return;
        }
        let Some(url) = privacy::address(url, tor) else {
            self.error(
                id,
                if tor.is_some() {
                    "Нужен домен HTTP или HTTPS на порту 80 или 443."
                } else {
                    "Проверьте адрес сайта. Нужен HTTP или HTTPS."
                },
            );
            return;
        };
        if let Some(tab) = self.guests.get(&id) {
            if tab.private != private || tab.route != route {
                self.error(id, "Для смены режима откройте новую вкладку.");
                return;
            }
        } else {
            if self.guests.len() >= MAX_TABS {
                self.error(id, "Закройте несколько вкладок и повторите попытку.");
                return;
            }
            let result = if private {
                self.build(true, route)
            } else {
                self.spare
                    .take()
                    .map(Ok)
                    .unwrap_or_else(|| self.build(false, None))
            };
            let mut guest = match result {
                Ok(g) => g,
                Err(err) => {
                    eprintln!("Cannot create tab: {err}");
                    self.error(id,if private{"Приватный режим недоступен в этой версии движка."}else{"Не удалось запустить страницу. Проверьте установку системного веб-движка."});
                    return;
                }
            };
            guest.url = url.clone();
            self.guests.insert(id, guest);
        }
        let tab = self.guests.get_mut(&id).expect("created tab");
        tab.error = None;
        tab.loading = true;
        if tab.route.is_some() {
            tab.url.clone_from(&url);
            tab.title.clear();
        }
        let target = if tab.probe.is_some() {
            privacy::TEST_URL
        } else {
            &url
        };
        if tab.view.load_url(target).is_err() {
            tab.loading = false;
            self.error(id, "Не удалось открыть адрес.");
            return;
        }
        self.emit_state(id, false);
        if self.placement.id == Some(id) && self.visible != Some(id) {
            self.arrange(self.placement.clone(), true)
        }
    }
    fn navigate(&mut self, id: Id, action: Navigation) {
        let Some(tab) = self.guests.get_mut(&id) else {
            return;
        };
        if tab.probe.is_some() {
            return;
        }
        let result = match action {
            Navigation::Back => tab.view.go_back(),
            Navigation::Forward => tab.view.go_forward(),
            Navigation::Reload if tab.route.is_some() && tab.error.is_some() => {
                // A failed provisional load never entered the WebKit history.
                // Retrying must not reload the previous document.
                if let Err(e) = tab.view.load_url(&tab.url) {
                    Err(e)
                } else {
                    tab.error = None;
                    tab.loading = true;
                    Ok(())
                }
            }
            Navigation::Reload => tab.view.reload(),
            Navigation::Stop => {
                engine::stop(&tab.view);
                tab.loading = false;
                Ok(())
            }
        };
        if result.is_err() {
            self.toast("Команда перехода недоступна");
        }
        self.emit_state(id, false);
    }
    fn native_title(&self) {
        let text = self
            .placement
            .id
            .and_then(|id| self.guests.get(&id))
            .map(|t| {
                if t.private {
                    "Приватная вкладка · Vela".to_owned()
                } else if t.title.is_empty() {
                    "Vela".to_owned()
                } else {
                    format!("{} · Vela", t.title)
                }
            })
            .unwrap_or_else(|| "Vela".to_owned());
        self.host.window.set_title(&text);
    }
    #[cfg(windows)]
    fn leave_fullscreen(&mut self) {
        let Some(mode) = self.fullscreen.take() else {
            return;
        };
        if mode.media
            && let Some(g) = self.guests.get(&mode.owner)
        {
            let _ = g.view.evaluate_script(
                "if (document.fullscreenElement) document.exitFullscreen().catch(() => {})",
            );
        }
        // The main pane was hidden while the second pane played video.
        if self.visible != Some(mode.owner) {
            self.visible = None;
        }
        self.host.window.set_fullscreen(None);
    }

    #[cfg(windows)]
    fn set_fullscreen(&mut self, next: Option<Fullscreen>) {
        if next == self.fullscreen {
            return;
        }
        if let Some(mode) = next {
            if !mode.allowed(&self.placement)
                || self.visible != self.placement.id
                || !self.guests.get(&mode.owner).is_some_and(|g| {
                    g.private == self.placement.private && g.probe.is_none() && g.error.is_none()
                })
            {
                return;
            }
            if self.fullscreen.is_none() {
                let window = &self.host.window;
                window.set_fullscreen(Some(tao::window::Fullscreen::Borderless(
                    window.current_monitor(),
                )));
                let _ = self.guests[&mode.owner].view.focus();
            }
            self.fullscreen = next;
        } else {
            self.leave_fullscreen();
        }
        self.arrange(self.placement.clone(), true);
    }

    #[cfg(windows)]
    fn fullscreen_key(&mut self, id: Id, name: &str) -> bool {
        if name == "fullscreen" {
            let next = self.fullscreen.is_none().then_some(Fullscreen {
                owner: id,
                manual: true,
                media: false,
            });
            self.set_fullscreen(next);
            return true;
        }
        if name == "escape"
            && let Some(mode) = self.fullscreen
        {
            // Esc leaves the player first when it was opened inside F11.
            if mode.media && mode.manual {
                return true; // WebView2 also receives Esc and reports the change.
            }
            self.set_fullscreen(None);
            return true;
        }
        false
    }

    fn arrange(&mut self, layout: Layout, force: bool) {
        if !force && layout == self.placement && self.visible == layout.id {
            return;
        }
        #[cfg(windows)]
        if let Some(mode) = self.fullscreen {
            // Resizing also triggers a shell layout. Retain the latest normal
            // geometry for exit, but never let it shrink the active player.
            if mode.allowed(&layout)
                && self.placement.id == layout.id
                && self.placement.private == layout.private
                && self.placement.beside.map(|p| p.id) == layout.beside.map(|p| p.id)
                && let Some(tab) = self.guests.get(&mode.owner)
                && windows_host::fill_window(&tab.view, &self.host.window)
            {
                for id in [layout.id, layout.beside.map(|p| p.id)]
                    .into_iter()
                    .flatten()
                {
                    if id != mode.owner
                        && let Some(other) = self.guests.get(&id)
                    {
                        let _ = other.view.set_visible(false);
                    }
                }
                self.placement = layout;
                return;
            }
            self.leave_fullscreen();
        }
        let old = self.visible;
        let was_covered = self.placement.covered;
        let old_side = self.placement.beside.map(|p| p.id);
        let new_side = layout.beside.map(|p| p.id);
        if old != layout.id || layout.private {
            self.suggestions.cancel();
            if let Some(reply) = self.forms.reset() {
                self.push(reply)
            }
            let view = old.and_then(|id| self.guests.get(&id)).map(|g| &g.view);
            if let Some(m) = self.guide.reset(view, false) {
                self.push(m)
            }
        }
        for id in [old, old_side].into_iter().flatten() {
            if Some(id) != layout.id
                && Some(id) != new_side
                && let Some(g) = self.guests.get(&id)
            {
                let _ = g.view.set_visible(false);
                #[cfg(windows)]
                windows_host::inactive(&g.view, true);
            }
        }
        if old != layout.id {
            self.visible = None;
        }
        if let Some(other) = layout.beside
            && let Some(g) = self.guests.get(&other.id)
        {
            let legit = !layout.private
                && !g.private
                && layout
                    .id
                    .and_then(|id| self.guests.get(&id))
                    .is_some_and(|g| !g.private);
            let mut secondary = layout.clone();
            secondary.area = other.area;
            secondary.id = Some(other.id);
            secondary.beside = None;
            let show = legit
                && !layout.covered
                && g.probe.is_none()
                && engine::place(&g.view, &secondary, self.host.window.scale_factor());
            #[cfg(windows)]
            if show && old_side != new_side {
                windows_host::inactive(&g.view, false);
            }
            let _ = g.view.set_visible(show);
        }
        if layout.private {
            #[cfg(windows)]
            {
                self.extension_panel = None;
            }
            if !self.placement.private {
                self.updater.cancel();
                if self.pending_update.take().is_some() {
                    self.push(crate::installer::failure("canceled"));
                }
                self.extensions.clear_preview();
                self.wallet.enqueue(crate::wallet::Task::Lock);
            }
            self.assistant.cancel();
        }
        if layout.private && !self.placement.private && self.assistant.protect() {
            self.push(self.assistant.status());
        }
        self.devices.protect(layout.private);
        self.placement = layout;
        if let Some(id) = self.placement.id
            && let Some(tab) = self.guests.get(&id)
        {
            // A native child window would otherwise cover the credential dialog.
            // Keep its identity so the consent ticket remains bound to this document.
            if self.placement.covered
                || tab.probe.is_some()
                || self.placement.private != tab.private
            {
                let _ = tab.view.set_visible(false);
                if !was_covered {
                    let _ = self.ui.focus();
                }
                self.visible = Some(id);
                return;
            }
            let show = engine::place(&tab.view, &self.placement, self.host.window.scale_factor());
            if show && (self.visible != Some(id) || was_covered) {
                #[cfg(windows)]
                windows_host::inactive(&tab.view, false);
                let _ = tab.view.set_visible(true);
                if self.placement.masks.is_empty() {
                    let _ = tab.view.focus();
                }
                self.visible = Some(id);
            } else if !show {
                let _ = tab.view.set_visible(false);
                self.visible = None;
            }
        }
        if old != self.visible {
            if self.visible.is_none() {
                let _ = self.ui.focus();
            }
            self.native_title();
        }
    }
    fn emit_state(&mut self, id: Id, finished: bool) {
        let Some(g) = self.guests.get_mut(&id) else {
            return;
        };
        let mut now = g.snapshot(id);
        if !finished && g.last.as_ref() == Some(&now) {
            return;
        }
        g.last = Some(now.clone());
        now["finished"] = json!(finished);
        self.push(now);
        if self.visible == Some(id) {
            self.native_title();
        }
    }
    fn page_target(&self, id: Id, action: PageAction) -> Option<&Guest> {
        if self.placement.private
            || !action.permits(
                self.visible == Some(id),
                self.placement.beside.is_some_and(|p| p.id == id),
            )
        {
            return None;
        }
        self.guests
            .get(&id)
            .filter(|g| !g.private && !g.loading && g.error.is_none() && g.probe.is_none())
    }
    fn command(&mut self, command: Command) {
        match command {
            #[cfg(windows)]
            Command::DarkSites { enabled } => {
                if self.dark_sites != enabled {
                    self.dark_sites = enabled;
                    for g in self.guests.values().chain(self.spare.iter()) {
                        windows_host::dark_sites(&g.view, enabled);
                    }
                }
            }
            #[cfg(windows)]
            Command::PreparePage {} => {
                if self.generation == 0
                    && self.spare.is_none()
                    && self.guests.is_empty()
                    && !self.placement.private
                    && let Ok(spare) = self.build(false, None)
                {
                    self.warm = Some((spare.key, Instant::now() + Duration::from_secs(20)));
                    self.spare = Some(spare);
                }
            }
            Command::Open {
                id,
                url,
                private,
                route,
            } => self.open(id, &url, private, route),
            Command::PageTool { id, action, call } => {
                if let Some(g) = self.page_target(id, action) {
                    let key = g.key;
                    let document = g.document;
                    let tx = self.tx.clone();
                    let _ = g
                        .view
                        .evaluate_script_with_callback(&action.script(), move |raw| {
                            let data = if raw.len() <= 48_000 {
                                serde_json::from_str(&raw).unwrap_or_default()
                            } else {
                                Value::Null
                            };
                            send(
                                &tx,
                                Message::PageResult(PageResult {
                                    key,
                                    document,
                                    id,
                                    call,
                                    action,
                                    data,
                                }),
                            );
                        });
                }
            }
            Command::Close { id } => {
                if self.visible == Some(id)
                    || self.placement.beside.is_some_and(|pane| pane.id == id)
                {
                    self.arrange(Layout::default(), false);
                }
                self.guests.remove(&id);
            }
            Command::Show { layout } => self.arrange(layout, false),
            Command::Navigate { id, action } => self.navigate(id, action),
            Command::Zoom { id, scale } => {
                if let Some(g) = self.guests.get(&id) {
                    let _ = g.view.zoom(scale);
                }
            }
            Command::Window { action } => {
                use crate::protocol::WindowAction as Action;
                use tao::window::ResizeDirection;
                let window = &self.host.window;
                let edge = match action {
                    Action::Minimize => return window.set_minimized(true),
                    Action::Maximize => return window.set_maximized(!window.is_maximized()),
                    Action::Close => return, // handled by the normal shutdown path in main
                    Action::Drag => {
                        let _ = window.drag_window();
                        return;
                    }
                    Action::East => ResizeDirection::East,
                    Action::North => ResizeDirection::North,
                    Action::NorthEast => ResizeDirection::NorthEast,
                    Action::NorthWest => ResizeDirection::NorthWest,
                    Action::South => ResizeDirection::South,
                    Action::SouthEast => ResizeDirection::SouthEast,
                    Action::SouthWest => ResizeDirection::SouthWest,
                    Action::West => ResizeDirection::West,
                };
                if !window.is_maximized() {
                    let _ = window.drag_resize_window(edge);
                }
            }
            Command::Focus {} => {
                #[cfg(windows)]
                self.set_fullscreen(None);
                let _ = self.ui.focus();
            }
            Command::Settings { passwords, cards } => {
                if let Some(reply) = self.forms.settings(passwords, cards) {
                    self.push(reply)
                }
            }
            Command::Form { request } => {
                if self.placement.covered {
                    return;
                }
                let page = guide_page(&self.guests, self.visible, &self.placement);
                if let Some(reply) = self.forms.request(request, page, &self.wallet, &self.tx) {
                    self.push(reply)
                }
            }
            action @ (Command::ClearCache {} | Command::ClearSavedLogins {}) => {
                let logins = matches!(action, Command::ClearSavedLogins {});
                #[cfg(windows)]
                {
                    if self.spare.is_none() && !self.guests.values().any(|g| !g.private) {
                        self.spare = self.build(false, None).ok();
                    }
                    let target = self
                        .guests
                        .values()
                        .chain(self.spare.iter())
                        .find(|g| !g.private);
                    let started = target.is_some_and(|g| {
                        windows_host::clear_data(&g.view, &self.tx, logins).is_ok()
                    });
                    if !started {
                        send(&self.tx, Message::Cleared { logins, ok: false });
                    }
                }
                #[cfg(not(windows))]
                send(&self.tx, Message::Cleared { logins, ok: false });
            }
            Command::Guide { request } => {
                let page = guide_page(&self.guests, self.visible, &self.placement);
                if let Some(reply) = self.guide.request(request, page, &self.tx) {
                    self.push(reply)
                }
            }
            Command::Shield {
                enabled,
                exceptions,
            } => {
                if !self.placement.private && crate::shield::configure(enabled, exceptions) {
                    for guest in self
                        .guests
                        .values_mut()
                        .chain(self.spare.iter_mut())
                        .filter(|g| !g.private)
                    {
                        guest.filter.apply(&guest.view);
                    }
                }
            }
            Command::Devices { request } => {
                if !self.placement.private
                    && let Some(msg) = self.devices.request(*request)
                {
                    self.push(msg);
                }
            }
            Command::Assistant { request } => {
                let modified = matches!(
                    &*request,
                    crate::assistant::Request::Configure { .. }
                        | crate::assistant::Request::Disconnect {}
                );
                let private = self.placement.private
                    || self
                        .visible
                        .and_then(|id| self.guests.get(&id))
                        .is_some_and(|t| t.private);
                if let Some(event) = self.assistant.request(*request, &self.tx, private) {
                    self.push(event)
                }
                if modified && !private {
                    self.devices.changed();
                }
            }
            Command::Wallet { call, request } => {
                if self.placement.private
                    || self
                        .guests
                        .get(&self.visible.unwrap_or_default())
                        .is_some_and(|g| g.private)
                {
                    self.push(json!({"kind":"wallet","call":call,"error":"В приватной вкладке хранилище отключено."}));
                } else if !self.wallet.enqueue(crate::wallet::Task::Shell {
                    call,
                    request: *request,
                }) {
                    self.push(json!({"kind":"wallet","call":call,"error":"Хранилище занято. Повторите чуть позже."}));
                }
            }
            Command::Extensions { call, request } => {
                if self.placement.private {
                    self.push(crate::extensions::error(
                        call,
                        "В приватной вкладке расширения выключены.",
                    ));
                } else {
                    #[cfg(windows)]
                    if matches!(
                        *request,
                        crate::extensions::Request::Set { .. }
                            | crate::extensions::Request::Remove { .. }
                    ) {
                        self.extension_panel = None;
                    }
                    let at = match &*request {
                        crate::extensions::Request::Store { .. }
                        | crate::extensions::Request::Install { .. } => self
                            .placement
                            .id
                            .and_then(|id| self.guests.get(&id))
                            .and_then(|g| g.view.url().ok()),
                        _ => None,
                    };
                    let effect = self.extensions.request(
                        call,
                        *request,
                        &self.tx,
                        at.as_deref().unwrap_or_default(),
                    );
                    self.extension_effect(effect)
                }
            }
            Command::CheckUpdates {} => {
                if !self.placement.private && !self.checking_updates {
                    self.checking_updates = true;
                    crate::updates::start(&self.tx, self.testing || cfg!(feature = "ui-test"));
                }
            }
            Command::InstallUpdate { tag } => {
                let blocked = self.testing
                    || cfg!(feature = "ui-test")
                    || self.placement.private
                    || self.pending_update.is_some();
                if let Some(message) = self.updater.begin(&self.tx, tag, PathBuf::new(), blocked) {
                    self.push(message);
                }
            }
            Command::CancelUpdate {} => {
                self.updater.cancel();
                if self.pending_update.take().is_some() {
                    self.push(crate::installer::failure("canceled"))
                }
            }
            Command::RestartUpdate {} => {
                if let Some(update) = self.pending_update.take() {
                    if self.placement.private {
                        self.push(crate::installer::failure("canceled"));
                    } else if update.apply().is_ok() {
                        send(&self.tx, Message::Updated);
                    } else {
                        self.push(crate::installer::failure("disk"));
                    }
                }
            }
            Command::Suggest { call, engine, text } => {
                if !self.placement.private {
                    self.suggestions.suggest(&self.tx, call, engine, text);
                }
            }
            Command::CancelSuggestions {} => self.suggestions.cancel(),
            Command::StartRoute { token, proxy } => {
                if let Some(event) = self.network.start(&self.tx, token, proxy) {
                    self.push(event)
                }
            }
            Command::StopRoute { token } => {
                self.guests.retain(|_, g| g.route != Some(token));
                if self.network.endpoint(token).is_some() {
                    self.engines.release_protected();
                }
                self.network.stop(Some(token));
            }
            Command::Downloads {} => {
                #[cfg(windows)]
                if let Some(view) = self.visible_view()
                    && windows_host::downloads(view).is_ok()
                {
                    return;
                }
                self.toast("Откройте сайт, чтобы показать загрузки движка");
            }
            Command::Frame { skin, horizontal } => {
                #[cfg(windows)]
                windows_host::theme(&self.host.window, skin, horizontal);
                #[cfg(not(windows))]
                let _ = (skin, horizontal);
            }
            Command::Ready {} | Command::Flushed {} | Command::Check { .. } => {}
        }
    }
    #[cfg(windows)]
    fn regular_view(&mut self) -> Option<&WebView> {
        self.warm = None;
        if self.spare.is_none() && !self.guests.values().any(|g| !g.private) {
            self.spare = self.build(false, None).ok();
        }
        self.guests
            .values()
            .find(|g| !g.private)
            .or(self.spare.as_ref())
            .map(|g| &g.view)
    }

    #[cfg(windows)]
    pub fn open_extension(
        &mut self,
        call: u64,
        action: crate::extensions::windows::Panel,
        target: &tao::event_loop::EventLoopWindowTarget<Message>,
    ) {
        if self.placement.private {
            return;
        }
        let _ = self.regular_view();
        let source = self
            .guests
            .values()
            .find(|g| !g.private)
            .or(self.spare.as_ref());
        match source.and_then(|g| {
            action
                .open(&g.view, &self.host.window, self.testing, target)
                .ok()
        }) {
            Some(panel) => {
                self.extension_panel = Some(panel);
                self.push(json!({"kind":"extensions","call":call,"data":null}));
            }
            None => self.push(crate::extensions::error(
                call,
                "Не удалось открыть окно расширения.",
            )),
        }
    }

    fn extension_effect(&mut self, effect: crate::extensions::Effect) {
        use crate::extensions::Effect;
        match effect {
            Effect::Reply(data) => self.push(data),
            Effect::Pending => (),
            #[cfg(windows)]
            Effect::Native(call, op) => {
                let tx = self.tx.clone();
                let result = self
                    .regular_view()
                    .ok_or("Не удалось открыть профиль WebView2.")
                    .and_then(|view| crate::extensions::windows::start(view, tx, call, op));
                if let Err(reason) = result {
                    let response = self.extensions.complete(call, Err(reason));
                    self.extension_effect(response)
                }
            }
            #[cfg(windows)]
            Effect::Panel(call, spec) => send(&self.tx, Message::ExtensionPanel(call, spec)),
            #[cfg(not(windows))]
            Effect::Scripts(data) => {
                let entries = self.extensions.scripts();
                for tab in self
                    .spare
                    .iter_mut()
                    .chain(self.guests.values_mut())
                    .filter(|g| !g.private)
                {
                    tab.user_scripts.update(&tab.view, &entries);
                }
                self.push(data)
            }
        }
    }

    fn page(&mut self, key: u64, signal: Signal) {
        let Some((&id, g)) = self.guests.iter_mut().find(|(_, guest)| guest.key == key) else {
            return;
        };
        let shown = self.visible == Some(id);
        let beside = self.placement.beside.is_some_and(|pane| pane.id == id)
            && !self.placement.covered
            && !g.private;
        if let Some(probe) = &mut g.probe {
            match &signal {
                Signal::Title(title) if title == &probe.marker => probe.verified = true,
                Signal::Finished(None) => probe.loaded = true,
                Signal::Finished(Some(_)) => probe.deadline = Instant::now(),
                _ => {}
            }
            if probe.verified && probe.loaded {
                g.probe = None;
                if g.view.load_url(&g.url).is_err() {
                    self.error(id, "Не удалось открыть сайт через прокси.");
                }
                if shown {
                    self.visible = None;
                    self.arrange(self.placement.clone(), true);
                }
            }
            return;
        }
        if g.route.is_some()
            && matches!(signal, Signal::Changed | Signal::Finished(None))
            && g.view.url().is_ok_and(|u| u == privacy::TEST_URL)
        {
            if matches!(signal, Signal::Finished(None)) && !g.loading && g.error.is_none() {
                self.push(json!({"kind":"protectedHome","id":id}));
            }
            return;
        }
        #[cfg(windows)]
        if self.fullscreen.is_some_and(|mode| mode.owner == id)
            && matches!(signal, Signal::Starting(_) | Signal::Crashed)
        {
            self.set_fullscreen(None);
        }
        #[cfg(windows)]
        let g = self.guests.get_mut(&id).expect("existing tab");
        let mut finished = false;
        match signal {
            Signal::Starting(url) => {
                g.document = g.document.wrapping_add(1);
                if g.route.is_some() && g.url != url {
                    g.url = url;
                    g.title.clear();
                }
                if shown && let Some(msg) = self.forms.reset() {
                    let _ = self.ui.evaluate_script(&format!("window.__vela?.({msg})"));
                }
                if shown && let Some(msg) = self.guide.reset(Some(&g.view), true) {
                    let _ = self.ui.evaluate_script(&format!("window.__vela?.({msg})"));
                }
                g.loading = true;
                g.error = None;
            }
            Signal::Changed => g.refresh_address(),
            #[cfg(any(windows, target_os = "linux"))]
            Signal::Canceled => {
                g.loading = false;
                g.refresh_address();
            }
            Signal::Finished(err) => {
                g.loading = false;
                g.error = err;
                g.refresh_address();
                finished = err.is_none();
            }
            Signal::Title(name) => g.title = name,
            #[cfg(windows)]
            Signal::Icon(image) => {
                self.push(json!({"kind":"icon","id":id,"src":image}));
                return;
            }
            #[cfg(windows)]
            Signal::Fullscreen(active) => {
                let next = Fullscreen::media_changed(self.fullscreen, id, active);
                self.set_fullscreen(next);
                return;
            }
            Signal::Key(name) => {
                #[cfg(windows)]
                if (shown || beside) && self.fullscreen_key(id, name) {
                    return;
                }
                if shown {
                    self.push(json!({"kind":"key","name":name}));
                }
                return;
            }
            Signal::Blocked => {
                if shown {
                    self.toast("Поддерживаются ссылки HTTP и HTTPS");
                }
                return;
            }
            #[cfg(any(windows, target_os = "linux"))]
            Signal::Focus => {
                if shown || beside {
                    self.push(json!({"kind":"focus","id":id}));
                }
                return;
            }
            Signal::Download(name, ok) => {
                if !g.private {
                    self.push(json!({"kind":"download","name":name,"ok":ok}));
                }
                return;
            }
            Signal::Preview(url) => {
                if (shown || beside)
                    && !g.private
                    && !self.placement.covered
                    && !g
                        .last_popup
                        .is_some_and(|at| at.elapsed() < Duration::from_millis(500))
                {
                    g.last_popup = Some(Instant::now());
                    self.push(json!({"kind":"peek","id":id,"url":url}));
                }
                return;
            }
            Signal::Popup(url, background) => {
                if !shown
                    || g.last_popup
                        .is_some_and(|at| at.elapsed() < Duration::from_millis(180))
                {
                    return;
                }
                g.last_popup = Some(Instant::now());
                self.push(json!({"kind":"popup","id":id,"url":url,"background":background}));
                return;
            }
            #[cfg(any(windows, target_os = "linux"))]
            Signal::Crashed => {
                self.guests.remove(&id);
                if shown {
                    self.visible = None
                }
                self.error(id, "Страница перестала отвечать. Откройте её заново.");
                return;
            }
        }
        self.emit_state(id, finished)
    }
    pub fn event(&mut self, event: Message) {
        match event {
            Message::Command(c) => self.command(c),
            Message::PageResult(PageResult {
                key,
                document,
                id,
                call,
                action,
                data,
            }) => {
                if self
                    .page_target(id, action)
                    .is_some_and(|g| g.key == key && g.document == document)
                {
                    self.push(json!({"kind":"pageTool","id":id,"call":call,"action":action,
                        "ok":data["ok"]==true,"playing":data["playing"]==true,
                        "text":data["text"].as_str().unwrap_or_default().chars().take(5500).collect::<String>()}));
                }
            }
            Message::Suggestions(reply) => {
                if !self.placement.private {
                    self.push(reply);
                }
            }
            Message::Route(result) => {
                if let Some(event) = self.network.event(result) {
                    self.push(event)
                }
            }
            Message::Page(0, Signal::Key(name)) => {
                #[cfg(windows)]
                if let Some(id) = self.visible
                    && self.fullscreen_key(id, name)
                {
                    return;
                }
                self.push(json!({"kind":"key","name":name,"shell":!cfg!(target_os="macos")}))
            }
            Message::Page(key, signal) => self.page(key, signal),
            Message::Form(event) => {
                if self.placement.covered {
                    return;
                }
                let page = guide_page(&self.guests, self.visible, &self.placement);
                if let Some(reply) = self.forms.event(event, page, &self.wallet) {
                    self.push(reply)
                }
            }
            Message::Devices(event) => {
                if let Some(msg) = self.devices.event(event, &mut self.assistant) {
                    self.push(msg);
                }
            }
            Message::Wallet(event) => {
                self.devices.changed();
                use crate::wallet::Event;
                if self.placement.private {
                    return;
                }
                match event {
                    Event::Locked => self.push(json!({"kind":"walletLocked"})),
                    Event::Saved { message } => {
                        self.forms.cancel_fill();
                        self.toast(message)
                    }
                    Event::Reply { call, mut result } => {
                        result["kind"] = json!("wallet");
                        result["call"] = json!(call);
                        let script = zeroize::Zeroizing::new(format!("window.__vela?.({result})"));
                        if let Some(Value::String(secret)) = result.pointer_mut("/data/password") {
                            zeroize::Zeroize::zeroize(secret);
                        }
                        let _ = self.ui.evaluate_script(script.as_str());
                    }
                    Event::Fill { ticket, item } => {
                        let page = guide_page(&self.guests, self.visible, &self.placement);
                        if let Some(reply) = self.forms.fill(ticket, item, page, &self.tx) {
                            self.push(reply)
                        }
                    }
                }
            }
            Message::Updated => (),
            #[cfg(windows)]
            Message::ExtensionPanel(_, _) => (),
            Message::Extensions(event) => {
                let effect = self.extensions.event(event);
                self.extension_effect(effect)
            }
            Message::Install(event) => {
                use crate::installer::Step;
                match self.updater.receive(event, self.placement.private) {
                    Step::Notify(msg) => self.push(msg),
                    Step::Ignore => (),
                    Step::Apply(file) => {
                        self.pending_update = Some(file);
                        self.push(json!({"kind":"installation","status":"prepared"}));
                    }
                }
            }
            Message::Release(result) => {
                self.checking_updates = false;
                self.push(json!({"kind":"release", "result":result}));
            }
            Message::Guide(event) => {
                let page = guide_page(&self.guests, self.visible, &self.placement);
                if let Some(reply) = self.guide.event(event, page) {
                    self.push(reply)
                }
            }
            Message::Assistant(event) => {
                if let Some(reply) = self.assistant.event(event) {
                    self.push(reply)
                }
            }
            Message::Cleared { logins, ok } => {
                self.push(json!({"kind":if logins{"loginsCleared"}else{"cache"},"ok":ok}))
            }
            Message::TestResult(ok) => {
                if self.testing {
                    self.push(json!({"kind":"checked","ok":ok}));
                }
            }
        }
    }
}
