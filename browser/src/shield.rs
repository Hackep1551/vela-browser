//! Small opt-in list for subresources. No DNS rewriting or local proxy.
//! Keep networks separate from extensions, and never filter a top-level page.
use std::sync::{
    RwLock,
    atomic::{AtomicU64, Ordering},
};

const NETWORKS: &[&str] = &[
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "googletagservices.com",
    "adservice.google.com",
    "google-analytics.com",
    "analytics.google.com",
    "ads.twitter.com",
    "analytics.twitter.com",
    "an.yandex.ru",
    "yandexadexchange.net",
    "mc.yandex.ru",
    "mc.yandex.com",
    "ads.vk.com",
    "ad.mail.ru",
    "ads.yahoo.com",
    "ads.linkedin.com",
    "ads.pubmatic.com",
    "adsrvr.org",
    "adnxs.com",
    "adform.net",
    "adroll.com",
    "adsafeprotected.com",
    "adzerk.net",
    "amazon-adsystem.com",
    "adsystem.com",
    "bidswitch.net",
    "casalemedia.com",
    "criteo.com",
    "criteo.net",
    "demdex.net",
    "everesttech.net",
    "hotjar.com",
    "hotjar.io",
    "moatads.com",
    "openx.net",
    "outbrain.com",
    "quantserve.com",
    "rubiconproject.com",
    "scorecardresearch.com",
    "serving-sys.com",
    "smartadserver.com",
    "taboola.com",
    "teads.tv",
    "zedo.com",
];
static STATE: RwLock<Option<Vec<String>>> = RwLock::new(None);
static REVISION: AtomicU64 = AtomicU64::new(0);
pub fn configure(enabled: bool, mut exceptions: Vec<String>) -> bool {
    if exceptions.len() > 128
        || exceptions.iter().any(|s| {
            s.is_empty()
                || s.len() > 253
                || s.starts_with('.')
                || s.ends_with('.')
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
        })
    {
        return false;
    }
    exceptions.iter_mut().for_each(|s| s.make_ascii_lowercase());
    let Ok(mut state) = STATE.write() else {
        return false;
    };
    let next = enabled.then_some(exceptions);
    if *state != next {
        *state = next;
        REVISION.fetch_add(1, Ordering::Relaxed);
    }
    true
}

#[cfg(any(windows, target_os = "android", test))]
fn matches(domain: &str, site: &str, exceptions: &[String]) -> bool {
    let site = site.trim_end_matches('.');
    let domain = domain.trim_end_matches('.');
    if site.is_empty() || site == domain || exceptions.iter().any(|s| site.eq_ignore_ascii_case(s))
    {
        return false;
    }
    NETWORKS.iter().any(|d| {
        let belongs =
            |host: &str| host == *d || host.strip_suffix(d).is_some_and(|s| s.ends_with('.'));
        belongs(domain) && !belongs(site)
    })
}
#[cfg(any(windows, target_os = "android"))]
pub fn blocks(domain: &str, site: &str) -> bool {
    STATE
        .read()
        .ok()
        .is_some_and(|s| s.as_ref().is_some_and(|ex| matches(domain, site, ex)))
}
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn webkit(exceptions: &[String]) -> String {
    let rules = NETWORKS
        .iter()
        .map(|name| {
            let mut skip = exceptions.to_vec();
            skip.push(format!("*{name}"));
            serde_json::json!({"trigger":{
           "url-filter":format!("^https?://([^/]+\\.)?{}[:/]",name.replace('.', "\\.")),
           "unless-domain":skip,
           "resource-type":["image","style-sheet","script","font","media","raw"]
        },"action":{"type":"block"}})
        })
        .collect::<Vec<_>>();
    serde_json::Value::Array(rules).to_string()
}

