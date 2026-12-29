//! Compare plans from a local planning_input snapshot without emitting crew identities.
#[path = "compare_duties/oracle.rs"]
mod oracle;
use app::planning::{Input, Plan, Row};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

// Independent enumeration for small control tasks. Build the legs for each assignment
// vector and check both acceptance and rejection against the reference model for future duties.
fn exhaustive(input: &Input, reserve: bool) -> (usize, Option<Plan>) {
    let n = input.crews.len() + 1;
    let count = n
        .checked_pow(input.trips.len().try_into().unwrap())
        .filter(|&x| x <= 100_000)
        .expect("Too many combinations for exhaustive comparison");
    let mut best: Option<Plan> = None;
    for mut assignment in 0..count {
        let mut rows: Vec<Row> = Vec::new();
        let mut last = HashMap::<i64, (usize, i64)>::new();
        for t in &input.trips {
            let crew = input.crews.get(assignment % n);
            assignment /= n;
            let mut r = Row {
                trip_id: t.id,
                crew_id: crew.map(|c| c.id),
                inbound: None,
                homebound: None,
                deadhead: 0,
                reason: String::new(),
            };
            if let Some(c) = crew
                && t.cancelled.is_none()
            {
                let from = last
                    .insert(c.id, (rows.len(), t.destination))
                    .map_or(input.yard_exit.or(input.yard).unwrap_or(c.location), |x| x.1);
                if t.departed.is_some() {
                    r.inbound = t.inbound.clone();
                    r.deadhead = t.deadhead;
                } else if from != t.origin {
                    r.inbound = input.transfers.get(&(from, t.origin)).cloned();
                    r.deadhead = r.inbound.as_ref().map_or(0, |x| x.meters);
                }
            }
            rows.push(r);
        }
        if let Some(yard) = input.yard {
            let end = input.yard_entry.unwrap_or(yard);
            for (i, from) in last.values().copied().filter(|&(_, from)| from != end) {
                rows[i].homebound = input.transfers.get(&(from, end)).cloned();
            }
        }
        let checked = input.validate(&rows, reserve);
        if input.trips.iter().all(|t| t.departed.is_none()) {
            assert_eq!(
                oracle::evaluate(input, &rows, reserve),
                checked.as_ref().map(|p| p.score),
                "Assignment disagrees with reference model"
            );
        }
        if let Some(plan) = checked
            && best.as_ref().is_none_or(|b| plan.score < b.score)
        {
            best = Some(plan)
        }
    }
    (count, best)
}

