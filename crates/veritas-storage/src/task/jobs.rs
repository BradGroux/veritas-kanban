//! Durable queue for scoped, explicitly authorized native work.
mod store;
mod types;

pub use store::valid_work;
pub(super) use store::{board_saved, initialize, pause_restored};
pub use types::*;
