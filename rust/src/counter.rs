//! Pure reference model for a fixed add operation and integer schema.
//! The host supplies validated identities and a fresh attempt per submission.
use crate::{execution::Actor, SAFE};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Add {
    pub id: String,
    pub caller: String,
    pub delta: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub command: Add,
    pub attempt: String,
    pub version: u64,
    pub state: i64,
    pub messages: [(&'static str, i64); 2],
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Conflict,
    Stale,
    Range,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Committed(Entry),
    Duplicate(Entry),
}

pub struct Proposal {
    actor: Actor,
    base: i64,
    entry: Entry,
}

pub struct Counter {
    actor: Actor,
    history: Vec<Entry>,
}

impl Counter {
    pub fn new(actor: Actor) -> Self {
        Self {
            actor,
            history: vec![],
        }
    }

    pub fn history(&self) -> &[Entry] {
        &self.history
    }

    fn state(&self) -> i64 {
        self.history.last().map_or(0, |e| e.state)
    }

    // The history doubles as the receipt index for this small model.
    fn lookup(&self, command: &Add) -> Result<Option<Outcome>, Error> {
        match self.history.iter().find(|e| e.command.id == command.id) {
            Some(e) if e.command == *command => Ok(Some(Outcome::Duplicate(e.clone()))),
            Some(_) => Err(Error::Conflict),
            None => Ok(None),
        }
    }

    pub fn submit(&mut self, command: Add, attempt: String) -> Result<Outcome, Error> {
        if let Some(found) = self.lookup(&command)? {
            return Ok(found);
        }
        let proposal = self.prepare(command, attempt)?;
        self.commit(proposal)
    }

    // Dropping an evaluation before commit leaves no receipt or pending work.
    pub fn prepare(&self, command: Add, attempt: String) -> Result<Proposal, Error> {
        let base = self.state();
        let version = self.history.len() as u64 + 1;
        if command.delta.unsigned_abs() > SAFE || version > SAFE {
            return Err(Error::Range);
        }
        let (state, messages) = transition(base, command.delta)?;
        Ok(Proposal {
            actor: self.actor.clone(),
            base,
            entry: Entry {
                messages,
                command,
                attempt,
                version,
                state,
            },
        })
    }

    pub fn commit(&mut self, proposal: Proposal) -> Result<Outcome, Error> {
        if proposal.actor != self.actor {
            return Err(Error::Stale);
        }
        let entry = proposal.entry;
        if let Some(found) = self.lookup(&entry.command)? {
            return Ok(found);
        }
        if entry.version != self.history.len() as u64 + 1 || proposal.base != self.state() {
            return Err(Error::Stale);
        }
        self.history.push(entry.clone());
        Ok(Outcome::Committed(entry))
    }
}

pub type Messages = [(&'static str, i64); 2];

pub fn transition(base: i64, delta: i64) -> Result<(i64, Messages), Error> {
    if base.unsigned_abs() > SAFE || delta.unsigned_abs() > SAFE {
        return Err(Error::Range);
    }
    let state = base + delta;
    if state.unsigned_abs() > SAFE {
        return Err(Error::Range);
    }
    Ok((state, [("total", state), ("change", delta)]))
}
