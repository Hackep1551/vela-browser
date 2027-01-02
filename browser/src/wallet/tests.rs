use super::*;
use std::fs;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "Vela-Fixture-{:032x}",
            u128::from_le_bytes(sealed::random().unwrap())
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        for name in [
            "autofill.vault",
            "autofill.lock",
            "wallet-device",
            "wallet-key-v1.dpapi",
        ] {
            let _ = fs::remove_file(self.0.join(name));
        }
        let _ = fs::remove_dir(&self.0);
    }
}
const MASTER: &str = "only a temporary fixture";
const LOGIN: &str = "a sample password with spaces";
const PAN: &str = "0000000000000018";

fn open(root: &Path, remember: bool) -> Worker {
    let mut worker = Worker::new(root, true);
    let state = worker
        .request(Request::Unlock {
            master: Sensitive(MASTER.to_owned()),
            create: true,
            remember,
        })
        .unwrap();
    assert_eq!(state["unlocked"], true);
    worker
}

fn account(password: &str) -> Secret {
    Secret::Login {
        origin: "https://example.org/signin#example".into(),
        username: "Example Reader".into(),
        password: password.into(),
    }
}

#[test]
fn encrypted_storage_reveal_and_session_expiration() {
    let f = Fixture::new();
    let mut worker = open(&f.0, true);
    worker.save(account(LOGIN)).unwrap();
    worker
        .save(Secret::Card {
            number: PAN.to_string(),
            expiry: "03/38".into(),
        })
        .unwrap();
    let path = f.0.join("autofill.vault");
    let bytes = fs::read(&path).unwrap();
    for s in [LOGIN, MASTER, PAN, "Example Reader", "example.org"] {
        assert!(!bytes.windows(s.len()).any(|b| b == s.as_bytes()));
    }
    assert_eq!(worker.status()["cards"], 1);
    let login = worker
        .request(Request::List {
            kind: Kind::Login,
            origin: Some("https://example.org".into()),
            query: None,
            offset: None,
        })
        .unwrap();
    assert_eq!(login["count"], 1);
    assert!(!login.to_string().contains(LOGIN));
    let uid = login["rows"][0]["uid"].as_str().unwrap().to_string();
    let cards = worker
        .request(Request::List {
            kind: Kind::Card,
            origin: None,
            query: None,
            offset: None,
        })
        .unwrap();
    assert_eq!(cards["rows"][0]["last4"], "0018");
    assert!(!cards.to_string().contains(PAN));
    let card = cards["rows"][0]["uid"].as_str().unwrap().to_string();
    for site in [
        "https://www.example.org",
        "http://example.org",
        "https://example.org:444",
        "https://example.org.invalid",
    ] {
        let event = worker.work(Task::Fill {
            ticket: 1,
            uid: uid.clone(),
            kind: Kind::Login,
            origin: site.to_owned(),
        });
        assert!(!matches!(event, Event::Fill { .. }));
    }
    assert!(matches!(
        worker.work(Task::Fill {
            ticket: 2,
            uid: uid.clone(),
            kind: Kind::Login,
            origin: "https://example.org".to_owned()
        }),
        Event::Fill { ticket: 2, .. }
    ));
    worker.lock();
    assert!(
        worker
            .request(Request::List {
                kind: Kind::Login,
                origin: None,
                query: None,
                offset: None
            })
            .is_err()
    );
    assert_eq!(worker.request(Request::Quick {}).unwrap()["unlocked"], true);
    let reveal = |id: &str, m: &str| Request::Reveal {
        uid: id.to_owned(),
        master: Sensitive(m.to_owned()),
    };
    assert!(worker.request(reveal(&uid, "wrong password")).is_err());
    assert!(worker.request(reveal(&card, MASTER)).is_err());
    assert_eq!(
        worker.request(reveal(&uid, MASTER)).unwrap()["password"],
        LOGIN
    );
    assert_eq!(
        worker.save(account("new temporary test entry")).unwrap()["updated"],
        true
    );
    assert_eq!(worker.status()["logins"], 1);
    worker.request(Request::ForgetDevice {}).unwrap();
    worker.touched = Instant::now() - TIMEOUT;
    assert!(worker.request(reveal(&uid, MASTER)).is_err());
    assert!(!worker.status()["unlocked"].as_bool().unwrap());
    assert!(worker.request(Request::Quick {}).is_err());
}
#[test]
fn stale_concurrent_writes_and_corrupt_data_are_rejected() {
    let f = Fixture::new();
    assert!(sealed::Open::create(&f.0, "short").is_err());
    let mut worker = open(&f.0, false);
    let key = worker.open.as_ref().unwrap().quick_key();
    let mut other = sealed::Open::fast(&f.0, key.as_bytes()).unwrap();
    worker.save(account(LOGIN)).unwrap();
    assert!(other.write(vec![]).is_err());
    let file = f.0.join("autofill.vault");
    let mut corrupted = fs::read(&file).unwrap();
    *corrupted.last_mut().unwrap() ^= 1;
    fs::write(&file, &corrupted).unwrap();
    assert!(sealed::Open::fast(&f.0, key.as_bytes()).is_err());
    assert!(sealed::Open::unlock(&f.0, MASTER).is_err());
    assert!(sealed::Open::create(&f.0, MASTER).is_err());
    assert_eq!(fs::read(file).unwrap(), corrupted);
}
#[test]
fn import_requires_approval_and_is_cancelled_on_lock() {
    let f = Fixture::new();
    let mut worker = open(&f.0, false);
    let upload = |w: &mut Worker| {
        w.request(Request::CsvBegin {}).unwrap();
        for chunk in b"url,username,password\r\nhttps://example.org,user,test-fixture\r\nhttps://example.org,user,other".chunks(7){
            w.request(Request::CsvPart{data:Sensitive(STANDARD.encode(chunk))}).unwrap();
        }
        let result = w.request(Request::CsvPreview {}).unwrap();
        assert_eq!(result, json!({"count":1,"duplicates":1,"rejected":0}));
        assert_eq!(w.status()["logins"], 0);
    };
    upload(&mut worker);
    worker.request(Request::CancelImport {}).unwrap();
    assert!(worker.request(Request::CsvImport {}).is_err());
    upload(&mut worker);
    worker.lock();
    assert!(worker.request(Request::CsvImport {}).is_err());
    worker
        .request(Request::Unlock {
            master: Sensitive(MASTER.into()),
            create: false,
            remember: false,
        })
        .unwrap();
    upload(&mut worker);
    assert_eq!(worker.request(Request::CsvImport {}).unwrap()["added"], 1);
    assert!(worker.request(Request::CsvImport {}).is_err());
    assert_eq!(worker.status()["logins"], 1);
}
#[test]
fn encrypted_vault_bundle_round_trip_requires_the_master_password() {
    let source = Fixture::new();
    let mut writer = open(&source.0, false);
    writer.save(account(LOGIN)).unwrap();
    let exported = writer.request(Request::ExportVault {}).unwrap();
    let encoded = exported["vault"].as_str().unwrap().to_owned();
    assert!(!encoded.contains(LOGIN));

    let target = Fixture::new();
    let mut reader = Worker::new(&target.0, true);
    assert!(
        reader
            .request(Request::ImportVault {
                data: Sensitive(encoded.clone()),
                master: Sensitive("wrong password".into()),
            })
            .is_err()
    );
    assert!(!target.0.join("autofill.vault").exists());
    let state = reader
        .request(Request::ImportVault {
            data: Sensitive(encoded),
            master: Sensitive(MASTER.into()),
        })
        .unwrap();
    assert_eq!(state["logins"], 1);
    let rows = reader
        .request(Request::List {
            kind: Kind::Login,
            origin: None,
            query: None,
            offset: None,
        })
        .unwrap();
    assert_eq!(rows["count"], 1);
}

