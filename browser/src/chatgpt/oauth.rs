//! Official OAuth/OIDC public-client flow, limited to OpenAI's published endpoints.
use super::{
    super::{client, transport_error},
    *,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use zeroize::Zeroizing;

const ISSUER: &str = "https://auth.openai.com";
const TOKEN: &str = "https://auth.openai.com/api/accounts/oauth/token";
const JWKS: &str = "https://auth.openai.com/.well-known/jwks.json";
const REVOKE: &str = "https://auth.openai.com/api/accounts/oauth/revoke";
const NEW: &str = "dynamic_agent_client";
const SCOPES: &str =
    "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const DENIED: &str = "Вход не подтверждён. Проверьте доступ к тарифу ChatGPT.";
const INVALID: &str = "Не удалось подтвердить вход в ChatGPT. Повторите попытку.";
const NO_PLAN: &str = "У аккаунта нет разрешения на использование тарифа ChatGPT в Vela. Проверьте настройки ChatGPT.";
const WAIT: &str = "Время для входа истекло. Откройте новую страницу входа.";

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn random<const N: usize>() -> Answer<[u8; N]> {
    let mut b = [0; N];
    getrandom::fill(&mut b).map_err(|_| INVALID)?;
    Ok(b)
}
fn host(root: &std::path::Path) -> Answer<String> {
    let path = root.join("chatgpt-host-v1");
    if path.is_file() {
        let raw = std::fs::read_to_string(&path).map_err(|_| STORAGE)?;
        let Some(id) = raw.strip_prefix("urn:uuid:") else {
            return Err(STORAGE);
        };
        if id.len() != 36
            || id.bytes().enumerate().any(|(i, b)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    b != b'-'
                } else {
                    !b.is_ascii_hexdigit()
                }
            })
        {
            return Err(STORAGE);
        }
        return Ok(raw);
    }
    let mut b = random::<16>()?;
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    let s = format!("{:032x}", u128::from_be_bytes(b));
    let id = format!(
        "urn:uuid:{}-{}-{}-{}-{}",
        &s[..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..]
    );
    std::fs::write(path, &id).map_err(|_| STORAGE)?;
    Ok(id)
}

