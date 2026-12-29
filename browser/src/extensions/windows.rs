//! The regular guest profile owns the Chromium extensions. A shell or private
//! WebView is never passed to this module. COM stays on the event loop thread.
use super::{Change, Effect, Error, Event, Manager, error, reply, save, valid_id};
use crate::browser::{Message, Tx, send};
use ::windows::core::{BOOL, HSTRING, Interface, PWSTR};
use serde_json::{Value, json};
use std::{path::PathBuf, result::Result};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use wry::{WebView, WebViewExtWindows};

const UNAVAILABLE: Error = "Нужен новый Microsoft Edge WebView2 Runtime с поддержкой расширений.";
const REJECTED: Error =
    "WebView2 не принял расширение. Проверьте manifest.json и совместимость с движком.";
const FAILED: Error = "WebView2 не смог изменить расширение. Обновите список и повторите попытку.";

#[derive(Debug)]
pub enum Op {
    List,
    Add(PathBuf),
    Enable(String, bool),
    Remove(String),
}

#[derive(Debug)]
pub struct Panel {
    pub id: String,
    pub name: String,
    pub file: String,
    pub options: bool,
}

#[derive(Debug)]
pub struct Installed {
    id: String,
    name: String,
    enabled: bool,
}

#[derive(Debug)]
pub enum ResultData {
    Listed(Vec<Installed>),
    Added(String),
    Done,
}

fn tell(tx: &Tx, call: u64, outcome: Result<ResultData, Error>) {
    send(tx, Message::Extensions(Event::Native { call, outcome }))
}

fn read(extension: &ICoreWebView2BrowserExtension) -> Result<Installed, Error> {
    unsafe {
        let mut value = PWSTR::null();
        extension.Id(&mut value).map_err(|_| FAILED)?;
        let id = take_pwstr(value);
        if !valid_id(&id) {
            return Err(FAILED);
        }
        let mut value = PWSTR::null();
        extension.Name(&mut value).map_err(|_| FAILED)?;
        let name = take_pwstr(value);
        let mut enabled = BOOL::default();
        extension.IsEnabled(&mut enabled).map_err(|_| FAILED)?;
        Ok(Installed {
            id,
            name,
            enabled: enabled.as_bool(),
        })
    }
}

fn operate(
    list: ICoreWebView2BrowserExtensionList,
    op: &Op,
    tx: &Tx,
    call: u64,
) -> Result<Option<ResultData>, Error> {
    unsafe {
        let mut count = 0;
        list.Count(&mut count).map_err(|_| FAILED)?;
        let mut all = Vec::new();
        for n in 0..count {
            let item = list.GetValueAtIndex(n).map_err(|_| FAILED)?;
            let info = read(&item)?;
            match op {
                Op::List => all.push(info),
                Op::Remove(id) if id == &info.id => {
                    let tx = tx.clone();
                    let done =
                        BrowserExtensionRemoveCompletedHandler::create(Box::new(move |status| {
                            tell(
                                &tx,
                                call,
                                status.map(|_| ResultData::Done).map_err(|_| FAILED),
                            );
                            Ok(())
                        }));
                    item.Remove(&done).map_err(|_| FAILED)?;
                    return Ok(None);
                }
                Op::Enable(id, value) if id == &info.id => {
                    let tx = tx.clone();
                    let done =
                        BrowserExtensionEnableCompletedHandler::create(Box::new(move |status| {
                            tell(
                                &tx,
                                call,
                                status.map(|_| ResultData::Done).map_err(|_| FAILED),
                            );
                            Ok(())
                        }));
                    item.Enable(*value, &done).map_err(|_| FAILED)?;
                    return Ok(None);
                }
                _ => (),
            }
        }
        if matches!(op, Op::List) {
            Ok(Some(ResultData::Listed(all)))
        } else if matches!(op, Op::Remove(_)) {
            // An extension removed by the runtime may still have a local record.
            Ok(Some(ResultData::Done))
        } else {
            Err(FAILED)
        }
    }
}

