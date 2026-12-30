//! Chrome Web Store downloads. A listing URL supplies only the extension ID.
//! Never fetch user/page-supplied package URLs, pass browser cookies or reuse
//! credentials, and never install bytes until a separate approval.
use super::{Error, archive, valid_id};
use reqwest::{Client, StatusCode, Url, redirect};
use std::time::Duration;
use tokio::sync::Notify;

const SERVICE: &str = "https://clients2.google.com/service/update2/crx";
const NETWORK: Error =
    "Не удалось получить расширение из Chrome Web Store. Проверьте соединение и повторите попытку.";
const UNAVAILABLE: Error =
    "Магазин не выдал совместимую версию. Проверьте ссылку и доступность расширения.";
const CANCELED: Error = "Загрузка расширения отменена.";

pub(super) fn retryable(reason: Error) -> bool {
    reason == NETWORK
}

fn secure(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
}

pub(super) fn listing(text: &str) -> Option<String> {
    if text.len() > 4096 || text.contains('\\') || text.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(text).ok()?;
    if !secure(&url) {
        return None;
    }
    let prefix = match url.host_str()? {
        "chromewebstore.google.com" => "/detail/",
        "chrome.google.com" => "/webstore/detail/",
        _ => return None,
    };
    let path = url.path().strip_prefix(prefix)?;
    let path = path.strip_suffix('/').unwrap_or(path);
    let id = if let Some((slug, id)) = path.split_once('/') {
        if slug.is_empty() || slug.to_ascii_lowercase().contains("%2f") {
            return None;
        }
        id
    } else {
        path
    };
    valid_id(id).then(|| id.to_owned())
}

fn trusted(url: &Url) -> bool {
    secure(url)
        && matches!(
            url.host_str(),
            Some("clients2.google.com" | "clients2.googleusercontent.com")
        )
}

fn request_url(id: &str, major: u16) -> Result<Url, Error> {
    if !valid_id(id) {
        return Err(UNAVAILABLE);
    }
    // WebKit has no Chromium version. Request an MV3-compatible package
    // and check its actual capabilities in the portable manifest parser.
    let major = if (100..=999).contains(&major) {
        major
    } else {
        145
    };
    let mut url = Url::parse(SERVICE).map_err(|_| NETWORK)?;
    url.query_pairs_mut()
        .append_pair("response", "redirect")
        .append_pair("prodversion", &format!("{major}.0.0.0"))
        .append_pair("acceptformat", "crx3")
        .append_pair("x", &format!("id={id}&installsource=ondemand&uc"));
    Ok(url)
}

async fn fetch(id: &str, major: u16) -> Result<Vec<u8>, Error> {
    let url = request_url(id, major)?;
    let client = Client::builder()
        .https_only(true)
        .referer(false)
        .user_agent("Vela-Browser")
        .connect_timeout(Duration::from_secs(8))
        .read_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(40))
        .redirect(redirect::Policy::custom(|r| {
            if r.previous().len() <= 4 && trusted(r.url()) {
                r.follow()
            } else {
                r.stop()
            }
        }))
        .build()
        .map_err(|_| NETWORK)?;
    let mut response = client.get(url).send().await.map_err(|_| NETWORK)?;
    if response.status() != StatusCode::OK || !trusted(response.url()) {
        return Err(
            if response.status().is_server_error()
                || response.status() == StatusCode::TOO_MANY_REQUESTS
            {
                NETWORK
            } else {
                UNAVAILABLE
            },
        );
    }
    if response
        .content_length()
        .is_some_and(|n| n > archive::ARCHIVE_LIMIT as u64)
    {
        return Err(archive::LIMIT);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if chunk.len() > archive::ARCHIVE_LIMIT - bytes.len() {
            return Err(archive::LIMIT);
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"Cr24") {
        return Err(UNAVAILABLE);
    }
    Ok(bytes)
}

async fn interruptible<T>(
    cancel: &Notify,
    task: impl Future<Output = Result<T, Error>>,
) -> Result<T, Error> {
    tokio::select! {
        biased;
        _=cancel.notified()=>Err(CANCELED),
        result=task=>result,
    }
}

