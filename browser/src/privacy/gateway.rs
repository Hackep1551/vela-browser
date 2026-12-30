//! A local adapter for the system WebViews. Only SOCKS5 domain-name CONNECT
//! goes through it. No direct transport, local name lookup or UDP forwarding.
use std::{io, net::Ipv4Addr, sync::Arc, time::Duration};

use arti_client::TorClient;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, copy_bidirectional},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};
use tokio_socks::tcp::Socks5Stream;
use tor_rtcompat::PreferredRuntime;

use super::{Endpoint, Upstream, destination};

pub(crate) const TEST_HOST: &str = "check.vela.invalid";
pub(crate) const TEST_URL: &str = "http://check.vela.invalid/";
const OK: &[u8] = &[5, 0, 0, 1, 0, 0, 0, 0, 0, 0];
const FAILED: &[u8] = &[5, 2, 0, 1, 0, 0, 0, 0, 0, 0];

#[derive(Clone)]
pub(super) enum Path {
    Tor(Arc<TorClient<PreferredRuntime>>),
    Socks(Upstream),
}

pub(super) async fn check_proxy(proxy: &Upstream) -> io::Result<()> {
    let mut socket = TcpStream::connect((proxy.host.as_str(), proxy.port)).await?;
    socket.write_all(&[5, 1, 0]).await?;
    let mut reply = [0; 2];
    socket.read_exact(&mut reply).await?;
    if reply == [5, 0] {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}

pub(super) async fn bind(path: &Path) -> io::Result<(TcpListener, Endpoint)> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let port = listener.local_addr()?.port();
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| io::ErrorKind::Other)?;
    let nonce = u128::from_le_bytes(random);
    let endpoint = Endpoint {
        port,
        tor: matches!(path, Path::Tor(_)),
        marker: format!("Vela-{nonce:032x}"),
    };
    Ok((listener, endpoint))
}

pub(super) async fn serve(listener: TcpListener, path: Path, endpoint: Endpoint) -> io::Result<()> {
    let slots = Arc::new(Semaphore::new(96));
    loop {
        let (client, addr) = listener.accept().await?;
        if !addr.ip().is_loopback() {
            continue;
        }
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let path = path.clone();
        let endpoint = endpoint.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let _ = exchange(client, &path, &endpoint).await;
        });
    }
}

// Reject numeric addresses, SOCKS4, BIND, RESOLVE and authentication.
// The destination is validated again here, including subresource requests.
async fn request(stream: &mut TcpStream) -> io::Result<(String, u16)> {
    let invalid = io::ErrorKind::InvalidInput;
    if stream.read_u8().await? != 5 {
        return Err(invalid.into());
    }
    let mut buffer = [0; 255];
    let n = stream.read_u8().await? as usize;
    stream.read_exact(&mut buffer[..n]).await?;
    if !buffer[..n].contains(&0) {
        stream.write_all(&[5, 255]).await?;
        return Err(invalid.into());
    }
    stream.write_all(&[5, 0]).await?;
    stream.read_exact(&mut buffer[..4]).await?;
    if buffer[..4] != [5, 1, 0, 3] {
        return Err(invalid.into());
    }
    let n = stream.read_u8().await? as usize;
    stream.read_exact(&mut buffer[..n]).await?;
    let host = std::str::from_utf8(&buffer[..n])
        .map_err(|_| invalid)?
        .to_ascii_lowercase();
    let port = stream.read_u16().await?;
    Ok((host, port))
}

async fn verify(mut stream: TcpStream, endpoint: &Endpoint) -> io::Result<()> {
    stream.write_all(OK).await?;
    let mut head = [0; 8192];
    let mut n = 0;
    while n < head.len() {
        let read = stream.read(&mut head[n..]).await?;
        if read == 0 {
            break;
        }
        n += read;
        if head[..n].windows(4).any(|bytes| bytes == b"\r\n\r\n") {
            if !head.starts_with(b"GET / HTTP/1.") {
                break;
            }
            let body = format!("<!doctype html><title>{}</title>", endpoint.marker);
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).await?;
            return stream.shutdown().await;
        }
    }
    Err(io::ErrorKind::InvalidInput.into())
}

trait Transport: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Transport for T {}

async fn connect(path: &Path, host: &str, port: u16) -> Option<Box<dyn Transport>> {
    match path {
        Path::Tor(client) => Some(Box::new(client.connect((host, port)).await.ok()?)),
        Path::Socks(proxy) => {
            let upstream = TcpStream::connect((proxy.host.as_str(), proxy.port))
                .await
                .ok()?;
            Some(Box::new(
                Socks5Stream::connect_with_socket(upstream, (host, port))
                    .await
                    .ok()?,
            ))
        }
    }
}

async fn exchange(mut client: TcpStream, path: &Path, endpoint: &Endpoint) -> io::Result<()> {
    let (host, port) = timeout(Duration::from_secs(6), request(&mut client)).await??;
    if host == TEST_HOST && port == 80 {
        return timeout(Duration::from_secs(6), verify(client, endpoint)).await?;
    }
    if destination(&host, port, endpoint.tor)
        && let Ok(Some(mut target)) =
            timeout(Duration::from_secs(45), connect(path, &host, port)).await
    {
        client.write_all(OK).await?;
        copy_bidirectional(&mut client, &mut target).await?;
        return Ok(());
    }
    client.write_all(FAILED).await
}
