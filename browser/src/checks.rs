//! Self-checks run with a separate temporary profile and no access to the user's session.
#[path = "../tests/provider.rs"]
mod provider;
use crate::browser::{Browser, Message, send};
use serde_json::json;
use std::{
    error::Error,
    io::{Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

pub struct Check {
    pub root: PathBuf,
    pub deadline: Instant,
    started: Instant,
    online: bool,
    extensions: bool,
    #[cfg(feature = "ui-test")]
    store: bool,
    search: bool,
    tor: bool,
    proxy: Option<Arc<AtomicBool>>,
    local_model: bool,
    local_site: Option<String>,
    report: PathBuf,
    base: String,
    restarting: bool,
}
impl Check {
    pub fn from_args(args: &[String]) -> Result<Option<Self>, Box<dyn Error>> {
        let store = cfg!(feature = "ui-test") && args.iter().any(|v| v == "--check-store");
        let extensions = store || args.iter().any(|v| v == "--check-extensions");
        let tor = args.iter().any(|s| s == "--check-tor");
        let proxy = args.iter().any(|s| s == "--check-proxy");
        let search = args.iter().any(|v| v == "--check-search");
        let local_port = args
            .iter()
            .find_map(|v| v.strip_prefix("--check-local-ai="))
            .map(str::parse::<u16>)
            .transpose()?;
        let online = tor
            || store
            || local_port.is_some()
            || search
            || args.iter().any(|v| v == "--check-online");
        if !online && !extensions && !proxy && !args.iter().any(|v| v == "--check") {
            return Ok(None);
        }
        let root = std::env::temp_dir().join(format!(
            "Vela-Check-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_millis()
        ));
        let report = std::env::temp_dir().join(format!("Vela-Check-{}.txt", std::process::id()));
        let timeout = if tor || cfg!(target_os = "linux") {
            240
        } else if online {
            85
        } else {
            55
        };
        let mut c = Self {
            root,
            report,
            restarting: false,
            started: Instant::now(),
            online,
            extensions,
            #[cfg(feature = "ui-test")]
            store,
            search,
            tor,
            proxy: None,
            local_model: local_port.is_some(),
            local_site: if local_port.is_some() && args.iter().any(|v| v == "--with-tools") {
                Some(serve()?)
            } else {
                None
            },
            deadline: Instant::now() + Duration::from_secs(timeout),
            base: String::new(),
        };
        if proxy {
            let allow = Arc::new(AtomicBool::new(false));
            c.base = proxy_fixture(allow.clone())?;
            c.proxy = Some(allow);
        } else if let Some(port) = local_port {
            c.base = format!("http://127.0.0.1:{port}")
        } else if !online || search {
            c.base = serve()?
        }
        if let Ok(mut f) = std::fs::File::create(&c.report) {
            let _ = writeln!(f, "Vela {}", crate::protocol::VERSION);
        }
        c.log("start");
        Ok(Some(c))
    }
    pub fn start(&self, b: &Browser) {
        self.log("interface");
        let extension_test = include_str!("../tests/extensions.js");
        #[cfg(feature = "ui-test")]
        let extension_test = if self.store {
            include_str!("../tests/store.js")
        } else {
            extension_test
        };
        let js = format!(
            "({})({},{},{},{});",
            include_str!("../tests/check.js"),
            json!({"online":self.online,"tor":self.tor,"proxy":self.proxy.is_some(),"extensions":self.extensions,"search":self.search,"localModel":self.local_model,"localSite":self.local_site,"base":self.base,"restarting":self.restarting,"linux":cfg!(target_os="linux"),"windows":cfg!(windows)}),
            include_str!("../tests/assistant.js"),
            include_str!("../tests/wallet.js"),
            extension_test
        );
        let _ = b.ui.evaluate_script(&js);
    }
    pub fn step(&mut self, s: &str, b: &mut Browser) -> Option<i32> {
        let s = crate::protocol::title(s);
        if !matches!(s.as_str(), "first-active" | "second-active") {
            self.log(&s)
        }
        match s.as_str() {
            "pass" => {
                self.finish(true, "done");
                Some(0)
            }
            "restart" if !self.online && !self.restarting => {
                self.restarting = true;
                let _ = b.ui.reload();
                None
            }
            #[cfg(windows)]
            "prompts-on" | "prompts-off" if !self.online => {
                // Settings is now a local tab. Check the native setting in all
                // open webviews, including the background one the user left.
                let ok = b.native_prompts_off() && b.password_prompts() == (s == "prompts-on");
                b.push(json!({"kind":"checked","ok":ok}));
                None
            }
            "proxy-retry" if self.proxy.is_some() => {
                if let Some(allow) = &self.proxy {
                    allow.store(true, Ordering::Release);
                    b.push(json!({"kind":"checked","ok":true}));
                }
                None
            }
            "tor-exit" if self.tor => {
                // A protected guest has page scripts disabled. Use the native
                // address here and the WebView's document title in check.js.
                let ok = b
                    .visible_view()
                    .and_then(|v| v.url().ok())
                    .is_some_and(|url| url.starts_with("https://check.torproject.org/"));
                b.push(json!({"kind":"checked","ok":ok}));
                None
            }
            #[cfg(windows)]
            "memory-low" | "memory-normal" => {
                let low = s == "memory-low";
                // The CLI test window stays hidden. Exercise the resize handler's
                // memory policy on both live panes and read each target back.
                b.set_minimized(low);
                b.push(json!({"kind":"checked","ok":b.pair_memory_target(low)}));
                None
            }
            "pair-active" => {
                b.push(json!({"kind":"checked","ok":b.page_count()==2&&b.pair_ready()}));
                None
            }
            "peek-active" => {
                b.push(json!({"kind":"checked","ok":b.page_count()==3&&b.visible_view().and_then(|v|v.url().ok()).is_some_and(|url|url.ends_with("/second"))}));
                None
            }
            "one-active" => {
                b.push(
                    json!({"kind":"checked","ok":b.page_count()==1&&b.visible_view().is_some()}),
                );
                None
            }
            "first-active" | "second-active" if !self.online => {
                let suffix = if s == "first-active" {
                    "/first"
                } else {
                    "/second"
                };
                let ok = b.page_count() == 2
                    && b.visible_view()
                        .and_then(|v| v.url().ok())
                        .is_some_and(|v| v == format!("{}{suffix}", self.base));
                b.push(json!({"kind":"checked","ok":ok}));
                None
            }
            step if !self.online && step.starts_with("form-") => {
                if let Some(view) = b.visible_view() {
                    let sender = b.sender();
                    let script =
                        format!("({})({})", include_str!("../tests/fields.js"), json!(step));
                    let _ = view.evaluate_script_with_callback(&script, move |value| {
                        send(&sender, Message::TestResult(value == "true"))
                    });
                }
                None
            }
            #[cfg(windows)]
            "extension-window" if !self.online => {
                if let Some(panel) = &b.extension_panel {
                    let sender = b.sender();
                    let _=panel.web.evaluate_script_with_callback(
                        "!!(document.body?.textContent.includes('Panel fixture') && window.ipc===undefined && chrome.runtime?.id)",
                        move|v|send(&sender,Message::TestResult(v=="true")));
                } else {
                    b.push(json!({"kind":"checked","ok":false}))
                }
                None
            }
            "extension-injected" | "extension-enabled" | "extension-absent" if !self.online => {
                if let Some(view) = b.visible_view() {
                    let sender = b.sender();
                    let test = if s == "extension-injected" {
                        "document.documentElement.dataset.velaInjected==='yes' && window.ipc===undefined"
                    } else if s == "extension-enabled" {
                        "document.documentElement.dataset.velaExample==='installed' && getComputedStyle(document.body).getPropertyValue('--vela-check').trim()==='ok' && window.ipc===undefined"
                    } else {
                        "!document.documentElement.dataset.velaInjected && !document.documentElement.dataset.velaExample && !getComputedStyle(document.body).getPropertyValue('--vela-check') && window.ipc===undefined"
                    };
                    let _ = view.evaluate_script_with_callback(test, move |v| {
                        send(&sender, Message::TestResult(v == "true"))
                    });
                }
                None
            }
            #[cfg(feature = "ui-test")]
            "store-consent" | "store-css" if self.store => {
                let Some(view) = b.visible_view() else {
                    b.push(json!({"kind":"checked","ok":false}));
                    return None;
                };
                let script = if s == "store-consent" {
                    // Only in the temporary UI-test profile. Decline optional
                    // cookies on the store's interstitial, if present.
                    r#"(()=>{
                        if(location.origin!=='https://consent.google.com')return false;
                        const next=new URL(location.href).searchParams.get('continue');
                        if(!next?.startsWith('https://chromewebstore.google.com/'))return false;
                        const button=[...document.querySelectorAll('button')].find(b=>
                            /^(Reject all|Отклонить вс[её]|Отказаться от всех|Alle ablehnen)$/i.test(b.innerText.trim()) && b.getClientRects().length);
                        if(!button)return false;
                        setTimeout(()=>button.click(),50);return true;
                    })()"#
                } else {
                    "location.origin==='https://news.ycombinator.com' && !window.ipc && getComputedStyle(document.body).backgroundColor==='rgb(23, 23, 23)'"
                };
                let sender = b.sender();
                let _ = view.evaluate_script_with_callback(script, move |v| {
                    send(&sender, Message::TestResult(v == "true"))
                });
                None
            }
            "probe" if !self.online => {
                let sender = b.sender();
                if let Some(view) = b.visible_view() {
                    let _=view.evaluate_script_with_callback("Boolean(document.querySelector('#field')?.value==='Vela-42' && window.scrollY>=300 && window.ipc===undefined)",move|val|{
                        send(&sender,Message::TestResult(val=="true"));
                    });
                }
                None
            }
            "prepare" if !self.online => {
                if let Some(view) = b.visible_view() {
                    let sender = b.sender();
                    let _=view.evaluate_script_with_callback("(()=>{let f=document.querySelector('#field');if(!f||window.ipc)return false;f.value='Vela-42';window.scrollTo(0,425);return window.scrollY>=300})()",move|val|{
                        send(&sender,Message::TestResult(val=="true"));
                    });
                }
                None
            }
            "cursor" | "clicked" | "sensitive" | "normal" | "change-choice" | "restore-choice"
            | "unchanged"
                if !self.online || self.local_site.is_some() =>
            {
                if let Some(view) = b.visible_view() {
                    let script = match s.as_str() {
                        "cursor" => "!!document.querySelector('[data-vela-assistant]')",
                        "clicked" => {
                            "document.querySelector('#route').dataset.count==='1'&&!document.querySelector('[data-vela-assistant]')"
                        }
                        "sensitive" => {
                            "(()=>{const x=document.createElement('input');x.type='password';x.id='sensitive';document.body.prepend(x);return true})()"
                        }
                        "normal" => {
                            "(()=>{document.querySelector('#sensitive')?.remove();return true})()"
                        }
                        "change-choice" => {
                            "(()=>{document.querySelector('#route').innerText='Другой маршрут';return true})()"
                        }
                        "restore-choice" => {
                            "(()=>{document.querySelector('#route').innerText='Показать маршрут';return true})()"
                        }
                        _ => {
                            "document.querySelector('#route').dataset.count==='0'&&!document.querySelector('[data-vela-assistant]')"
                        }
                    };
                    let sender = b.sender();
                    let _ = view.evaluate_script_with_callback(script, move |val| {
                        send(&sender, Message::TestResult(val == "true"))
                    });
                }
                None
            }
            "link" if !self.online => {
                if let Some(view) = b.visible_view() {
                    let _ = view.evaluate_script("document.querySelector('#link')?.click()");
                }
                None
            }
            "resized" => {
                b.host
                    .window
                    .set_inner_size(tao::dpi::LogicalSize::new(1024., 690.));
                None
            }
            "counts" => {
                b.push(
                    json!({"kind":"checked","ok":b.page_count()==1&&b.visible_view().is_some()}),
                );
                None
            }
            msg if msg.starts_with("fail") => {
                self.finish(false, "failure");
                Some(2)
            }
            _ => None,
        }
    }
    fn log(&self, s: &str) {
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.report)
        {
            let _ = writeln!(f, "{:5}ms {s}", self.started.elapsed().as_millis());
        }
    }
    pub fn finish(&self, success: bool, why: &str) {
        self.log(&format!("{} {why}", if success { "PASS" } else { "FAIL" }));
    }
}

