//! Fixed, narrowly scoped operations on the foreground document.
//! Never interpolate a model-supplied expression into a site's JavaScript.
#[cfg(target_os = "android")]
use crate::WebView;
use crate::{
    browser::{Message, Tx, send},
    protocol::{Id, web_url},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fmt,
    time::{Duration, Instant},
};
use url::Url;
#[cfg(not(target_os = "android"))]
use wry::WebView;

const SCRIPT: &str = include_str!("../ui/guide.js");
const CHANGED: &str = "Страница изменилась. Прочитайте её заново.";
const FAILED: &str = "Не удалось выполнить действие на этой странице.";

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Read {
        id: Id,
        run: u64,
    },
    Preview {
        id: Id,
        run: u64,
        snapshot: u64,
        target: usize,
        reduce: bool,
    },
    Commit {
        id: Id,
        run: u64,
    },
    Scroll {
        id: Id,
        run: u64,
        down: bool,
        reduce: bool,
    },
    Cancel {},
}

pub struct Event {
    ticket: u64,
    raw: String,
}
impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("GuideEvent(redacted)")
    }
}
pub struct Page<'a> {
    pub id: Id,
    pub key: u64,
    pub view: &'a WebView,
}
#[derive(PartialEq, Clone)]
struct Stamp {
    id: Id,
    key: u64,
    at: String,
}
impl Page<'_> {
    fn stamp(&self) -> Option<Stamp> {
        let url = self.view.url().ok()?;
        web_url(&url)?;
        Some(Stamp {
            id: self.id,
            key: self.key,
            at: url,
        })
    }
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Choice {
    index: usize,
    label: String,
    href: String,
    kind: String,
}
impl Choice {
    fn valid(&self) -> bool {
        self.index < 1800
            && !self.label.trim().is_empty()
            && self.label.chars().count() <= 100
            && !self.label.chars().any(char::is_control)
            && match self.kind.as_str() {
                "button" => self.href.is_empty(),
                "link" => self.href.len() <= 2048 && web_url(&self.href).is_some(),
                _ => false,
            }
    }
    fn public(&self, target: usize) -> Value {
        let host = Url::parse(&self.href)
            .ok()
            .map(|s| s.origin().ascii_serialization());
        json!({"target":target,"label":self.label,"kind":self.kind,"origin":host})
    }
}
struct Snapshot {
    stamp: Stamp,
    ticket: u64,
    created: Instant,
    choices: Vec<Choice>,
}
struct Pointer {
    stamp: Stamp,
    ticket: u64,
    run: u64,
    created: Instant,
    choice: Choice,
    x: i32,
    y: i32,
}
enum Step {
    Read,
    Preview(Choice),
    Commit,
    Scroll,
}
struct Pending {
    stamp: Stamp,
    ticket: u64,
    run: u64,
    step: Step,
}
#[derive(Default)]
pub struct Driver {
    sequence: u64,
    snapshot: Option<Snapshot>,
    pointer: Option<Pointer>,
    pending: Option<Pending>,
}
fn error(run: u64, message: &str) -> Value {
    json!({"kind":"guide","run":run,"stage":"error","message":message})
}
fn done(run: u64, navigated: bool) -> Value {
    json!({"kind":"guide","run":run,"stage":"done","navigated":navigated})
}
fn script(data: Value) -> String {
    format!("({SCRIPT})({data})")
}