fn metrics(input: &Input, raw: &Value, plan: Option<&Plan>, reserve: bool) -> Value {
    let Some(p) = plan else { return Value::Null };
    assert_eq!(input.validate(&p.rows, reserve).as_ref(), Some(p));
    let prospective = input.trips.iter().all(|t| t.departed.is_none());
    if prospective {
        assert_eq!(oracle::evaluate(input, &p.rows, reserve), Some(p.score));
    }
    let mut used = HashSet::new();
    let (mut passenger, mut unknown, mut dispatch, mut transfer, mut home, mut missing_time) = (0i64, 0, 0, 0, 0, 0);
    for (i, (r, t)) in p.rows.iter().zip(&input.trips).enumerate() {
        if let Some(id) = r.crew_id
            && t.cancelled.is_none()
        {
            if used.insert(id) {
                dispatch += r.deadhead
            } else {
                transfer += r.deadhead
            }
            home += r.homebound.as_ref().map_or(0, |x| x.meters);
            if let Some(m) = raw["trips"][i]["meters"].as_i64().filter(|&x| x > 0) {
                passenger += m
            } else {
                unknown += 1
            }
            if r.deadhead > 0 && r.inbound.is_none() {
                missing_time += 1
            }
        }
    }
    assert_eq!(dispatch + transfer + home, p.score.meters);
    json!({"valid":true,"independent_check":prospective,"score":p.score,"covered":input.trips.iter().filter(|t|t.cancelled.is_none()).count()-p.score.missed,
    "service_m_known":passenger,"unknown_service_count":unknown,"first_leg_m":dispatch,"between_m":transfer,"return_m":input.yard.map(|_|home),
    "missing_movement_times":missing_time,"crews_used":used.len()})
}
// Remove each directed connection used by the reference duty in a separate snapshot.
// Do not treat the reverse road as closed or reuse an earlier allocation as a new pin.
fn outages(input: &Input, raw: &Value, reference: &Plan, reserve: bool, budget: usize) -> Value {
    let edges: std::collections::BTreeSet<_> = reference
        .rows
        .iter()
        .flat_map(|r| [r.inbound.as_ref(), r.homebound.as_ref()])
        .flatten()
        .map(|r| (r.origin, r.destination))
        .collect();
    let mut cases = Vec::new();
    for edge in edges {
        let mut scenario = input.clone();
        let road = scenario
            .transfers
            .remove(&edge)
            .expect("a planned leg must have a source");
        let start = Instant::now();
        let answer = scenario.solve(reserve, budget);
        let elapsed = start.elapsed().as_micros();
        let delta = answer.best.as_ref().map(|plan| {
            let previous: HashMap<_, _> = reference.rows.iter().map(|r| (r.trip_id, r.crew_id)).collect();
            let mut lost = Vec::new();
            let mut recovered = Vec::new();
            let mut reassigned = Vec::new();
            for row in &plan.rows {
                match (previous[&row.trip_id], row.crew_id) {
                    (Some(_), None) => lost.push(row.trip_id),
                    (None, Some(_)) => recovered.push(row.trip_id),
                    (Some(a), Some(b)) if a != b => reassigned.push(row.trip_id),
                    _ => {}
                }
            }
            let changed = lost.len() + recovered.len() + reassigned.len();
            json!({"additional_missed":plan.score.missed as i64-reference.score.missed as i64,
                   "changed_rows":changed,"lost_trips":lost,"recovered_trips":recovered,
                   "reassigned_trips":reassigned,"meters":plan.score.meters-reference.score.meters,
                   "minutes":plan.score.minutes-reference.score.minutes})
        });
        cases.push(json!({"from":road.origin,"to":road.destination,"version":road.version,
            "dataset":road.dataset,"feature":road.feature,"quality":road.provenance.map(|v|v.quality),
            "visited":answer.visited,"termination":answer.termination,"solve_us":elapsed,
            "delta":delta,"search":metrics(&scenario,raw,answer.best.as_ref(),reserve)}));
    }
    Value::Array(cases)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let path = args
        .next()
        .ok_or("Pass a planning_input JSON file followed by optional --exact, --reserve and --outages")?;
    let (mut exact, mut reserve, mut simulate) = (false, false, false);
    for arg in args {
        match arg.as_str() {
            "--exact" => exact = true,
            "--reserve" => reserve = true,
            "--outages" => simulate = true,
            _ => return Err("Unknown option".into()),
        }
    }
    let raw: Value = serde_json::from_slice(&std::fs::read(path)?)?;
    let input: Input = serde_json::from_value(raw.clone())?;
    if simulate && input.trips.iter().any(|t| t.departed.is_some()) {
        return Err("Outages require a prospective shift without recorded departures".into());
    }
    let started = Instant::now();
    let solution = input.solve(reserve, 120_000);
    let elapsed = started.elapsed();
    let mut output = json!({"sources":raw["sources"],"active":solution.active_trips,"yard_required":input.yard.is_some(),"reserve_allowed":reserve,
     "algorithm":solution.algorithm,"termination":solution.termination,"visited":solution.visited,"limited":solution.limited,"solve_us":elapsed.as_micros(),
     "baseline":metrics(&input,&raw,solution.baseline.as_ref(),reserve),
     "greedy":metrics(&input,&raw,solution.greedy.as_ref(),reserve),
     "search":metrics(&input,&raw,solution.best.as_ref(),reserve)});
    if simulate {
        let reference = solution.best.as_ref().ok_or("No feasible reference plan was found")?;
        output["outages"] = outages(&input, &raw, reference, reserve, 120_000);
    }
    if exact {
        let now = Instant::now();
        let (count, plan) = exhaustive(&input, reserve);
        output["enumeration_us"] = json!(now.elapsed().as_micros());
        output["combinations"] = json!(count);
        output["exact"] = metrics(&input, &raw, plan.as_ref(), reserve);
        if !solution.limited {
            assert_eq!(solution.best.map(|p| p.score), plan.map(|p| p.score))
        }
    }
    println!("{output}");
    Ok(())
}

