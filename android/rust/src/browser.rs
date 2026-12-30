use crate::{assistant, forms, guide, secrets::Peer, updates, wallet};
use std::sync::{Arc, mpsc::Sender};

pub enum Message {
    Route(crate::privacy::Event),
    Suggestions(serde_json::Value),
    Wallet(wallet::Event),
    Devices(crate::devices::Event),
    Form(forms::Event),
    Assistant(assistant::Event),
    Guide(guide::Event),
    Release(updates::ResultState),
    Install(crate::installer::Event),
    Extensions(crate::extensions::Event),
}

#[derive(Clone)]
pub struct Tx {
    pub pipe: Sender<Message>,
    pub peer: Arc<Peer>,
}
pub fn send(tx: &Tx, message: Message) {
    if tx.pipe.send(message).is_ok() {
        tx.peer.wake()
    }
}
