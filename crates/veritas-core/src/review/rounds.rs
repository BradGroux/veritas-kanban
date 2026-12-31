use super::*;
use std::collections::HashSet;

const CHOICE: [&str; 3] = [
    "Customer impact",
    "Delivery feasibility",
    "Weakest assumption",
];
const RESULT: [&str; 2] = ["First reviewer", "Second reviewer"];

fn roles(mode: &str) -> Option<&'static [&'static str]> {
    match mode {
        "choice" => Some(&CHOICE),
        "result" => Some(&RESULT),
        "advice" => Some(&[]),
        _ => None,
    }
}

pub(super) struct TaskReview<'a> {
    pub task: &'a Value,
    pub edition: Value,
    pub assigned: Option<&'a str>,
    pub author: Option<&'a str>,
    pub authors: HashSet<&'a str>,
    pub available: Vec<Value>,
    can_own: bool,
    result_ready: bool,
}

impl<'a> TaskReview<'a> {
    pub(super) fn from_context(ctx: &'a Context, task: i64) -> Result<Self, BoardError> {
        let task = ctx
            .task(task)
            .ok_or_else(|| denied("Review unavailable."))?;
        let edition = material(ctx.board, task)?;
        let assigned = ctx.at_slot(task, "reviewer");
        let author = ctx.at_slot(task, "owner");
        let brief_author = ctx.at_slot(&edition["brief"], "actor");
        let authors: HashSet<_> = [author, brief_author].into_iter().flatten().collect();
        let can_own =
            assigned == Some(ctx.actor) && author.is_some() && !authors.contains(ctx.actor);
        let mut excluded = authors.clone();
        excluded.extend(assigned);
        let available = panel::candidates(ctx.profiles, &excluded);
        let result_ready = (1..=200).contains(&rows(&edition["checks"]).len())
            && !text(&edition["work"]["output"]).trim().is_empty();
        Ok(Self {
            task,
            edition,
            assigned,
            author,
            authors,
            available,
            can_own,
            result_ready,
        })
    }

    fn base_view(&self, ctx: &Context, current: Option<&str>) -> Value {
        let mut result =
            json!({"canOwn":self.can_own,"current":if self.can_own{current}else{None}});
        if self.can_own {
            result["resultReady"] = json!(self.result_ready);
            result["profiles"] = json!(self.available);
            let pending: Vec<_> = ctx
                .profiles
                .iter()
                .filter(|profile| profile["qualified"] == false && profile["role"] == "reviewer")
                .collect();
            if !pending.is_empty() {
                result["unverifiedReviewers"] = json!(
                    pending
                        .iter()
                        .map(|profile| &profile["id"])
                        .collect::<Vec<_>>()
                );
                let labels: Map<String, Value> = pending
                    .iter()
                    .map(|profile| {
                        (
                            text(&profile["id"]).into(),
                            json!(format!(
                                "{} · {}",
                                text(&profile["provider"]),
                                text(&profile["version"])
                            )),
                        )
                    })
                    .collect();
                result["unverifiedLabels"] = json!(labels);
            }
        }
        result
    }

    pub(super) fn reviewer_changed(&self, round: &Value) -> bool {
        round["decision"].is_null()
            && round.get("panel").is_some()
            && !panel::current(&round["panel"], &self.available)
    }

    pub(super) fn stale(&self, round: &Value) -> bool {
        round["accessChanged"] == true
            || !panel::independent(&round["panel"], rows(&round["seats"]))
            || self.reviewer_changed(round)
            || self.edition != round["edition"]
            || round["owner"].as_str() != self.assigned
            || round["author"].as_str() != self.author
    }

    fn eligible_seat(&self, ctx: &Context, round: &Value, id: &str) -> bool {
        ctx.eligible(id)
            && !self.authors.contains(id)
            && !rows(&round["withdrawn"]).iter().any(|seat| seat == id)
    }

    fn active<'r>(&self, ctx: &Context, round: &'r Value) -> Vec<&'r str> {
        rows(&round["seats"])
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| self.eligible_seat(ctx, round, id) && round["seals"].get(*id).is_some())
            .collect()
    }
}

fn own_seat(round: &Value, actor: &str) -> bool {
    rows(&round["seats"]).iter().any(|seat| seat == actor)
}

fn allowed_panel(round: &Value) -> bool {
    panel::progress(round).is_none_or(|progress| progress["met"] == true)
}