#[test]
fn enumeration_cross_checks_capacity_final_return_and_service_gaps() {
    let raw = json!({
        "yard":1,"yard_exit":2,"yard_entry":3,"prep":5,
        "crews":[
            {"id":1,"number":"A","location":1,"capacity":80,"available":390,"until_min":520,"reserve":false,"licensed":true,"absent":false},
            {"id":2,"number":"B","location":1,"capacity":50,"available":390,"until_min":520,"reserve":false,"licensed":true,"absent":false}
        ],
        "trips":[
            {"id":1,"origin":4,"destination":5,"start_min":410,"end_min":440,"required":40,"pinned":false,"deadhead":0},
            {"id":2,"origin":4,"destination":6,"start_min":411,"end_min":442,"required":80,"pinned":false,"deadhead":0,"meters":8000}
        ],
        "transfers":[
            {"origin":2,"destination":4,"meters":300,"minutes":2},
            {"origin":5,"destination":3,"meters":2100,"minutes":7},
            {"origin":6,"destination":3,"meters":1000,"minutes":3}
        ]
    });
    let mut input: Input = serde_json::from_value(raw.clone()).unwrap();
    let (n, plan) = exhaustive(&input, false);
    assert_eq!(n, 9);
    let results = input.solve(false, 1000);
    assert_eq!(results.greedy.unwrap().score.missed, 1);
    assert_eq!(results.best.unwrap().score, plan.as_ref().unwrap().score);
    let stats = metrics(&input, &raw, plan.as_ref(), false);
    assert_eq!(stats["covered"], 2);
    assert_eq!(stats["return_m"], 3100);
    assert_eq!(stats["service_m_known"], 8000);
    assert_eq!(stats["unknown_service_count"], 1);
    let prior = plan.as_ref().unwrap();
    let cases = outages(&input, &raw, prior, false, 1000);
    assert_eq!(cases.as_array().unwrap().len(), 3);
    assert_eq!(cases[0]["from"], 2);
    assert_eq!(cases[0]["delta"]["additional_missed"], 2);
    assert_eq!(cases[1]["delta"]["additional_missed"], 1);
    assert_eq!(cases[0]["delta"]["lost_trips"], json!([1, 2]));
    assert_eq!(cases[1]["delta"]["lost_trips"], json!([1]));
    assert_eq!(cases[1]["delta"]["recovered_trips"], json!([]));
    let mut reversed = prior.clone();
    reversed.rows.reverse();
    let shuffled = outages(&input, &raw, &reversed, false, 1000);
    assert_eq!(shuffled[1]["delta"], cases[1]["delta"]);
    assert_eq!(cases[1]["search"]["score"]["meters"], 1300);
    assert_eq!(cases[1]["termination"], "complete");
    assert_eq!(cases[1]["search"]["independent_check"], true);
    assert_eq!(input.validate(&prior.rows, false).as_ref(), Some(prior));
    input.transfers.remove(&(5, 3));
    let best = exhaustive(&input, false).1.unwrap();
    assert_eq!(best.score.missed, 1);
    assert_eq!(best.score.meters, 1300);
    assert_eq!(best.score, input.solve(false, 1000).best.unwrap().score);
}

#[test]
fn overnight_duty_has_a_hand_calculated_score_and_binding_limits() {
    use app::planning::Score;
    let input:Input=serde_json::from_value(json!({
        "yard":1,"yard_exit":2,"yard_entry":3,"prep":5,
        "crews":[{"id":7,"number":"R","location":1,"capacity":40,"available":1400,"until_min":1497,
            "break_start":1440,"break_end":1450,"reserve":true,"licensed":true,"absent":false}],
        "trips":[
            {"id":1,"origin":4,"destination":5,"start_min":1410,"end_min":1439,"required":40,"crew_id":7,"pinned":true,"deadhead":0},
            {"id":2,"origin":6,"destination":7,"start_min":1461,"end_min":1490,"required":40,"pinned":false,"deadhead":0},
            {"id":3,"origin":6,"destination":7,"start_min":1462,"end_min":1490,"required":41,"pinned":false,"deadhead":0}],
        "transfers":[{"origin":2,"destination":4,"meters":510,"minutes":5},
                     {"origin":5,"destination":6,"meters":620,"minutes":6},
                     {"origin":7,"destination":3,"meters":730,"minutes":7}]
    })).unwrap();
    // Dispatch 1400–1405, prepare to 1410. Wait until 1450 for transfer,
    // prepare 1456–1461, return 1490–1497. No return link after the first trip.
    let expected = Score {
        missed: 1,
        meters: 1860,
        minutes: 18,
        changes: 1,
        reserves: 1,
    };
    let best = input.solve(true, 1000).best.unwrap();
    assert_eq!(best.score, expected);
    let closures = outages(&input, &Value::Null, &best, true, 1000);
    assert_eq!(closures.as_array().unwrap().len(), 3);
    for case in closures.as_array().unwrap() {
        assert_eq!(case["termination"], "complete");
        assert!(case["search"].is_null() && case["delta"].is_null());
    }
    assert_eq!(exhaustive(&input, true).1.unwrap().score, expected);
    assert_eq!(oracle::evaluate(&input, &best.rows, true), Some(expected));
    let mut tampered = best.rows.clone();
    tampered[0].crew_id = None;
    assert!(oracle::evaluate(&input, &tampered, true).is_none());
    for i in 0..7 {
        let mut bad = input.clone();
        match i {
            0 => bad.crews[0].available += 1,
            1 => bad.crews[0].until_min -= 1,
            2 => bad.crews[0].break_end = Some(1451),
            3 => bad.trips[1].required += 1,
            4 => bad.prep += 1,
            5 => {
                bad.transfers.remove(&(5, 6));
            }
            _ => {
                bad.transfers.remove(&(7, 3));
            }
        }
        assert!(oracle::evaluate(&bad, &best.rows, true).is_none());
        assert!(exhaustive(&bad, true).1.is_none());
        assert!(bad.solve(true, 1000).best.is_none());
    }
    assert!(exhaustive(&input, false).1.is_none());
}
