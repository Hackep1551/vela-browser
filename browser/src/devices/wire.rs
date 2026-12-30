//! The pinned iroh endpoint IDs authenticate both ends of the QUIC stream.
//! No keys, wallet data or page lists are part of an invitation.
use super::{
    FAILED, OFFLINE, Result,
    data::{Entry, Options},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, SecretKey,
    endpoint::{Connection, RecvStream, SendStream, presets},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::time::timeout;
use zeroize::{ZeroizeOnDrop, Zeroizing};

pub const ALPN: &[u8] = b"vela/link/1";
pub const BAD_CODE: &str = "Проверьте код. Создайте новое приглашение на первом устройстве.";
const MAX: usize = 1_300_000;

#[derive(Clone, Serialize, Deserialize, ZeroizeOnDrop)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub secret: [u8; 32],
    pub journal: [u8; 32],
    pub remote: [u8; 32],
    pub dial: bool,
    pub port: u16,
    #[zeroize(skip)]
    pub hint: Option<SocketAddr>,
    #[zeroize(skip)]
    pub options: Options,
    pub name: String,
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| FAILED)?;
    Ok(bytes)
}
impl Profile {
    pub fn fresh(dial: bool) -> Result<Self> {
        Ok(Self {
            secret: random()?,
            journal: random()?,
            remote: [0; 32],
            port: 0,
            hint: None,
            dial,
            options: Options::default(),
            name: String::new(),
        })
    }
    pub fn address(&self) -> Result<EndpointAddr> {
        let mut addr =
            EndpointAddr::new(EndpointId::from_bytes(&self.remote).map_err(|_| BAD_CODE)?);
        if let Some(ip) = self.hint.filter(valid_lan) {
            addr = addr.with_ip_addr(ip);
        }
        Ok(addr)
    }
}
pub fn valid_lan(s: &SocketAddr) -> bool {
    s.port() >= 1024
        && matches!(s.ip(),std::net::IpAddr::V4(ip) if ip.is_private() || (cfg!(test)&&ip.is_loopback()))
}

pub struct Invite {
    pub id: EndpointId,
    pub nonce: [u8; 16],
    pub hint: Option<SocketAddr>,
}
impl Invite {
    pub fn new(ep: &Endpoint) -> Result<Self> {
        Ok(Self {
            id: ep.id(),
            nonce: random()?,
            hint: ep.addr().ip_addrs().copied().find(valid_lan),
        })
    }
    pub fn encode(&self) -> String {
        let mut bytes = Vec::with_capacity(54);
        bytes.extend(self.id.as_bytes());
        bytes.extend(self.nonce);
        if let Some(SocketAddr::V4(s)) = self.hint {
            bytes.extend(s.ip().octets());
            bytes.extend(s.port().to_be_bytes());
        }
        format!("VELA1-{}", B64.encode(bytes))
    }
    pub fn parse(code: &str) -> Result<Self> {
        if code.len() > 110 {
            return Err(BAD_CODE);
        }
        let bytes = B64
            .decode(code.trim().strip_prefix("VELA1-").ok_or(BAD_CODE)?)
            .map_err(|_| BAD_CODE)?;
        if !matches!(bytes.len(), 48 | 54) {
            return Err(BAD_CODE);
        }
        let id = EndpointId::from_bytes(bytes[..32].try_into().map_err(|_| BAD_CODE)?)
            .map_err(|_| BAD_CODE)?;
        let nonce = bytes[32..48].try_into().map_err(|_| BAD_CODE)?;
        let hint = if bytes.len() == 54 {
            let ip = Ipv4Addr::new(bytes[48], bytes[49], bytes[50], bytes[51]);
            let addr = SocketAddr::from((ip, u16::from_be_bytes([bytes[52], bytes[53]])));
            if !valid_lan(&addr) {
                return Err(BAD_CODE);
            }
            Some(addr)
        } else {
            None
        };
        Ok(Self { id, nonce, hint })
    }
}

