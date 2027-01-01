#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod assistant;
mod browser;
mod checks;
mod devices;
mod engine;
mod extensions;
mod forms;
#[cfg(any(windows, test))]
mod fullscreen;
mod guide;
mod installer;
#[cfg(target_os = "linux")]
mod linux_host;
#[cfg(target_os = "macos")]
mod mac_menu;
mod platform_update;
mod privacy;
mod protocol;
mod secrets;
mod shield;
#[cfg(any(windows, target_os = "linux", test))]
mod shortcuts;
mod suggestions;
mod updates;
#[cfg(not(windows))]
mod user_scripts;
mod vault_store;
mod wallet;
#[cfg(windows)]
mod windows_host;

use browser::{Browser, Message, send};
use checks::Check;
use protocol::{START, internal};
use std::{borrow::Cow, error::Error, path::PathBuf, time::Instant};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Icon, WindowBuilder},
};
use wry::{WebContext, WebViewBuilder, http::Response};

const DOCUMENT: &[u8] = include_bytes!("../ui/vela.html");

fn main() {
    if let Err(err) = run() {
        eprintln!("Vela: {err}");
        #[cfg(windows)]
        if !std::env::args_os().any(|arg| arg.to_string_lossy().starts_with("--check")) {
            windows_host::startup_error();
        }
        std::process::exit(1);
    }
}

