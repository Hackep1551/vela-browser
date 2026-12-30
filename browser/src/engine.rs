#[cfg(windows)]
use crate::windows_host;
use crate::{
    browser::{Message, Signal, Tx, send},
    privacy::{self, Endpoint},
    protocol::{Area, Layout, title},
};
use std::{error::Error, path::PathBuf};
use tao::window::Window;
use wry::{PageLoadEvent, WebContext, WebView, WebViewBuilder};

// Same trust level as a popup. Never route this URL to navigation, the
// privileged UI protocol or an external application.
pub fn peek_url(url: &str) -> Option<String> {
    let encoded = url.strip_prefix("https://vela.browser/peek?")?;
    if encoded.len() > 3 * crate::protocol::MAX_URL {
        return None;
    }
    if encoded.contains(['&', '=', '#']) {
        return None;
    }
    let (value, _) = url::form_urlencoded::parse(encoded.as_bytes()).next()?;
    crate::protocol::web_url(&value)
}

pub type Result<T> = std::result::Result<T, Box<dyn Error>>;

// All WebViews are siblings attached to the same native top level.
pub struct Host {
    pub window: Window,
    #[cfg(target_os = "linux")]
    fixed: gtk::Fixed,
}
impl Host {
    pub fn new(window: Window) -> Self {
        #[cfg(target_os = "linux")]
        let fixed = {
            use gtk::prelude::*;
            use tao::platform::unix::WindowExtUnix;
            let fixed = gtk::Fixed::new();
            // Overlay children do not dictate the minimum window size. Otherwise the
            // largest previous webview size prevents shrinking a GTK window.
            let overlay = gtk::Overlay::new();
            overlay.add(&gtk::DrawingArea::new());
            overlay.add_overlay(&fixed);
            window
                .default_vbox()
                .expect("GTK container")
                .pack_start(&overlay, true, true, 0);
            overlay.show_all();
            fixed
        };
        Self {
            window,
            #[cfg(target_os = "linux")]
            fixed,
        }
    }
    pub fn full(&self) -> Area {
        let size = self
            .window
            .inner_size()
            .to_logical::<u32>(self.window.scale_factor());
        Area {
            x: 0,
            y: 0,
            w: size.width.max(1) as i32,
            h: size.height.max(1) as i32,
        }
    }
    pub fn build<'a>(&'a self, builder: WebViewBuilder<'a>) -> wry::Result<WebView> {
        #[cfg(target_os = "linux")]
        {
            use wry::WebViewBuilderExtUnix;
            builder.build_gtk(&self.fixed)
        }
        #[cfg(not(target_os = "linux"))]
        builder.build_as_child(&self.window)
    }
}

#[cfg(windows)]
struct ProtectedEngine {
    port: u16,
    context: WebContext,
    env: Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment>,
    _folder: tempfile::TempDir,
}

