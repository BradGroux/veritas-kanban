//! Workspace-wide permission gates. Task decisions also require assignment
//! and review checks. Never infer permissions from a stored UI selection.
pub fn allowed(role: &str, action: &str) -> bool {
    match action {
        "read" => matches!(role, "owner" | "admin" | "member" | "reviewer" | "viewer"),
        "edit" => matches!(role, "owner" | "admin" | "member"),
        "invite" | "revoke" | "issueToken" | "revokeToken" => matches!(role, "owner" | "admin"),
        "role" | "remove" | "resetMember" => role == "owner",
        _ => false,
    }
}

pub fn valid_host(host: &str) -> bool {
    let mut parts = host.split('.');
    let label = |name: &str| {
        !name.is_empty()
            && name.len() <= 63
            && !name.starts_with('-')
            && !name.ends_with('-')
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    parts.next().is_some_and(label)
        && parts.next().is_some_and(label)
        && parts.next() == Some("ts")
        && parts.next() == Some("net")
        && parts.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workspace_actions_fail_closed() {
        for (role, level) in [
            ("owner", 4),
            ("admin", 3),
            ("member", 2),
            ("reviewer", 1),
            ("viewer", 1),
            ("removed", 0),
            ("agent", 0),
            ("", 0),
        ] {
            for (action, required) in [
                ("read", 1),
                ("edit", 2),
                ("invite", 3),
                ("revoke", 3),
                ("issueToken", 3),
                ("revokeToken", 3),
                ("role", 4),
                ("remove", 4),
                ("resetMember", 4),
                ("unknown", 5),
            ] {
                assert_eq!(allowed(role, action), level >= required, "{role} {action}");
            }
        }
    }
}
