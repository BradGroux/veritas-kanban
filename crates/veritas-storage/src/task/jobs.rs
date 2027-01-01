//! Durable queue for scoped, explicitly authorized native work.
mod store;
mod types;

pub(super) use store::{initialize, pause_restored};
pub use store::valid_work;
pub use types::*;