fn close(ctx: &Context, review: &TaskReview<'_>, round: &mut Value) -> bool {
    if !round["closed"].is_null() {
        return false;
    }
    let result = if review.stale(round) {
        "changed"
    } else if integer(&round["deadline"]).is_none_or(|deadline| ctx.now >= deadline) {
        "deadline"
    } else if review.active(ctx, round).len() == rows(&round["seats"]).len() && allowed_panel(round)
    {
        "collected"
    } else {
        return false;
    };
    round["closed"] = json!(result);
    true
}

pub(super) fn advance_agent(ctx: &Context, review: &TaskReview<'_>, round: &mut Value) {
    close(ctx, review, round);
}

fn project(ctx: &Context, review: &TaskReview<'_>, round: &Value, current: Option<&str>) -> Value {
    let owner = round["owner"] == ctx.actor && review.can_own;
    let stale = review.stale(round);
    let ids: Vec<_> = if round["decision"].is_null() {
        review.active(ctx, round)
    } else {
        rows(&round["seats"])
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| {
                round["seals"].get(*id).is_some()
                    && !rows(&round["withdrawn"]).iter().any(|seat| seat == *id)
            })
            .collect()
    };
    let reveal = matches!(
        text(&round["closed"]),
        "collected" | "deadline" | "approve" | "choose" | "return"
    );
    let mut view = without(
        round,
        &[
            "drafts",
            "seals",
            "invitations",
            "agentReplies",
            "advisories",
            "starting",
            "previousDisputes",
        ],
    );
    if let Some(base) = review.base_view(ctx, current).as_object()
        && let Some(values) = view.as_object_mut()
    {
        values.extend(base.clone());
    }
    if round["owner"] == ctx.actor
        && let Some(advice) = round.get("advisories")
    {
        view["advisories"] = advice.clone();
    }
    if owner
        && !stale
        && round["closed"].is_null()
        && round["mode"] == "result"
        && (!own_seat(round, ctx.actor) || round["seals"].get(ctx.actor).is_some())
    {
        view["adviceEdition"] = json!(revision(round));
    }
    view["reviewerChanged"] = json!(review.reviewer_changed(round));
    if let Some(progress) = panel::progress(round) {
        view["agentProgress"] = progress;
    }
    if reveal && let Some(replies) = round.get("agentReplies") {
        view["agentReplies"] = replies.clone();
    }
    if owner
        && !stale
        && let Some(escalation) = responses::escalation(round, &ids)
    {
        view["escalation"] = json!(escalation);
    }
    view["historical"] = json!(round["id"].as_str() != current);
    view["stale"] = json!(stale);
    view["roles"] = json!(roles(text(&round["mode"])).unwrap_or_default());
    view["received"] = json!(ids.len());
    view["missing"] = json!(
        rows(&round["seats"])
            .iter()
            .filter(|id| !ids.contains(&text(id)))
            .collect::<Vec<_>>()
    );
    if let Some(draft) = round["drafts"].get(ctx.actor) {
        view["draft"] = draft.clone();
    }
    if (reveal || round["owner"] == ctx.actor)
        && let Some(starting) = round.get("starting")
    {
        view["starting"] = starting.clone();
    }
    view["replies"] = Value::Object(
        round["seals"]
            .as_object()
            .into_iter()
            .flat_map(Map::iter)
            .filter(|(id, _)| id.as_str() == ctx.actor || (reveal && ids.contains(&id.as_str())))
            .map(|(id, seal)| (id.clone(), seal.clone()))
            .collect(),
    );
    view["concerns"] = json!(if reveal {
        responses::concerns(round, &ids)
    } else {
        Vec::new()
    });
    view
}

