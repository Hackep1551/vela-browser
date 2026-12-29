use crate::browser::{Message, Tx, send};
use crate::protocol::VERSION;
use reqwest::{Client, StatusCode, header, redirect};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const LATEST: &str = "https://api.github.com/repos/Hackep1551/vela-browser/releases/latest";
const MAX_BYTES: usize = 512 * 1024;

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ResultState {
    Available { tag: String },
    Current,
    Empty,
    Limited,
    Failed,
}

fn compare(data: &[u8], installed: &str) -> Option<ResultState> {
    let release: Release = serde_json::from_slice(data).ok()?;
    if release.draft || release.prerelease {
        return None;
    }
    let tag = release.tag_name;
    let version = tag.strip_prefix('v').unwrap_or(&tag);
    let candidate = Version::parse(version).ok()?;
    if !candidate.pre.is_empty() || !candidate.build.is_empty() {
        return None;
    }
    Some(if candidate > Version::parse(installed).ok()? {
        ResultState::Available { tag }
    } else {
        ResultState::Current
    })
}

// Only public release metadata is read. No cookies, credentials or tab context.
pub(crate) async fn latest() -> Option<ResultState> {
    let client = Client::builder()
        .user_agent("Vela-Browser")
        .https_only(true)
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(12))
        .build()
        .ok()?;
    let mut response = client
        .get(LATEST)
        .header(header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    match response.status() {
        StatusCode::OK => (),
        StatusCode::NOT_FOUND => return Some(ResultState::Empty),
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => return Some(ResultState::Limited),
        _ => return None,
    };
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    compare(&bytes, VERSION)
}

fn fetch() -> ResultState {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .ok()
        .and_then(|rt| rt.block_on(latest()))
        .unwrap_or(ResultState::Failed)
}

pub fn start(tx: &Tx, testing: bool) {
    if testing {
        send(tx, Message::Release(ResultState::Current));
        return;
    }
    let sender = tx.clone();
    if std::thread::Builder::new()
        .name("release-check".into())
        .spawn(move || send(&sender, Message::Release(fetch())))
        .is_err()
    {
        send(tx, Message::Release(ResultState::Failed));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(tag: &str) -> Option<ResultState> {
        let data = serde_json::to_vec(&serde_json::json!({
            "tag_name":tag, "draft":false, "prerelease":false, "html_url":"https://example.org/"
        }))
        .unwrap();
        compare(&data, "0.9.8")
    }

    #[test]
    fn compares_semantic_versions_and_returns_only_the_tag() {
        for tag in ["v0.10.0", "0.9.9", "v1.0.0"] {
            assert_eq!(
                check(tag),
                Some(ResultState::Available {
                    tag: tag.to_owned()
                })
            );
        }
        for tag in ["v0.9.8", "0.9.7", "v0.8.90"] {
            assert_eq!(check(tag), Some(ResultState::Current));
        }
    }

    #[test]
    fn ignores_invalid_or_unstable_releases() {
        for tag in [
            "v1.0.0-beta.2",
            "v1.0.0+build",
            "latest",
            "V1.2.3",
            "1.0",
            "v1.1.0/../x",
            "v1.2.3?redirect",
            "v1.2.3\n",
        ] {
            assert_eq!(check(tag), None);
        }
        for body in [
            r#"{"tag_name":"v1.0.0","draft":true,"prerelease":false}"#,
            r#"{"tag_name":"v1.0.0","draft":false,"prerelease":true}"#,
            r#"{"tag_name":"v1.0.0"}"#,
            "bad response",
        ] {
            assert_eq!(compare(body.as_bytes(), "0.4.0"), None);
        }
    }

    #[test]
    #[ignore = "uses the public GitHub API"]
    fn public_release_is_reachable() {
        let result = fetch();
        assert!(
            matches!(result, ResultState::Current | ResultState::Available { .. }),
            "{result:?}"
        );
    }
}
