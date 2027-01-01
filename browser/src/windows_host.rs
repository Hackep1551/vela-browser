//! WebView2-specific behavior. All COM objects belong to the UI apartment.
//! Event callbacks enqueue messages and never construct or switch WebViews inline.
use crate::{
    browser::{Message, Signal, Tx, send},
    protocol::Layout,
    shortcuts::shortcut,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{cell::Cell, rc::Rc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    Win32::{
        Foundation::HWND,
        Graphics::Gdi::*,
        UI::{
            Input::KeyboardAndMouse::{GetKeyState, VIRTUAL_KEY, VK_CONTROL, VK_MENU, VK_SHIFT},
            WindowsAndMessaging::{MB_ICONERROR, MessageBoxW},
        },
    },
    core::{BOOL, Interface, PWSTR, Result, w},
};
use wry::{WebView, WebViewExtWindows};

// Preserve the OS-managed caption, resize borders, system menu and Snap Layouts.
// On older systems DWM ignores unsupported caption attributes.
pub fn theme(window: &tao::window::Window, skin: crate::protocol::Skin, top: bool) {
    use crate::protocol::Skin;
    use tao::platform::windows::WindowExtWindows;
    use windows::Win32::Graphics::Dwm::*;
    let (strip, bar, text): (u32, u32, u32) = match skin {
        Skin::North => (0x0c1523, 0x111c2d, 0xf2f6ff),
        Skin::Dawn => (0xedeae5, 0xfffcf7, 0x223139),
        Skin::Orbit => (0x101015, 0x18181f, 0xf5f4ff),
    };
    let bgr = |rgb: u32| rgb.swap_bytes() >> 8;
    let hwnd = HWND(window.hwnd() as *mut _);
    let bg = bgr(if top { strip } else { bar });
    for (attr, value) in [
        (
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            u32::from(!matches!(skin, Skin::Dawn)),
        ),
        (DWMWA_CAPTION_COLOR, bg),
        (DWMWA_TEXT_COLOR, bgr(text)),
        (DWMWA_BORDER_COLOR, bg),
    ] {
        unsafe {
            let _ = DwmSetWindowAttribute(hwnd, attr, (&raw const value).cast(), 4);
        }
    }
}

pub fn retry_startup(err: &wry::Error) -> bool {
    use windows::Win32::Foundation::{E_ABORT, E_ACCESSDENIED, ERROR_INVALID_STATE};
    matches!(err, wry::Error::WebView2Error(webview2_com::Error::WindowsError(e))
        if ![ERROR_INVALID_STATE.to_hresult(), E_ABORT, E_ACCESSDENIED].contains(&e.code()))
}

pub fn startup_error() {
    unsafe {
        let _ = MessageBoxW(
            None,
            w!(
                "Не удалось запустить Vela. Проверьте, что установлен Microsoft Edge WebView2 Runtime и доступна папка профиля."
            ),
            w!("Vela"),
            MB_ICONERROR,
        );
    }
}

fn pressed(code: VIRTUAL_KEY) -> bool {
    unsafe { GetKeyState(i32::from(code.0)) < 0 }
}

fn load_error(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> Option<&'static str> {
    Some(match status {
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => {
            "Не удалось проверить сертификат сайта."
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => {
            "Адрес не найден. Проверьте название сайта и соединение."
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => "Проверьте подключение к интернету.",
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "Сайт не ответил вовремя.",
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE => "Сервер не отвечает.",
        _ => "Не удалось загрузить страницу.",
    })
}

pub fn shortcuts(view: &WebView, key: u64, tx: &Tx) -> Result<()> {
    let controller = view.controller();
    let mut tok = 0;
    unsafe {
        let sender = tx.clone();
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if !matches!(
                    kind,
                    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                ) {
                    return Ok(());
                }
                let mut vk = 0;
                args.VirtualKey(&mut vk)?;
                if vk == 0x1b && key != 0 {
                    send(&sender, Message::Page(key, Signal::Key("escape")));
                }
                if let Some(command) =
                    shortcut(vk, pressed(VK_CONTROL), pressed(VK_MENU), pressed(VK_SHIFT))
                {
                    args.SetHandled(true)?;
                    if command == "fullscreen" {
                        let mut status = COREWEBVIEW2_PHYSICAL_KEY_STATUS::default();
                        args.PhysicalKeyStatus(&mut status)?;
                        if status.WasKeyDown.as_bool() {
                            return Ok(());
                        }
                    }
                    send(&sender, Message::Page(key, Signal::Key(command)));
                }
                Ok(())
            })),
            &mut tok,
        )?;
    }
    Ok(())
}