fn start(
    ctx: &Context,
    review: &TaskReview<'_>,
    input: &Value,
    latest: Option<&Value>,
    ids: &mut dyn FnMut() -> String,
) -> Result<Update, BoardError> {
    if !review.can_own {
        return Err(denied(
            "Only the assigned reviewer can open a round. Choose someone other than the author.",
        ));
    }
    let previous = latest.map_or(Value::Null, |round| round["id"].clone());
    if input.get("previous") != Some(&previous) || input["revision"] != ctx.revision {
        return Err(conflict("Review the current task and round again."));
    }
    let mode = text(&input["mode"]);
    let roles = roles(mode).ok_or_else(|| invalid("Choose a review round type."))?;
    let panel = input
        .get("panel")
        .filter(|panel| !panel.is_null())
        .map(|panel| panel::create(panel, &review.available))
        .transpose()?;
    if panel
        .as_ref()
        .is_some_and(|panel| panel["omitResult"] == true)
        && mode != "advice"
    {
        return Err(conflict("A result review needs the work product."));
    }
    if mode == "advice" && panel.is_none() {
        return Err(conflict("Choose at least one agent."));
    }
    if mode == "choice" && panel.is_some() {
        return Err(conflict("Use a result round for agent findings."));
    }
    let seats = input["seats"]
        .as_array()
        .filter(|seats| seats.len() == roles.len() && seats.iter().all(|id| uuid(id).is_some()))
        .ok_or_else(|| invalid("Choose an active reviewer for each seat."))?;
    if seats.iter().map(text).collect::<HashSet<_>>().len() != seats.len()
        || seats.iter().any(|id| {
            let id = text(id);
            !ctx.eligible(id)
                || review.authors.contains(id)
                || (mode == "choice" && id == ctx.actor)
        })
    {
        return Err(conflict(
            "Choose different active people for each independent role.",
        ));
    }
    if panel
        .as_ref()
        .is_some_and(|panel| !panel::independent(panel, seats))
    {
        return Err(conflict(
            "An agent or its operator also has a human seat. Choose a different reviewer.",
        ));
    }
    let question =
        trim(&input["question"], 2000).ok_or_else(|| invalid("Enter the review question."))?;
    let deadline =
        positive(&input["deadline"]).ok_or_else(|| invalid("Choose a future deadline."))?;
    if deadline <= ctx.now {
        return Err(conflict("Choose a future deadline."));
    }
    let starting = if mode == "choice" {
        responses::opinion(&input["starting"])?
    } else {
        Value::Null
    };
    if mode != "choice" && !review.result_ready {
        return Err(conflict("Add a result and 1 to 200 checks first."));
    }
    let same = latest.filter(|round| {
        round["edition"] == review.edition
            && normalized(text(&round["question"])) == normalized(question)
    });
    let active = same.map_or(Vec::new(), |round| review.active(ctx, round));
    let attempts = same
        .and_then(|round| positive(&round["attempts"]))
        .unwrap_or(0)
        + 1;
    let previous_disputes = same
        .filter(|round| round["mode"] == mode)
        .map_or(Vec::new(), |round| responses::disputes(round, &active));
    if attempts > 3 || same.is_some_and(|round| responses::escalation(round, &active).is_some()) {
        return Err(conflict(
            "Ask the owner to revise, defer or stop this work.",
        ));
    }
    let preview = input["command"] == "preview";
    if let Some(panel) = panel.as_ref() {
        let consent = hash(json!([
            ctx.workspace,
            review.task["id"],
            ctx.actor,
            review.author,
            previous,
            ctx.revision,
            mode,
            seats,
            panel,
            question,
            deadline,
            review.edition
        ]));
        if preview {
            return Ok(Update::reply(
                json!({"consent":consent,"profiles":panel["profiles"],
                "question":question,"deadline":deadline,"checks":material::public_checks(&review.edition),
                "output":if panel["omitResult"]==true{""}else{text(&review.edition["work"]["output"])}}),
            ));
        }
        if input["consent"] != consent {
            return Err(conflict(
                "The review changed. Preview the recipients and work again.",
            ));
        }
    } else if preview || input.get("consent").is_some() {
        return Err(conflict("Choose the reviewers again."));
    }
    let id = new_id(ids)?;
    let mut updates = Vec::new();
    if let Some(previous) = latest.filter(|round| round["closed"].is_null()) {
        let mut previous = previous.clone();
        previous["closed"] = json!("superseded");
        updates.push(previous);
    }
    let mut round = json!({"id":id,"mode":mode,"seats":seats});
    if let Some(panel) = panel {
        let mut invitations = Map::new();
        let mut issued = HashSet::new();
        for profile in rows(&panel["profiles"]) {
            let invitation = new_id(ids)?;
            if !issued.insert(invitation.clone()) {
                return Err(error(503, "The review could not be saved. Try again."));
            }
            invitations.insert(text(&profile["id"]).into(), json!(invitation));
        }
        round["panel"] = panel;
        round["agentReplies"] = json!({});
        round["invitations"] = Value::Object(invitations);
    }
    for (key, value) in [
        ("owner", json!(ctx.actor)),
        ("author", json!(review.author)),
        ("question", json!(question)),
        ("starting", starting),
        ("deadline", json!(deadline)),
        ("edition", review.edition.clone()),
        ("started", json!(ctx.now)),
        ("attempts", json!(attempts)),
        ("previousDisputes", json!(previous_disputes)),
        ("closed", Value::Null),
        ("drafts", json!({})),
        ("seals", json!({})),
        ("withdrawn", json!([])),
        ("resolutions", json!([])),
    ] {
        round[key] = value;
    }
    let reply = project(ctx, review, &round, Some(&id));
    updates.push(round);
    Ok(Update {
        reply,
        rounds: updates,
    })
}

