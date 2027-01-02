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

fn label(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A public name for hosted apps, with a port only when it isn't 443.
pub fn valid_apps_host(host: &str) -> bool {
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host, None),
    };
    name.len() <= 253
        && name.contains('.')
        && name.split('.').all(label)
        // An address ends in a number. A name never does.
        && name
            .rsplit('.')
            .next()
            .is_some_and(|last| last.bytes().any(|b| b.is_ascii_lowercase()))
        && port.is_none_or(|port| {
            port.parse::<u16>()
                .is_ok_and(|n| n > 0 && n != 443 && n.to_string() == port)
        })
}

pub fn valid_host(host: &str) -> bool {
    let mut parts = host.split('.');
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
    fn hosted_apps_need_a_public_name() {
        for name in [
            "apps.example.org",
            "example.org",
            "host.tail.ts.net:8443",
            "a-b.example.org",
        ] {
            assert!(valid_apps_host(name), "{name}");
        }
        for name in [
            "",
            "localhost",
            "192.168.1.5",
            "https://apps.example.org",
            "apps.example.org/path",
            "apps.example.org:443",
            "apps.example.org:",
            "apps.example.org:08443",
            "apps.example.org:70000",
            "Apps.example.org",
            "apps..org",
            "[::1]",
        ] {
            assert!(!valid_apps_host(name), "{name}");
        }
    }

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
