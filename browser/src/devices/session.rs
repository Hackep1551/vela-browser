use super::{
    data::{Entry, Mark, Options, Page, Receipts},
    hub::{Event, Notice, Storage},
    wire::{Channel, Invite, Packet, Profile},
    *,
};
use crate::{
    browser::{Message, Tx, send},
    wallet::Wallet,
};
use iroh::Endpoint;
use serde_json::{Value, json};
use std::{
    collections::{HashSet, VecDeque},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot},
    time::{Instant, sleep, timeout},
};
const EXPIRED: &str = "Приглашение истекло. Создайте новое на первом устройстве.";
const WAIT: Duration = Duration::from_secs(20);

pub(super) enum Start {
    Restore,
    Invite,
    Join(String),
    Forget,
}
pub(super) enum Control {
    Confirm(u32),
    Settings(Options),
    Changed,
    Pages,
    Refresh,
    NetworkReady,
}

// An ordinary edit must not cancel an in-flight connection or restart the
// backoff. A fresh session already reads the latest local data.
pub(super) async fn reconnect_action(rx: &mut mpsc::Receiver<Control>) -> Option<Control> {
    while let Some(cmd) = rx.recv().await {
        match cmd {
            Control::Changed | Control::Pages | Control::Confirm(_) => continue,
            other => return Some(other),
        }
    }
    None
}

