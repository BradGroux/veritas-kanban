//! Reuse verified connections, and refuse new work while too much is waiting.
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::{Connection, OpenFlags};

use crate::Error;

/// Idle connections kept for the next request. Each can hold 2 MiB of pages.
const IDLE: usize = 8;
/// Operations that can use or wait for the database at once. A wait for another
/// writer ends after `BUSY_TIMEOUT`, so this also bounds how long work queues.
const ACTIVE: usize = 128;

/// The device and inode of an opened file. A replaced file never matches.
pub(crate) type FileId = (u64, u64);

#[derive(Default)]
struct State {
    active: usize,
    idle: Vec<(FileId, OpenFlags, Connection)>,
}

#[derive(Clone, Default)]
pub(crate) struct Pool(Arc<Mutex<State>>);

/// One place in the pool. Dropping it lets the next operation in.
struct Slot(Pool);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.state().active -= 1;
    }
}

pub(crate) struct Pooled {
    connection: Option<Connection>,
    file: FileId,
    flags: OpenFlags,
    slot: Slot,
}

impl Pool {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn take(
        &self,
        file: FileId,
        flags: OpenFlags,
        open: impl FnOnce() -> Result<Connection, Error>,
    ) -> Result<Pooled, Error> {
        let (slot, reused) = {
            let mut state = self.state();
            if state.active >= ACTIVE {
                return Err(Error::Busy);
            }
            state.active += 1;
            state.idle.retain(|(known, _, _)| *known == file);
            let found = state.idle.iter().rposition(|(_, kind, _)| *kind == flags);
            let reused = found.map(|index| state.idle.remove(index).2);
            (Slot(self.clone()), reused)
        };
        let connection = match reused {
            Some(connection) => connection,
            None => open()?,
        };
        Ok(Pooled {
            connection: Some(connection),
            file,
            flags,
            slot,
        })
    }
}

impl Drop for Pooled {
    fn drop(&mut self) {
        // Never hand on an unfinished transaction.
        if let Some(connection) = self.connection.take().filter(Connection::is_autocommit) {
            let mut state = self.slot.0.state();
            if state.idle.len() < IDLE {
                state.idle.push((self.file, self.flags, connection));
            }
        }
    }
}

impl Deref for Pooled {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.connection.as_ref().expect("held until drop")
    }
}

impl DerefMut for Pooled {
    fn deref_mut(&mut self) -> &mut Connection {
        self.connection.as_mut().expect("held until drop")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FLAGS: OpenFlags = OpenFlags::SQLITE_OPEN_READ_WRITE;

    fn memory() -> Result<Connection, Error> {
        Ok(Connection::open_in_memory().unwrap())
    }

    #[test]
    fn reuses_a_finished_connection_only_for_the_same_file() {
        let pool = Pool::default();
        let first = pool.take((1, 1), FLAGS, memory).unwrap();
        first.execute_batch("CREATE TABLE kept(id)").unwrap();
        drop(first);
        let never = || panic!("The idle connection was not reused");
        let again = pool.take((1, 1), FLAGS, never).unwrap();
        again.execute_batch("INSERT INTO kept VALUES(1)").unwrap();
        drop(again);
        let replaced = pool.take((1, 2), FLAGS, memory).unwrap();
        assert!(replaced.execute_batch("SELECT * FROM kept").is_err());
        assert!(pool.state().idle.is_empty());
    }

    #[test]
    fn an_unfinished_transaction_is_closed() {
        let pool = Pool::default();
        let open = pool.take((1, 1), FLAGS, memory).unwrap();
        open.execute_batch("BEGIN").unwrap();
        drop(open);
        assert!(pool.state().idle.is_empty());
        assert_eq!(pool.state().active, 0);
    }

    #[test]
    fn excess_work_is_refused_at_once_and_recovers() {
        let pool = Pool::default();
        let held: Vec<_> = (0..ACTIVE)
            .map(|_| pool.take((1, 1), FLAGS, memory).unwrap())
            .collect();
        assert_eq!(pool.take((1, 1), FLAGS, memory).err(), Some(Error::Busy));
        drop(held);
        assert!(pool.take((1, 1), FLAGS, memory).is_ok());
        assert_eq!(pool.state().idle.len(), IDLE);
        assert!(pool.take((1, 1), FLAGS, || Err(Error::Full)).is_ok());
        let refused = Pool::default();
        assert!(refused.take((1, 1), FLAGS, || Err(Error::Full)).is_err());
        assert_eq!(refused.state().active, 0);
    }
}