fn data_root() -> Result<PathBuf, Box<dyn Error>> {
    if cfg!(feature = "ui-test") {
        return Ok(std::env::temp_dir().join("Vela-UITest-04"));
    }
    let env = |key| {
        std::env::var_os(key)
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
    };
    let home = || env("HOME");
    let dir = if cfg!(windows) {
        env("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        home().map(|dir| dir.join("Library/Application Support"))
    } else {
        env("XDG_DATA_HOME").or_else(|| home().map(|dir| dir.join(".local/share")))
    };
    Ok(dir
        .filter(|dir| dir.is_absolute())
        .ok_or("Profile path unavailable")?
        .join("VelaBrowser"))
}

fn build_interface(
    host: &engine::Host,
    root: &std::path::Path,
    tx: browser::Tx,
) -> wry::Result<(wry::WebView, WebContext)> {
    let mut interface = WebContext::new(Some(root.join("Interface")));
    let builder = WebViewBuilder::new_with_web_context(&mut interface)
        .with_background_color((16, 25, 37, 255))
        .with_devtools(false)
        .with_focused(true)
        .with_hotkeys_zoom(false)
        .with_general_autofill_enabled(false)
        .with_custom_protocol("vela".into(), |_id, req| {
            let root = req.uri().path() == "/" && req.method() == wry::http::Method::GET;
            let body: &'static [u8] = if root { DOCUMENT } else { &[] };
            Response::builder()
                .status(if root { 200 } else { 404 })
                .header("Content-Type", "text/html; charset=utf-8")
                .header("Cache-Control", "no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(Cow::Borrowed(body))
                .expect("static browser UI")
        })
        .with_navigation_handler(|url| internal(&url) || url == "about:blank")
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_permission_handler(|_| wry::PermissionResponse::Deny)
        .with_ipc_handler(move |req| {
            if internal(&req.uri().to_string())
                && let Some(cmd) = protocol::parse(req.body())
            {
                send(&tx, Message::Command(cmd));
            }
        })
        .with_url(START);
    #[cfg(windows)]
    let builder = {
        use wry::WebViewBuilderExtWindows;
        builder
            .with_browser_accelerator_keys(false)
            .with_default_context_menus(false)
            .with_https_scheme(true)
    };
    let ui = host.build(builder.with_bounds(host.full().rect()))?;
    Ok((ui, interface))
}

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    platform_update::finish(&args);
    let mut check = Check::from_args(&args)?;
    let root = match &check {
        Some(check) => check.root.clone(),
        None => data_root()?,
    };
    let url = if check.is_none() {
        args.iter().find_map(|url| protocol::web_url(url))
    } else {
        None
    };
    #[cfg(feature = "ui-test")]
    let url = if check.is_none() && url.is_none() {
        Some(format!("{}/first", checks::serve()?))
    } else {
        url
    };
    for sub in ["Interface", "Sites"] {
        std::fs::create_dir_all(root.join(sub))?;
    }
    let event_loop = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    #[cfg(target_os = "macos")]
    let menu = mac_menu::install(proxy.clone());
    let icon = Icon::from_rgba(include_bytes!("../../assets/app.rgba").to_vec(), 64, 64)?;
    let (w, h) = event_loop
        .primary_monitor()
        .map(|m| {
            let size = m.size().to_logical::<f64>(m.scale_factor());
            (
                (size.width * 0.91).min(1620.0),
                (size.height * 0.85).min(1020.0),
            )
        })
        .unwrap_or((1280., 800.));
    let builder = WindowBuilder::new();
    #[cfg(target_os = "macos")]
    let builder = {
        use tao::platform::macos::WindowBuilderExtMacOS;
        builder
            .with_titlebar_transparent(true)
            .with_title_hidden(true)
            .with_fullsize_content_view(true)
    };
    #[cfg(not(target_os = "macos"))]
    let builder = builder.with_decorations(false);
    #[cfg(windows)]
    let builder = {
        use tao::platform::windows::WindowBuilderExtWindows;
        builder.with_undecorated_shadow(true)
    };
    let window = builder
        .with_title("Vela")
        .with_visible(false)
        .with_window_icon(Some(icon))
        .with_inner_size(if check.is_some() {
            LogicalSize::new(1250., 810.)
        } else {
            LogicalSize::new(w, h)
        })
        .with_min_inner_size(LogicalSize::new(540., 420.))
        .build(&event_loop)?;
    let host = engine::Host::new(window);
    // Read saved settings and extension manifests while WebView2 starts.
    // COM and all native window operations stay on the main thread.
    let testing = check.is_some();
    #[cfg(windows)]
    let profile_task = {
        let path = root.clone();
        std::thread::Builder::new()
            .name("vela-profile".into())
            .spawn(move || browser::Profile::load(path, testing))
            .ok()
    };
    let interface = build_interface(&host, &root, proxy.clone());
    #[cfg(windows)]
    let interface = match interface {
        Err(err) if windows_host::retry_startup(&err) => {
            // A previous WebView2 process may still be releasing the profile.
            // Recreate the environment once, never change the user's data directory.
            build_interface(&host, &root, proxy.clone())
        }
        result => result,
    };
    let (ui, interface) = interface?;
    #[cfg(windows)]
    {
        // The local connection form is never eligible for browser password saving.
        let _ = windows_host::passwords(&ui, false);
        windows_host::shortcuts(&ui, 0, &proxy)?;
    }
    #[cfg(target_os = "linux")]
    linux_host::shortcuts(&ui, 0, &proxy);
    #[cfg(windows)]
    let profile = match profile_task {
        Some(task) => task.join().map_err(|_| "Profile initialization failed")?,
        None => browser::Profile::load(root, testing),
    };
    #[cfg(not(windows))]
    let profile = browser::Profile::load(root, testing);
    let mut browser = Browser::new(host, ui, interface, profile, proxy, url);
    let mut closing = None;
    // The top-level window stays hidden until the local shell sends Ready.
    // Retry a stalled first navigation once, without reloading an active session.
    let mut startup = (cfg!(windows) && check.is_none())
        .then(|| Instant::now() + std::time::Duration::from_secs(5));
    #[cfg(windows)]
    let mut retried = false;
    event_loop.run(move |event, _target, flow| {
        #[cfg(target_os = "macos")]
        let _keep_menu_target = &menu;
        if matches!(event, Event::LoopDestroyed) {
            return;
        }
        if closing.is_some_and(|end| Instant::now() >= end) {
            *flow = ControlFlow::Exit;
            return;
        }
        #[cfg(windows)]
        if matches!(event, Event::MainEventsCleared)
            && closing.is_none()
            && startup.is_some_and(|end| Instant::now() >= end)
        {
            if retried || browser.ui.reload().is_err() {
                *flow = ControlFlow::ExitWithCode(1);
                windows_host::startup_error();
                return;
            }
            retried = true;
            startup = Some(Instant::now() + std::time::Duration::from_secs(10));
        }
        let route_deadline = browser.check_routes();
        *flow = closing
            .into_iter()
            .chain(startup)
            .chain(route_deadline)
            .chain(check.as_ref().map(|c| c.deadline))
            .min()
            .map(ControlFlow::WaitUntil)
            .unwrap_or(ControlFlow::Wait);
        if check.as_ref().is_some_and(|c| Instant::now() >= c.deadline) {
            if let Some(c) = &check {
                c.finish(false, "timeout");
            }
            *flow = ControlFlow::ExitWithCode(3);
            return;
        }
        match event {
            #[cfg(windows)]
            Event::WindowEvent {
                window_id, event, ..
            } if window_id != browser.host.window.id() => {
                if let Some(panel) = &browser.extension_panel
                    && panel.window.id() == window_id
                    && matches!(event, WindowEvent::CloseRequested)
                {
                    browser.extension_panel = None;
                }
            }
            #[cfg(windows)]
            Event::UserEvent(Message::ExtensionPanel(call, panel)) => {
                browser.open_extension(call, panel, _target)
            }
            Event::UserEvent(Message::Command(protocol::Command::Window {
                action: protocol::WindowAction::Close,
            }))
            | Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                startup = None;
                if closing.is_some() || check.is_some() {
                    *flow = ControlFlow::Exit;
                } else {
                    // Let the local shell commit debounced session edits. Never wait for a remote page.
                    let end = Instant::now() + std::time::Duration::from_millis(450);
                    closing = Some(end);
                    *flow = ControlFlow::WaitUntil(end);
                    browser.push(serde_json::json!({"kind":"closing"}));
                }
            }
            Event::UserEvent(Message::Command(protocol::Command::Flushed {}))
                if closing.is_some() =>
            {
                *flow = ControlFlow::Exit
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. },
                ..
            } => browser.resize(),
            Event::UserEvent(Message::Command(protocol::Command::Check { step })) => {
                if let Some(check) = check.as_mut()
                    && let Some(code) = check.step(&step, &mut browser)
                {
                    *flow = ControlFlow::ExitWithCode(code);
                }
            }
            Event::UserEvent(Message::Command(protocol::Command::Ready {})) => {
                startup = None;
                browser.ready();
                if let Some(check) = check.as_mut() {
                    check.start(&browser);
                }
            }
            Event::UserEvent(Message::Updated) => *flow = ControlFlow::Exit,
            Event::UserEvent(message) => browser.event(message),
            _ => {}
        }
    })
}
