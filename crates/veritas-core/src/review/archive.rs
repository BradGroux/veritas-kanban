//! Reuse the live review rules when loading private history. Storage checks
//! account membership, the row key and the workspace in the same transaction.
use super::*;
use std::collections::HashSet;

pub fn valid_archive(round: &Value) -> bool {
    checked(round).is_some()
}

fn checked(r: &Value) -> Option<()> {
    let mode = r["mode"].as_str()?;
    let seats = r["seats"]
        .as_array()?
        .iter()
        .map(uuid)
        .collect::<Option<Vec<_>>>()?;
    let started = integer(&r["started"])?;
    let deadline = integer(&r["deadline"])?;
    let within = |v: &Value| integer(v).is_some_and(|n| n >= started && n < deadline);
    let closed = r.get("closed")?;
    let decision = matches!(closed.as_str(), Some("approve" | "choose"));
    let version = revision(r);
    trim(&r["question"], 2000)?;
    if !matches!(mode, "choice" | "result" | "advice")
        || started >= deadline
        || r.get("accessChanged").is_some_and(|v| v != true)
        || !(closed.is_null()
            || matches!(
                closed.as_str(),
                Some(
                    "approve"
                        | "choose"
                        | "changed"
                        | "superseded"
                        | "collected"
                        | "deadline"
                        | "cancel"
                        | "budget"
                        | "return"
                )
            ))
    {
        return None;
    }
    if mode == "choice" {
        responses::opinion(&r["starting"]).ok()?;
    }
    if let Some(advice) = r.get("advisories") {
        let entries = advice.as_array()?;
        if mode != "result" || entries.len() > 10 {
            return None;
        }
        for item in entries {
            trim(&item["source"], 2000)?;
            trim(&item["body"], 2000)?;
            positive(&item["at"])?;
            if !expect_keys(item, &["source", "body", "at", "revision"], &[])
                || item["revision"] != version
                || !within(&item["at"])
            {
                return None;
            }
        }
    }
    for (who, draft) in r["drafts"].as_object()? {
        if !seats.contains(&who.as_str())
            || integer(&draft["version"]).is_none()
            || !draft["text"].is_string()
        {
            return None;
        }
    }
    let seals = r["seals"].as_object()?;
    for (who, seal) in seals {
        uuid(&seal["receipt"])?;
        if !seats.contains(&who.as_str()) || integer(&seal["at"])? >= deadline {
            return None;
        }
        let body = &seal["body"];
        if mode == "choice" {
            responses::opinion(body).ok()?;
        } else {
            responses::review(body, false).ok()?;
            if !responses::complete(r, body) {
                return None;
            }
        }
    }
    if decision
        && (r["decision"]["actor"] != r["owner"]
            || r["decision"]["action"] != *closed
            || !r["withdrawn"].as_array()?.is_empty()
            || !seats.iter().all(|s| seals.contains_key(*s))
            || (closed == "approve") != (mode == "result")
            || mode == "advice"
            || responses::concerns(r, &seats)
                .iter()
                .any(|c| c["open"] == true))
    {
        return None;
    }
    if mode == "advice"
        || ["panel", "agentReplies", "invitations"]
            .iter()
            .any(|k| r.get(k).is_some())
    {
        let p = &r["panel"];
        if mode == "choice" || (p["omitResult"] == true && mode != "advice") {
            return None;
        }
        let profiles = p["profiles"].as_array()?;
        let candidates = panel::candidates(
            profiles,
            &HashSet::from([uuid(&r["owner"])?, uuid(&r["author"])?]),
        );
        let ids = profiles
            .iter()
            .map(|v| v["id"].as_str())
            .collect::<Option<Vec<_>>>()?;
        let mut spec = without(p, &["profiles"]);
        spec["ids"] = json!(ids);
        if panel::create(&spec, &candidates).ok()? != *p {
            return None;
        }
        if let Some(inv) = r.get("invitations") {
            let invitations = inv.as_object()?;
            let unique = invitations
                .values()
                .map(uuid)
                .collect::<Option<HashSet<_>>>()?;
            if invitations.len() != ids.len()
                || unique.len() != ids.len()
                || !ids.iter().all(|id| invitations.contains_key(*id))
            {
                return None;
            }
        }
        let mut attempts = HashSet::new();
        for (id, reply) in r["agentReplies"].as_object()? {
            uuid(&reply["receipt"])?;
            exchange::returned(&without(reply, &["at", "receipt"])).ok()?;
            if !ids.contains(&id.as_str())
                || reply["revision"] != version
                || !within(&reply["at"])
                || !attempts.insert(uuid(&reply["attempt"])?)
                || !responses::complete(r, &reply["body"])
            {
                return None;
            }
        }
        if (decision || closed == "collected") && panel::progress(r)?["met"] != true {
            return None;
        }
    }
    Some(())
}
