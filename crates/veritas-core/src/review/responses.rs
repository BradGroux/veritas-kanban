use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn opinion(input: &Value) -> Result<Value, BoardError> {
    let fields = ["recommendation", "alternative", "evidence", "reconsider"];
    if !expect_keys(input, &fields, &[]) {
        return Err(invalid("Check your independent opinion."));
    }
    let mut out = Map::new();
    for field in fields {
        out.insert(
            field.into(),
            json!(
                trim(&input[field], 2000)
                    .ok_or_else(|| invalid("Check your independent opinion."))?
            ),
        );
    }
    Ok(Value::Object(out))
}

fn finding(input: &Value, agent: bool) -> Result<Value, BoardError> {
    let required = ["check", "finding", "evidence", "location", "observation"];
    let extra = ["uncertainty", "suggestion"];
    let invalid = || invalid("Check the review response.");
    if !expect_keys(input, &required, if agent { &extra } else { &[] })
        || (agent && extra.iter().any(|field| input.get(*field).is_none()))
    {
        return Err(invalid());
    }
    let check = input["check"]
        .as_str()
        .filter(|value| value.encode_utf16().count() <= 128)
        .ok_or_else(invalid)?;
    let finding = text(&input["finding"]);
    if !(matches!(finding, "supported" | "concern") || (agent && finding == "abstain")) {
        return Err(invalid());
    }
    let mut result = json!({"check":check,"finding":finding,
        "evidence":trim(&input["evidence"],2000).ok_or_else(invalid)?,
        "location":trim(&input["location"],2000).ok_or_else(invalid)?,
        "observation":trim(&input["observation"],2000).ok_or_else(invalid)?});
    if agent {
        result["uncertainty"] = json!(trim(&input["uncertainty"], 2000).ok_or_else(invalid)?);
        result["suggestion"] = json!(trim(&input["suggestion"], 2000).ok_or_else(invalid)?);
    }
    Ok(result)
}

pub(super) fn review(input: &Value, agent: bool) -> Result<Value, BoardError> {
    let body = input
        .as_array()
        .filter(|body| (1..=200).contains(&body.len()))
        .ok_or_else(|| invalid("Check the review response."))?;
    Ok(Value::Array(
        body.iter()
            .map(|item| finding(item, agent))
            .collect::<Result<_, _>>()?,
    ))
}

pub(super) fn complete(round: &Value, body: &Value) -> bool {
    let checks = rows(&round["edition"]["checks"]);
    let answers = rows(body);
    let received: HashSet<_> = answers
        .iter()
        .map(|answer| text(&answer["check"]))
        .collect();
    checks.len() == answers.len()
        && received.len() == answers.len()
        && checks
            .iter()
            .all(|check| received.contains(text(&check["key"])))
}

pub(super) type Groups = Vec<Value>;

pub(super) fn concerns(round: &Value, active: &[&str]) -> Groups {
    if round["mode"] == "choice" {
        return Vec::new();
    }
    let human = active
        .iter()
        .map(|id| ((*id).to_owned(), &round["seals"][*id]));
    let agents = round["agentReplies"]
        .as_object()
        .into_iter()
        .flat_map(Map::iter)
        .map(|(id, reply)| (format!("agent:{id}"), reply));
    let mut groups: Vec<Value> = Vec::new();
    let mut positions = HashMap::new();
    for (identity, reply) in human.chain(agents) {
        for finding in rows(&reply["body"])
            .iter()
            .filter(|finding| finding["finding"] == "concern")
        {
            let key = hash(json!([
                finding["check"],
                finding["location"],
                finding["observation"]
            ]));
            let position=*positions.entry(key.clone()).or_insert_with(||{
                let history:Vec<_>=rows(&round["resolutions"]).iter().filter(|resolution|resolution["key"]==key).collect();
                let open=history.last().is_none_or(|last|last["outcome"]!="resolved");
                groups.push(json!({"key":key,"check":finding["check"],"location":finding["location"],
                    "observation":finding["observation"],"contributors":[],"history":history,"open":open}));
                groups.len()-1
            });
            if let Some(contributors) = groups[position]["contributors"].as_array_mut() {
                contributors.push(json!(identity));
            }
        }
    }
    groups
}

pub(super) fn disputes(round: &Value, ids: &[&str]) -> Vec<String> {
    if !matches!(text(&round["closed"]), "collected" | "deadline" | "return") {
        return Vec::new();
    }
    if round["mode"] != "choice" {
        return concerns(round, ids)
            .into_iter()
            .filter(|finding| finding["open"] == true)
            .map(|finding| text(&finding["key"]).to_owned())
            .collect();
    }
    let mut choices: Vec<_> = std::iter::once(&round["starting"])
        .chain(ids.iter().map(|id| &round["seals"][*id]["body"]))
        .map(|body| normalized(text(&body["recommendation"])))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    if choices.len() <= 1 {
        return Vec::new();
    }
    choices.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    vec![hash(json!(choices))]
}

pub(super) fn escalation(round: &Value, ids: &[&str]) -> Option<&'static str> {
    match text(&round["closed"]) {
        "budget" => return Some("The review reached its budget."),
        "approve" | "choose" => return None,
        _ => {}
    }
    if disputes(round, ids).iter().any(|key| {
        rows(&round["previousDisputes"])
            .iter()
            .any(|prior| prior == key)
    }) {
        return Some("The same disagreement came up twice.");
    }
    if integer(&round["attempts"]).is_some_and(|attempts| attempts >= 3)
        && matches!(text(&round["closed"]), "deadline" | "return" | "cancel")
    {
        return Some("Three rounds ended without a decision.");
    }
    None
}