pub fn attach(
    view: &WebView,
    key: u64,
    tx: &Tx,
    private: bool,
    tor: Option<bool>,
) -> crate::engine::Result<()> {
    let core = view.webview();
    let controller = view.controller();
    unsafe {
        if private {
            let mut actual = BOOL::default();
            core.cast::<ICoreWebView2_13>()?
                .Profile()?
                .IsInPrivateModeEnabled(&mut actual)?;
            if !actual.as_bool() {
                return Err("Private renderer unavailable".into());
            }
        }
        let settings = core.Settings()?;
        if tor.is_some() {
            settings.SetIsScriptEnabled(false)?;
            settings.SetAreDefaultContextMenusEnabled(false)?;
        }
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsStatusBarEnabled(true)?;
        if let Ok(v) = settings.cast::<ICoreWebView2Settings4>() {
            // Vela handles explicit consent for new logins. Do not create a
            // second copy in WebView2 or show two simultaneous prompts.
            v.SetIsPasswordAutosaveEnabled(false)?;
        }
        let mut tok = 0;
        shortcuts(view, key, tx)?;
        let sender = tx.clone();
        core.add_ContainsFullScreenElementChanged(
            &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |view, _| {
                if let Some(view) = view {
                    let mut active = BOOL::default();
                    view.ContainsFullScreenElement(&mut active)?;
                    send(
                        &sender,
                        Message::Page(key, Signal::Fullscreen(active.as_bool())),
                    );
                }
                Ok(())
            })),
            &mut tok,
        )?;
        let sender = tx.clone();
        controller.add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                send(&sender, Message::Page(key, Signal::Focus));
                Ok(())
            })),
            &mut tok,
        )?;

        let sender = tx.clone();
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |_, _| {
                send(&sender, Message::Page(key, Signal::Changed));
                Ok(())
            })),
            &mut tok,
        )?;
        let sender = tx.clone();
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |_, _| {
                send(&sender, Message::Page(key, Signal::Changed));
                Ok(())
            })),
            &mut tok,
        )?;
        // A second address can supersede a request before the first one completes.
        let navigation = Rc::new(Cell::new(0u64));
        let latest = navigation.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    latest.set(id);
                }
                Ok(())
            })),
            &mut tok,
        )?;
        let sender = tx.clone();
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if id != navigation.get() {
                        return Ok(());
                    }
                    let mut success = BOOL::default();
                    args.IsSuccess(&mut success)?;
                    let error = if success.as_bool() {
                        None
                    } else {
                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                        args.WebErrorStatus(&mut status)?;
                        if status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                            send(&sender, Message::Page(key, Signal::Canceled));
                            return Ok(());
                        }
                        load_error(status)
                    };
                    send(&sender, Message::Page(key, Signal::Finished(error)));
                }
                Ok(())
            })),
            &mut tok,
        )?;

        let sender = tx.clone();
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                    let mut initiated = BOOL::default();
                    args.IsUserInitiated(&mut initiated)?;
                    if initiated.as_bool() {
                        let mut uri = PWSTR::null();
                        args.Uri(&mut uri)?;
                        let raw = take_pwstr(uri);
                        if !private && let Some(url) = crate::engine::peek_url(&raw) {
                            send(&sender, Message::Page(key, Signal::Preview(url)));
                        } else if let Some(url) = crate::privacy::address(&raw, tor) {
                            send(
                                &sender,
                                Message::Page(
                                    key,
                                    Signal::Popup(url, pressed(VK_CONTROL) && !pressed(VK_SHIFT)),
                                ),
                            );
                        }
                    }
                }
                Ok(())
            })),
            &mut tok,
        )?;
        let sender = tx.clone();
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    args.ProcessFailedKind(&mut kind)?;
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        send(&sender, Message::Page(key, Signal::Crashed));
                    }
                }
                Ok(())
            })),
            &mut tok,
        )?;
        if let Ok(fav) = core.cast::<ICoreWebView2_15>() {
            let sender = tx.clone();
            fav.add_FaviconChanged(
                &FaviconChangedEventHandler::create(Box::new(move |view, _| {
                    let Some(view) = view else { return Ok(()) };
                    let sender = sender.clone();
                    // Only PNG bytes produced by the engine can become an image in the chrome.
                    let _ = view.cast::<ICoreWebView2_15>()?.GetFavicon(
                        COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                        &GetFaviconCompletedHandler::create(Box::new(move |status, stream| {
                            if status.is_ok()
                                && let Some(stream) = stream
                            {
                                let mut data = vec![0u8; 65537];
                                let mut count = 0;
                                if stream
                                    .Read(
                                        data.as_mut_ptr().cast(),
                                        data.len() as u32,
                                        Some(&mut count),
                                    )
                                    .is_ok()
                                    && (8..=65536).contains(&count)
                                    && data.starts_with(b"\x89PNG\r\n\x1a\n")
                                {
                                    let src = STANDARD.encode(&data[..count as usize]);
                                    send(&sender, Message::Page(key, Signal::Icon(src)));
                                }
                            }
                            Ok(())
                        })),
                    );
                    Ok(())
                })),
                &mut tok,
            )?;
        }
    }
    Ok(())
}