// A closed test fixture. It initially refuses all destinations. After
// the error UI has appeared it serves one local document and never relays.
fn proxy_fixture(allow: Arc<AtomicBool>) -> std::io::Result<String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let address = listener.local_addr()?.to_string();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let allow = allow.clone();
            std::thread::spawn(move || -> std::io::Result<()> {
                stream.set_read_timeout(Some(Duration::from_secs(4)))?;
                let mut buf = [0; 512];
                stream.read_exact(&mut buf[..3])?;
                if buf[..3] != [5, 1, 0] {
                    return Ok(());
                }
                stream.write_all(&[5, 0])?;
                stream.read_exact(&mut buf[..5])?;
                let n = buf[4] as usize;
                if buf[..4] != [5, 1, 0, 3] {
                    return Ok(());
                }
                stream.read_exact(&mut buf[..n + 2])?;
                if !allow.load(Ordering::Acquire) || &buf[..n + 2] != b"retry.vela.example\x00\x50"
                {
                    return stream.write_all(&[5, 2, 0, 1, 0, 0, 0, 0, 0, 0]);
                }
                stream.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])?;
                let n = stream.read(&mut buf)?;
                if buf[..n].starts_with(b"GET /") {
                    let body = "<title>Proxy fixture loaded</title><script>document.title='Unexpected scripts'</script>";
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )?;
                }
                Ok(())
            });
        }
    });
    Ok(address)
}

