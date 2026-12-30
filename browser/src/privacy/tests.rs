use super::*;

#[test]
fn route_is_distinct_from_regular_and_cannot_reach_local_sites() {
    let onion = format!("http://{}.onion/", "a".repeat(56));
    assert!(address(&onion, None).is_none());
    assert!(address(&onion, Some(false)).is_none());
    assert!(address(&onion, Some(true)).is_some());
    for url in [
        "file:///tmp",
        "http://localhost/",
        "http://x.localhost/",
        "http://127.0.0.1/",
        "http://[::1]/",
        "http://0x7f000001/",
        "http://example.org:1080",
        "http://vela.browser/",
        "https://name:password@example.org",
        TEST_URL,
        "http://example.onion/",
    ] {
        assert!(address(url, Some(true)).is_none(), "{url}");
    }
    assert!(address("https://example.org", Some(true)).is_some());
}

#[test]
fn parse_proxy_only_accepts_a_single_endpoint() {
    for raw in [
        "127.0.0.1:19050",
        "socks5://proxy.example:1080",
        "[::1]:9050",
    ] {
        assert!(upstream(raw).is_some(), "{raw}");
    }
    for raw in [
        "",
        "socks://x:1",
        "http://x:80",
        "x:0",
        "x:65536",
        "x:abc",
        "user@x:80",
        "bad.onion:80",
        "proxy:80/path",
        "proxy:80?",
        "127.0.0.1:80 --arg",
        "x#y:80",
        "%41:80",
        "host.:80",
    ] {
        assert!(upstream(raw).is_none(), "{raw}");
    }
}

fn web(endpoint: &Endpoint) -> reqwest::Client {
    reqwest::Client::builder()
        .proxy(reqwest::Proxy::all(format!("socks5h://127.0.0.1:{}", endpoint.port)).unwrap())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(55))
        .build()
        .unwrap()
}

#[tokio::test]
async fn forwarding_preserves_hostname_and_closes_on_failure() {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };
    let server = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let path = gateway::Path::Socks(Upstream {
        host: "127.0.0.1".into(),
        port: server.local_addr().unwrap().port(),
    });
    let (listener, endpoint) = gateway::bind(&path).await.unwrap();
    let gateway = tokio::spawn(gateway::serve(listener, path, endpoint.clone()));
    let web = web(&endpoint);
    let body = web
        .get(TEST_URL)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(body.contains(&endpoint.marker));
    assert!(web.get("http://localhost/").send().await.is_err());
    let fake = tokio::spawn(async move {
        let (mut upstream, _) = server.accept().await.unwrap();
        let mut head = [0; 3];
        upstream.read_exact(&mut head).await.unwrap();
        assert_eq!(head, [5, 1, 0]);
        upstream.write_all(&[5, 0]).await.unwrap();
        let mut command = [0; 5];
        upstream.read_exact(&mut command).await.unwrap();
        assert_eq!(command[..4], [5, 1, 0, 3]);
        let mut name = vec![0; command[4] as usize];
        upstream.read_exact(&mut name).await.unwrap();
        assert_eq!(name, b"unresolved.example");
        assert_eq!(upstream.read_u16().await.unwrap(), 80);
        upstream
            .write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0])
            .await
            .unwrap();
        let mut data = [0; 512];
        let n = upstream.read(&mut data).await.unwrap();
        assert!(data[..n].starts_with(b"GET /test "));
        upstream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            .await
            .unwrap();
    });
    let url = "http://unresolved.example/test";
    assert_eq!(
        web.get(url).send().await.unwrap().text().await.unwrap(),
        "ok"
    );
    fake.await.unwrap();
    assert!(web.get(url).send().await.is_err());
    gateway.abort();
    let _ = gateway.await;
    assert!(web.get(TEST_URL).send().await.is_err());
}

#[tokio::test]
#[ignore = "live Tor connectivity"]
async fn actual_tor_exit() {
    let tmp = tempfile::tempdir().unwrap();
    let path = route(tmp.path().to_owned(), None).await.unwrap();
    let (listener, endpoint) = gateway::bind(&path).await.unwrap();
    let task = tokio::spawn(gateway::serve(listener, path, endpoint.clone()));
    let value = web(&endpoint)
        .get("https://check.torproject.org/api/ip")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<serde_json::Value>()
        .await
        .unwrap();
    assert_eq!(value["IsTor"].as_bool(), Some(true));
    task.abort();
}
