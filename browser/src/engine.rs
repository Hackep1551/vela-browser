#[cfg(windows)]
use crate::windows_host;
use crate::{
    browser::{Message, Signal, Tx, send},
    protocol::{Area, Layout, title, web_url},
};
use std::{error::Error, path::PathBuf};
use tao::window::Window;
use wry::{PageLoadEvent, WebContext, WebView, WebViewBuilder};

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

pub struct Engines {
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
            context: WebContext::new(Some(path)),
            #[cfg(windows)]
            env: None,
        }
    }
    pub fn make(
        &mut self,
        host: &Host,
        tx: &Tx,
        key: u64,
        private: bool,
        testing: bool,
    ) -> Result<WebView> {
        let nav = tx.clone();
        let loads = tx.clone();
        let names = tx.clone();
        let downloads = tx.clone();
        #[cfg(windows)]
        let context = if private {
            &mut self.private_context
        } else {
            &mut self.context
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
                let ok = web_url(&url).is_some();
                send(
                    &nav,
                    Message::Page(
                        key,
                        if ok {
                            Signal::Starting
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
        let builder = if private {
            builder
        } else {
            builder.with_initialization_script_for_main_only(crate::forms::watch(testing), true)
        };
        // No web message handler or application protocol on untrusted pages.
        #[cfg(not(windows))]
        let builder = {
            let pop = tx.clone();
            builder.with_new_window_req_handler(move |url, _| {
                if let Some(url) = web_url(&url) {
                    send(&pop, Message::Page(key, Signal::Popup(url, false)));
                }
                wry::NewWindowResponse::Deny
            })
        };
        #[cfg(windows)]
        let builder = {
            use wry::WebViewBuilderExtWindows;
            let builder = builder.with_browser_extensions_enabled(!private);
            match if private {
                &self.private_env
            } else {
                &self.env
            } {
                Some(env) => builder.with_environment(env.clone()),
                None => builder,
            }
        };
        let view = host.build(builder)?;
        #[cfg(windows)]
        {
            use wry::WebViewExtWindows;
            let env = if private {
                &mut self.private_env
            } else {
                &mut self.env
            };
            if env.is_none() {
                *env = Some(view.environment())
            }
            windows_host::attach(&view, key, tx, private)?;
        }
        #[cfg(target_os = "linux")]
        crate::linux_host::attach(&view, key, tx);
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