pub(super) fn download(id: &str, major: u16, cancel: &Notify) -> Result<archive::Bundle, Error> {
    let bytes = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| NETWORK)?
        .block_on(interruptible(cancel, fetch(id, major)))?;
    archive::from_store(&bytes, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "kffmcdlcefbapiokmjokpgjfaclfkbbi";

    #[test]
    fn recognizes_only_official_detail_pages() {
        for prefix in [
            "https://chromewebstore.google.com/detail/",
            "https://chrome.google.com/webstore/detail/",
        ] {
            for middle in ["", "some-extension/", "имя/"] {
                assert_eq!(
                    listing(&format!("{prefix}{middle}{ID}/?hl=ru#reviews")).as_deref(),
                    Some(ID)
                );
            }
        }
        for prefix in [
            "http://chromewebstore.google.com/detail/",
            "https://chromewebstore.google.com:9000/detail/",
            "https://login@chromewebstore.google.com/detail/",
            "https://chromewebstore.google.com.example.org/detail/",
            "https://example.org/?next=https://chromewebstore.google.com/detail/",
            "https://chromewebstore.google.com/detail/a/b/",
            "https://chromewebstore.google.com/detail//",
            "https://chromewebstore.google.com/detail/a%2Fb/",
            "https://chromewebstore.google.com/search/",
            "https://chrome.google.com/detail/",
            "https://chromewebstore.google.com/detail/?id=",
        ] {
            assert!(listing(&format!("{prefix}{ID}")).is_none(), "{prefix}");
        }
        for suffix in ["/reviews", "/evil", "/x/y", "a", "//"] {
            assert!(
                listing(&format!(
                    "https://chromewebstore.google.com/detail/{ID}{suffix}"
                ))
                .is_none()
            );
        }
        assert!(
            listing("https://chromewebstore.google.com/detail/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz")
                .is_none()
        );
    }

    #[test]
    fn url_is_fixed_and_does_not_forward_parameters_or_allow_arbitrary_redirects() {
        let link =
            format!("https://chromewebstore.google.com/detail/name/{ID}?hl=ru&x=other&tag=private");
        let url = request_url(&listing(&link).unwrap(), 149).unwrap();
        assert_eq!(
            url.as_str(),
            format!(
                "{SERVICE}?response=redirect&prodversion=149.0.0.0&acceptformat=crx3&x=id%3D{ID}%26installsource%3Dondemand%26uc"
            )
        );
        assert!(request_url(&format!("{ID}&x=other"), 1).is_err());
        assert!(trusted(&url));
        assert!(trusted(
            &Url::parse("https://clients2.googleusercontent.com/crx/abc").unwrap()
        ));
        for host in [
            "http://clients2.google.com",
            "https://clients2.google.com.example.org",
            "https://clients2.googleusercontent.com:8080",
            "https://google.com",
            "https://x@clients2.google.com",
            "https://127.0.0.1",
        ] {
            assert!(!trusted(&Url::parse(host).unwrap()));
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn canceled_before_request_never_opens_network() {
        let cancel = Notify::new();
        cancel.notify_one();
        assert_eq!(
            interruptible::<()>(&cancel, async { panic!("unexpected fetch") }).await,
            Err(CANCELED)
        );
    }

    #[test]
    #[ignore = "requires the live Chrome Web Store"]
    fn real_signed_store_downloads() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        for id in [ID, "eimadpbcbfnmbkopoojfekhnkhdbieeh"] {
            let mut bytes = rt.block_on(fetch(id, 145)).unwrap();
            let mut bundle = archive::from_store(&bytes, id).unwrap();
            if id == ID {
                let portable = super::super::manifest::parse(&mut bundle, false).unwrap();
                assert!(
                    portable
                        .details
                        .sites
                        .iter()
                        .any(|s| s.contains("news.ycombinator.com"))
                );
                assert!(portable.script.is_some());
            }
            let native = super::super::manifest::parse(&mut bundle, true).unwrap();
            assert_eq!(native.details.id, id);
            assert!(native.details.authorship);
            println!(
                "{} {}, {} bytes",
                native.details.name,
                native.details.version,
                bytes.len()
            );
            assert!(archive::from_store(&bytes, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").is_err());
            *bytes.last_mut().unwrap() ^= 1;
            assert!(archive::from_store(&bytes, id).is_err());
        }
    }
}
