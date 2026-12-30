//! Native GTK handlers keep keyboard navigation independent of the website.
use crate::{
    browser::{Message, Signal, Tx, send},
    shortcuts::shortcut,
};
use gtk::{gdk::ModifierType as Mods, glib::Propagation, prelude::*};
use std::{cell::Cell, rc::Rc};
use webkit2gtk::{LoadEvent, NetworkError, WebViewExt};
use wry::{WebView, WebViewExtUnix};

fn vk(name: &str) -> Option<u32> {
    Some(match name {
        "comma" => 0xbc,
        "F2" => 0x71,
        "F4" => 0x73,
        "F5" => 0x74,
        "F6" => 0x75,
        "Tab" | "ISO_Left_Tab" => 0x09,
        "Page_Up" => 0x21,
        "Page_Down" => 0x22,
        "Left" => 0x25,
        "Right" => 0x27,
        "Home" => 0x24,
        "plus" | "equal" | "KP_Add" => 0xbb,
        "minus" | "KP_Subtract" => 0xbd,
        "KP_0" => 0x60,
        _ if name.len() == 1 => name.as_bytes()[0].to_ascii_uppercase() as u32,
        _ => return None,
    })
}
pub fn shortcuts(view: &WebView, key: u64, tx: &Tx) {
    let sender = tx.clone();
    view.webview().connect_key_press_event(move |_, event| {
        let state = event.state();
        if key != 0
            && event
                .keyval()
                .name()
                .is_some_and(|s| s.as_str() == "Escape")
        {
            send(&sender, Message::Page(key, Signal::Key("escape")));
        }
        let code = event.keyval().name().and_then(|s| vk(&s));
        if let Some(cmd) = code.and_then(|v| {
            shortcut(
                v,
                state.contains(Mods::CONTROL_MASK),
                state.contains(Mods::MOD1_MASK),
                state.contains(Mods::SHIFT_MASK),
            )
        }) {
            send(&sender, Message::Page(key, Signal::Key(cmd)));
            return Propagation::Stop;
        }
        Propagation::Proceed
    });
}
pub fn attach(view: &WebView, key: u64, tx: &Tx) {
    shortcuts(view, key, tx);
    let web = view.webview();
    let sender = tx.clone();
    web.connect_focus_in_event(move |_, _| {
        send(&sender, Message::Page(key, Signal::Focus));
        Propagation::Proceed
    });
    let sender = tx.clone();
    web.connect_uri_notify(move |_| send(&sender, Message::Page(key, Signal::Changed)));
    let sender = tx.clone();
    web.connect_web_process_terminated(move |_, _| {
        send(&sender, Message::Page(key, Signal::Crashed))
    });
    // WebKit fires Finished even for a failed navigation. Remember the error until that point.
    let error = Rc::new(Cell::new(None));
    let canceled = Rc::new(Cell::new(false));
    let stopped = canceled.clone();
    let failed = error.clone();
    web.connect_load_failed(move |_, _, _, cause| {
        if cause.matches(NetworkError::Cancelled) {
            stopped.set(true);
            return false;
        }
        if failed.get().is_none() {
            failed.set(Some(
                "Не удалось открыть сайт. Проверьте адрес и подключение.",
            ));
        }
        true
    });
    let tls = error.clone();
    web.connect_load_failed_with_tls_errors(move |_, _, _, _| {
        tls.set(Some("Не удалось проверить сертификат сайта."));
        true
    });
    let sender = tx.clone();
    web.connect_load_changed(move |_, event| match event {
        LoadEvent::Started => {
            error.set(None);
            canceled.set(false);
        }
        LoadEvent::Finished if canceled.get() => {
            send(&sender, Message::Page(key, Signal::Canceled))
        }
        LoadEvent::Finished => send(&sender, Message::Page(key, Signal::Finished(error.take()))),
        _ => {}
    });
}
