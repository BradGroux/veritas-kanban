//! Durable queue for scoped, explicitly authorized native work.
mod store;
mod types;

pub use store::valid_work;
pub(super) use store::{CodingEdit, board_saved, pause_restored};
pub use types::*;