#[test]
fn reject_bad_cards_and_forbid_security_codes() {
    assert!(!valid_card("0000000000000000", "00/25"));
    assert!(!valid_card(PAN, "13/30"));
    assert!(!valid_card("0000000000000019", "03/32"));
    assert!(valid_card(PAN, "03/32"));
    for field in ["cvv", "cvc", "pin", "otp"] {
        let mut data = json!({"kind":"card","number":PAN,"expiry":"03/32"});
        data[field] = json!("x");
        assert!(serde_json::from_value::<Secret>(data).is_err());
    }
}

#[test]
fn device_exchange_filters_records_respects_locks_and_never_overwrites_conflicts() {
    let f = Fixture::new();
    let mut worker = open(&f.0, false);
    worker.save(account(LOGIN)).unwrap();
    let card = || Secret::Card {
        number: PAN.to_owned(),
        expiry: "06/36".into(),
    };
    let touched = worker.touched;
    assert!(worker.exchange(true, false, Some(vec![card()])).is_none());
    let changes = worker
        .exchange(true, true, Some(vec![account("different"), card(), card()]))
        .unwrap();
    assert_eq!((changes.added, changes.conflicts), (1, 1));
    let only_logins = worker.exchange(true, false, None).unwrap().items;
    assert_eq!(only_logins.len(), 1);
    assert!(matches!(&only_logins[0],Secret::Login{password,..} if password==LOGIN));
    assert_eq!(worker.exchange(false, true, None).unwrap().items.len(), 1);
    assert_eq!(worker.touched, touched);
    worker.touched = Instant::now() - TIMEOUT;
    assert!(worker.exchange(true, true, None).is_none());
    assert!(worker.exchange(false, true, Some(vec![card()])).is_none());
    worker.lock();
    assert!(worker.exchange(true, true, None).is_none());
}
