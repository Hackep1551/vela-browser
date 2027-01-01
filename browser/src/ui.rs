//! Local resources for the privileged Vela window. No filesystem or network fallback.
use std::borrow::Cow;
use wry::http::{Method, Request, Response};

#[cfg(windows)]
const DOCUMENT: &[u8] = include_bytes!("../ui/vela-windows.html");
#[cfg(not(windows))]
const DOCUMENT: &[u8] = include_bytes!("../ui/vela.html");

#[cfg(any(not(windows), test))]
fn asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    macro_rules! files {
        ($($file:literal),+ $(,)?) => {
            match path {
                $(concat!("/theme/", $file) => include_bytes!(concat!("../ui/theme/", $file)).as_slice(),)+
                _ => return None,
            }
        };
    }
    let bytes = files!(
        "north.webp",
        "dawn.webp",
        "orbit.webp",
        "north-thumb.webp",
        "dawn-thumb.webp",
        "orbit-thumb.webp",
        "inter-latin.woff2",
        "inter-cyrillic.woff2",
        "manrope-latin.woff2",
        "manrope-cyrillic.woff2",
        "onest-latin.woff2",
        "onest-cyrillic.woff2",
    );
    let mime = if path.ends_with(".webp") {
        "image/webp"
    } else {
        "font/woff2"
    };
    Some((mime, bytes))
}

pub fn respond<T>(req: &Request<T>) -> Response<Cow<'static, [u8]>> {
    let file = if req.method() != Method::GET || req.uri().query().is_some() {
        None
    } else if req.uri().path() == "/" {
        Some(("text/html; charset=utf-8", DOCUMENT))
    } else {
        #[cfg(windows)]
        {
            None
        }
        #[cfg(not(windows))]
        {
            asset(req.uri().path())
        }
    };
    let (mime, body) = file.unwrap_or(("text/plain", &[]));
    Response::builder()
        .status(if file.is_some() { 200 } else { 404 })
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Cow::Borrowed(body))
        .expect("static browser UI")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_local_document_and_its_bundled_theme_files_are_served() {
        let standalone = include_str!("../ui/vela-windows.html");
        assert!(standalone.contains("img-src data:; font-src data:;"));
        assert_eq!(standalone.matches("data:image/webp;base64,").count(), 6);
        assert_eq!(standalone.matches("data:font/woff2;base64,").count(), 6);
        assert!(!standalone.contains("theme/north.webp"));
        let page = include_str!("../ui/vela.html");
        assert!(page.contains("img-src 'self' data:; font-src 'self';"));
        assert!(!page.contains("data:image/webp;base64,"));
        assert!(!page.contains("data:font/woff2;base64,"));
        for name in ["north", "dawn", "orbit"] {
            for suffix in [".webp", "-thumb.webp"] {
                let path = format!("/theme/{name}{suffix}");
                let (mime, data) = asset(&path).unwrap();
                assert_eq!(mime, "image/webp");
                assert_eq!(&data[8..12], b"WEBP");
                assert!(page.contains(&path[1..]));
            }
        }
        for face in ["inter", "manrope", "onest"] {
            for part in ["latin", "cyrillic"] {
                let path = format!("/theme/{face}-{part}.woff2");
                let (mime, data) = asset(&path).unwrap();
                assert_eq!(mime, "font/woff2");
                assert!(data.starts_with(b"wOF2"));
                assert!(page.contains(&path[1..]));
            }
        }
        for path in [
            "/",
            "/theme/north.webp",
            "/theme/inter-latin.woff2",
            "/theme/other.webp",
            "/other",
            "/?x",
        ] {
            let get = Request::get(path).body(()).unwrap();
            let response = respond(&get);
            let known = path == "/"
                || (!cfg!(windows)
                    && matches!(path, "/theme/north.webp" | "/theme/inter-latin.woff2"));
            assert_eq!(response.status().is_success(), known);
            assert_eq!(response.body().is_empty(), !known);
            assert_eq!(
                respond(&Request::post(path).body(()).unwrap()).status(),
                404
            );
        }
    }
}