#[cfg(windows)]
#[derive(Default)]
pub struct Filter(Option<i64>);
#[cfg(windows)]
impl Filter {
    pub fn apply(&mut self, view: &wry::WebView) {
        use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
        use windows::core::{HSTRING, Interface, PWSTR, w};
        use wry::WebViewExtWindows;
        let enabled = STATE.read().is_ok_and(|s| s.is_some());
        if self.0.is_some() == enabled {
            return;
        }
        let core = view.webview();
        // The narrow URL filters avoid crossing into Rust on unrelated
        // requests. Check the actual URL and top-level host in the callback.
        let filters = |add: bool| unsafe {
            for host in NETWORKS {
                for prefix in ["", "*."] {
                    let pattern = HSTRING::from(format!("*://{prefix}{host}*/*"));
                    if add {
                        let _ = core.AddWebResourceRequestedFilter(
                            &pattern,
                            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        );
                    } else {
                        let _ = core.RemoveWebResourceRequestedFilter(
                            &pattern,
                            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        );
                    }
                }
            }
        };
        unsafe {
            if let Some(token) = self.0.take() {
                filters(false);
                let _ = core.remove_WebResourceRequested(token);
                return;
            }
            let mut token = 0i64;
            let handler =
                WebResourceRequestedEventHandler::create(Box::new(move |sender, args| {
                    let (Some(core), Some(event)) = (sender, args) else {
                        return Ok(());
                    };
                    let mut kind = COREWEBVIEW2_WEB_RESOURCE_CONTEXT::default();
                    event.ResourceContext(&mut kind)?;
                    if kind == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
                        return Ok(());
                    }
                    let mut url = PWSTR::null();
                    let mut site = PWSTR::null();
                    event.Request()?.Uri(&mut url)?;
                    let url = take_pwstr(url);
                    core.Source(&mut site)?;
                    let site = take_pwstr(site);
                    if let (Ok(url), Ok(site)) = (url::Url::parse(&url), url::Url::parse(&site))
                        && blocks(
                            url.host_str().unwrap_or_default(),
                            site.host_str().unwrap_or_default(),
                        )
                    {
                        let env = core.cast::<ICoreWebView2_2>()?.Environment()?;
                        let response = env.CreateWebResourceResponse(
                            None,
                            204,
                            w!("No Content"),
                            w!("Cache-Control: no-store"),
                        )?;
                        event.SetResponse(&response)?;
                    }
                    Ok(())
                }));
            if core.add_WebResourceRequested(&handler, &mut token).is_err() {
                return;
            }
            filters(true);
            self.0 = Some(token);
        }
    }
}
#[cfg(target_os = "linux")]
#[derive(Default)]
pub struct Filter(bool);
#[cfg(target_os = "linux")]
impl Filter {
    pub fn apply(&mut self, view: &wry::WebView) {
        use gtk::{
            gio,
            glib::{self, translate::ToGlibPtr},
        };
        use webkit2gtk::{UserContentManager, UserContentManagerExt, WebViewExt, ffi};
        use wry::WebViewExtUnix;
        struct Work(UserContentManager, u64);
        unsafe extern "C" fn done(
            source: *mut glib::gobject_ffi::GObject,
            result: *mut gio::ffi::GAsyncResult,
            data: glib::ffi::gpointer,
        ) {
            unsafe {
                let work = Box::from_raw(data.cast::<Work>());
                let mut error = std::ptr::null_mut();
                let filter = ffi::webkit_user_content_filter_store_save_finish(
                    source.cast(),
                    result,
                    &mut error,
                );
                if !error.is_null() {
                    glib::ffi::g_error_free(error);
                }
                if !filter.is_null() {
                    if REVISION.load(Ordering::Relaxed) == work.1 {
                        ffi::webkit_user_content_manager_add_filter(
                            work.0.to_glib_none().0,
                            filter,
                        );
                    }
                    ffi::webkit_user_content_filter_unref(filter);
                }
            }
        }
        let Some(manager) = view.webview().user_content_manager() else {
            return;
        };
        if self.0 {
            manager.remove_filter_by_id("VelaShield");
            self.0 = false;
        }
        let Ok(guard) = STATE.read() else {
            return;
        };
        let Some(list) = guard.as_ref() else {
            return;
        };
        let bytes = glib::Bytes::from_owned(webkit(list).into_bytes());
        let folder = glib::user_cache_dir().join("vela/content-filter");
        if std::fs::create_dir_all(&folder).is_err() {
            return;
        }
        let Ok(path) = std::ffi::CString::new(folder.as_os_str().as_encoded_bytes()) else {
            return;
        };
        unsafe {
            let store = ffi::webkit_user_content_filter_store_new(path.as_ptr());
            if store.is_null() {
                return;
            }
            let work = Box::new(Work(manager, REVISION.load(Ordering::Relaxed)));
            ffi::webkit_user_content_filter_store_save(
                store,
                c"VelaShield".as_ptr(),
                bytes.to_glib_none().0,
                std::ptr::null_mut(),
                Some(done),
                Box::into_raw(work).cast(),
            );
            glib::gobject_ffi::g_object_unref(store.cast());
            self.0 = true;
        }
    }
}

#[cfg(target_os = "macos")]
#[derive(Default)]
pub struct Filter(
    std::rc::Rc<std::cell::RefCell<Option<objc2::rc::Retained<objc2_web_kit::WKContentRuleList>>>>,
);
#[cfg(target_os = "macos")]
impl Filter {
    pub fn apply(&mut self, view: &wry::WebView) {
        use objc2::MainThreadMarker;
        use objc2_foundation::{NSError, NSString};
        use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore};
        use wry::WebViewExtMacOS;
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        unsafe {
            let manager = view.manager();
            if let Some(last) = self.0.borrow_mut().take() {
                manager.removeContentRuleList(&last);
            }
            let Ok(guard) = STATE.read() else {
                return;
            };
            let Some(list) = guard.as_ref() else {
                return;
            };
            let Some(store) = WKContentRuleListStore::defaultStore(mtm) else {
                return;
            };
            let revision = REVISION.load(Ordering::Relaxed);
            let current = self.0.clone();
            let block =
                block2::RcBlock::new(move |ptr: *mut WKContentRuleList, _error: *mut NSError| {
                    if REVISION.load(Ordering::Relaxed) == revision
                        && let Some(rule) = objc2::rc::Retained::retain(ptr)
                    {
                        manager.addContentRuleList(&rule);
                        *current.borrow_mut() = Some(rule);
                    }
                });
            store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
                Some(&NSString::from_str("VelaShield")),
                Some(&NSString::from_str(&webkit(list))),
                Some(&block),
            );
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn domains_and_exceptions() {
        assert!(matches("a.doubleclick.net", "example.org", &[]));
        assert!(!matches("notdoubleclick.net", "example.org", &[]));
        assert!(!matches("doubleclick.net.evil.example", "example.org", &[]));
        assert!(!matches(
            "ads.doubleclick.net",
            "example.org",
            &["example.org".into()]
        ));
        assert!(!matches("ads.doubleclick.net", "doubleclick.net", &[]));
        let rules: Vec<serde_json::Value> =
            serde_json::from_str(&webkit(&["example.org".into()])).unwrap();
        assert_eq!(rules.len(), NETWORKS.len());
        assert!(
            rules
                .iter()
                .all(|r| r["trigger"]["unless-domain"][0] == "example.org")
        );
    }
}