fn decision(
    ctx: &Context,
    review: &TaskReview<'_>,
    round: &mut Value,
    input: &Value,
) -> Result<(), BoardError> {
    let command = text(&input["command"]);
    if round["owner"] != ctx.actor
        || !review.can_own
        || review.stale(round)
        || !round["decision"].is_null()
        || !(round["closed"].is_null()
            || matches!(text(&round["closed"]), "collected" | "deadline"))
    {
        return Err(conflict("This round cannot accept a decision."));
    }
    let reason = trim(&input["reason"], 2000)
        .ok_or_else(|| invalid("Enter a reason for the review decision."))?;
    let mut note = json!({"actor":ctx.actor,"at":ctx.now,"reason":reason});
    let active = review.active(ctx, round);
    if command == "resolve" {
        let concerns = responses::concerns(round, &active);
        let group = concerns.iter().find(|group| group["key"] == input["key"]);
        let history = group.map(|group| rows(&group["history"]).len());
        if round["closed"].is_null()
            || group.is_none()
            || integer(&input["version"]).and_then(|version| usize::try_from(version).ok())
                != history
        {
            return Err(conflict("Review the latest concern first."));
        }
        let outcome = text(&input["outcome"]);
        if !matches!(outcome, "resolved" | "inconclusive" | "reopened") {
            return Err(invalid("Choose a concern outcome."));
        }
        note["key"] = input["key"].clone();
        note["outcome"] = json!(outcome);
        note["evidence"] = json!(
            trim(&input["evidence"], 2000)
                .ok_or_else(|| invalid("Describe the retest evidence."))?
        );
        add(&mut round["resolutions"], note)?;
    } else {
        if matches!(command, "approve" | "choose") {
            if round["mode"] == "advice"
                || !allowed_panel(round)
                || (command == "choose") != (round["mode"] == "choice")
                || round["closed"] != "collected"
                || active.len() != rows(&round["seats"]).len()
            {
                return Err(conflict(
                    "Complete the required independent responses first.",
                ));
            }
            if responses::concerns(round, &active)
                .iter()
                .any(|concern| concern["open"] == true)
            {
                return Err(conflict("Resolve each material concern first."));
            }
            if command == "approve" {
                if let Some(issue) =
                    crate::planning::proof_issue_at(ctx.board, review.task, ctx.accounts, ctx.now)
                {
                    return Err(conflict(&issue));
                }
                if rows(&review.task["checks"])
                    .iter()
                    .any(|check| check[1] != true)
                {
                    return Err(conflict("Complete the outstanding checks."));
                }
            }
        }
        note["action"] = json!(command);
        round["decision"] = note;
        round["closed"] = json!(command);
    }
    Ok(())
}

fn advise(
    ctx: &Context,
    review: &TaskReview<'_>,
    round: &mut Value,
    input: &Value,
) -> Result<(), BoardError> {
    if !review.can_own
        || round["owner"] != ctx.actor
        || review.stale(round)
        || !round["decision"].is_null()
        || !round["closed"].is_null()
        || round["mode"] != "result"
        || (own_seat(round, ctx.actor) && round["seals"].get(ctx.actor).is_none())
        || input["revision"] != revision(round)
    {
        return Err(conflict("Reopen the current review before saving advice."));
    }
    let source = trim(&input["source"], 2000).ok_or_else(|| invalid("Enter the advice source."))?;
    let body = trim(&input["body"], 2000).ok_or_else(|| invalid("Enter the manual advice."))?;
    let notes = rows(&round["advisories"]);
    if notes
        .iter()
        .any(|entry| entry["source"] == source && entry["body"] == body)
    {
        return Ok(());
    }
    if notes.len() >= 10 {
        return Err(conflict("This round already has ten advice notes."));
    }
    if round.get("advisories").is_none() {
        round["advisories"] = json!([]);
    }
    let revision = revision(round);
    add(
        &mut round["advisories"],
        json!({"source":source,"body":body,"revision":revision,"at":ctx.now}),
    )
}

