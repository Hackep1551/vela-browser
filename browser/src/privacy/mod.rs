//! Ephemeral browser routes. The runtime and all active streams belong to a
//! single session. Dropping the session cancels startup and in-flight traffic.
mod gateway;
#[cfg(test)]
mod tests;

use crate::browser::{Message, Tx, send};
use arti_client::{TorClient, config::TorClientConfigBuilder};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};
use url::Host;

pub(crate) use gateway::TEST_URL;
const UNAVAILABLE: &str = "Не удалось открыть защищённое соединение. Прямое подключение отключено.";
const PROXY_ERROR: &str = "Прокси не ответил. Проверьте адрес, порт и поддержку SOCKS5 без пароля.";
const TOR_ERROR: &str = "Не удалось подключиться к сети Tor. Проверьте сеть и время на устройстве или выберите свой прокси.";

#[derive(Clone)]
pub struct Endpoint {
    pub port: u16,
    pub marker: String,
    pub tor: bool,
}
#[derive(Clone)]
struct Upstream {
    host: String,
    port: u16,
}

fn upstream(raw: &str) -> Option<Upstream> {
    let value = raw.trim();
    let address = value.strip_prefix("socks5://").unwrap_or(value);
    if address.len() > 264
        || address
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "/\\?#@%".contains(c))
    {
        return None;
    }
    let (host, port) = address.rsplit_once(':')?;
    if port.is_empty() || !port.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let port = port.parse::<u16>().ok().filter(|&p| p != 0)?;
    let host = match Host::parse(host).ok()? {
        Host::Domain(name) if labels(&name) && !name.ends_with(".onion") && name != "onion" => name,
        Host::Ipv4(ip) if !ip.is_unspecified() && !ip.is_multicast() => ip.to_string(),
        Host::Ipv6(ip) if !ip.is_unspecified() && !ip.is_multicast() => ip.to_string(),
        _ => return None,
    };
    Some(Upstream { host, port })
}
fn labels(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}
fn destination(host: &str, port: u16, tor: bool) -> bool {
    if !matches!(port, 80 | 443) || !labels(host) || !host.contains('.') || host == "vela.browser" {
        return false;
    }
    if let Some(service) = host.strip_suffix(".onion") {
        let id = service.rsplit('.').next().unwrap_or_default();
        return tor
            && id.len() == 56
            && id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || (b'2'..=b'7').contains(&c));
    }
    ![
        ".local",
        ".localdomain",
        ".localhost",
        ".internal",
        ".invalid",
        ".lan",
        ".home.arpa",
    ]
    .iter()
    .any(|s| host.ends_with(s))
        && matches!(Host::parse(host), Ok(Host::Domain(_)))
}
pub fn address(value: &str, tor: Option<bool>) -> Option<String> {
    let Some(tor) = tor else {
        return crate::protocol::web_url(value);
    };
    let url = crate::protocol::parse_http(value)?;
    destination(url.domain()?, url.port_or_known_default()?, tor).then(|| url.into())
}
pub fn supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2::available!(macos = 14.0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

pub struct Event {
    token: u64,
    result: Result<Endpoint, &'static str>,
}
impl std::fmt::Debug for Event {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Route")
            .field("token", &self.token)
            .field("ready", &self.result.is_ok())
            .finish()
    }
}
struct Active {
    token: u64,
    _stop: oneshot::Sender<()>,
    endpoint: Option<Endpoint>,
}
pub struct Network {
    root: PathBuf,
    active: Option<Active>,
}
fn error(token: u64, message: &str) -> Value {
    json!({"kind":"route","token":token,"state":"error","message":message})
}
impl Network {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.join("Tor"),
            active: None,
        }
    }
    pub fn endpoint(&self, token: u64) -> Option<&Endpoint> {
        self.active
            .as_ref()
            .filter(|a| a.token == token)?
            .endpoint
            .as_ref()
    }
    pub fn stop(&mut self, token: Option<u64>) {
        if token.is_none() || self.active.as_ref().map(|a| a.token) == token {
            self.active = None;
        }
    }
    pub fn start(&mut self, tx: &Tx, token: u64, proxy: Option<String>) -> Option<Value> {
        if !supported() || token == 0 || self.active.is_some() {
            return Some(error(token, UNAVAILABLE));
        }
        let proxy = match proxy {
            Some(value) => match upstream(&value) {
                Some(proxy) => Some(proxy),
                None => {
                    return Some(error(
                        token,
                        "Укажите адрес SOCKS5 и порт, например 127.0.0.1:1080. Логин и пароль не поддерживаются.",
                    ));
                }
            },
            None => None,
        };
        let (stop, cancel) = oneshot::channel();
        let root = self.root.clone();
        let tx = tx.clone();
        let spawned = std::thread::Builder::new()
            .name("vela-private".into())
            .spawn(move || {
                let result = match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt.block_on(async {
                        tokio::select! {
                            biased;
                            _ = cancel => Ok(()),
                            result = run(root, proxy, &tx, token) => result,
                        }
                    }),
                    Err(_) => Err(UNAVAILABLE),
                };
                if let Err(reason) = result {
                    send(
                        &tx,
                        Message::Route(Event {
                            token,
                            result: Err(reason),
                        }),
                    );
                }
            });
        if spawned.is_err() {
            return Some(error(token, UNAVAILABLE));
        }
        self.active = Some(Active {
            token,
            _stop: stop,
            endpoint: None,
        });
        None
    }
    pub fn event(&mut self, event: Event) -> Option<Value> {
        let token = event.token;
        let active = self.active.as_mut().filter(|a| a.token == token)?;
        match event.result {
            Ok(endpoint) => {
                let value =
                    json!({"kind":"route","token":token,"state":"ready","tor":endpoint.tor});
                active.endpoint = Some(endpoint);
                Some(value)
            }
            Err(message) => {
                self.active = None;
                Some(error(token, message))
            }
        }
    }
}

async fn route(root: PathBuf, proxy: Option<Upstream>) -> Result<gateway::Path, &'static str> {
    if let Some(proxy) = proxy {
        timeout(Duration::from_secs(10), gateway::check_proxy(&proxy))
            .await
            .map_err(|_| PROXY_ERROR)?
            .map_err(|_| PROXY_ERROR)?;
        return Ok(gateway::Path::Socks(proxy));
    }
    // Arti retains directory documents and guard state, never page URLs.
    let config = TorClientConfigBuilder::from_directories(root.join("state"), root.join("cache"))
        .build()
        .map_err(|_| TOR_ERROR)?;
    let client = timeout(
        Duration::from_secs(120),
        TorClient::create_bootstrapped(config),
    )
    .await
    .map_err(|_| TOR_ERROR)?
    .map_err(|_e| {
        #[cfg(test)]
        eprintln!("Arti bootstrap: {_e:?}");
        TOR_ERROR
    })?;
    Ok(gateway::Path::Tor(client))
}

async fn run(
    root: PathBuf,
    proxy: Option<Upstream>,
    tx: &Tx,
    token: u64,
) -> Result<(), &'static str> {
    let path = route(root, proxy).await?;
    let (listener, endpoint) = gateway::bind(&path).await.map_err(|_| UNAVAILABLE)?;
    send(
        tx,
        Message::Route(Event {
            token,
            result: Ok(endpoint.clone()),
        }),
    );
    gateway::serve(listener, path, endpoint)
        .await
        .map_err(|_| UNAVAILABLE)
}
