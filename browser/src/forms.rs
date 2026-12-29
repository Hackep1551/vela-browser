//! A page cannot send IPC. The local shell may ask about an interacted field.
//! A separate UI action plus a live document stamp are required to transfer data.
use crate::{
    browser::{Message, Tx, send},
    guide::Page,
    protocol::{Id, web_url},
    wallet::{Kind, Secret, Task, Wallet},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fmt,
    time::{Duration, Instant},
};
use url::Url;
use zeroize::Zeroizing;

const WATCH: &str = include_str!("../ui/form-watch.js");
const ACTION: &str = include_str!("../ui/form-action.js");
const CHANGED: &str = "Поле изменилось. Вернитесь к форме и попробуйте ещё раз.";
pub fn watch(testing: bool) -> String {
    format!("({WATCH})({testing},({ACTION}))")
}

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Inspect { id: Id },
    Dismiss { ticket: u64 },
    Save { ticket: u64 },
    Fill { ticket: u64, uid: String },
}

pub struct Event {
    sequence: u64,
    raw: Zeroizing<String>,
}
impl fmt::Debug for Event {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("FormEvent(redacted)")
    }
}
#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(deny_unknown_fields)]
struct Hint {
    kind: Kind,
    save: bool,
    stamp: String,
    generation: u32,
    revision: u32,
}
impl Hint {
    fn valid(&self) -> bool {
        !self.stamp.is_empty()
            && self.stamp.len() <= 52
            && self.stamp.bytes().all(|c| c.is_ascii_digit() || c == b'-')
            && self.generation > 0
    }
}
#[derive(PartialEq, Clone)]
struct Stamp {
    key: u64,
    id: Id,
    at: String,
    origin: String,
}
fn stamp(page: &Page<'_>, testing: bool) -> Option<Stamp> {
    let at = page.view.url().ok()?;
    let url = Url::parse(&web_url(&at)?).ok()?;
    if url.scheme() != "https" && !(testing && url.host_str() == Some("127.0.0.1")) {
        return None;
    }
    Some(Stamp {
        key: page.key,
        id: page.id,
        origin: url.origin().ascii_serialization(),
        at,
    })
}
struct Offer {
    stamp: Stamp,
    hint: Hint,
    ticket: u64,
    since: Instant,
}
impl Offer {
    fn matches(&self, stamp: &Stamp, ticket: u64) -> bool {
        self.stamp == *stamp
            && self.ticket == ticket
            && self.since.elapsed() < Duration::from_secs(120)
    }
    fn event(&self) -> Value {
        json!({"kind":"formOffer","id":self.stamp.id,"ticket":self.ticket,"field":self.hint.kind,
           "origin":self.stamp.origin,"save":self.hint.save})
    }
}
enum Stage {
    Inspect,
    Save(Hint),
    Fill,
}
struct Pending {
    sequence: u64,
    stamp: Stamp,
    since: Instant,
    stage: Stage,
}
#[derive(Default)]
pub struct Forms {
    serial: u64,
    offer: Option<Offer>,
    muted: Option<(String, u32, bool)>,
    pending: Option<Pending>,
    filling: Option<Offer>,
    pub passwords: bool,
    cards: bool,
    testing: bool,
}
fn hide() -> Value {
    json!({"kind":"formHide"})
}
fn fail(text: &str) -> Value {
    json!({"kind":"formHide","error":text})
}
impl Forms {
    pub fn new(testing: bool) -> Self {
        Self {
            testing,
            ..Self::default()
        }
    }
    pub fn reset(&mut self) -> Option<Value> {
        self.pending = None;
        self.filling = None;
        self.muted = None;
        self.offer.take().map(|_| hide())
    }
    pub fn settings(&mut self, passwords: bool, cards: bool) -> Option<Value> {
        self.passwords = passwords;
        self.cards = cards;
        self.reset()
    }
    fn execute(
        &mut self,
        page: &Page<'_>,
        stamp: Stamp,
        stage: Stage,
        script: &str,
        tx: &Tx,
    ) -> Option<Value> {
        self.serial += 1;
        let sequence = self.serial;
        let sender = tx.clone();
        if page
            .view
            .evaluate_script_with_callback(script, move |raw| {
                let raw = Zeroizing::new(raw);
                let event = Event {
                    sequence,
                    raw: if raw.len() <= 32 * 1024 {
                        raw
                    } else {
                        Zeroizing::new(String::new())
                    },
                };
                send(&sender, Message::Form(event))
            })
            .is_err()
        {
            return if matches!(stage, Stage::Inspect) {
                self.reset()
            } else {
                Some(fail(CHANGED))
            };
        }
        self.pending = Some(Pending {
            sequence,
            stamp,
            since: Instant::now(),
            stage,
        });
        None
    }
    pub fn request(
        &mut self,
        request: Request,
        page: Option<Page<'_>>,
        wallet: &Wallet,
        tx: &Tx,
    ) -> Option<Value> {
        let Some((page, now)) = page.and_then(|p| stamp(&p, self.testing).map(|s| (p, s))) else {
            return self.reset();
        };
        let ticket = match &request {
            Request::Inspect { id } => {
                if *id != page.id || (!self.cards && !self.passwords) {
                    return self.reset();
                }
                if self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.since.elapsed() < Duration::from_secs(6))
                    || self
                        .filling
                        .as_ref()
                        .is_some_and(|o| o.since.elapsed() < Duration::from_secs(120))
                {
                    return None;
                }
                let script = format!("window.__velaField?.inspect({}) ?? null", json!(now.at));
                return self.execute(&page, now, Stage::Inspect, &script, tx);
            }
            Request::Dismiss { ticket }
            | Request::Save { ticket }
            | Request::Fill { ticket, .. } => *ticket,
        };
        let Some(offer) = self
            .offer
            .take()
            .filter(|offer| offer.matches(&now, ticket))
        else {
            return Some(fail(CHANGED));
        };
        self.pending = None;
        let hint = &offer.hint;
        self.muted = Some((hint.stamp.clone(), hint.generation, hint.save));
        match request {
            Request::Dismiss { .. } => Some(hide()),
            Request::Save { .. } if hint.save => {
                let script = format!(
                    "({ACTION})({})",
                    json!({"op":"save","at":now.at,"hint":hint})
                );
                self.execute(&page, now, Stage::Save(offer.hint), &script, tx)
                    .or_else(|| Some(hide()))
            }
            Request::Fill { uid, .. } if !hint.save && uid.len() == 32 => {
                if wallet.enqueue(Task::Fill {
                    ticket,
                    uid,
                    origin: now.origin,
                    kind: hint.kind,
                }) {
                    self.filling = Some(offer);
                    Some(hide())
                } else {
                    Some(fail(CHANGED))
                }
            }
            _ => Some(fail(CHANGED)),
        }
    }
    pub fn fill(
        &mut self,
        ticket: u64,
        item: Secret,
        page: Option<Page<'_>>,
        tx: &Tx,
    ) -> Option<Value> {
        let Some((page, now)) = page.and_then(|p| stamp(&p, self.testing).map(|s| (p, s))) else {
            return self.reset();
        };
        let Some(offer) = self
            .filling
            .take()
            .filter(|o| o.matches(&now, ticket) && !o.hint.save && o.hint.kind == item.kind())
        else {
            return Some(fail(CHANGED));
        };
        if let Secret::Login { origin, .. } = &item
            && *origin != now.origin
        {
            return Some(fail(CHANGED));
        }
        let Ok(data) = serde_json::to_string(&item) else {
            return Some(fail(CHANGED));
        };
        let private = Zeroizing::new(data);
        let at = json!(now.at);
        let hint = json!(offer.hint);
        let script = Zeroizing::new(format!(
            "({ACTION})({{op:'fill',at:{at},hint:{hint},item:{}}})",
            private.as_str()
        ));
        self.execute(&page, now, Stage::Fill, &script, tx)
    }
    pub fn cancel_fill(&mut self) {
        self.filling = None;
    }
    pub fn event(
        &mut self,
        event: Event,
        page: Option<Page<'_>>,
        wallet: &Wallet,
    ) -> Option<Value> {
        if self.pending.as_ref()?.sequence != event.sequence {
            return None;
        }
        let pending = self.pending.take()?;
        if page.and_then(|p| stamp(&p, self.testing)).as_ref() != Some(&pending.stamp)
            || pending.since.elapsed() > Duration::from_secs(6)
        {
            return self.reset();
        }
        let now = pending.stamp;
        match pending.stage {
            Stage::Inspect => {
                let hint = serde_json::from_str::<Hint>(&event.raw).ok().filter(|h| {
                    h.valid()
                        && match h.kind {
                            Kind::Card => self.cards,
                            Kind::Login => self.passwords,
                        }
                        && !self.muted.as_ref().is_some_and(|(doc, control, save)| {
                            *doc == h.stamp && *control == h.generation && *save == h.save
                        })
                });
                let Some(hint) = hint else {
                    return self.offer.take().map(|_| hide());
                };
                if let Some(o) = &self.offer
                    && o.stamp == now
                    && o.hint == hint
                    && o.since.elapsed() < Duration::from_secs(120)
                {
                    return None;
                }
                let offer = Offer {
                    hint,
                    stamp: now,
                    ticket: event.sequence,
                    since: Instant::now(),
                };
                let payload = offer.event();
                self.offer = Some(offer);
                Some(payload)
            }
            Stage::Save(hint) => {
                let Ok(item) = serde_json::from_str::<Secret>(&event.raw) else {
                    return Some(fail(CHANGED));
                };
                if item.kind() != hint.kind
                    || (matches!(&item,Secret::Login{origin,..} if origin!=&now.origin))
                {
                    return Some(fail(CHANGED));
                }
                if !wallet.enqueue(Task::Capture(item)) {
                    return Some(fail("Хранилище занято. Повторите попытку."));
                }
                None
            }
            Stage::Fill => Some(if *event.raw == "true" {
                json!({"kind":"toast","message":"Данные подставлены. Проверьте форму."})
            } else {
                fail(CHANGED)
            }),
        }
    }
}