fn save_reply(
    ctx: &Context,
    review: &TaskReview<'_>,
    round: &mut Value,
    input: &Value,
    ids: &mut dyn FnMut() -> String,
) -> Result<Option<Value>, BoardError> {
    let action = text(&input["command"]);
    let sealed = round["seals"].get(ctx.actor);
    if action == "submit"
        && let Some(sealed) = sealed
    {
        let response = if round["mode"] == "choice" {
            responses::opinion(&input["body"])?
        } else {
            responses::review(&input["body"], false)?
        };
        if sealed["body"] != response {
            return Err(conflict(
                "Your answer is sealed. Keep your new note separately.",
            ));
        }
        return Ok(Some(json!({"receipt":sealed["receipt"]})));
    }
    if !round["closed"].is_null()
        || !own_seat(round, ctx.actor)
        || !review.eligible_seat(ctx, round, ctx.actor)
    {
        return Err(conflict("This seat is closed."));
    }
    if action == "withdraw" {
        add(&mut round["withdrawn"], json!(ctx.actor))?;
        return Ok(None);
    }
    if sealed.is_some() {
        return Err(conflict("This seat already answered."));
    }
    if action == "draft" {
        let version = integer(&round["drafts"][ctx.actor]["version"]).unwrap_or(0);
        if integer(&input["version"]) != Some(version) {
            return Err(conflict(
                "Your draft changed. Copy your note before refreshing.",
            ));
        }
        let note = input["text"]
            .as_str()
            .filter(|note| note.encode_utf16().count() <= 60_000)
            .ok_or_else(|| invalid("Keep the private draft under 60000 characters."))?;
        insert(
            &mut round["drafts"],
            ctx.actor,
            json!({"version":version+1,"text":note}),
        )?;
        return Ok(None);
    }
    let body = if round["mode"] == "choice" {
        responses::opinion(&input["body"])?
    } else {
        responses::review(&input["body"], false)?
    };
    if round["mode"] == "result" && !responses::complete(round, &body) {
        return Err(conflict("Review every check once."));
    }
    let receipt = new_id(ids)?;
    insert(
        &mut round["seals"],
        ctx.actor,
        json!({"receipt":receipt,"at":ctx.now,"body":body}),
    )?;
    if let Some(drafts) = round["drafts"].as_object_mut() {
        drafts.remove(ctx.actor);
    }
    close(ctx, review, round);
    Ok(Some(json!({"receipt":receipt})))
}

/// Apply a human command against the current authorized state. Autoclosure
/// and withdrawals are persisted with the same transaction as the response.
pub fn command(
    ctx: &Context,
    input: &Value,
    latest: Option<&Value>,
    selected: Option<&Value>,
    ids: &mut dyn FnMut() -> String,
) -> Result<Update, BoardError> {
    if input["workspace"] != ctx.workspace || input["apiVersion"] != 1 {
        return Err(conflict("Choose this workspace and review version 1."));
    }
    if !ctx.eligible(ctx.actor) {
        return Err(denied("Review unavailable."));
    }
    let action = text(&input["command"]);
    let task = integer(&input["task"]).ok_or_else(|| invalid("Choose a task."))?;
    let review = TaskReview::from_context(ctx, task)?;
    if matches!(action, "open" | "preview") {
        return start(ctx, &review, input, latest, ids);
    }
    let current = latest.and_then(|round| round["id"].as_str());
    let original = if action == "read" {
        if let Some(id) = input["id"]
            .as_str()
            .filter(|id| !id.is_empty() && Some(*id) != current)
        {
            let round = selected
                .filter(|round| round["id"] == id)
                .ok_or_else(|| error(404, "Round unavailable."))?;
            Some(round)
        } else {
            latest
        }
    } else {
        Some(
            latest
                .filter(|round| input["id"] == round["id"])
                .ok_or_else(|| conflict("Open the latest round."))?,
        )
    };
    let Some(original) =
        original.filter(|round| round["owner"] == ctx.actor || own_seat(round, ctx.actor))
    else {
        if action != "read" {
            return Err(denied("Review unavailable."));
        }
        return Ok(Update::reply(review.base_view(ctx, current)));
    };
    let mut round = original.clone();
    if round["decision"].is_null() && round["id"].as_str() == current {
        let removed: Vec<_> = rows(&round["seats"])
            .iter()
            .filter(|id| !ctx.eligible(text(id)) && !rows(&round["withdrawn"]).contains(id))
            .cloned()
            .collect();
        for id in removed {
            add(&mut round["withdrawn"], id)?;
        }
    }
    close(ctx, &review, &mut round);
    let reply = match action {
        "draft" | "submit" | "withdraw" => save_reply(ctx, &review, &mut round, input, ids)?,
        "advice" => {
            advise(ctx, &review, &mut round, input)?;
            None
        }
        "cancel" | "budget" | "resolve" | "approve" | "return" | "choose" => {
            decision(ctx, &review, &mut round, input)?;
            None
        }
        "read" => None,
        _ => return Err(invalid("Unknown review action.")),
    };
    let reply = reply.unwrap_or_else(|| project(ctx, &review, &round, current));
    Ok(Update {
        reply,
        rounds: if round != *original {
            vec![round]
        } else {
            Vec::new()
        },
    })
}