struct Login {
    client: String,
    state: String,
    nonce: String,
    verifier: Zeroizing<String>,
    callback: String,
    port: u16,
}
impl Login {
    fn new(selected: Option<&str>, port: u16) -> Answer<Self> {
        Ok(Self {
            client: selected.unwrap_or(NEW).into(),
            state: B64.encode(random::<32>()?),
            nonce: B64.encode(random::<32>()?),
            verifier: Zeroizing::new(B64.encode(random::<48>()?)),
            callback: format!("http://127.0.0.1:{port}/auth/callback"),
            port,
        })
    }
    fn authorize(&self, id: &str) -> Answer<Url> {
        let mut url =
            Url::parse("https://auth.openai.com/api/accounts/authorize").map_err(|_| INVALID)?;
        let challenge = B64.encode(Sha256::digest(self.verifier.as_bytes()));
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client.as_str()),
            ("ext_agent_host_id", id),
            ("response_type", "code"),
            ("scope", SCOPES),
            ("resource", API),
            ("redirect_uri", self.callback.as_str()),
            ("nonce", &self.nonce),
            ("state", &self.state),
            ("code_challenge_method", "S256"),
            ("code_challenge", &challenge),
        ]);
        if self.client == NEW {
            url.query_pairs_mut()
                .append_pair("agent_name_hint", "Vela Browser");
        }
        Ok(url)
    }
    fn handle(&self, raw: &str) -> Option<Answer<(String, Zeroizing<String>)>> {
        let mut lines = raw.split("\r\n");
        let path = lines
            .next()?
            .strip_prefix("GET ")?
            .strip_suffix(" HTTP/1.1")?;
        if !path.starts_with("/auth/callback?") || path.contains('#') || path.contains(' ') {
            return None;
        }
        let mut hosts = lines
            .take_while(|s| !s.is_empty())
            .filter_map(|l| l.split_once(':'))
            .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
        if hosts.next()?.1.trim() != format!("127.0.0.1:{}", self.port) || hosts.next().is_some() {
            return None;
        }
        let u = Url::parse(&format!("http://127.0.0.1:{p}{path}", p = self.port)).ok()?;
        if u.path() != "/auth/callback" {
            return None;
        }
        let mut state = None;
        let mut client_id = None;
        let mut code = None;
        let mut error = false;
        for (k, v) in u.query_pairs() {
            match k.as_ref() {
                "state" if state.is_none() => state = Some(v),
                "client_id" if client_id.is_none() => client_id = Some(v),
                "code" if code.is_none() => code = Some(v),
                "code" | "client_id" | "state" => return None,
                "error" => error = true,
                _ => {}
            }
        }
        if state? != self.state {
            return None;
        }
        if error {
            return Some(Err(DENIED));
        }
        let issued = client_id.as_deref().unwrap_or(&self.client);
        if issued == NEW
            || issued.is_empty()
            || issued.len() > 256
            || !issued
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            || self.client != NEW && issued != self.client
        {
            return Some(Err(INVALID));
        }
        let Some(code) = code.filter(|v| {
            !v.is_empty() && v.len() <= 4096 && v.bytes().all(|b| b.is_ascii_graphic())
        }) else {
            return Some(Err(INVALID));
        };
        Some(Ok((issued.to_string(), Zeroizing::new(code.into_owned()))))
    }
    async fn respond(&self, socket: &mut TcpStream) -> Option<Answer<(String, Zeroizing<String>)>> {
        let mut buf = Zeroizing::new(vec![0; 16384]);
        let mut n = 0;
        loop {
            let count = socket.read(&mut buf[n..]).await.ok()?;
            if count == 0 {
                return None;
            }
            n += count;
            if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        let data = self.handle(std::str::from_utf8(&buf[..n]).ok()?);
        let body = if matches!(data, Some(Ok(_))) {
            "Вернитесь в Vela, чтобы завершить вход."
        } else {
            "Вход не подтверждён. Вернитесь в Vela."
        };
        let message = format!(
            "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        let _ = socket.write_all(message.as_bytes()).await;
        data
    }
}

#[derive(Deserialize, zeroize::ZeroizeOnDrop)]
struct Tokens {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
    #[serde(default)]
    id_token: String,
    expires_in: u64,
    #[serde(default)]
    scope: String,
    token_type: String,
}
#[derive(Deserialize, Clone)]
struct Identity {
    sub: String,
    email: Option<String>,
    nonce: Option<String>,
    azp: Option<String>,
    aud: Value,
}

pub(super) async fn read<T: DeserializeOwned>(
    mut response: reqwest::Response,
    max: usize,
) -> Answer<T> {
    let mut raw = Zeroizing::new(Vec::new());
    while let Some(chunk) = response.chunk().await.map_err(transport_error)? {
        if raw.len() + chunk.len() > max {
            return Err(INVALID);
        }
        raw.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&raw).map_err(|_| INVALID)
}
fn validate(id: &str, issued: &str, nonce: Option<&str>, jwks: &JwkSet) -> Answer<Identity> {
    let header = decode_header(id).map_err(|_| INVALID)?;
    if header.alg != Algorithm::RS256 {
        return Err(INVALID);
    }
    let key = jwks.find(&header.kid.ok_or(INVALID)?).ok_or(INVALID)?;
    let key = DecodingKey::from_jwk(key).map_err(|_| INVALID)?;
    let mut rules = Validation::new(Algorithm::RS256);
    rules.set_issuer(&[ISSUER]);
    rules.set_audience(&[issued]);
    rules.set_required_spec_claims(&["sub", "aud", "exp", "iss"]);
    rules.validate_nbf = true;
    rules.leeway = 10;
    let claims = decode::<Identity>(id, &key, &rules)
        .map_err(|_| INVALID)?
        .claims;
    if claims.sub.is_empty()
        || claims.sub.len() > 256
        || nonce.is_some_and(|n| claims.nonce.as_deref() != Some(n))
        || claims.azp.as_deref().is_some_and(|a| a != issued)
        || claims.aud.as_array().is_some_and(|a| a.len() > 1)
            && claims.azp.as_deref() != Some(issued)
    {
        return Err(INVALID);
    }
    Ok(claims)
}

fn launch(url: &Url, _tx: &Tx, _rev: u64) -> Answer<()> {
    if url.origin().ascii_serialization() != ISSUER || url.path() != "/api/accounts/authorize" {
        return Err(INVALID);
    }
    #[cfg(windows)]
    {
        use windows::{
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
            core::{PCWSTR, w},
        };
        let wide = url
            .as_str()
            .encode_utf16()
            .chain(Some(0))
            .collect::<Vec<_>>();
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as usize <= 32 {
            return Err(BROWSER);
        }
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::process::{Command, Stdio};
        let program = if cfg!(target_os = "macos") {
            "/usr/bin/open"
        } else {
            "xdg-open"
        };
        let mut child = Command::new(program)
            .arg(url.as_str())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| BROWSER)?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    #[cfg(target_os = "android")]
    send(
        _tx,
        Message::Assistant(Event::Authorize(_rev, url.as_str().to_owned())),
    );
    Ok(())
}
fn granted(scope: &str) -> bool {
    ["chatgpt.tokens.use.direct", "resource.invoke"]
        .iter()
        .all(|s| scope.split_ascii_whitespace().any(|v| v == *s))
}
async fn exchange(form: &[(&str, &str)], c: &mut Credential, nonce: Option<&str>) -> Answer<()> {
    let url = Url::parse(TOKEN).map_err(|_| INVALID)?;
    let http = client(&url, 18)?;
    let response = http
        .post(url)
        .form(&form)
        .send()
        .await
        .map_err(transport_error)?;
    if !response.status().is_success() {
        return Err(REAUTHORIZE);
    }
    let mut tokens: Tokens = read(response, 64000).await?;
    if !tokens.token_type.eq_ignore_ascii_case("Bearer")
        || tokens.expires_in == 0
        || tokens.access_token.is_empty()
        || !tokens.access_token.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(INVALID);
    }
    if !tokens.scope.is_empty() {
        c.scope = std::mem::take(&mut tokens.scope);
    }
    if !granted(&c.scope) {
        return Err(NO_PLAN);
    }
    if !tokens.id_token.is_empty() {
        let response = http.get(JWKS).send().await.map_err(transport_error)?;
        if !response.status().is_success() {
            return Err(INVALID);
        }
        let keys: JwkSet = read(response, 512 * 1024).await?;
        let id = validate(&tokens.id_token, &c.client, nonce, &keys)?;
        if !c.sub.is_empty() && c.sub != id.sub {
            return Err("Открыт другой аккаунт ChatGPT. Выберите исходный аккаунт.");
        }
        c.sub = id.sub;
        if let Some(email) = id
            .email
            .filter(|s| s.len() <= 320 && !s.chars().any(char::is_control))
        {
            c.email = email;
        }
        c.identity = std::mem::take(&mut tokens.id_token);
    } else if nonce.is_some() || c.sub.is_empty() {
        return Err(INVALID);
    }
    if !tokens.refresh_token.is_empty() {
        c.refresh = std::mem::take(&mut tokens.refresh_token);
    }
    if c.refresh.is_empty() {
        return Err(INVALID);
    }
    c.access = std::mem::take(&mut tokens.access_token);
    c.expires = now().saturating_add(tokens.expires_in.min(86400));
    Ok(())
}

