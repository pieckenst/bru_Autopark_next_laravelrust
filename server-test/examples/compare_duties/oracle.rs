//! Reference model for future duties. No search state or production feasibility calls.
//! Group trips by crew and place each non-service movement in a free interval.
use app::planning::{Crew, Input, Quality, Row, Score, Transfer};

fn available(c: &Crew, begin: i64, end: i64) -> bool {
    match (c.break_start, c.break_end) {
        (Some(a), Some(b)) => end <= a || begin >= b,
        _ => true,
    }
}

fn travel(
    input: &Input,
    c: &Crew,
    edge: (i64, i64),
    window: (i64, i64),
    recorded: Option<&Transfer>,
) -> Option<(i64, i64)> {
    let (begin, end) = window;
    if begin > end {
        return None;
    }
    if edge.0 == edge.1 {
        return recorded.is_none().then_some((0, 0));
    }
    let leg = input.transfers.get(&edge)?;
    if recorded != Some(leg)
        || (input.verified_only && leg.provenance.as_ref().map(|p| p.quality) != Some(Quality::Verified))
    {
        return None;
    }
    // Probe integer departure minutes instead of applying the solver's break adjustment.
    (begin..=end - leg.minutes)
        .any(|s| available(c, s, s + leg.minutes))
        .then_some((leg.meters, leg.minutes))
}

pub fn evaluate(input: &Input, rows: &[Row], allow: bool) -> Option<Score> {
    assert!(
        input.trips.iter().all(|t| t.departed.is_none()),
        "Prospective duties only"
    );
    if rows.len() != input.trips.len() {
        return None;
    }
    let mut score = Score::default();
    for (t, r) in input.trips.iter().zip(rows) {
        if r.trip_id != t.id
            || ((t.pinned || t.cancelled.is_some()) && r.crew_id != t.crew_id)
            || r.crew_id.is_some_and(|id| !input.crews.iter().any(|c| c.id == id))
        {
            return None;
        }
        if (r.crew_id.is_none() || t.cancelled.is_some())
            && (r.deadhead != 0 || r.inbound.is_some() || r.homebound.is_some())
        {
            return None;
        }
        if t.cancelled.is_none() {
            score.missed += usize::from(r.crew_id.is_none());
            score.changes += usize::from(t.crew_id != r.crew_id);
        }
    }
    for c in &input.crews {
        let duty: Vec<_> = input
            .trips
            .iter()
            .zip(rows)
            .filter(|(t, r)| t.cancelled.is_none() && r.crew_id == Some(c.id))
            .collect();
        if duty.is_empty() {
            continue;
        }
        if c.absent || !c.licensed || c.ban.is_some() || c.service_issue.is_some() {
            return None;
        }
        score.reserves += usize::from(c.reserve);
        let mut stop = input.yard_exit.or(input.yard).unwrap_or(c.location);
        let mut ready = c.available;
        for (i, (t, r)) in duty.iter().enumerate() {
            let prep = t.start_min - input.prep;
            if t.required > c.capacity
                || t.end_min > c.until_min
                || !available(c, prep, t.end_min)
                || (c.reserve && !allow && t.crew_id != Some(c.id))
            {
                return None;
            }
            let (m, min) = travel(input, c, (stop, t.origin), (ready, prep), r.inbound.as_ref())?;
            if m != r.deadhead {
                return None;
            }
            score.meters += m;
            score.minutes += min;
            (stop, ready) = (t.destination, t.end_min);
            if let Some(yard) = input.yard.filter(|_| i + 1 == duty.len()) {
                let (m, min) = travel(
                    input,
                    c,
                    (stop, input.yard_entry.unwrap_or(yard)),
                    (ready, c.until_min),
                    r.homebound.as_ref(),
                )?;
                score.meters += m;
                score.minutes += min;
            } else if r.homebound.is_some() {
                return None;
            }
        }
    }
    Some(score)
}
