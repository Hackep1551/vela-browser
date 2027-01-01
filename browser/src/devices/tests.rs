use super::{data::*, wire::*, *};
use std::time::Duration;

#[test]
fn sanitized_addresses_and_consent() {
    let mut p = Page {
        category: Category::Visit,
        url: "https://example.org/search?q=rust#ignore".into(),
        title: "Hello".into(),
        stamp: 5,
    };
    assert!(p.clean());
    assert_eq!(p.url, "https://example.org/search?q=rust");
    let allowed = Options {
        history: true,
        ..Default::default()
    };
    let never = Options::default();
    let entry = Entry::Page(p.clone());
    assert!(!allowed.common(never).accepts(&entry));
    assert!(allowed.common(allowed).accepts(&entry));
    for url in [
        "http://127.0.0.1/",
        "https://x.local/",
        "https://x.onion/",
        "https://example.org/?access_token=example",
        "https://user@example.org/",
        "https://translate.google.com/?text=example",
        "file:///test",
        "https://example.org/oauth/callback",
    ] {
        p.url = url.into();
        assert!(!p.clean());
    }
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("known");
    let mut ledger = Receipts::new(file.clone(), &[1; 32]).unwrap();
    let mark = ledger.key(&entry).unwrap();
    ledger.remember(&[mark, mark]).unwrap();
    let other = Receipts::new(file.clone(), &[1; 32]).unwrap();
    assert!(other.contains(&mark));
    assert_eq!(std::fs::read(&file).unwrap().len(), 32);
    std::fs::write(&file, [mark.as_slice(), &[1, 2, 3]].concat()).unwrap();
    let mut recovered = Receipts::new(file.clone(), &[1; 32]).unwrap();
    recovered.remember(&[[2; 32]]).unwrap();
    let recovered = Receipts::new(file.clone(), &[1; 32]).unwrap();
    assert!(recovered.contains(&mark) && recovered.contains(&[2; 32]));
    assert_eq!(std::fs::read(&file).unwrap().len(), 64);
}

async fn roundtrip(local: bool) -> Result<()> {
    let mut host = Profile::fresh(false)?;
    let mut phone = Profile::fresh(true)?;
    let server = bind(&mut host, local).await?;
    let client = bind(&mut phone, local).await?;
    if !local {
        tokio::time::timeout(Duration::from_secs(35), async {
            tokio::join!(client.online(), server.online());
        })
        .await
        .map_err(|_| OFFLINE)?;
    }
    let mut invitation = Invite::new(&server)?;
    if !local {
        invitation.hint = None;
    }
    let code = invitation.encode();
    let ticket = Invite::parse(&code)?;
    assert!(Invite::parse("VELA1-wrong").is_err());
    phone.remote = *ticket.id.as_bytes();
    phone.hint = ticket.hint;
    let (mut a, mut b) = tokio::try_join!(
        connect(&server, &host, Some(invitation.nonce)),
        connect(&client, &phone, Some(ticket.nonce))
    )?;
    assert_eq!(a.code()?, b.code()?);
    host.remote = *a.conn.remote_id().as_bytes();
    assert_eq!(host.remote, *client.id().as_bytes());
    assert_eq!(b.conn.remote_id(), server.id());
    if local {
        write(
            &mut a.out,
            &Packet::Batch {
                seq: 1,
                entries: vec![Entry::Page(Page {
                    category: Category::Link,
                    url: "https://example.org/".into(),
                    title: "Fixture".into(),
                    stamp: 1,
                })],
            },
        )
        .await?;
        assert!(matches!(
            read::<Packet>(&mut b.input, 4000).await?,
            Packet::Batch { seq: 1, .. }
        ));
    }
    client.network_change().await;
    write(&mut b.out, &Packet::Ping).await?;
    assert!(matches!(
        read::<Packet>(&mut a.input, 400).await?,
        Packet::Ping
    ));
    write(&mut a.out, &Packet::Pong).await?;
    assert!(matches!(
        read::<Packet>(&mut b.input, 400).await?,
        Packet::Pong
    ));
    a.conn.close(0u32.into(), b"");
    client.close().await;
    server.close().await;
    Ok(())
}
#[tokio::test]
async fn edits_do_not_interrupt_reconnection_or_hide_a_network_change() {
    use super::session::{Control, reconnect_action};
    let (tx, mut rx) = tokio::sync::mpsc::channel(8);
    for cmd in [
        Control::Changed,
        Control::Pages,
        Control::NetworkReady,
        Control::Refresh,
    ] {
        assert!(tx.try_send(cmd).is_ok());
    }
    drop(tx);
    assert!(matches!(
        reconnect_action(&mut rx).await,
        Some(Control::NetworkReady)
    ));
    assert!(matches!(
        reconnect_action(&mut rx).await,
        Some(Control::Refresh)
    ));
    assert!(reconnect_action(&mut rx).await.is_none());
}

#[tokio::test]
async fn local_pair() {
    tokio::time::timeout(Duration::from_secs(15), roundtrip(true))
        .await
        .unwrap()
        .unwrap();
}
#[tokio::test]
#[ignore = "requires the public iroh discovery service, uses fresh endpoint keys and a ping only"]
async fn remote_pair() {
    tokio::time::timeout(Duration::from_secs(75), roundtrip(false))
        .await
        .unwrap()
        .unwrap();
}