pub(super) async fn login(
    store: &Storage,
    old: &Credential,
    new_account: bool,
    tx: &Tx,
    rev: u64,
) -> Answer<Credential> {
    let id = host(&store.root)?;
    let existing = !new_account && !old.client.is_empty();
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| BROWSER)?;
    let port = listener.local_addr().map_err(|_| BROWSER)?.port();
    let login = Login::new(existing.then_some(&old.client), port)?;
    launch(&login.authorize(&id)?, tx, rev)?;
    let (issued, code) = timeout(Duration::from_secs(240), async {
        loop {
            let (mut stream, addr) = listener.accept().await.map_err(|_| INVALID)?;
            if addr.ip().is_loopback()
                && let Ok(Some(result)) =
                    timeout(Duration::from_secs(2), login.respond(&mut stream)).await
            {
                return result;
            }
        }
    })
    .await
    .map_err(|_| WAIT)??;
    drop(listener);
    let mut c = Credential::default();
    c.client.clone_from(&issued);
    if existing {
        c.sub.clone_from(&old.sub);
    }
    if existing {
        c.welcomed = old.welcomed;
        c.enabled = old.enabled;
        c.model.clone_from(&old.model);
        c.label.clone_from(&old.label);
    }
    exchange(
        &[
            ("grant_type", "authorization_code"),
            ("client_id", &issued),
            ("code", &code),
            ("code_verifier", &login.verifier),
            ("redirect_uri", &login.callback),
            ("resource", API),
        ],
        &mut c,
        Some(&login.nonce),
    )
    .await?;
    Ok(c)
}