pub(super) struct Worker {
    storage: Storage,
    wallet: Wallet,
    tx: Tx,
    local: bool,
    endpoint: Option<Endpoint>,
    rx: mpsc::Receiver<Control>,
}
impl Worker {
    pub fn new(
        storage: Storage,
        wallet: Wallet,
        tx: Tx,
        local: bool,
        rx: mpsc::Receiver<Control>,
    ) -> Self {
        Self {
            storage,
            wallet,
            tx,
            local,
            rx,
            endpoint: None,
        }
    }
    fn notify(&self, n: Notice) {
        send(
            &self.tx,
            Message::Devices(Event(self.storage.generation, n)),
        )
    }
    fn ui(&self, value: Value) {
        self.notify(Notice::Ui(value));
    }
    pub fn run(mut self, mode: Start, done: oneshot::Receiver<()>) {
        let status = if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            rt.block_on(async {
                let result = tokio::select! {
                    biased;
                    _=done=>Ok(()),
                    status=self.drive(mode)=>status,
                };
                if let Some(ep) = self.endpoint.take() {
                    let _ = timeout(Duration::from_secs(2), ep.close()).await;
                }
                result
            })
        } else {
            Err(FAILED)
        };
        if let Err(message) = status {
            self.ui(json!({"kind":"devices","stage":"error","message":message}));
        }
    }
    async fn drive(&mut self, mode: Start) -> Result<()> {
        if matches!(mode, Start::Forget) {
            self.storage.erase()?;
            self.ui(json!({"kind":"devices","stage":"off","forgot":true}));
            return Ok(());
        }
        let stored = self.storage.store.load().map_err(|_| STORE_ERROR)?;
        let restore = matches!(mode, Start::Restore);
        let mut profile = if restore {
            serde_json::from_slice::<Profile>(&stored).map_err(|_| STORE_ERROR)?
        } else {
            if !stored.is_empty() {
                return Err(STORE_ERROR);
            }
            Profile::fresh(matches!(mode, Start::Join(_)))?
        };
        drop(stored);
        let ep = wire::bind(&mut profile, self.local).await?;
        self.endpoint = Some(ep.clone());
        let mut channel = if restore {
            None
        } else {
            Some(
                timeout(Duration::from_secs(180), self.pair(&ep, &mut profile, mode))
                    .await
                    .map_err(|_| EXPIRED)??,
            )
        };
        let mut ledger = Receipts::new(self.storage.book(), &profile.journal)?;
        let mut delay = 1;
        let mut announce = true;
        loop {
            if let Some(conn) = channel.take() {
                delay = 1;
                announce = true;
                let result = self.online(&mut profile, conn, &mut ledger).await;
                if result == Err(STORE_ERROR) {
                    return result;
                }
            }
            if announce {
                self.offline(&profile);
                announce = false;
            }
            let wait_secs = delay;
            let mut waiting = Box::pin(async {
                if wait_secs > 1 {
                    sleep(Duration::from_secs(wait_secs)).await;
                }
                wire::connect(&ep, &profile, None).await
            });
            let event = tokio::select! {
                connected=&mut waiting=>Some(connected),
                cmd = reconnect_action(&mut self.rx) => {
                    drop(waiting);
                    match cmd {
                        None => return Ok(()),
                        Some(Control::Settings(options)) if profile.options != options => {
                            profile.options = options;
                            self.storage.save(&profile)?;
                            announce = true;
                        }
                        Some(Control::NetworkReady) => {
                            ep.network_change().await;
                            delay = 1;
                        }
                        Some(Control::Refresh) => delay = 1,
                        _ => {}
                    }
                    None
                }
            };
            if let Some(result) = event {
                match result {
                    Ok(c) => channel = Some(c),
                    Err(_) => {
                        delay = (delay * 2).min(30);
                    }
                }
            }
        }
    }
    fn offline(&self, p: &Profile) {
        self.ui(json!({"kind":"devices","stage":"offline","paired":true,"name":p.name,"options":p.options}));
    }
    async fn pair(&mut self, ep: &Endpoint, p: &mut Profile, start: Start) -> Result<Channel> {
        let nonce = match start {
            Start::Invite => {
                let ticket = Invite::new(ep)?;
                let code = ticket.encode();
                let qr = qrcode::QrCode::new(&code).map_err(|_| FAILED)?;
                let pixels = qr
                    .to_colors()
                    .iter()
                    .map(|c| if *c == qrcode::Color::Dark { '1' } else { '0' })
                    .collect::<String>();
                self.ui(json!({"kind":"devices","stage":"invite","code":code,"width":qr.width(),"pixels":pixels}));
                ticket.nonce
            }
            Start::Join(code) => {
                let ticket = Invite::parse(&code)?;
                p.remote = *ticket.id.as_bytes();
                p.hint = ticket.hint;
                ticket.nonce
            }
            _ => return Err(FAILED),
        };
        let mut link = wire::connect(ep, p, Some(nonce)).await?;
        let code = link.code()?;
        self.ui(json!({"kind":"devices","stage":"confirm","name":link.name,"code":format!("{code:06}")}));
        loop {
            tokio::select! {
                _=link.conn.closed()=>return Err(OFFLINE),
                cmd=self.rx.recv()=>match cmd{
                    Some(Control::Confirm(n)) if n==code=>break,
                    Some(Control::Confirm(_))|None=>return Err(wire::BAD_CODE),
                    _=>{}
                }
            }
        }
        self.ui(json!({"kind":"devices","stage":"confirming","name":link.name,"code":format!("{code:06}")}));
        wire::write(&mut link.out, &Packet::Confirm).await?;
        if !matches!(wire::read(&mut link.input, 256).await?, Packet::Confirm) {
            return Err(wire::BAD_CODE);
        }
        p.remote = *link.conn.remote_id().as_bytes();
        p.name = link.name.clone();
        self.storage.save(p)?;
        Ok(link)
    }
}

