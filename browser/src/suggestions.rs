//! Search suggestions have their own cookie-free HTTP client. A new request or
//! a change of tab drops the previous future. Only the shell can call this API.
use crate::browser::{Message, Tx, send};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Google,
    Yandex,
    DuckDuckGo,
}
impl Provider {
    fn endpoint(self) -> (&'static str, &'static str) {
        match self {
            Self::Google => (
                "https://suggestqueries.google.com/complete/search?client=firefox&hl=ru&oe=utf-8",
                "q",
            ),
            Self::Yandex => ("https://suggest.yandex.ru/suggest-ff.cgi", "part"),
            Self::DuckDuckGo => ("https://duckduckgo.com/ac/?type=list", "q"),
        }
    }
}
#[derive(Clone)]
struct Query {
    call: u64,
    engine: Provider,
    text: String,
}
fn safe(text: &str) -> bool {
    let n = text.chars().count();
    (2..=120).contains(&n)
        && text.chars().any(char::is_alphabetic)
        && text
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '\'' | '-' | '’'))
        && !matches!(
            text.to_ascii_lowercase().as_str(),
            "localhost" | "http" | "https" | "onion"
        )
        && !text
            .split_whitespace()
            .any(|w| w.len() >= 32 || w.chars().filter(char::is_ascii_digit).count() >= 6)
}
fn parse(bytes: &[u8]) -> Option<Vec<String>> {
    let data: Value = serde_json::from_slice(bytes).ok()?;
    let items = data.get(1)?.as_array()?;
    Some(
        items
            .iter()
            .filter_map(|v| v.as_str().map(str::trim))
            .filter(|s| !s.is_empty() && s.len() <= 500 && !s.chars().any(char::is_control))
            .take(8)
            .map(str::to_owned)
            .collect(),
    )
}
fn client() -> Option<Client> {
    Client::builder()
        .timeout(Duration::from_millis(2600))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .ok()
}
async fn fetch(http: &Client, q: &Query) -> Option<Vec<String>> {
    let (url, param) = q.engine.endpoint();
    let mut response = http.get(url).query(&[(param, &q.text)]).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 32768 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    parse(&bytes)
}
#[derive(Default)]
pub struct Service {
    sender: Option<watch::Sender<Option<Query>>>,
}
impl Service {
    pub fn cancel(&self) {
        if let Some(sender) = &self.sender {
            let _ = sender.send(None);
        }
    }
    pub fn suggest(&mut self, tx: &Tx, call: u64, engine: Provider, text: String) {
        if !safe(&text) {
            self.cancel();
            return;
        }
        if self.sender.as_ref().is_none_or(|s| s.is_closed()) {
            let (sender, requests) = watch::channel(None);
            let tx = tx.clone();
            let _ = std::thread::Builder::new()
                .name("vela-suggest".into())
                .spawn(move || {
                    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                    {
                        rt.block_on(worker(tx, requests));
                    }
                });
            self.sender = Some(sender);
        }
        if let Some(sender) = &self.sender {
            let _ = sender.send(Some(Query { call, engine, text }));
        }
    }
}
async fn worker(tx: Tx, mut requests: watch::Receiver<Option<Query>>) {
    let Some(client) = client() else { return };
    let mut next = None;
    loop {
        if let Some(q) = next.take() {
            tokio::select! {
                biased;
                result=requests.changed()=>if result.is_err(){return},
                items=fetch(&client,&q)=>{
                    send(&tx,Message::Suggestions(json!({"kind":"suggestions","call":q.call,"items":items.unwrap_or_default()})));
                    continue;
                }
            }
        } else if requests.changed().await.is_err() {
            return;
        }
        next = requests.borrow_and_update().clone();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filter_input() {
        assert!(safe("как приготовить борщ"));
        assert!(safe("rust 2026"));
        for q in [
            "a",
            "http://localhost",
            "x.com",
            "name@domain",
            "foo.onion",
            "192.168.0.1",
            "localhost",
            "127",
            "pass:word",
            "abcdef123456",
            "sk-1234567890abcdef0123456789abcdef",
            "a/b",
            "x?x=0",
        ] {
            assert!(!safe(q), "{q}");
        }
        assert_eq!(
            parse(br#"["a",["one",null,5,"two"]]"#).unwrap(),
            ["one", "two"]
        );
    }
    #[tokio::test]
    #[ignore = "online public suggestion endpoints"]
    async fn live_suggestions() {
        let http = client().unwrap();
        for engine in [Provider::Google, Provider::Yandex, Provider::DuckDuckGo] {
            let q = Query {
                call: 1,
                engine,
                text: "как приготовить".to_owned(),
            };
            assert!(
                fetch(&http, &q)
                    .await
                    .is_some_and(|items| items.iter().any(|s| s.starts_with("как приготовить "))),
                "{engine:?}"
            );
        }
    }
}
