use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Mutex, Once, Weak},
};

use serde::Serialize;
use serde_json::Value;
use tokio::{
    sync::{Notify, watch},
    time::{self, Instant, MissedTickBehavior},
};
use veritas_storage::Store;
use veritas_storage::task::Actor;

use super::{
    super::{Preview, database, now},
    CHECK_INTERVAL, PULSE_LIFETIME, Pulse,
};

#[derive(Clone)]
pub(in crate::task) struct Presence(Arc<Shared>);

impl Default for Presence {
    fn default() -> Self {
        let (updates, _) = watch::channel(Arc::new(Frame::new(
            0,
            Instant::now(),
            HashSet::new(),
            Vec::new(),
        )));
        Self(Arc::new(Shared {
            registry: Mutex::new(Registry::default()),
            start: Once::new(),
            wake: Arc::new(Notify::new()),
            updates,
        }))
    }
}

struct Shared {
    registry: Mutex<Registry>,
    start: Once,
    wake: Arc<Notify>,
    updates: watch::Sender<Arc<Frame>>,
}

#[derive(Default)]
struct Registry {
    next: u64,
    generation: u64,
    clients: BTreeMap<u64, Client>,
}

#[derive(Clone)]
struct Client {
    actor: Actor,
    hash: String,
    pulse: Option<(Pulse, Instant)>,
}

pub(super) struct Registration {
    pub id: u64,
    shared: Arc<Shared>,
}

impl Presence {
    pub(super) fn register(&self, preview: &Preview, actor: &Actor, hash: &str) -> Registration {
        let mut registry = self.0.registry.lock().unwrap();
        let id = registry.next;
        registry.next += 1;
        registry.clients.insert(
            id,
            Client {
                actor: actor.clone(),
                hash: hash.to_owned(),
                pulse: None,
            },
        );
        drop(registry);
        self.0.start.call_once(|| {
            tokio::spawn(publish(
                Arc::downgrade(&self.0),
                self.0.wake.clone(),
                preview.store.clone(),
                preview.commits.subscribe(),
            ));
        });
        Registration {
            id,
            shared: self.0.clone(),
        }
    }

    pub(super) fn subscribe(&self) -> watch::Receiver<Arc<Frame>> {
        self.0.updates.subscribe()
    }
}

impl Registration {
    pub(super) fn pulse(&self, pulse: Pulse, at: Instant) -> u64 {
        let mut registry = self.shared.registry.lock().unwrap();
        let client = registry.clients.get_mut(&self.id).unwrap();
        let changed = client.pulse.as_ref().is_none_or(|(old, previous)| {
            *old != pulse || at.duration_since(*previous) >= PULSE_LIFETIME
        });
        client.pulse = Some((pulse, at));
        if changed {
            registry.generation += 1;
            self.shared.wake.notify_one();
        }
        registry.generation
    }

    pub(super) fn is_current(&self, generation: u64) -> bool {
        self.shared.registry.lock().unwrap().generation == generation
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        let mut registry = self.shared.registry.lock().unwrap();
        if registry
            .clients
            .remove(&self.id)
            .is_some_and(|client| client.pulse.is_some())
        {
            registry.generation += 1;
            self.shared.wake.notify_one();
        }
    }
}

pub(super) struct Frame {
    pub checked_at: Instant,
    pub generation: u64,
    pub recipients: HashSet<u64>,
    pub text: Arc<str>,
}

impl Frame {
    fn new(
        generation: u64,
        checked_at: Instant,
        recipients: HashSet<u64>,
        people: Vec<Person>,
    ) -> Self {
        Self {
            generation,
            checked_at,
            recipients,
            text: serde_json::json!({ "presence": people }).to_string().into(),
        }
    }
}

#[derive(Serialize)]
struct Person {
    slot: i64,
    away: bool,
    editing: Vec<i64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    fields: BTreeMap<i64, String>,
}

fn combine(
    generation: u64,
    clients: Vec<(u64, Client)>,
    actors: Vec<Option<Actor>>,
    board: Option<&Value>,
    at: Instant,
) -> Frame {
    let visible = visible_tasks(board);
    let mut recipients = HashSet::new();
    let mut positions = HashMap::<i64, usize>::new();
    let mut people = Vec::new();
    for ((id, client), current) in clients.into_iter().zip(actors) {
        let (Some((pulse, last)), Some(actor)) = (client.pulse, current) else {
            continue;
        };
        if actor.id != client.actor.id
            || actor.role != client.actor.role
            || at.duration_since(last) >= PULSE_LIFETIME
        {
            continue;
        }
        recipients.insert(id);
        let position = *positions.entry(actor.slot).or_insert_with(|| {
            let position = people.len();
            people.push(Person {
                slot: actor.slot,
                away: true,
                editing: Vec::new(),
                fields: BTreeMap::new(),
            });
            position
        });
        let person = &mut people[position];
        if pulse.away {
            continue;
        }
        person.away = false;
        let Some(task) = pulse.editing.filter(|task| {
            matches!(actor.role.as_str(), "owner" | "admin" | "member") && visible.contains(task)
        }) else {
            continue;
        };
        if !person.editing.contains(&task) {
            person.editing.push(task);
        }
        if let Some(field) = pulse.field {
            person.fields.insert(task, field);
        }
    }
    Frame::new(generation, at, recipients, people)
}

fn visible_tasks(board: Option<&Value>) -> HashSet<i64> {
    let Some(board) = board else {
        return HashSet::new();
    };
    board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|task| {
            task["bin"] != "archive"
                && !board["archived"]
                    .as_array()
                    .is_some_and(|projects| projects.contains(&task["p"]))
        })
        .filter_map(|task| task["id"].as_i64())
        .collect()
}

async fn publish(
    shared: Weak<Shared>,
    wake: Arc<Notify>,
    store: Store,
    mut commits: watch::Receiver<()>,
) {
    let mut tick = time::interval(CHECK_INTERVAL);
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = tick.tick() => {}
            _ = wake.notified() => {}
            change = commits.changed() => if change.is_err() { return; }
        }
        let Some(shared) = shared.upgrade() else {
            return;
        };
        let (generation, clients) = {
            let registry = shared.registry.lock().unwrap();
            let clients: Vec<_> = registry
                .clients
                .iter()
                .filter(|(_, client)| {
                    client
                        .pulse
                        .as_ref()
                        .is_some_and(|(_, at)| at.elapsed() < PULSE_LIFETIME)
                })
                .map(|(&id, client)| (id, client.clone()))
                .collect();
            (registry.generation, clients)
        };
        let checked_at = Instant::now();
        let frame = if clients.is_empty() {
            Frame::new(generation, checked_at, HashSet::new(), Vec::new())
        } else {
            let store = store.clone();
            let hashes: Vec<_> = clients
                .iter()
                .map(|(_, client)| client.hash.clone())
                .collect();
            match database(move || store.preview_presence(&hashes, now())).await {
                Ok((actors, board)) => {
                    combine(generation, clients, actors, board.as_ref(), checked_at)
                }
                Err(_) => Frame::new(generation, checked_at, HashSet::new(), Vec::new()),
            }
        };
        // A concurrent change will wake another pass. Discard the stale
        // snapshot so a departed speaker does not reappear in the fanout.
        let registry = shared.registry.lock().unwrap();
        if registry.generation == generation && !commits.has_changed().unwrap_or(true) {
            shared.updates.send_if_modified(|old| {
                let changed = old.generation != frame.generation
                    || old.recipients != frame.recipients
                    || old.text != frame.text;
                *old = Arc::new(frame);
                changed
            });
        }
    }
}

#[cfg(test)]
mod tests;
