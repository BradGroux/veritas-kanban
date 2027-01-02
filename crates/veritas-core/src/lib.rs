//! Workspace policy shared by the service, command line and native clients.
#![forbid(unsafe_code)]

pub mod access;
pub mod board;
pub mod delivery;
#[cfg(feature = "extract")]
pub mod extract;
pub mod library;
pub mod migration;
pub mod personal;
pub mod planning;
pub mod refusal;
pub mod review;
pub mod settings;
pub mod task;
pub mod workflow;

/// The request limit follows the reference service's 8–64 MiB save envelope.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SaveLimit(u8);

impl SaveLimit {
    pub const DEFAULT: Self = Self(8);

    pub fn from_mib(mib: u8) -> Option<Self> {
        (8..=64).contains(&mib).then_some(Self(mib))
    }

    pub fn bytes(self) -> usize {
        usize::from(self.0) << 20
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_limits_match_the_reference() {
        assert_eq!(SaveLimit::DEFAULT.bytes(), 8 * 1024 * 1024);
        assert_eq!(SaveLimit::from_mib(7), None);
        assert_eq!(SaveLimit::from_mib(8), Some(SaveLimit::DEFAULT));
        assert_eq!(SaveLimit::from_mib(64).unwrap().bytes(), 64 * 1024 * 1024);
        assert_eq!(SaveLimit::from_mib(65), None);
    }
}