// Prefer the site's own dark palette. Chromium also adapts light-only
// content at paint time, without injecting CSS or inverting video frames.
pub fn dark_sites(view: &WebView, enabled: bool) {
    let _ = view.set_theme(if enabled {
        wry::Theme::Dark
    } else {
        wry::Theme::Auto
    });
    let params = if enabled {
        w!(r#"{"enabled":true}"#)
    } else {
        w!("{}")
    };
    unsafe {
        // Older runtimes may only support the profile preference above.
        let _ = view.webview().CallDevToolsProtocolMethod(
            w!("Emulation.setAutoDarkModeOverride"),
            params,
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
        );
    }
}

pub fn inactive(view: &WebView, idle: bool) {
    unsafe {
        if let Ok(engine) = view.webview().cast::<ICoreWebView2_19>() {
            let _ = engine.SetMemoryUsageTargetLevel(if idle {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            });
        }
    }
}

pub fn passwords(view: &WebView, enabled: bool) -> Result<()> {
    unsafe {
        view.webview()
            .Settings()?
            .cast::<ICoreWebView2Settings4>()?
            .SetIsPasswordAutosaveEnabled(enabled)?;
        if password_prompts_enabled(view)? != enabled {
            return Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_FAIL,
            ));
        }
        Ok(())
    }
}

pub fn password_prompts_enabled(view: &WebView) -> Result<bool> {
    unsafe {
        let mut enabled = BOOL::default();
        view.webview()
            .Settings()?
            .cast::<ICoreWebView2Settings4>()?
            .IsPasswordAutosaveEnabled(&mut enabled)?;
        Ok(enabled.as_bool())
    }
}

pub fn downloads(view: &WebView) -> Result<()> {
    unsafe {
        view.webview()
            .cast::<ICoreWebView2_9>()?
            .OpenDefaultDownloadDialog()
    }
}

pub fn clear_data(view: &WebView, tx: &Tx, logins: bool) -> Result<()> {
    let tx = tx.clone();
    unsafe {
        view.webview()
            .cast::<ICoreWebView2_13>()?
            .Profile()?
            .cast::<ICoreWebView2Profile2>()?
            .ClearBrowsingData(
                if logins {
                    COREWEBVIEW2_BROWSING_DATA_KINDS_PASSWORD_AUTOSAVE
                } else {
                    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE
                },
                &ClearBrowsingDataCompletedHandler::create(Box::new(move |status| {
                    send(
                        &tx,
                        Message::Cleared {
                            logins,
                            ok: status.is_ok(),
                        },
                    );
                    Ok(())
                })),
            )
    }
}

// Use the physical client size directly, including on fractional DPI displays.
pub fn fill_window(view: &WebView, window: &tao::window::Window) -> bool {
    let size = window.inner_size();
    if size.width == 0 || size.height == 0 {
        return true; // Minimized. Restore will deliver the new client size.
    }
    let bounds = wry::Rect {
        position: wry::dpi::PhysicalPosition::new(0, 0).into(),
        size: wry::dpi::PhysicalSize::new(size.width, size.height).into(),
    };
    view.set_bounds(bounds).is_ok() && clip(view, &Layout::default(), window.scale_factor())
}

// A native child normally covers DOM popovers. Clip just those portions so the
// rest of the document remains at the same size, scroll offset and zoom.
pub fn clip(view: &WebView, layout: &Layout, scale: f64) -> bool {
    let rect = layout.area;
    let px = |d: i32| (d as f64 * scale).round() as i32;
    unsafe {
        let mut hwnd = HWND::default();
        if view.controller().ParentWindow(&mut hwnd).is_err() || hwnd.is_invalid() {
            return false;
        }
        if layout.masks.is_empty() {
            return SetWindowRgn(hwnd, None, true) != 0;
        }
        let region = CreateRectRgn(0, 0, px(rect.w), px(rect.h));
        if region.is_invalid() {
            return false;
        }
        for m in &layout.masks {
            let mask = CreateRoundRectRgn(
                px(m.x - rect.x),
                px(m.y - rect.y),
                px(m.x - rect.x + m.w) + 1,
                px(m.y - rect.y + m.h) + 1,
                px(19),
                px(19),
            );
            if mask.is_invalid() {
                let _ = DeleteObject(region.into());
                return false;
            }
            let kind = CombineRgn(Some(region), Some(region), Some(mask), RGN_DIFF);
            let _ = DeleteObject(mask.into());
            if kind.0 == 0 {
                let _ = DeleteObject(region.into());
                return false;
            }
        }
        // A successful SetWindowRgn transfers ownership to the OS.
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return false;
        }
        true
    }
}