impl Driver {
    pub fn reset(&mut self, view: Option<&WebView>, navigating: bool) -> Option<Value> {
        let pointer = self.pointer.take().map(|p| p.ticket).or_else(|| {
            self.pending
                .as_ref()
                .filter(|p| matches!(p.step, Step::Preview(_)))
                .map(|p| p.ticket)
        });
        if let (Some(view), Some(pointer)) = (view, pointer) {
            let _ = view.evaluate_script(&script(json!({"op":"cancel","pointer":pointer})));
        }
        self.snapshot = None;
        let p = self.pending.take()?;
        if navigating && matches!(p.step, Step::Commit) {
            // A link can unload the renderer before WebView sends the evaluation result.
            return Some(done(p.run, true));
        }
        Some(error(p.run, CHANGED))
    }
    pub fn request(&mut self, request: Request, page: Option<Page<'_>>, tx: &Tx) -> Option<Value> {
        let (id, run) = match &request {
            Request::Cancel {} => {
                self.reset(page.map(|p| p.view), false);
                return None;
            }
            Request::Read { id, run }
            | Request::Preview { id, run, .. }
            | Request::Commit { id, run }
            | Request::Scroll { id, run, .. } => (*id, *run),
        };
        let fail = || Some(error(run, CHANGED));
        let Some(page) = page.filter(|p| p.id == id) else {
            return fail();
        };
        let Some(stamp) = page.stamp() else {
            return fail();
        };
        if self.pending.is_some() {
            return Some(error(run, "Дождитесь завершения текущего действия."));
        }
        self.sequence = self.sequence.wrapping_add(1);
        let ticket = self.sequence;
        let (step, mut data) = match request {
            Request::Read { .. } => {
                self.reset(Some(page.view), false);
                (Step::Read, json!({"op":"read"}))
            }
            Request::Preview {
                snapshot,
                target,
                reduce,
                ..
            } => {
                let Some(s) = self.snapshot.take().filter(|s| {
                    s.ticket == snapshot
                        && s.stamp == stamp
                        && s.created.elapsed() < Duration::from_secs(480)
                }) else {
                    return fail();
                };
                let Some(c) = target.checked_sub(1).and_then(|i| s.choices.get(i)) else {
                    return fail();
                };
                (
                    Step::Preview(c.clone()),
                    json!({"op":"preview","target":c,"reduce":reduce}),
                )
            }
            Request::Commit { .. } => {
                let Some(p) = self.pointer.take().filter(|p| {
                    p.stamp == stamp && p.run == run && p.created.elapsed() < Duration::from_secs(4)
                }) else {
                    return fail();
                };
                (
                    Step::Commit,
                    json!({"op":"commit","target":p.choice,"pointer":p.ticket,"x":p.x,"y":p.y}),
                )
            }
            Request::Scroll { down, reduce, .. } => (
                Step::Scroll,
                json!({"op":"scroll","down":down,"reduce":reduce}),
            ),
            Request::Cancel {} => unreachable!(),
        };
        data["at"] = json!(stamp.at);
        if data.get("pointer").is_none() {
            data["pointer"] = json!(ticket)
        }
        let sender = tx.clone();
        let result = page
            .view
            .evaluate_script_with_callback(&script(data), move |raw| {
                let raw = if raw.len() <= 300_000 {
                    raw
                } else {
                    String::new()
                };
                send(&sender, Message::Guide(Event { ticket, raw }));
            });
        if result.is_err() {
            return Some(error(run, FAILED));
        }
        self.pending = Some(Pending {
            stamp,
            ticket,
            run,
            step,
        });
        None
    }
    pub fn event(&mut self, event: Event, page: Option<Page<'_>>) -> Option<Value> {
        if self.pending.as_ref()?.ticket != event.ticket {
            return None;
        }
        let p = self.pending.take()?;
        let run = p.run;
        let stamp = page.and_then(|page| page.stamp());
        if stamp.as_ref() != Some(&p.stamp) {
            if matches!(p.step, Step::Commit) && stamp.is_some_and(|s| s.key == p.stamp.key) {
                return Some(done(run, true));
            }
            return Some(error(run, CHANGED));
        }
        let Ok(data) = serde_json::from_str::<Value>(&event.raw) else {
            return Some(error(run, FAILED));
        };
        if data["ok"] != true {
            return Some(error(
                run,
                match data["error"].as_str() {
                    Some("sensitive") => {
                        "Здесь есть форма входа или оплаты. Помощник не читает такие страницы и не нажимает на них."
                    }
                    Some("blocked") => {
                        "Страница не приняла нажатие. Повторять его автоматически Vela не будет."
                    }
                    Some("covered") => "Элемент перекрыт или сместился. Нажатие отменено.",
                    Some("changed") => CHANGED,
                    _ => FAILED,
                },
            ));
        }
        match p.step {
            Step::Read => {
                let Some(text) = data["text"].as_str().filter(|s| s.chars().count() <= 6200) else {
                    return Some(error(run, FAILED));
                };
                let Ok(choices) = serde_json::from_value::<Vec<Choice>>(data["choices"].clone())
                else {
                    return Some(error(run, FAILED));
                };
                if choices.len() > 64 {
                    return Some(error(run, FAILED));
                }
                let choices: Vec<_> = choices.into_iter().filter(Choice::valid).collect();
                let visible: Vec<_> = choices
                    .iter()
                    .enumerate()
                    .map(|(i, c)| c.public(i + 1))
                    .collect();
                let origin = Url::parse(&p.stamp.at).ok()?.origin().ascii_serialization();
                self.snapshot = Some(Snapshot {
                    stamp: p.stamp,
                    ticket: p.ticket,
                    created: Instant::now(),
                    choices,
                });
                Some(
                    json!({"kind":"guide","stage":"snapshot","run":run,"snapshot":p.ticket,"text":text,"choices":visible,"origin":origin}),
                )
            }
            Step::Preview(choice) => {
                let coord = |k: &str| {
                    data[k]
                        .as_i64()
                        .filter(|v| (0..=100_000).contains(v))
                        .map(|v| v as i32)
                };
                let (Some(x), Some(y)) = (coord("x"), coord("y")) else {
                    return Some(error(run, FAILED));
                };
                self.pointer = Some(Pointer {
                    stamp: p.stamp,
                    ticket: p.ticket,
                    created: Instant::now(),
                    choice,
                    x,
                    y,
                    run,
                });
                Some(json!({"kind":"guide","stage":"preview","run":run}))
            }
            Step::Scroll | Step::Commit => Some(done(run, false)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn never_forward_full_links() {
        let mut c = Choice {
            index: 2,
            label: "Read".into(),
            href: "https://example.org/a?b=c#d".into(),
            kind: "link".into(),
        };
        assert!(c.valid());
        assert_eq!(
            c.public(3),
            json!({"target":3,"label":"Read","kind":"link","origin":"https://example.org"})
        );
        c.href = "javascript:void(0)".into();
        assert!(!c.valid());
        c.href = "https://demo.onion/path".into();
        assert!(!c.valid());
        c.kind = "button".into();
        assert!(!c.valid())
    }
}
