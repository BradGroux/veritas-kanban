use super::*;

pub(super) fn iso(at: i64) -> Result<String, BoardError> {
    let (time, cycles) = calendar_time(at).ok_or_else(|| invalid("Check the schedule time."))?;
    let year = i64::from(TimeZone::UTC.to_datetime(time).year()) + cycles * 400;
    let suffix = time.strftime("-%m-%dT%H:%M:%S%.3fZ");
    Ok(if year > 9999 {
        format!("+{year:06}{suffix}")
    } else {
        format!("{year:04}{suffix}")
    })
}

fn activity_time(value: &str) -> Option<i64> {
    let Some(extended) = value.strip_prefix('+') else {
        return value.parse::<Timestamp>().ok().map(|t| t.as_millisecond());
    };
    let year = extended.get(..6)?.parse::<i64>().ok()?;
    if !(10000..=275760).contains(&year) || !extended.get(6..)?.starts_with('-') {
        return None;
    }
    let cycles = (year - 2400) / 400;
    let normalized = format!("{}{}", year - cycles * 400, &extended[6..]);
    let ms = normalized.parse::<Timestamp>().ok()?.as_millisecond() + cycles * CYCLE_MS;
    (ms <= MAX_DATE).then_some(ms)
}

pub(super) fn binned(task: &Value) -> bool {
    task["bin"].as_str().is_some_and(|bin| !bin.is_empty())
}

pub(super) fn counts(tasks: &[Value], scope: &BTreeSet<i64>) -> [i64; 4] {
    let mut counts = [0; 4];
    for task in tasks {
        if scope.contains(&range(task, "p", -1))
            && !binned(task)
            && let Some(total) = index(&task["s"]).and_then(|stage| counts.get_mut(stage))
        {
            *total += 1;
        }
    }
    counts
}

pub(super) fn totals(counts: [i64; 4]) -> String {
    STAGES
        .into_iter()
        .zip(counts)
        .map(|(stage, count)| format!("{stage} {count}"))
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(super) fn checklists(tasks: &[Value], project: i64) -> String {
    let mut examples = Vec::new();
    let mut open = 0;
    let mut affected = 0;
    for task in tasks {
        if task["p"] != project || binned(task) || task["s"] == 3 {
            continue;
        }
        let count = row(&task["checks"])
            .iter()
            .filter(|check| check[1] != true)
            .count();
        if count == 0 {
            continue;
        }
        open += count;
        affected += 1;
        if examples.len() < 8 {
            examples.push(format!("VK-{} ({count})", task["id"]));
        }
    }
    if open == 0 {
        return "No open checklist items".into();
    }
    let remainder = if affected > examples.len() {
        format!(" and {} more", affected - examples.len())
    } else {
        String::new()
    };
    format!(
        "Open items · {open} · Tasks · {affected} · {}{remainder}",
        examples.join(", ")
    )
}

pub(super) fn report(
    task: &mut Value,
    rule: &Value,
    tasks: &[Value],
    counts: [i64; 4],
    now: i64,
    scope: &BTreeSet<i64>,
) -> Result<(), BoardError> {
    let start = now - range(rule, "days", 7) * DAY;
    let mut changed = 0;
    let mut blocked = 0;
    let mut recorded = 0;
    let mut missing = 0;
    let mut cents = 0_i128;
    let mut links = Vec::new();
    for old in tasks {
        if !scope.contains(&range(old, "p", -1)) || binned(old) {
            continue;
        }
        if let Some(cost) = number(&old["costCents"], 0, MAX_SAFE) {
            recorded += 1;
            cents += i128::from(cost);
        } else {
            missing += 1;
        }
        let activity = row(&old["events"]).iter().any(|event| {
            event[2]
                .as_str()
                .and_then(activity_time)
                .is_some_and(|time| (start + 1..=now).contains(&time))
        });
        let stopped = old["s"] != 3
            && old
                .get("block")
                .is_some_and(|block| !block.is_null() && block != false && block != "");
        changed += i64::from(activity);
        blocked += i64::from(stopped);
        if links.len() < 20 && (activity || stopped || old["s"] == 2) {
            links.push(json!({"v":1,"kind":"related","target":old["id"]}));
        }
    }
    let audience = rule["audience"].as_str().unwrap_or("");
    let mut lines = vec![format!("{audience} · As of {}", iso(now)?)];
    if scope.len() > 1 {
        lines.push(format!("Combined totals for {} projects", scope.len()));
    }
    lines.extend([
        totals(counts),
        format!("Tasks with activity since {} · {changed}", iso(start)?),
        format!("Blocked now · {blocked}"),
        format!("Decisions needed · {} awaiting review", counts[2]),
        if recorded > 0 {
            format!(
                "Recorded task costs to date · USD {}.{:02} · Tasks with unknown costs · {missing}",
                cents / 100,
                cents % 100
            )
        } else {
            "Costs unknown".into()
        },
    ]);
    task["owner"] = rule["actor"].clone();
    task["desc"] = json!(
        "Check the figures and describe the decisions you need before sharing. Up to 20 related tasks are linked for internal review. Nothing has been sent."
    );
    task["output"] = json!(lines.join("\n"));
    task["links"] = json!(links);
    Ok(())
}

#[test]
fn extended_activity_stamps_preserve_milliseconds_and_date_limit() {
    for ms in [
        0,
        YEAR_9999 - 1,
        YEAR_9999,
        253402300800000,
        MAX_DATE - 1,
        MAX_DATE,
    ] {
        assert_eq!(activity_time(&iso(ms).unwrap()), Some(ms));
    }
    assert!(iso(MAX_DATE + 1).is_err());
    assert!(activity_time("+275760-09-13T00:00:00.001Z").is_none());
}
