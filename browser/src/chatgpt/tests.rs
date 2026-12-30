use super::*;
#[test]
fn credentials_never_enter_public_config() {
    let dir = tempfile::tempdir().unwrap();
    let store = Storage {
        db: Store::named(dir.path(), true, "chatgpt"),
        root: dir.path().to_owned(),
    };
    let mut c = Credential::default();
    c.access.push_str("synthetic-access");
    c.identity.push_str("synthetic-id");
    c.refresh.push_str("synthetic-refresh");
    c.sub.push_str("synthetic-sub");
    c.client.push_str("synthetic-client");
    c.model.push_str("fixture");
    c.enabled = true;
    let info = Public::from(&c);
    assert!(!info.active);
    c.welcomed = true;
    assert!(Public::from(&c).active);
    assert!(
        !serde_json::to_string(&Public::from(&c))
            .unwrap()
            .contains("synthetic")
    );
    store.save(&c).unwrap();
    assert!(store.get().unwrap().access == c.access);
    let _locked = store.lock().unwrap();
    assert!(store.lock().is_err());
    assert!(
        Store::named(dir.path(), true, "devices")
            .load()
            .unwrap()
            .is_empty()
    );
}
#[test]
fn failed_load_keeps_the_plan_selected_until_user_action() {
    let dir = tempfile::tempdir().unwrap();
    let mut plan = Manager::new(dir.path(), true);
    assert!(!plan.pending());
    plan.storage.choose(true).unwrap();
    assert!(plan.storage.chosen());
    plan.checking = true;
    plan.running = Some(oneshot::channel().0);
    assert!(plan.finish(0, Err(STORAGE)));
    assert!(plan.pending());
    assert!(plan.status()["blocked"] == true);
    plan.storage.choose(false).unwrap();
    assert!(!plan.storage.chosen());
    plan.running = Some(oneshot::channel().0);
    assert!(plan.finish(0, Ok(Public::default())));
    assert!(!plan.pending());
}