pub fn start(view: &WebView, tx: Tx, call: u64, op: Op) -> Result<(), Error> {
    unsafe {
        let profile: ICoreWebView2Profile7 = view
            .webview()
            .cast::<ICoreWebView2_13>()
            .and_then(|v| v.Profile())
            .and_then(|p| p.cast())
            .map_err(|_| UNAVAILABLE)?;
        if let Op::Add(folder) = op {
            let add = ProfileAddBrowserExtensionCompletedHandler::create(Box::new(
                move |status, extension| {
                    let result = status
                        .map_err(|_| REJECTED)
                        .and_then(|_| extension.ok_or(REJECTED))
                        .and_then(|e| read(&e))
                        .map(|item| ResultData::Added(item.id));
                    tell(&tx, call, result);
                    Ok(())
                },
            ));
            profile
                .AddBrowserExtension(&HSTRING::from(folder.as_path()), &add)
                .map_err(|_| REJECTED)
        } else {
            let get = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(
                move |status, list| {
                    let result = status
                        .map_err(|_| UNAVAILABLE)
                        .and_then(|_| list.ok_or(UNAVAILABLE))
                        .and_then(|items| operate(items, &op, &tx, call));
                    match result {
                        Ok(None) => (),
                        Ok(Some(result)) => tell(&tx, call, Ok(result)),
                        Err(err) => tell(&tx, call, Err(err)),
                    }
                    Ok(())
                },
            ));
            profile.GetBrowserExtensions(&get).map_err(|_| UNAVAILABLE)
        }
    }
}

impl Manager {
    pub(super) fn native(&mut self, call: u64, change: Change, op: Op) -> Effect {
        match &op {
            Op::Enable(id, _) | Op::Remove(id)
                if !self.records.values().any(|r| r.engine.as_ref() == Some(id)) =>
            {
                if matches!(op, Op::Remove(_))
                    && self.records.get(id).is_some_and(|r| r.engine.is_none())
                {
                    return match self.forget(id) {
                        Ok(()) => reply(call, Value::Null),
                        Err(reason) => Effect::Reply(error(call, reason)),
                    };
                }
                return Effect::Reply(error(call, FAILED));
            }
            _ => (),
        }
        self.busy = Some(call);
        self.change = Some(change);
        Effect::Native(call, op)
    }

    pub fn complete(&mut self, call: u64, result: Result<ResultData, Error>) -> Effect {
        if self.busy != Some(call) {
            return Effect::Pending;
        }
        self.busy = None;
        let Some(change) = self.change.take() else {
            return Effect::Reply(error(call, FAILED));
        };
        let result = match result {
            Ok(value) => value,
            Err(reason) => {
                if let Change::Install(key) = change {
                    let _ = self.forget(&key);
                }
                return Effect::Reply(error(call, reason));
            }
        };
        match (change, result) {
            (Change::List, ResultData::Listed(items)) => {
                let mut rows = vec![];
                for item in &items {
                    // Profiles include internal components such as the PDF viewer.
                    let Some(record) = self
                        .records
                        .values_mut()
                        .find(|r| r.engine.as_ref() == Some(&item.id))
                    else {
                        continue;
                    };
                    record.enabled = item.enabled;
                    let mut info = record.details.clone();
                    if info.name.starts_with("__MSG_") {
                        info.name = item.name.clone();
                    }
                    rows.push(json!({"info":info,"id":item.id,"enabled":item.enabled}));
                }
                for (key, record) in &self.records {
                    if !items
                        .iter()
                        .any(|item| Some(&item.id) == record.engine.as_ref())
                    {
                        rows.push(json!({"info":record.details,"id":record.engine.as_deref().unwrap_or(key),"enabled":false,"missing":true}));
                    }
                }
                return reply(call, Value::Array(rows));
            }
            (Change::Install(key), ResultData::Added(id)) => {
                if let Some(record) = self.records.get_mut(&key) {
                    record.engine = Some(id);
                    if let Err(reason) = save(&self.root.join(key), record) {
                        return Effect::Reply(error(call, reason));
                    }
                }
            }
            (Change::Set(id, enabled), ResultData::Done) => {
                if let Some(r) = self
                    .records
                    .values_mut()
                    .find(|r| r.engine.as_ref() == Some(&id))
                {
                    r.enabled = enabled;
                }
            }
            (Change::Remove(id), ResultData::Done) => {
                let key = self
                    .records
                    .iter()
                    .find(|(k, r)| r.engine.as_ref().map_or(*k == &id, |engine| *engine == id))
                    .map(|(k, _)| k.clone());
                if let Some(key) = key
                    && let Err(reason) = self.forget(&key)
                {
                    return Effect::Reply(error(call, reason));
                }
            }
            _ => return Effect::Reply(error(call, FAILED)),
        }
        reply(call, Value::Null)
    }
}