pub(super) async fn session(store: &Storage, c: &mut Credential) -> Answer<()> {
    if c.access.is_empty() || c.sub.is_empty() || !granted(&c.scope) {
        return Err(REAUTHORIZE);
    }
    if now() + 90 < c.expires {
        return Ok(());
    }
    let issued = c.client.clone();
    let refresh = Zeroizing::new(c.refresh.clone());
    if refresh.is_empty() {
        return Err(REAUTHORIZE);
    }
    exchange(
        &[
            ("grant_type", "refresh_token"),
            ("client_id", &issued),
            ("refresh_token", &refresh),
            ("resource", API),
        ],
        c,
        None,
    )
    .await?;
    store.save(c)
}
pub(super) async fn revoke(c: &Credential) -> bool {
    if c.refresh.is_empty() {
        return true;
    }
    let Ok(url) = Url::parse(REVOKE) else {
        return false;
    };
    let Ok(http) = client(&url, 7) else {
        return false;
    };
    for delay in [0, 1, 2] {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        let result = http
            .post(REVOKE)
            .form(&[
                ("client_id", c.client.as_str()),
                ("token", c.refresh.as_str()),
                ("token_type_hint", "refresh_token"),
            ])
            .send()
            .await;
        if let Ok(response) = result {
            if response.status() == reqwest::StatusCode::OK {
                return true;
            }
            if !response.status().is_server_error() {
                return false;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_registration_and_returning_account() {
        let folder = tempfile::tempdir().unwrap();
        let id = host(folder.path()).unwrap();
        assert_eq!(host(folder.path()).unwrap(), id);
        let first = Login::new(None, 1455).unwrap();
        let second = Login::new(Some("oaiapp_fixture"), 5566).unwrap();
        assert_ne!(first.state, second.state);
        assert_ne!(first.nonce, second.nonce);
        let u = first.authorize(&id).unwrap();
        assert_eq!(u.origin().ascii_serialization(), ISSUER);
        assert!(!u.as_str().contains(first.verifier.as_str()));
        assert!(
            u.query_pairs()
                .any(|(k, v)| k == "code_challenge_method" && v == "S256")
        );
        assert!(
            u.query_pairs()
                .any(|(k, v)| k == "agent_name_hint" && v == "Vela Browser")
        );
        assert!(
            !second
                .authorize(&id)
                .unwrap()
                .as_str()
                .contains("agent_name_hint")
        );
        let callback = |x: &Login, extra: &str| {
            format!(
                "GET /auth/callback?state={}&code=sample{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                x.state, extra, x.port
            )
        };
        let raw = callback(&first, "&client_id=oaiapp_fixture");
        assert_eq!(first.handle(&raw).unwrap().unwrap().0, "oaiapp_fixture");
        assert!(
            first
                .handle(&raw.replace("127.0.0.1", "localhost"))
                .is_none()
        );
        assert!(first.handle(&raw.replace(&first.state, "other")).is_none());
        assert!(
            first
                .handle(&raw.replace("auth/callback", "callback"))
                .is_none()
        );
        assert!(
            first
                .handle(&callback(&first, "&state=duplicate"))
                .is_none()
        );
        assert!(first.handle(&callback(&first, "")).unwrap().is_err());
        assert!(
            first
                .handle(&callback(&first, "&error=access_denied"))
                .unwrap()
                .is_err()
        );
        assert!(second.handle(&callback(&second, "")).unwrap().is_ok());
        assert!(
            second
                .handle(&callback(&second, "&client_id=oaiapp_different"))
                .unwrap()
                .is_err()
        );
        assert!(!granted("openid resource.invoke"));
        assert!(granted(SCOPES));
        assert!(
            validate(
                "not-a-token",
                "oaiapp_fixture",
                None,
                &JwkSet { keys: vec![] }
            )
            .is_err()
        );
    }
    #[tokio::test]
    #[ignore = "loads only the public OpenID metadata and verification keys"]
    async fn public_configuration_matches() {
        let u = Url::parse("https://auth.openai.com/.well-known/openid-configuration").unwrap();
        let c = client(&u, 10).unwrap();
        let metadata: Value = read(c.get(u).send().await.unwrap(), 131072).await.unwrap();
        assert_eq!(metadata["issuer"], ISSUER);
        assert_eq!(metadata["jwks_uri"], JWKS);
        assert_eq!(metadata["revocation_endpoint"], REVOKE);
        let keys: JwkSet = read(c.get(JWKS).send().await.unwrap(), 524288)
            .await
            .unwrap();
        assert!(!keys.keys.is_empty());
    }
}