pub fn history_entry(round: &Value, actor: &str, seq: i64) -> Option<Value> {
    (round["owner"]==actor||own_seat(round,actor)).then(||
        json!({"seq":seq,"id":round["id"],"question":round["question"],"closed":round["closed"]}))
}

pub fn inbox_entry(ctx: &Context, task: i64, latest: &Value) -> Result<Update, BoardError> {
    if !ctx.eligible(ctx.actor) {
        return Err(denied("Review unavailable."));
    }
    if ctx.task(task).is_none() {
        return Ok(Update::reply(Value::Null));
    }
    let mut result = command(
        ctx,
        &json!({"workspace":ctx.workspace,"apiVersion":1,"task":task,"command":"read"}),
        Some(latest),
        None,
        &mut || String::new(),
    )?;
    let round = &result.reply;
    let valid = round.get("id").is_some()
        && round["stale"] != true
        && round["decision"].is_null()
        && !rows(&round["withdrawn"]).iter().any(|id| id == ctx.actor);
    let reply = valid
        && round["closed"].is_null()
        && own_seat(round, ctx.actor)
        && round["replies"].get(ctx.actor).is_none();
    let decide = valid
        && round["owner"] == ctx.actor
        && round["canOwn"] == true
        && round["mode"] != "advice"
        && matches!(text(&round["closed"]), "collected" | "deadline");
    result.reply = if reply || decide {
        json!({"task":task,"deadline":round["deadline"],"action":
            if reply{"Respond"}else if round["closed"]=="deadline"{"Check missed deadline"}else{"Review responses"}})
    } else {
        Value::Null
    };
    Ok(result)
}

/// Persist an authority fence at role loss. A later promotion or registry
/// recovery cannot reinstate an already issued decision.
pub fn withdraw_account(round: &mut Value, id: &str) {
    let owner = round["owner"] == id;
    let seat = own_seat(round, id);
    if !owner && !seat {
        return;
    }
    if !round["decision"].is_null() || owner {
        round["accessChanged"] = json!(true);
        if round["decision"].is_null() {
            round["closed"] = json!("changed");
        }
    }
    if round["decision"].is_null()
        && seat
        && !rows(&round["withdrawn"]).iter().any(|row| row == id)
        && let Some(rows) = round["withdrawn"].as_array_mut()
    {
        rows.push(json!(id));
    }
}

pub fn check_completion(
    ctx: &Context,
    task: &Value,
    latest_result: Option<&Value>,
) -> Result<(), BoardError> {
    let Some(round) = latest_result else {
        return Ok(());
    };
    if round["closed"] != "approve"
        || round["accessChanged"] == true
        || !panel::independent(&round["panel"], rows(&round["seats"]))
        || round["owner"].as_str() != ctx.at_slot(task, "reviewer")
        || std::iter::once(&round["owner"])
            .chain(rows(&round["seats"]))
            .any(|id| id.as_str().is_none_or(|id| !ctx.eligible(id)))
        || round["edition"] != material(ctx.board, task)?
    {
        return Err(conflict(
            "Complete an independent review of the current result before approval or delivery.",
        ));
    }
    if let Some(issue) = crate::planning::proof_issue_at(ctx.board, task, ctx.accounts, ctx.now) {
        return Err(conflict(&issue));
    }
    Ok(())
}