pub struct Engines {
    #[cfg(windows)]
    protected: Option<ProtectedEngine>,
    context: WebContext,
    #[cfg(windows)]
    private_context: WebContext,
    #[cfg(windows)]
    private_env: Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment>,
    #[cfg(windows)]
    env: Option<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment>,
}
impl Engines {
    pub fn new(path: PathBuf) -> Self {
        Self {
            #[cfg(windows)]
            private_context: WebContext::new(Some(path.with_file_name("PrivateSites"))),
            #[cfg(windows)]
            private_env: None,
            #[cfg(windows)]
            protected: None,
            context: WebContext::new(Some(path)),
            #[cfg(windows)]
            env: None,
        }
    }
    pub fn release_protected(&mut self) {
        #[cfg(windows)]
        {
            self.protected = None;
        }
    }
    pub fn make(
        &mut self,
        host: &Host,
        tx: &Tx,
        key: u64,
        private: bool,
        testing: bool,
        endpoint: Option<&Endpoint>,
    ) -> Result<WebView> {
        if endpoint.is_some() && (!private || !privacy::supported()) {
            return Err("Protected renderer unavailable".into());
        }
        let tor = endpoint.map(|e| e.tor);
        let nav = tx.clone();
        let loads = tx.clone();
        let names = tx.clone();
        let downloads = tx.clone();
        #[cfg(windows)]
        let (context, env) = if let Some(e) = endpoint {
            if self.protected.as_ref().is_none_or(|v| v.port != e.port) {
                let folder = tempfile::Builder::new().prefix("Vela-Web-").tempdir()?;
                self.protected = Some(ProtectedEngine {
                    port: e.port,
                    context: WebContext::new(Some(folder.path().to_owned())),
                    env: None,
                    _folder: folder,
                });
            }
            let secure = self.protected.as_mut().expect("created context");
            (&mut secure.context, &mut secure.env)
        } else if private {
            (&mut self.private_context, &mut self.private_env)
        } else {
            (&mut self.context, &mut self.env)
        };
        #[cfg(not(windows))]
        let context = &mut self.context;
        let builder = WebViewBuilder::new_with_web_context(context)
            .with_bounds(
                Area {
                    x: 0,
                    y: 94,
                    w: host.full().w,
                    h: (host.full().h - 94).max(1),
                }
                .rect(),
            )
            .with_visible(false)
            .with_focused(false)
            .with_incognito(private)
            .with_devtools(false)
            .with_hotkeys_zoom(true)
            .with_back_forward_navigation_gestures(true)
            .with_general_autofill_enabled(false)
            .with_navigation_handler(move |url| {
                if url == "about:blank" {
                    return true;
                }
                if tor.is_some() && url == privacy::TEST_URL {
                    return true;
                }
                let ok = privacy::address(&url, tor).is_some();
                send(
                    &nav,
                    Message::Page(
                        key,
                        if ok {
                            Signal::Starting(url)
                        } else {
                            Signal::Blocked
                        },
                    ),
                );
                ok
            })
            .with_document_title_changed_handler(move |s| {
                send(&names, Message::Page(key, Signal::Title(title(&s))))
            })
            .with_on_page_load_handler(move |event, _| match event {
                PageLoadEvent::Started => send(&loads, Message::Page(key, Signal::Changed)),
                #[cfg(not(any(windows, target_os = "linux")))]
                PageLoadEvent::Finished => send(&loads, Message::Page(key, Signal::Finished(None))),
                #[cfg(any(windows, target_os = "linux"))]
                PageLoadEvent::Finished => {}
            })
            .with_download_completed_handler(move |_, path, ok| {
                let name = path
                    .as_deref()
                    .and_then(|p| p.file_name())
                    .map(|s| title(&s.to_string_lossy()))
                    .unwrap_or_else(|| "Файл".into());
                send(&downloads, Message::Page(key, Signal::Download(name, ok)));
            });
        let builder = if let Some(endpoint) = endpoint {
            let builder = builder
                .with_javascript_disabled()
                .with_download_started_handler(|_, _| false);
            #[cfg(windows)]
            {
                use wry::WebViewBuilderExtWindows;
                builder.with_additional_browser_args(format!(
                    "--proxy-server=socks5://127.0.0.1:{} --proxy-bypass-list=<-loopback> --host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE 127.0.0.1\" --disable-quic --disable-background-networking --disable-dns-prefetch --force-webrtc-ip-handling-policy=disable_non_proxied_udp --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,NetworkPrediction",
                    endpoint.port
                ))
            }
            #[cfg(not(windows))]
            {
                builder.with_proxy_config(wry::ProxyConfig::Socks5(wry::ProxyEndpoint {
                    host: "127.0.0.1".into(),
                    port: endpoint.port.to_string(),
                }))
            }
        } else if private {
            builder
        } else {
            builder
                .with_initialization_script_for_main_only(crate::forms::watch(testing), true)
                .with_initialization_script_for_main_only(
                    include_str!("../ui/peek.js").to_owned(),
                    true,
                )
        };
        // No web message handler or application protocol on untrusted pages.
        #[cfg(not(windows))]
        let builder = {
            let pop = tx.clone();
            builder.with_new_window_req_handler(move |url, _| {
                if !private && let Some(url) = peek_url(&url) {
                    send(&pop, Message::Page(key, Signal::Preview(url)));
                } else if let Some(url) = privacy::address(&url, tor) {
                    send(&pop, Message::Page(key, Signal::Popup(url, false)));
                }
                wry::NewWindowResponse::Deny
            })
        };
        #[cfg(windows)]
        let builder = {
            use wry::WebViewBuilderExtWindows;
            let builder = builder.with_browser_extensions_enabled(!private);
            match &*env {
                Some(env) => builder.with_environment(env.clone()),
                None => builder,
            }
        };
        let view = host.build(builder)?;
        #[cfg(windows)]
        {
            use wry::WebViewExtWindows;
            if env.is_none() {
                *env = Some(view.environment())
            }
            windows_host::attach(&view, key, tx, private, tor)?;
        }
        #[cfg(target_os = "linux")]
        {
            if endpoint.is_some() {
                use webkit2gtk::{SettingsExt, WebViewExt};
                use wry::WebViewExtUnix;
                let settings = view.webview().settings().ok_or("No WebKit settings")?;
                settings.set_enable_javascript(false);
                settings.set_enable_webrtc(false);
                settings.set_enable_media_stream(false);
                #[allow(deprecated)]
                settings.set_enable_dns_prefetching(false);
            }
            crate::linux_host::attach(&view, key, tx);
        }
        Ok(view)
    }
}

pub fn place(view: &WebView, layout: &Layout, scale: f64) -> bool {
    let area = layout.area;
    #[cfg(not(windows))]
    let area = {
        let _ = scale;
        layout
            .masks
            .iter()
            .fold(area, |rect, mask| rect.avoid(*mask))
    };
    if area.w < 60 || area.h < 40 || view.set_bounds(area.rect()).is_err() {
        return false;
    }
    #[cfg(windows)]
    if !windows_host::clip(view, layout, scale) {
        return false;
    }
    true
}

pub fn stop(view: &WebView) {
    #[cfg(windows)]
    {
        use wry::WebViewExtWindows;
        // WebView2 COM calls run only on the UI thread that owns the controller.
        unsafe {
            let _ = view.webview().Stop();
        }
    }
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::WebViewExt;
        use wry::WebViewExtUnix;
        view.webview().stop_loading();
    }
    #[cfg(target_os = "macos")]
    let _ = view.evaluate_script("window.stop()");
}