struct Pending {
    seq: u64,
    marks: Vec<Mark>,
    manual: Vec<u64>,
    start: Instant,
}
const PAGE_BATCH: usize = 128;
const SECRET_BATCH: usize = 16;
// Bound the number of bridge calls and disk writes on a first sync. UTF-8 URL
// strings are canonical and titles have already been stripped of controls.
fn page_cost(p: &Page) -> usize {
    192 + 2 * (p.url.len() + p.title.len())
}
const BRIDGE_LIMIT: usize = 192 * 1024;
struct Outbox {
    entries: VecDeque<(Mark, Entry)>,
    pending: Option<Pending>,
    seq: u64,
}
impl Outbox {
    async fn advance(
        &mut self,
        out: &mut iroh::endpoint::SendStream,
        allowed: Options,
        book: &Receipts,
    ) -> Result<()> {
        if self.pending.is_some() {
            return Ok(());
        }
        let mut entries = vec![];
        let mut marks = vec![];
        let mut manual = vec![];
        let mut budget = BRIDGE_LIMIT;
        while let Some((k, item)) = self.entries.front() {
            if !allowed.accepts(item) || book.contains(k) {
                self.entries.pop_front();
                continue;
            }
            if let Some(prev) = entries.last()
                && std::mem::discriminant(prev) != std::mem::discriminant(item)
            {
                break;
            }
            if let Entry::Page(p) = item {
                if let Some(Entry::Page(prev)) = entries.last()
                    && prev.category != p.category
                {
                    break;
                }
                let cost = page_cost(p);
                if cost > budget || entries.len() >= PAGE_BATCH {
                    break;
                }
                budget -= cost;
            } else if entries.len() >= SECRET_BATCH {
                break;
            }
            let Some((key, entry)) = self.entries.pop_front() else {
                break;
            };
            if let Entry::Page(p) = &entry
                && p.manual()
            {
                manual.push(p.stamp);
            }
            marks.push(key);
            entries.push(entry);
        }
        if entries.is_empty() {
            return Ok(());
        }
        self.seq += 1;
        wire::write(
            out,
            &Packet::Batch {
                seq: self.seq,
                entries,
            },
        )
        .await?;
        self.pending = Some(Pending {
            seq: self.seq,
            marks,
            manual,
            start: Instant::now(),
        });
        Ok(())
    }
}
struct Live {
    local: Options,
    other: Option<Options>,
    locked: bool,
    added: usize,
    sent: usize,
    conflicts: usize,
    failed: bool,
    synced: bool,
}
impl Live {
    fn common(&self) -> Options {
        self.local.common(self.other.unwrap_or_default())
    }
}
impl Worker {
    fn status(&self, p: &Profile, live: &Live) {
        self.ui(json!({"kind":"devices","stage":"online","paired":true,"name":p.name,
            "options":p.options,"common":live.common(),"locked":live.locked,
            "sent":live.sent,"added":live.added,"conflicts":live.conflicts,"failed":live.failed,"synced":live.synced}));
    }
    async fn effective(&self, mut options: Options) -> (Options, bool) {
        options.api &= cfg!(any(windows, target_os = "android"));
        if (options.cards || options.logins) && self.wallet.peer(false, false, None).await.is_none()
        {
            options.logins = false;
            options.cards = false;
            return (options, true);
        }
        (options, false)
    }
    async fn collect(
        &self,
        allowed: Options,
        book: &Receipts,
        incremental: bool,
    ) -> Result<VecDeque<(Mark, Entry)>> {
        let (reply, rx) = oneshot::channel();
        self.notify(Notice::Collect {
            options: allowed,
            incremental,
            reply,
        });
        let snapshot = timeout(WAIT, rx)
            .await
            .map_err(|_| FAILED)?
            .map_err(|_| FAILED)?;
        let mut output = VecDeque::new();
        let mut seen = HashSet::new();
        let mut delivered = vec![];
        let mut append = |mut item: Entry| -> Result<()> {
            if !item.valid(allowed) {
                return Ok(());
            }
            let tag = book.key(&item)?;
            if book.contains(&tag) {
                if let Entry::Page(page) = &item
                    && page.manual()
                {
                    delivered.push(page.stamp);
                }
            } else if seen.insert(tag) {
                output.push_back((tag, item));
            }
            Ok(())
        };
        if let Some(c) = snapshot.key {
            append(Entry::Ai(c))?;
        }
        if (allowed.logins || allowed.cards)
            && let Some(shared) = self.wallet.peer(allowed.logins, allowed.cards, None).await
        {
            for item in shared.items {
                append(Entry::Wallet(item))?;
            }
        }
        for page in snapshot.pages {
            append(Entry::Page(page))?;
        }
        if !delivered.is_empty() {
            self.ui(json!({"kind":"deviceDelivered","ids":delivered}));
        }
        Ok(output)
    }
    async fn apply(
        &self,
        mut entries: Vec<Entry>,
        allowed: Options,
        book: &mut Receipts,
    ) -> Result<hub::Applied> {
        if entries.is_empty() || entries.len() > PAGE_BATCH {
            return Err(FAILED);
        }
        if entries.len() > SECRET_BATCH && entries.iter().any(|e| !matches!(e, Entry::Page(_))) {
            return Err(FAILED);
        }
        let mut pages: Vec<Page> = vec![];
        let mut items = vec![];
        let mut api = None;
        let mut marks = vec![];
        for mut item in entries.drain(..) {
            if !item.valid(allowed) {
                return Ok(None);
            }
            let mark = book.key(&item)?;
            if book.contains(&mark) || marks.contains(&mark) {
                continue;
            }
            marks.push(mark);
            match item {
                Entry::Page(p) => pages.push(p),
                Entry::Wallet(s) => items.push(s),
                Entry::Ai(c) if api.is_none() => api = Some(c),
                Entry::Ai(_) => return Err(FAILED),
            }
        }
        if usize::from(!pages.is_empty())
            + usize::from(!items.is_empty())
            + usize::from(api.is_some())
            > 1
        {
            return Err(FAILED);
        }
        if pages.iter().map(page_cost).sum::<usize>() > BRIDGE_LIMIT {
            return Err(FAILED);
        }
        let result = if let Some(key) = api {
            let (reply, rx) = oneshot::channel();
            self.notify(Notice::AcceptKey { key, reply });
            timeout(WAIT, rx)
                .await
                .ok()
                .and_then(std::result::Result::ok)
                .flatten()
        } else if !pages.is_empty() {
            let (reply, rx) = oneshot::channel();
            self.notify(Notice::Apply { pages, reply });
            timeout(WAIT, rx)
                .await
                .ok()
                .and_then(std::result::Result::ok)
                .flatten()
        } else if !items.is_empty() {
            self.wallet
                .peer(allowed.logins, allowed.cards, Some(items))
                .await
                .map(|s| (s.added, s.conflicts))
        } else {
            Some((0, 0))
        };
        if result.is_some() {
            book.remember(&marks)?;
        }
        Ok(result)
    }
    async fn online(
        &mut self,
        profile: &mut Profile,
        link: Channel,
        book: &mut Receipts,
    ) -> Result<()> {
        let Channel {
            conn,
            mut input,
            mut out,
            ..
        } = link;
        let (deliver, mut receive) = mpsc::channel(3);
        // read_exact is not cancel-safe. One continuously polled reader per peer.
        let reader = tokio::spawn(async move {
            while let Ok(packet) = wire::read::<Packet>(&mut input, 1_300_000).await {
                if deliver.send(packet).await.is_err() {
                    break;
                }
            }
        });
        let result = self.session(profile, book, &mut receive, &mut out).await;
        reader.abort();
        conn.close(0u32.into(), b"");
        result
    }
    async fn session(
        &mut self,
        p: &mut Profile,
        book: &mut Receipts,
        rx: &mut mpsc::Receiver<Packet>,
        out: &mut iroh::endpoint::SendStream,
    ) -> Result<()> {
        let (local, locked) = self.effective(p.options).await;
        let mut live = Live {
            local,
            other: None,
            locked,
            added: 0,
            sent: 0,
            conflicts: 0,
            failed: false,
            synced: false,
        };
        let mut queue = Outbox {
            pending: None,
            entries: VecDeque::new(),
            seq: 0,
        };
        let mut dirty = None;
        let mut full = true;
        let mut private_changes = false;
        let mut last = Instant::now();
        let mut keep_alive = tokio::time::interval(Duration::from_secs(18));
        keep_alive.tick().await;
        wire::write(out, &Packet::Settings(local)).await?;
        self.status(p, &live);
        loop {
            let next = dirty.unwrap_or_else(|| Instant::now() + Duration::from_secs(3600));
            tokio::select! {
                biased;
                cmd=self.rx.recv()=>{
                    let Some(cmd)=cmd else{return Ok(())};
                    if matches!(cmd, Control::NetworkReady) {
                        // Let iroh migrate a live connection without collecting the profile again.
                        if let Some(ep) = &self.endpoint {
                            ep.network_change().await;
                        }
                        wire::write(out, &Packet::Ping).await?;
                        continue;
                    }
                    let immediate=matches!(cmd,Control::Refresh|Control::Settings(_));
                    if matches!(cmd,Control::Pages) {
                        if live.other.is_some() && dirty.is_none(){dirty=Some(Instant::now()+Duration::from_millis(1200));}
                        continue;
                    }
                    if !(immediate||p.options.logins||p.options.cards||p.options.api){continue;}
                    full|=immediate;
                    private_changes=true;
                    if let Control::Settings(mut opts)=cmd{
                        opts.api &= cfg!(any(windows,target_os="android"));
                        if opts!=p.options{p.options=opts;self.storage.save(p)?;}
                    }
                    let (local,locked)=self.effective(p.options).await;
                    live.locked=locked;
                    if live.local!=local {
                        live.local=local;
                        wire::write(out,&Packet::Settings(local)).await?;
                        queue.entries.clear();
                        full=true;
                    }
                    if immediate{live.failed=false;live.synced=false;self.status(p,&live);}
                    else if locked{self.status(p,&live);}
                    if live.other.is_some(){
                        dirty=Some(if immediate{Instant::now()}else{dirty.unwrap_or_else(||Instant::now()+Duration::from_millis(1200))});
                    }
                }
                packet=rx.recv()=>{
                    last=Instant::now();
                    match packet.ok_or(OFFLINE)? {
                        Packet::Settings(opts)=>{
                            live.other=Some(opts);
                            full=true;
                            queue.entries.clear();
                            dirty=Some(last);
                            self.status(p,&live);
                        }
                        Packet::Ping=>wire::write(out,&Packet::Pong).await?,
                        Packet::Pong=>{},
                        Packet::Confirm=>return Err(FAILED),
                        Packet::Batch{seq,entries}=>{
                            let result=self.apply(entries,live.common(),book).await?;
                            let (added,conflicts)=result.unwrap_or_default();
                            wire::write(out,&Packet::Receipt{seq,stored:result.is_some(),added,conflicts}).await?;
                            live.added+=added;live.conflicts+=conflicts;live.failed|=result.is_none();
                            self.status(p,&live);
                        }
                        Packet::Receipt{seq,stored,added,conflicts}=>{
                            let Some(sent)=queue.pending.take()else{return Err(FAILED)};
                            if seq!=sent.seq || added>sent.marks.len() || conflicts>sent.marks.len(){return Err(FAILED);}
                            if stored {
                                book.remember(&sent.marks)?;
                                live.sent+=added;live.conflicts+=conflicts;
                                if !sent.manual.is_empty(){self.ui(json!({"kind":"deviceDelivered","ids":sent.manual}));}
                            }else{live.failed=true;}
                            live.synced=queue.entries.is_empty();
                            self.status(p,&live);
                        }
                    }
                }
                _=tokio::time::sleep_until(next),if dirty.is_some()&&queue.pending.is_none()=>{
                    dirty=None;
                    let mut take=live.common();
                    if !full && !private_changes{take.logins=false;take.cards=false;take.api=false;}
                    queue.entries=self.collect(take,book,!full).await?;
                    full=false;
                    private_changes=false;
                    live.synced=queue.entries.is_empty();
                    if live.synced{self.status(p,&live);}
                }
                _=keep_alive.tick()=>{
                    if last.elapsed()>Duration::from_secs(55)||queue.pending.as_ref().is_some_and(|q|q.start.elapsed()>Duration::from_secs(45)){return Err(OFFLINE);}
                    wire::write(out,&Packet::Ping).await?;
                }
            }
            queue.advance(out, live.common(), book).await?;
        }
    }
}
