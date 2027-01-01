//! Bound concurrent writers before they open SQLite transactions.

use std::{sync::Arc, time::Duration};

use tokio::{
    sync::{Mutex, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore},
    time::timeout,
};

use super::{ApiError, UNAVAILABLE};

const CAPACITY: usize = 64;
const MAX_WAIT: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub(super) struct WriteQueue {
    slots: Arc<Semaphore>,
    writer: Arc<Mutex<()>>,
}

impl Default for WriteQueue {
    fn default() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(CAPACITY)),
            writer: Arc::new(Mutex::new(())),
        }
    }
}

impl WriteQueue {
    pub(super) async fn admit(
        &self,
    ) -> Result<(OwnedSemaphorePermit, OwnedMutexGuard<()>), ApiError> {
        // SQLite has one writer. Admit bursts fairly before opening write
        // transactions and bound both the pending count and the time in line.
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| UNAVAILABLE)?;
        let writer = timeout(MAX_WAIT, self.writer.clone().lock_owned())
            .await
            .map_err(|_| UNAVAILABLE)?;
        Ok((slot, writer))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    #[tokio::test]
    async fn writer_caps_admission_and_releases_cancelled_slots() {
        let queue = WriteQueue {
            slots: Arc::new(Semaphore::new(2)),
            writer: Arc::new(Mutex::new(())),
        };
        let active = queue.admit().await.unwrap();
        let mut waiting = Box::pin(queue.admit());
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("The second writer should wait."),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(
            queue.admit().await.unwrap_err().0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        drop(waiting);
        assert_eq!(queue.slots.available_permits(), 1);
        drop(active);
        assert!(queue.admit().await.is_ok());
    }
}
