//! Compare plans from a local planning_input snapshot without emitting crew identities.
use app::planning::{Input, Plan, Row};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

// Independent enumeration for small control tasks. Build the legs for each assignment
// vector, then let the production validator reject missing roads and infeasible timings.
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
        if let Some(plan) = input.validate(&rows, reserve)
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
    json!({"valid":true,"score":p.score,"covered":input.trips.iter().filter(|t|t.cancelled.is_none()).count()-p.score.missed,
    "service_m_known":passenger,"unknown_service_count":unknown,"first_leg_m":dispatch,"between_m":transfer,"return_m":input.yard.map(|_|home),
    "missing_movement_times":missing_time,"crews_used":used.len()})
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let path = args
        .next()
        .ok_or("Pass a planning_input JSON file followed by optional --exact and --reserve")?;
    let (mut exact, mut reserve) = (false, false);
    for arg in args {
        match arg.as_str() {
            "--exact" => exact = true,
            "--reserve" => reserve = true,
            _ => return Err("Unknown option".into()),
        }
    }
    let raw: Value = serde_json::from_slice(&std::fs::read(path)?)?;
    let input: Input = serde_json::from_value(raw.clone())?;
    let started = Instant::now();
    let solution = input.solve(reserve, 120_000);
    let elapsed = started.elapsed();
    let mut output = json!({"sources":raw["sources"],"active":solution.active_trips,"yard_required":input.yard.is_some(),"reserve_allowed":reserve,
     "visited":solution.visited,"limited":solution.limited,"solve_us":elapsed.as_micros(),
     "baseline":metrics(&input,&raw,solution.baseline.as_ref(),reserve),
     "greedy":metrics(&input,&raw,solution.greedy.as_ref(),reserve),
     "search":metrics(&input,&raw,solution.best.as_ref(),reserve)});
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
    input.transfers.remove(&(5, 3));
    let best = exhaustive(&input, false).1.unwrap();
    assert_eq!(best.score.missed, 1);
    assert_eq!(best.score.meters, 1300);
    assert_eq!(best.score, input.solve(false, 1000).best.unwrap().score);
}
