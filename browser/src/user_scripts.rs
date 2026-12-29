//! Document-start scripts are installed on ordinary website views only.
//! Changing a package leaves the current document alone until the next load.
use crate::extensions::Script;
use wry::WebView;

#[cfg(target_os = "linux")]
#[derive(Default)]
pub struct UserScripts(Vec<webkit2gtk::UserScript>);

#[cfg(target_os = "linux")]
impl UserScripts {
    pub fn update(&mut self, view: &WebView, entries: &[Script<'_>]) {
        use webkit2gtk::{
            UserContentInjectedFrames, UserContentManagerExt, UserScript, UserScriptInjectionTime,
            WebViewExt,
        };
        use wry::WebViewExtUnix;
        let Some(manager) = view.webview().user_content_manager() else {
            return;
        };
        for old in self.0.drain(..) {
            manager.remove_script(&old)
        }
        for item in entries {
            let script = UserScript::for_world(
                item.code,
                UserContentInjectedFrames::AllFrames,
                UserScriptInjectionTime::Start,
                &format!("Vela_{}", item.id),
                &[],
                &[],
            );
            manager.add_script(&script);
            self.0.push(script);
        }
    }
}

#[cfg(target_os = "macos")]
#[derive(Default)]
pub struct UserScripts(
    Option<objc2::rc::Retained<objc2_foundation::NSArray<objc2_web_kit::WKUserScript>>>,
);

#[cfg(target_os = "macos")]
impl UserScripts {
    pub fn update(&mut self, view: &WebView, entries: &[Script<'_>]) {
        use objc2::{MainThreadMarker, MainThreadOnly};
        use objc2_foundation::NSString;
        use objc2_web_kit::{WKContentWorld, WKUserScript, WKUserScriptInjectionTime};
        use wry::WebViewExtMacOS;
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        if !objc2::available!(macos = 11.0) {
            return;
        }
        unsafe {
            let manager = view.manager();
            let originals = self.0.get_or_insert_with(|| manager.userScripts());
            manager.removeAllUserScripts();
            for script in originals.iter() {
                manager.addUserScript(&script)
            }
            for item in entries {
                let name = NSString::from_str(&format!("Vela_{}", item.id));
                let world = WKContentWorld::worldWithName(&name, mtm);
                let script =
                    WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                        WKUserScript::alloc(mtm),
                        &NSString::from_str(item.code),
                        WKUserScriptInjectionTime::AtDocumentStart,
                        false,
                        &world,
                    );
                manager.addUserScript(&script);
            }
        }
    }
}
