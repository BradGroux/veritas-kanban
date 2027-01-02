//! Validate the installed action's reply against the operation approved in Swift.
//! The host supplies the review independently of the provider response.
use serde_json::{Value, json};

pub(super) fn check(request: &Value) -> Value {
    let invalid = json!({"version":1,"ok":false,"error":{"status":409,"message":"The result does not match the reviewed coding assignment."}});
    let Some(reply) = request["reply"]
        .as_str()
        .filter(|s| s.len() < 1_500_000)
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
    else {
        return invalid;
    };
    let Some(result) = reply.get("result").filter(|v| v.is_object()) else {
        return invalid;
    };
    let Some(attempt) = request["attempt"].as_str() else {
        return invalid;
    };
    let Some(revision) = result["revision"].as_str() else {
        return invalid;
    };
    let Some(profile) = request["profile"].as_str() else {
        return invalid;
    };
    let Some(command) = request["command"].as_str() else {
        return invalid;
    };
    let Some(bound) = request["bound"].as_bool() else {
        return invalid;
    };
    let rehearsal = request["rehearsal"] == true;
    if request["version"] != 1
        || reply.as_object().is_none_or(|o| o.len() != 1)
        || attempt.len() != 36
        || !attempt.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        || !attempt.bytes().any(|b| b != b'0' && b != b'-')
        || ((bound || result.get("attempt").is_some()) && result["attempt"] != attempt)
        || !matches!(
            profile,
            "codex-cli"
                | "codex-sdk"
                | "codex-app-server"
                | "claude-code"
                | "pi-cli"
                | "copilot"
                | "grok-build"
                | "antigravity"
                | "buzz-agent"
                | "buzz-goose"
                | "acp-stdio"
                | "hermes-cli"
                | "openclaw"
        )
        || result["profile"] != profile
        || result["command"] != command
        || !matches!(
            command,
            "node --test" | "npm test" | "swift test" | "python3 -m unittest discover"
        )
        || !matches!(revision.len(), 40 | 64)
        || !revision
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || revision.bytes().all(|b| b == b'0')
        || (if rehearsal {
            request.get("revision").is_some() || command != "node --test" || result["exit"] != 0
        } else {
            request["revision"] != revision
        })
        || !result["exit"]
            .as_i64()
            .is_some_and(|n| (-1..=255).contains(&n))
        || !result["log"]
            .as_str()
            .is_some_and(|s| s.encode_utf16().count() <= 6000)
        || !result["diff"].as_str().is_some_and(|s| {
            s.starts_with("diff --git ")
                && s.contains('\n')
                && !s.contains('\0')
                && s.len() <= 200_000
        })
    {
        return invalid;
    }
    // Return only the public evidence fields. An unsuccessful test is valid
    // evidence. It does not grant permission to apply the candidate.
    json!({"version":1,"ok":true,"result":{"profile":profile,"revision":revision,"command":command,
        "diff":result["diff"],"exit":result["exit"],"log":result["log"]}})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_binds_attempt_revision_tool_and_limits() {
        let attempt = "cfcb72ad-127f-4b41-8fed-0154fdf231bf";
        let sha = "a".repeat(40);
        let mut review = json!({"version":1,"action":"coding.evidence","attempt":attempt,"bound":true,
            "revision":sha,"profile":"codex-sdk","command":"node --test"});
        let mut result = json!({"attempt":attempt,"revision":sha,"profile":"codex-sdk","command":"node --test","exit":1,"log":"tests failed","diff":"diff --git a/a b/a\n","private":"omitted"});
        let call = |mut request: Value, value: &Value| {
            request["reply"] = json!(json!({"result":value}).to_string());
            serde_json::from_slice::<Value>(
                &super::super::call(&serde_json::to_vec(&request).unwrap()).unwrap(),
            )
            .unwrap()
        };
        let accepted = call(review.clone(), &result);
        assert_eq!(accepted["result"]["exit"], 1);
        assert!(accepted["result"].get("private").is_none());
        for (field, value) in [
            ("attempt", json!("cfcb72ad-127f-4b41-8fed-0154fdf231b0")),
            ("revision", json!("b".repeat(40))),
            ("profile", json!("pi-cli")),
            ("command", json!("swift test")),
            ("exit", json!(true)),
            ("exit", json!(0.5)),
            (
                "diff",
                json!("diff --git a/a b/a\n".to_owned() + &"x".repeat(200000)),
            ),
            ("log", json!("😀".repeat(3001))),
        ] {
            let mut altered = result.clone();
            altered[field] = value;
            assert_eq!(call(review.clone(), &altered)["ok"], false, "{field}");
        }
        result.as_object_mut().unwrap().remove("attempt");
        assert_eq!(call(review.clone(), &result)["ok"], false);
        review["bound"] = json!(false);
        assert_eq!(call(review.clone(), &result)["ok"], true);
        review.as_object_mut().unwrap().remove("revision");
        assert_eq!(call(review.clone(), &result)["ok"], false);
        review["rehearsal"] = json!(true);
        assert_eq!(call(review.clone(), &result)["ok"], false);
        result["exit"] = json!(0);
        assert_eq!(call(review, &result)["ok"], true);
    }
}
