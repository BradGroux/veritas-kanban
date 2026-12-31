use super::*;
use rounds::TaskReview;

/// A principal established by the trusted connector handler. It cannot be
/// populated from user-submitted identity, scope or expiry claims.
pub struct AgentPrincipal<'a> {
    pub workspace: &'a str,
    pub task: i64,
    pub round: &'a str,
    pub id: &'a str,
    pub identity: &'a str,
    pub attempt: Option<&'a str>,
    pub expires: i64,
    pub registered: Option<&'a Value>,
}

pub(super) fn returned(input: &Value) -> Result<Value, BoardError> {
    let invalid = || invalid("Check the sealed review response.");
    if !expect_keys(
        input,
        &[
            "revision",
            "attempt",
            "body",
            "elapsedMs",
            "usage",
            "actualCents",
        ],
        &[],
    ) {
        return Err(invalid());
    }
    let revision = input["revision"]
        .as_str()
        .filter(|revision| {
            revision.len() == 64
                && revision
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or_else(invalid)?;
    let attempt = uuid(&input["attempt"]).ok_or_else(invalid)?;
    let body = responses::review(&input["body"], true)?;
    let elapsed = integer(&input["elapsedMs"]).ok_or_else(invalid)?;
    let cost = if input["actualCents"].is_null() {
        None
    } else {
        Some(integer(&input["actualCents"]).ok_or_else(invalid)?)
    };
    let usage = if input["usage"].is_null() {
        None
    } else {
        Some(integer(&input["usage"]).ok_or_else(invalid)?)
    };
    Ok(
        json!({"revision":revision,"attempt":attempt,"body":body,"elapsedMs":elapsed,"usage":usage,"actualCents":cost}),
    )
}

/// Project only the invited reviewer's packet or seal a single response.
/// Identical retries return the saved receipt; different replies cannot
/// overwrite it. No network operation is performed by this rule.
pub fn exchange(
    ctx: &Context,
    principal: &AgentPrincipal,
    round: &Value,
    body: Option<&Value>,
    ids: &mut dyn FnMut() -> String,
) -> Result<Update, BoardError> {
    let unavailable = || denied("Review unavailable.");
    if principal.workspace != ctx.workspace
        || round["id"] != principal.round
        || round["accessChanged"] == true
        || !panel::independent(&round["panel"], rows(&round["seats"]))
    {
        return Err(unavailable());
    }
    let profile = rows(&round["panel"]["profiles"])
        .iter()
        .find(|profile| profile["id"] == principal.id && profile["identity"] == principal.identity)
        .ok_or_else(unavailable)?;
    let attempt = if let Some(registered) = principal.registered {
        if registered != profile {
            return Err(unavailable());
        }
        uuid(&round["invitations"][principal.id]).ok_or_else(unavailable)?
    } else {
        principal
            .attempt
            .filter(|id| valid_uuid(id))
            .ok_or_else(unavailable)?
    };
    let review = TaskReview::from_context(ctx, principal.task)?;
    if review.stale(round)
        || review.assigned.is_none_or(|id| !ctx.eligible(id))
        || !panel::current(&round["panel"], &review.available)
    {
        return Err(conflict("Review changed."));
    }
    let bound = revision(round);
    if let Some(input) = body {
        let response = returned(input)?;
        if response["revision"] != bound
            || response["attempt"] != attempt
            || !responses::complete(round, &response["body"])
        {
            return Err(conflict(
                "Check the invitation and answer every check once.",
            ));
        }
        if let Some(prior) = round["agentReplies"].get(principal.id) {
            if without(prior, &["at", "receipt"]) != response {
                return Err(conflict("A different response is already sealed."));
            }
            return Ok(Update::reply(json!({"receipt":prior["receipt"]})));
        }
        if !round["closed"].is_null()
            || !round["decision"].is_null()
            || integer(&round["deadline"]).is_none_or(|deadline| ctx.now >= deadline)
            || ctx.now >= principal.expires
        {
            return Err(conflict("Review closed."));
        }
        if round["agentReplies"]
            .as_object()
            .is_some_and(|replies| replies.values().any(|row| row["attempt"] == attempt))
        {
            return Err(conflict("Duplicate attempt."));
        }
        let receipt = new_id(ids)?;
        let mut sealed = response;
        sealed["receipt"] = json!(receipt);
        sealed["at"] = json!(ctx.now);
        let mut round = round.clone();
        insert(&mut round["agentReplies"], principal.id, sealed)?;
        rounds::advance_agent(ctx, &review, &mut round);
        Ok(Update {
            reply: json!({"receipt":receipt}),
            rounds: vec![round],
        })
    } else {
        let deadline = integer(&round["deadline"])
            .unwrap_or_default()
            .min(principal.expires);
        if !round["closed"].is_null() || !round["decision"].is_null() || ctx.now >= deadline {
            return Err(conflict("Review closed."));
        }
        let mut reply = json!({});
        if principal.registered.is_some() {
            reply["attempt"] = json!(attempt);
        }
        for (key, value) in [
            ("round", round["id"].clone()),
            ("revision", json!(bound)),
            ("deadline", json!(deadline)),
            ("question", round["question"].clone()),
            ("checks", material::public_checks(&round["edition"])),
            (
                "output",
                if round["panel"]["omitResult"] == true {
                    json!("")
                } else {
                    round["edition"]["work"]["output"].clone()
                },
            ),
        ] {
            reply[key] = value;
        }
        Ok(Update::reply(reply))
    }
}