pub async fn bind(profile: &mut Profile, local: bool) -> Result<Endpoint> {
    let mut port = if profile.dial { 0 } else { profile.port };
    let ep = loop {
        let mut builder = if local {
            Endpoint::builder(presets::Minimal)
        } else {
            Endpoint::builder(presets::N0)
        };
        if port != 0 || local {
            let ip = if local {
                Ipv4Addr::LOCALHOST
            } else {
                Ipv4Addr::UNSPECIFIED
            };
            builder = builder
                .clear_ip_transports()
                .bind_addr((ip, port))
                .map_err(|_| OFFLINE)?;
        }
        let result = builder
            .secret_key(SecretKey::from_bytes(&profile.secret))
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await;
        match result {
            Ok(ep) => break ep,
            Err(_) if port != 0 => port = 0,
            Err(_) => return Err(OFFLINE),
        }
    };
    profile.port = ep
        .addr()
        .ip_addrs()
        .find(|s| s.is_ipv4())
        .map_or(0, SocketAddr::port);
    Ok(ep)
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Hello {
    nonce: Option<[u8; 16]>,
    platform: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Packet {
    Confirm,
    Settings(Options),
    Batch {
        seq: u64,
        entries: Vec<Entry>,
    },
    Receipt {
        seq: u64,
        stored: bool,
        conflicts: usize,
        added: usize,
    },
    Ping,
    Pong,
}
pub struct Channel {
    pub conn: Connection,
    pub out: SendStream,
    pub input: RecvStream,
    pub name: String,
}
impl Channel {
    pub fn code(&self) -> Result<u32> {
        let mut digits = [0; 4];
        self.conn
            .export_keying_material(&mut digits, b"EXPORTER-vela-device-confirmation-v1", ALPN)
            .map_err(|_| FAILED)?;
        Ok(u32::from_be_bytes(digits) % 1_000_000)
    }
}
pub async fn write<T: Serialize>(s: &mut SendStream, msg: &T) -> Result<()> {
    let bytes = Zeroizing::new(serde_json::to_vec(msg).map_err(|_| FAILED)?);
    if bytes.len() > MAX {
        return Err(FAILED);
    }
    let len = (bytes.len() as u32).to_be_bytes();
    timeout(Duration::from_secs(25), async {
        s.write_all(&len).await.map_err(|_| OFFLINE)?;
        s.write_all(&bytes).await.map_err(|_| OFFLINE)
    })
    .await
    .map_err(|_| OFFLINE)?
}
pub async fn read<T: DeserializeOwned>(s: &mut RecvStream, limit: usize) -> Result<T> {
    let mut head = [0; 4];
    s.read_exact(&mut head).await.map_err(|_| OFFLINE)?;
    let len = u32::from_be_bytes(head) as usize;
    if len == 0 || len > limit.min(MAX) {
        return Err(FAILED);
    }
    let mut bytes = Zeroizing::new(vec![0; len]);
    s.read_exact(&mut bytes).await.map_err(|_| OFFLINE)?;
    serde_json::from_slice(&bytes).map_err(|_| FAILED)
}
pub async fn connect(ep: &Endpoint, profile: &Profile, nonce: Option<[u8; 16]>) -> Result<Channel> {
    let conn = if profile.dial {
        timeout(
            Duration::from_secs(24),
            ep.connect(profile.address()?, ALPN),
        )
        .await
        .map_err(|_| OFFLINE)?
        .map_err(|_| OFFLINE)?
    } else {
        loop {
            let incoming = ep.accept().await.ok_or(OFFLINE)?;
            if let Ok(Ok(c)) = timeout(Duration::from_secs(8), incoming).await {
                if nonce.is_some() || c.remote_id().as_bytes() == &profile.remote {
                    break c;
                }
                c.close(0u32.into(), b"");
            }
        }
    };
    // No 0-RTT. A returning peer must prove ownership of the exact paired ID.
    if (profile.dial || nonce.is_none()) && conn.remote_id().as_bytes() != &profile.remote {
        return Err(BAD_CODE);
    }
    timeout(Duration::from_secs(12), async {
        let hello = Hello {
            nonce,
            platform: std::env::consts::OS.to_owned(),
        };
        let (mut out, mut input) = if profile.dial {
            let (mut s, r) = conn.open_bi().await.map_err(|_| OFFLINE)?;
            write(&mut s, &hello).await?;
            (s, r)
        } else {
            conn.accept_bi().await.map_err(|_| OFFLINE)?
        };
        let other: Hello = read(&mut input, 512).await?;
        if other.nonce != if profile.dial { None } else { nonce } {
            return Err(BAD_CODE);
        }
        let name = match other.platform.as_str() {
            "windows" => "Windows",
            "linux" => "Linux",
            "macos" => "macOS",
            "android" => "Android",
            _ => return Err(BAD_CODE),
        }
        .to_owned();
        if !profile.dial {
            write(
                &mut out,
                &Hello {
                    nonce: None,
                    ..hello
                },
            )
            .await?;
        }
        Ok(Channel {
            conn,
            out,
            input,
            name,
        })
    })
    .await
    .map_err(|_| OFFLINE)?
}