pub struct PanelView {
    pub web: WebView,
    pub window: tao::window::Window,
}

impl Panel {
    pub fn open(
        &self,
        view: &WebView,
        owner: &tao::window::Window,
        testing: bool,
        target: &tao::event_loop::EventLoopWindowTarget<Message>,
    ) -> crate::engine::Result<PanelView> {
        use tao::{
            dpi::LogicalSize,
            platform::windows::{WindowBuilderExtWindows, WindowExtWindows},
            window::WindowBuilder,
        };
        use wry::{WebViewBuilder, WebViewBuilderExtWindows};
        let (width, height) = if self.options {
            (780., 620.)
        } else {
            (420., 560.)
        };
        let window = WindowBuilder::new()
            .with_owner_window(owner.hwnd())
            .with_title(format!("Расширение · {} — Vela", self.name))
            .with_inner_size(LogicalSize::new(width, height))
            .with_visible(false)
            .build(target)?;
        let origin = format!("chrome-extension://{}/", self.id);
        let url = url::Url::parse(&origin)?.join(&self.file)?;
        if !url.as_str().starts_with(&origin) {
            return Err("Invalid extension URL".into());
        }
        let web = WebViewBuilder::new()
            .with_environment(view.environment())
            .with_browser_extensions_enabled(true)
            .with_url(url.as_str())
            .with_devtools(false)
            .with_general_autofill_enabled(false)
            .with_navigation_handler(move |url| url.starts_with(&origin) || url == "about:blank")
            .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
            .with_permission_handler(|_| wry::PermissionResponse::Deny)
            .with_download_started_handler(|_, _| false)
            .build(&window)?;
        if !testing {
            window.set_visible(true);
        }
        Ok(PanelView { web, window })
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Record, manifest::Details};
    use super::*;

    #[test]
    fn stale_profile_entry_can_be_removed_without_touching_internal_extensions() {
        let profile = tempfile::tempdir().unwrap();
        let mut manager = Manager::new(profile.path());
        let local = "a".repeat(32);
        let native = "b".repeat(32);
        let internal = "c".repeat(32);
        std::fs::create_dir_all(manager.root.join(&local)).unwrap();
        manager.records.insert(
            local.clone(),
            Record {
                details: Details {
                    id: local.clone(),
                    ..Details::default()
                },
                engine: Some(native.clone()),
                enabled: true,
                script: None,
            },
        );
        manager.native(1, Change::List, Op::List);
        let built_in = Installed {
            id: internal.clone(),
            name: "Internal".into(),
            enabled: true,
        };
        let Effect::Reply(rows) = manager.complete(1, Ok(ResultData::Listed(vec![built_in])))
        else {
            panic!()
        };
        let rows = rows["data"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], native);
        assert_eq!(rows[0]["missing"], true);
        assert!(matches!(
            manager.native(2, Change::Remove(internal.clone()), Op::Remove(internal)),
            Effect::Reply(_)
        ));
        assert!(manager.busy.is_none());
        let entry = rows[0]["id"].as_str().unwrap().to_owned();
        assert!(matches!(
            manager.native(3, Change::Remove(entry.clone()), Op::Remove(entry)),
            Effect::Native(..)
        ));
        manager.complete(3, Ok(ResultData::Done));
        assert!(manager.records.is_empty());
        assert!(!manager.root.join(local).exists());
    }
}