pub fn serve() -> Result<String, Box<dyn Error>> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let base = format!("http://{}", listener.local_addr()?);
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let mut data = [0u8; 8192];
                let Ok(n) = stream.read(&mut data) else {
                    return;
                };
                if data[..n].starts_with(b"POST ") {
                    provider::handle(&mut stream, &data[..n]);
                    return;
                }
                let req = String::from_utf8_lossy(&data[..n]);
                let path = req
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .split('?')
                    .next()
                    .unwrap_or_default();
                if path == "/v1/models" {
                    let fixture = r#"{"data":[{"id":"vela-local"},{"id":"other-local"},{"id":"vela-local"},{"id":"unsupported model"}]}"#;
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{fixture}",
                        fixture.len()
                    );
                    return;
                }
                if path == "/redirect" {
                    let _=stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: /second\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    return;
                }
                let label = match path {
                    "/second" => "Second",
                    "/third" => "Third",
                    "/private" => "Private",
                    _ => "First",
                };
                let body = format!(
                    r#"<!doctype html><meta charset="utf-8"><title>Vela {label}</title>
                <style>body{{font:21px sans-serif;height:3000px;background:#d7eefc}}</style><h1>{label}</h1>
                <button id="route" data-count="0" onclick="this.dataset.count=Number(this.dataset.count)+1;document.title='Vela Route'">Показать маршрут</button>
                <span hidden>invisible-fixture</span><form><span>1234-hidden</span></form>
                <input id="field"><a id="link" href="/redirect">Follow</a>
                <a target="_blank" href="/third">New tab</a>
                <script>if(location.pathname==='/private')document.title+=' '+(localStorage.getItem('check')||'empty');
                if(location.pathname==='/first')localStorage.setItem('check','normal');</script>"#
                );
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            });
        }
    });
    Ok(base)
}
