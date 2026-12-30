//! All profile data stays on a mutually verified, pinned connection. The local
//! journal stores only keyed receipts so a removed item will not bounce back.
use super::{FAILED, Result};
use crate::{
    assistant::Connection,
    wallet::{Kind, Secret},
};
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    io::Write,
    path::PathBuf,
};
use zeroize::Zeroizing;

#[derive(Default, Serialize, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    pub tabs: bool,
    pub bookmarks: bool,
    pub history: bool,
    pub logins: bool,
    pub cards: bool,
    pub api: bool,
}
impl Options {
    pub fn common(self, other: Self) -> Self {
        Self {
            tabs: self.tabs && other.tabs,
            bookmarks: self.bookmarks && other.bookmarks,
            history: self.history && other.history,
            logins: self.logins && other.logins,
            cards: self.cards && other.cards,
            api: self.api && other.api && cfg!(any(windows, target_os = "android")),
        }
    }
    pub fn accepts(self, item: &Entry) -> bool {
        match item {
            Entry::Page(p) => p.allowed(self),
            Entry::Ai(_) => self.api,
            Entry::Wallet(s) => {
                if s.kind() == Kind::Login {
                    self.logins
                } else {
                    self.cards
                }
            }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    Tab,
    Visit,
    Bookmark,
    Link,
    Star,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Page {
    pub category: Category,
    pub url: String,
    pub title: String,
    pub stamp: u64,
}
impl Page {
    pub fn manual(&self) -> bool {
        matches!(self.category, Category::Link | Category::Star)
    }
    fn allowed(&self, settings: Options) -> bool {
        match self.category {
            Category::Tab => settings.tabs,
            Category::Visit => settings.history,
            Category::Bookmark => settings.bookmarks,
            Category::Link | Category::Star => self.stamp > 0,
        }
    }
    pub fn clean(&mut self) -> bool {
        if self.url.len() > 4096 || self.stamp > 9_007_199_254_740_991 {
            return false;
        }
        let Some(url) = crate::protocol::web_url(&self.url) else {
            return false;
        };
        let Ok(mut url) = url::Url::parse(&url) else {
            return false;
        };
        // Local and single-use links must stay on the device that received them.
        let Some(url::Host::Domain(raw)) = url.host() else {
            return false;
        };
        let host = raw.trim_end_matches('.');
        if !host.contains('.')
            || [
                "local",
                "internal",
                "localhost",
                "lan",
                "arpa",
                "home",
                "invalid",
            ]
            .contains(&host.rsplit('.').next().unwrap_or(""))
            || host == "translate.google.com"
            || host == "auth.openai.com"
            || url.path_segments().is_some_and(|mut seg| {
                seg.any(|s| {
                    matches!(
                        s.to_ascii_lowercase().as_str(),
                        "reset-password"
                            | "oauth"
                            | "authorize"
                            | "callback"
                            | "signin"
                            | "password-reset"
                            | "checkout"
                    )
                })
            })
            || url.query_pairs().any(|(name, _)| {
                let key = name.to_ascii_lowercase();
                [
                    "pass",
                    "auth",
                    "key",
                    "token",
                    "secret",
                    "session",
                    "signature",
                    "ticket",
                    "credential",
                    "jwt",
                    "payment",
                ]
                .iter()
                .any(|k| key.contains(k))
                    || matches!(key.as_str(), "code" | "state" | "sig" | "sid" | "invite")
            })
        {
            return false;
        }
        url.set_fragment(None);
        self.url = url.into();
        self.title.retain(|c| {
            !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        });
        self.title = self.title.chars().take(210).collect();
        self.url.len() <= 4096
    }
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum Entry {
    Page(Page),
    Wallet(Secret),
    Ai(Connection),
}
impl Entry {
    pub fn valid(&mut self, opts: Options) -> bool {
        opts.accepts(self)
            && match self {
                Self::Page(p) => p.clean(),
                Self::Wallet(_) => opts.logins || opts.cards,
                Self::Ai(c) => {
                    !c.key.is_empty() && c.base.starts_with("https://") && c.key.len() <= 8192
                }
            }
    }
}

pub type Mark = [u8; 32];
pub struct Receipts {
    key: hmac::Key,
    known: HashSet<Mark>,
    order: VecDeque<Mark>,
    file: PathBuf,
}
const LIMIT: usize = 48000;
impl Receipts {
    pub fn new(file: PathBuf, key: &[u8]) -> Result<Self> {
        let mut book = Self {
            key: hmac::Key::new(hmac::HMAC_SHA256, key),
            known: HashSet::new(),
            order: VecDeque::new(),
            file,
        };
        if let Ok(m) = std::fs::symlink_metadata(&book.file) {
            if !m.is_file() || m.len() > 32 * LIMIT as u64 {
                return Err(FAILED);
            }
            let data = std::fs::read(&book.file).map_err(|_| FAILED)?;
            let (marks, tail) = data.as_chunks::<32>();
            // A process exit may interrupt the last append. Never shift all
            // subsequent records by a partial receipt.
            if !tail.is_empty() {
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&book.file)
                    .and_then(|f| f.set_len((marks.len() * 32) as u64))
                    .map_err(|_| FAILED)?;
            }
            for &mark in marks {
                if book.known.insert(mark) {
                    book.order.push_back(mark);
                }
            }
        }
        Ok(book)
    }
    pub fn key(&self, entry: &Entry) -> Result<Mark> {
        let data = Zeroizing::new(
            match entry {
                Entry::Page(p) => serde_json::to_vec(&(p.category, &p.url, p.stamp)),
                _ => serde_json::to_vec(entry),
            }
            .map_err(|_| FAILED)?,
        );
        let mut mark = [0; 32];
        mark.copy_from_slice(hmac::sign(&self.key, &data).as_ref());
        Ok(mark)
    }
    pub fn contains(&self, k: &Mark) -> bool {
        self.known.contains(k)
    }
    pub fn remember(&mut self, marks: &[Mark]) -> Result<()> {
        if marks.len() > 128 {
            return Err(FAILED);
        }
        let mut append = Vec::with_capacity(marks.len());
        for &m in marks {
            if !self.known.contains(&m) && !append.contains(&m) {
                append.push(m);
            }
        }
        if append.is_empty() {
            return Ok(());
        }
        let total = self.order.len() + append.len();
        if total > LIMIT {
            let skip = total - LIMIT * 3 / 4;
            let mut temp = tempfile::NamedTempFile::new_in(self.file.parent().ok_or(FAILED)?)
                .map_err(|_| super::STORE_ERROR)?;
            {
                let mut w = std::io::BufWriter::new(&mut temp);
                for m in self.order.iter().chain(&append).skip(skip) {
                    w.write_all(m).map_err(|_| super::STORE_ERROR)?;
                }
                w.flush().map_err(|_| super::STORE_ERROR)?;
            }
            temp.persist(&self.file).map_err(|_| super::STORE_ERROR)?;
            for m in self.order.drain(..skip.min(self.order.len())) {
                self.known.remove(&m);
            }
        } else {
            std::fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(&self.file)
                .and_then(|mut f| f.write_all(append.as_flattened()))
                .map_err(|_| super::STORE_ERROR)?;
        }
        self.order.extend(&append);
        self.known.extend(append);
        Ok(())
    }
}
