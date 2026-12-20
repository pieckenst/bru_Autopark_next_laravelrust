//! One duty pairs a driver and a bus. A chain consists of directed transfers and service trips.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Provenance {
    pub source: String,
    pub retrieved: String,
    pub quality: Quality,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Quality {
    Estimate,
    Verified,
}

#[derive(Clone, Deserialize, Debug)]
pub struct Input {
    #[serde(skip)]
    pub requested: Option<RequestCrew>,
    pub prep: i64,
    pub yard: Option<i64>,
    pub yard_exit: Option<i64>,
    pub yard_entry: Option<i64>,
    #[serde(default)]
    pub verified_only: bool,
    pub crews: Vec<Crew>,
    pub trips: Vec<Trip>,
    #[serde(deserialize_with = "transfer_index")]
    pub transfers: HashMap<(i64, i64), Transfer>,
}
#[derive(Clone, Deserialize, Debug)]
pub struct Crew {
    pub id: i64,
    pub number: String,
    pub capacity: i64,
    pub location: i64,
    pub available: i64,
    pub until_min: i64,
    pub reserve: bool,
    pub licensed: bool,
    pub personnel_issue: Option<String>,
    pub service_issue: Option<String>,
    pub absent: bool,
    pub ban: Option<i64>,
    pub break_start: Option<i64>,
    pub break_end: Option<i64>,
}
#[derive(Clone, Deserialize, Debug)]
pub struct Trip {
    pub id: i64,
    pub crew_id: Option<i64>,
    pub start_min: i64,
    pub end_min: i64,
    pub origin: i64,
    pub destination: i64,
    pub required: i64,
    pub pinned: bool,
    pub departed: Option<i64>,
    pub arrived: Option<i64>,
    pub cancelled: Option<i64>,
    pub deadhead: i64,
    pub inbound: Option<Transfer>,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Transfer {
    pub origin: i64,
    pub destination: i64,
    pub minutes: i64,
    pub meters: i64,
    pub version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dataset: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_basis: Option<String>,
    pub provenance: Option<Provenance>,
}

fn transfer_index<'de, D: serde::Deserializer<'de>>(data: D) -> Result<HashMap<(i64, i64), Transfer>, D::Error> {
    Ok(Vec::<Transfer>::deserialize(data)?
        .into_iter()
        .map(|t| ((t.origin, t.destination), t))
        .collect())
}

const SOLVE_TIME: Duration = Duration::from_millis(650);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Score {
    pub missed: usize,
    pub meters: i64,
    #[serde(default)]
    pub minutes: i64,
    pub changes: usize,
    pub reserves: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Row {
    pub trip_id: i64,
    pub crew_id: Option<i64>,
    pub deadhead: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inbound: Option<Transfer>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub homebound: Option<Transfer>,
    pub reason: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct Plan {
    pub rows: Vec<Row>,
    pub score: Score,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RequestCrew {
    pub trip: i64,
    pub crew: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Termination {
    Complete,
    NodeLimit,
    TimeLimit,
}

pub const ALGORITHM_VERSION: &str = "duty-chain/1";

#[derive(Serialize, Deserialize)]
pub struct Alternatives {
    pub yard: Option<i64>,
    #[serde(default)]
    pub verified_only: bool,
    #[serde(default)]
    pub active_trips: usize,
    pub requested: Option<RequestCrew>,
    pub allow_reserve: bool,
    pub baseline: Option<Plan>,
    pub greedy: Option<Plan>,
    pub best: Option<Plan>,
    pub visited: usize,
    pub limited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub termination: Option<Termination>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub algorithm: Option<String>,
}

#[derive(Clone, Copy)]
struct Position {
    stop: i64,
    ready: i64,
    used: bool,
    latest_departure: Option<i64>,
}
impl Input {
    fn positions(&self) -> Vec<Position> {
        let mut latest = HashMap::<i64, i64>::new();
        for t in &self.trips {
            if let (Some(crew), Some(minute)) = (t.crew_id, t.departed) {
                latest
                    .entry(crew)
                    .and_modify(|m| *m = (*m).max(minute))
                    .or_insert(minute);
            }
        }
        self.crews
            .iter()
            .map(|c| Position {
                stop: self.yard_exit.or(self.yard).unwrap_or(c.location),
                ready: c.available,
                used: false,
                latest_departure: latest.get(&c.id).copied(),
            })
            .collect()
    }
    fn movement(&self, from: i64, to: i64) -> Result<Option<&Transfer>, &'static str> {
        if from == to {
            return Ok(None);
        }
        let road = self.transfers.get(&(from, to)).ok_or("нет пути подачи")?;
        if self.verified_only && !road.provenance.as_ref().is_some_and(|p| p.quality == Quality::Verified) {
            return Err("нет проверенной подачи");
        }
        Ok(Some(road))
    }

    fn ready_after_move(c: &Crew, mut ready: i64, road: Option<&Transfer>) -> i64 {
        let minutes = road.map_or(0, |x| x.minutes);
        if let (Some(a), Some(b)) = (c.break_start, c.break_end)
            && ready < b
            && ready + minutes > a
        {
            ready = b;
        }
        ready + minutes
    }

    fn home(&self, c: &Crew, p: Position) -> Result<Option<&Transfer>, &'static str> {
        let Some(yard) = self.yard_entry.or(self.yard) else {
            return Ok(None);
        };
        let road = self.movement(p.stop, yard).map_err(|_| {
            if self.verified_only {
                "нет проверенного возврата в депо"
            } else {
                "нет пути возврата в депо"
            }
        })?;
        if Self::ready_after_move(c, p.ready, road) > c.until_min {
            return Err("не успевает вернуться в депо");
        }
        Ok(road)
    }

    // A transfer can wait for a break to finish. Preparation immediately precedes departure.
    fn leg<'a>(
        &'a self,
        c: &'a Crew,
        p: Position,
        t: &'a Trip,
        reserve: bool,
    ) -> Result<Option<&'a Transfer>, &'a str> {
        if t.departed.is_some() {
            return Ok(t.inbound.as_ref());
        }
        // An earlier unstarted trip must never be inserted ahead of an already recorded departure.
        if p.latest_departure.is_some_and(|m| m >= t.start_min) {
            return Err("уже есть более позднее отправление");
        }
        if c.ban.is_some() {
            return Err("запрет выпуска");
        }
        if let Some(reason) = c.service_issue.as_deref() {
            return Err(reason);
        }
        if c.absent {
            return Err("водитель отсутствует");
        }
        if !c.licensed {
            return Err(c.personnel_issue.as_deref().unwrap_or("допуск истёк"));
        }
        if c.reserve && !reserve && t.crew_id != Some(c.id) {
            return Err("резерв отключён");
        }
        if c.capacity < t.required {
            return Err("мало мест");
        }
        if t.end_min > c.until_min {
            return Err("конец смены");
        }
        let road = self.movement(p.stop, t.origin)?;
        let latest = t.start_min - self.prep;
        if let (Some(a), Some(b)) = (c.break_start, c.break_end)
            && latest < b
            && t.end_min > a
        {
            return Err("перерыв");
        }
        if Self::ready_after_move(c, p.ready, road) > latest {
            return Err("не успевает");
        }
        Ok(road)
    }
    fn fixed(&self, t: &Trip) -> bool {
        t.pinned || t.departed.is_some()
    }
    fn options(&self, t: &Trip, base: bool) -> impl Iterator<Item = Option<usize>> {
        let locked = self.fixed(t);
        let old = t.crew_id.and_then(|id| self.crews.iter().position(|c| c.id == id));
        let other = (0..self.crews.len()).filter(move |&i| Some(i) != old && !locked && !base);
        old.into_iter().chain(other).map(Some).chain((!locked).then_some(None))
    }
    fn row(
        &self,
        t: &Trip,
        idx: Option<usize>,
        pos: &[Position],
        allow: bool,
        requested: Option<RequestCrew>,
    ) -> Option<Row> {
        if let Some(r) = requested
            && r.trip == t.id
            && idx.map(|i| self.crews[i].id) != Some(r.crew)
        {
            return None;
        }
        let mut row = Row {
            trip_id: t.id,
            crew_id: None,
            deadhead: 0,
            inbound: None,
            homebound: None,
            reason: String::new(),
        };
        if t.cancelled.is_some() {
            if idx.map(|i| self.crews[i].id) != t.crew_id {
                return None;
            }
            row.crew_id = t.crew_id;
            row.reason = "Рейс отменён".into();
        } else if let Some(i) = idx {
            let crew = &self.crews[i];
            row.crew_id = Some(crew.id);
            row.inbound = self.leg(crew, pos[i], t, allow).ok()?.cloned();
            row.deadhead = if t.departed.is_some() {
                t.deadhead
            } else {
                row.inbound.as_ref().map_or(0, |x| x.meters)
            };
            if row.crew_id != t.crew_id {
                row.reason = "Новое назначение".into()
            }
        } else if self.fixed(t) {
            return None;
        }
        Some(row)
    }
    // Replay the submitted assignment list independently of the search, recomputing cost and feasibility.
    pub fn validate(&self, rows: &[Row], allow: bool) -> Option<Plan> {
        self.validate_plan(rows, allow, self.requested)
    }
    fn validate_plan(&self, rows: &[Row], allow: bool, requested: Option<RequestCrew>) -> Option<Plan> {
        if rows.len() != self.trips.len() {
            return None;
        }
        let mut pos = self.positions();
        let mut plan = Plan::default();
        for (t, r) in self.trips.iter().zip(rows) {
            if r.trip_id != t.id || ((self.fixed(t) || t.cancelled.is_some()) && r.crew_id != t.crew_id) {
                return None;
            }
            let i = match r.crew_id {
                Some(id) => Some(self.crews.iter().position(|c| c.id == id)?),
                None => None,
            };
            let mut row = self.row(t, i, &pos, allow, requested)?;
            if row.deadhead != r.deadhead || row.inbound != r.inbound {
                return None;
            }
            self.describe_row(t, &mut row, i, &pos, allow, (false, &rows[plan.rows.len() + 1..]));
            self.advance(t, &row, i, &mut pos, &mut plan.score);
            plan.rows.push(row);
        }
        self.finish(&pos, &mut plan)?;
        plan.rows
            .iter()
            .zip(rows)
            .all(|(a, b)| a.homebound == b.homebound)
            .then_some(plan)
    }
    // Explanations use the subject's projection of the saved inputs, not stored free-form text.
    fn describe_row(
        &self,
        t: &Trip,
        row: &mut Row,
        i: Option<usize>,
        pos: &[Position],
        allow: bool,
        context: (bool, &[Row]),
    ) {
        let (projected, remaining) = context;
        let future = &self.trips[self.trips.len() - remaining.len()..];
        row.reason = if t.cancelled.is_some() {
            "Рейс отменён".into()
        } else if i.is_none() {
            let reasons = self
                .crews
                .iter()
                .zip(pos)
                .map(|(c, p)| {
                    format!(
                        "№{} — {}",
                        c.number,
                        self.leg(c, *p, t, allow)
                            .err()
                            .map(str::to_owned)
                            .or_else(|| {
                                let after = Self::after_trip(t, p.latest_departure);
                                // After the next fixed service the position and ready time match the saved plan.
                                match future
                                    .iter()
                                    .zip(remaining)
                                    .find(|(next, r)| next.cancelled.is_none() && r.crew_id == Some(c.id))
                                {
                                    Some((next, _)) => self
                                        .leg(c, after, next, allow)
                                        .err()
                                        .map(|reason| format!("конфликт со следующим рейсом — {reason}")),
                                    None => self.home(c, after).err().map(str::to_owned),
                                }
                            })
                            .unwrap_or(if projected {
                                "доступен по открытым данным, не назначен".to_owned()
                            } else {
                                "доступен, не назначен".to_owned()
                            })
                    )
                })
                .collect::<Vec<_>>()
                .join(", ");
            if reasons.is_empty() {
                "Нет экипажей".into()
            } else {
                reasons
            }
        } else if row.crew_id != t.crew_id {
            if let Some(old) = self.crews.iter().position(|c| Some(c.id) == t.crew_id) {
                let problem = self
                    .leg(&self.crews[old], pos[old], t, allow)
                    .err()
                    .unwrap_or("перераспределение");
                format!("Заменён №{} — {}", self.crews[old].number, problem)
            } else {
                "Новое назначение".into()
            }
        } else {
            String::new()
        };
    }

    /// Keep the persisted assignments and score, but rebuild explanations against projected inputs.
    pub(crate) fn project_reasons(&self, plan: &mut Plan, allow: bool) {
        // Fail closed on an incompatible historical snapshot, rather than returning private text.
        for row in &mut plan.rows {
            row.reason = "Подробности недоступны".into();
        }
        if plan.rows.len() != self.trips.len()
            || plan
                .rows
                .iter()
                .zip(&self.trips)
                .any(|(r, t)| r.trip_id != t.id || r.crew_id.is_some_and(|id| !self.crews.iter().any(|c| c.id == id)))
        {
            return;
        }
        let mut pos = self.positions();
        let mut score = Score::default();
        let mut remaining = plan.rows.as_mut_slice();
        for t in &self.trips {
            let (row, tail) = remaining.split_first_mut().unwrap();
            remaining = tail;
            let i = row.crew_id.and_then(|id| self.crews.iter().position(|c| c.id == id));
            self.describe_row(t, row, i, &pos, allow, (true, remaining));
            self.advance(t, row, i, &mut pos, &mut score);
        }
    }

    fn advance(&self, t: &Trip, r: &Row, i: Option<usize>, pos: &mut [Position], score: &mut Score) {
        if t.cancelled.is_some() {
            return;
        }
        score.changes += usize::from(t.crew_id != r.crew_id);
        score.meters += r.deadhead;
        score.minutes += r.inbound.as_ref().map_or(0, |x| x.minutes);
        if let Some(i) = i {
            score.reserves += usize::from(self.crews[i].reserve && !pos[i].used);
            pos[i] = Self::after_trip(t, pos[i].latest_departure);
        } else {
            score.missed += 1
        }
    }
    // Only the final stop must connect to the yard. A later service trip may bridge a missing return.
    fn finish(&self, pos: &[Position], plan: &mut Plan) -> Option<()> {
        if self.yard.is_none() {
            return Some(());
        }
        for (c, p) in self.crews.iter().zip(pos).filter(|(_, p)| p.used) {
            let Some(road) = self.home(c, *p).ok()? else { continue };
            plan.score.meters += road.meters;
            plan.score.minutes += road.minutes;
            let (last, _) = plan
                .rows
                .iter_mut()
                .zip(&self.trips)
                .rev()
                .find(|(r, t)| r.crew_id == Some(c.id) && t.cancelled.is_none())?;
            last.homebound = Some(road.clone());
        }
        Some(())
    }

    fn first_fit(&self, base: bool, allow: bool, expired: &dyn Fn() -> bool) -> Option<Plan> {
        let requested = if base { None } else { self.requested };
        let mut plan = Plan::default();
        let mut pos = self.positions();
        for t in &self.trips {
            if expired() {
                return None;
            }
            let (i, r) = self
                .options(t, base)
                .take_while(|_| !expired())
                .find_map(|i| self.row(t, i, &pos, allow, requested).map(|r| (i, r)))?;
            self.advance(t, &r, i, &mut pos, &mut plan.score);
            plan.rows.push(r);
        }
        self.finish(&pos, &mut plan)?;
        Some(plan)
    }
    pub fn solve(&self, allow: bool, budget: usize) -> Alternatives {
        self.solve_until(allow, budget, Self::deadline())
    }
    pub(crate) fn deadline() -> Instant {
        Instant::now() + SOLVE_TIME
    }
    pub fn solve_until(&self, allow: bool, budget: usize, deadline: Instant) -> Alternatives {
        self.solve_with_expiry(allow, budget, &|| Instant::now() >= deadline)
    }
    fn solve_with_expiry(&self, allow: bool, budget: usize, expired: &dyn Fn() -> bool) -> Alternatives {
        let baseline = self.first_fit(true, allow, expired);
        let greedy = self.first_fit(false, allow, expired);
        let mut search = Search {
            input: self,
            allow,
            budget,
            expired,
            visited: 0,
            termination: Termination::Complete,
            best: greedy
                .iter()
                .chain(baseline.iter().filter(|_| self.requested.is_none()))
                .min_by_key(|p| p.score)
                .cloned(),
        };
        search.visit(&mut self.positions(), &mut vec![], Score::default());
        // All rows in these candidates were checked during construction. Replay only the final
        // candidates, outside the search deadline, so diagnostics cannot discard a complete plan.
        let baseline = baseline.and_then(|p| self.validate_plan(&p.rows, allow, None));
        let greedy = greedy.and_then(|p| self.validate(&p.rows, allow));
        let best = search.best.and_then(|p| self.validate(&p.rows, allow));
        Alternatives {
            yard: self.yard,
            verified_only: self.verified_only,
            active_trips: self.trips.iter().filter(|t| t.cancelled.is_none()).count(),
            allow_reserve: allow,
            requested: self.requested,
            baseline,
            greedy,
            best,
            visited: search.visited,
            limited: search.termination != Termination::Complete,
            termination: Some(search.termination),
            algorithm: Some(ALGORITHM_VERSION.to_owned()),
        }
    }
}
struct Search<'a> {
    input: &'a Input,
    allow: bool,
    budget: usize,
    expired: &'a dyn Fn() -> bool,
    visited: usize,
    termination: Termination,
    best: Option<Plan>,
}
impl Search<'_> {
    fn visit(&mut self, pos: &mut [Position], rows: &mut Vec<Row>, score: Score) {
        if self.visited >= self.budget {
            self.termination = Termination::NodeLimit;
            return;
        }
        if (self.expired)() {
            self.termination = Termination::TimeLimit;
            return;
        }
        self.visited += 1;
        if self.best.as_ref().is_some_and(|p| p.score <= score) {
            return;
        }
        let Some(t) = self.input.trips.get(rows.len()) else {
            let mut candidate = Plan {
                rows: rows.clone(),
                score,
            };
            if self.input.finish(pos, &mut candidate).is_some()
                && self.best.as_ref().is_none_or(|p| candidate.score < p.score)
            {
                self.best = Some(candidate);
            }
            return;
        };
        let input = self.input;
        for i in input.options(t, false) {
            if (self.expired)() {
                self.termination = Termination::TimeLimit;
                break;
            }
            let Some(r) = input.row(t, i, pos, self.allow, input.requested) else {
                continue;
            };
            let previous = i.map(|i| pos[i]);
            let mut next = score;
            input.advance(t, &r, i, pos, &mut next);
            rows.push(r);
            self.visit(pos, rows, next);
            rows.pop();
            if let (Some(i), Some(p)) = (i, previous) {
                pos[i] = p
            }
            if self.termination != Termination::Complete {
                break;
            }
        }
    }
}

impl Input {
    /// Replay the current plan without inventing substitutes, even when a pinned duty is no longer feasible.
    pub fn conflicts(&self) -> Vec<Option<&str>> {
        let mut pos = self.positions();
        let mut issues = Vec::with_capacity(self.trips.len());
        let mut failed_start = vec![None; self.crews.len()];
        let mut last = vec![None; self.crews.len()];
        for (index, t) in self.trips.iter().enumerate() {
            let Some(i) = self.crews.iter().position(|c| Some(c.id) == t.crew_id) else {
                issues.push(None);
                continue;
            };
            if t.cancelled.is_some() {
                issues.push(None);
                continue;
            }
            let problem = if t.departed.is_none() && failed_start[i].is_some_and(|start| start < t.start_min) {
                Some("не выполнен предыдущий рейс")
            } else {
                self.leg(&self.crews[i], pos[i], t, true).err()
            };
            issues.push(problem);
            if problem.is_none() {
                pos[i] = Self::after_trip(t, pos[i].latest_departure);
                last[i] = Some(index);
            } else if t.departed.is_none() {
                // Skipping an impossible leg does not remove its assignment or release the crew.
                failed_start[i].get_or_insert(t.start_min);
            }
        }
        for (i, index) in last.into_iter().enumerate() {
            if let Some(index) = index
                && failed_start[i].is_none()
            {
                issues[index] = self.home(&self.crews[i], pos[i]).err();
            }
        }
        issues
    }
    fn after_trip(t: &Trip, latest_departure: Option<i64>) -> Position {
        Position {
            stop: t.destination,
            ready: t
                .arrived
                .unwrap_or_else(|| t.departed.map_or(t.end_min, |m| m + t.end_min - t.start_min)),
            used: true,
            latest_departure,
        }
    }
    pub fn can_depart(&self, trip: &Trip, minute: i64) -> bool {
        let Some(c) = self.crews.iter().find(|c| Some(c.id) == trip.crew_id) else {
            return false;
        };
        let latest_departure = self
            .trips
            .iter()
            .filter(|t| t.crew_id == trip.crew_id)
            .filter_map(|t| t.departed)
            .max();
        let mut p = Position {
            stop: self.yard_exit.or(self.yard).unwrap_or(c.location),
            ready: c.available,
            used: false,
            latest_departure,
        };
        for t in self
            .trips
            .iter()
            .filter(|t| t.crew_id == trip.crew_id && t.cancelled.is_none() && t.id != trip.id)
        {
            if t.departed.is_some() {
                let Some(end) = t.arrived else { return false };
                if end > minute {
                    return false;
                }
                p = Position {
                    stop: t.destination,
                    ready: end,
                    used: true,
                    latest_departure,
                };
            } else if t.start_min < trip.start_min {
                return false;
            }
        }
        let mut actual = trip.clone();
        actual.start_min = minute;
        actual.end_min = minute + (trip.end_min - trip.start_min);
        if self.leg(c, p, &actual, true).is_err() {
            return false;
        }
        if self.yard.is_none() {
            return true;
        }
        p = Self::after_trip(&actual, latest_departure);
        for next in self
            .trips
            .iter()
            .filter(|t| t.crew_id == trip.crew_id && t.id != trip.id && t.departed.is_none() && t.cancelled.is_none())
        {
            if self.leg(c, p, next, true).is_err() {
                return false;
            }
            p = Self::after_trip(next, latest_departure);
        }
        self.home(c, p).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;

    fn scarce() -> Input {
        serde_json::from_value(json!({
            "yard":1,"prep":5,
            "crews":[
                {"id":1,"number":"A","capacity":90,"location":2,"available":390,"until_min":500,"reserve":false,"licensed":true,"absent":false},
                {"id":2,"number":"B","capacity":50,"location":3,"available":390,"until_min":500,"reserve":false,"licensed":true,"absent":false}
            ],
            "trips":[
                {"id":1,"start_min":420,"end_min":440,"origin":2,"destination":3,"required":40,"pinned":false,"deadhead":0},
                {"id":2,"start_min":421,"end_min":446,"origin":3,"destination":2,"required":80,"pinned":false,"deadhead":0}
            ],
            "transfers":[
                {"origin":1,"destination":2,"minutes":5,"meters":1000},
                {"origin":1,"destination":3,"minutes":8,"meters":2000},
                {"origin":2,"destination":1,"minutes":6,"meters":1200},
                {"origin":3,"destination":1,"minutes":18,"meters":5000}
            ]
        })).unwrap()
    }

    #[test]
    fn only_large_bus_must_be_saved_for_the_second_departure() {
        let input = scarce();
        let choices = input.solve(false, 1000);
        assert!(!choices.limited);
        let greedy = choices.greedy.unwrap();
        let best = choices.best.unwrap();
        assert_eq!(
            (greedy.score.missed, greedy.score.meters, greedy.score.minutes),
            (1, 6000, 23)
        );
        assert_eq!(
            (best.score.missed, best.score.meters, best.score.minutes),
            (0, 9200, 37)
        );
        assert_eq!(best.rows[0].crew_id, Some(2));
        assert_eq!(best.rows[1].crew_id, Some(1));
        assert_eq!(input.validate(&best.rows, false), Some(best.clone()));
        let mut forged = best.rows;
        forged[0].homebound.as_mut().unwrap().minutes -= 1;
        assert!(input.validate(&forged, false).is_none());
    }

    #[test]
    fn at_equal_coverage_a_longer_outbound_can_win_after_return() {
        let mut input = scarce();
        input.crews.truncate(1);
        for (inbound, expected) in [(2000, 3200), (4800, 6000)] {
            input.transfers.get_mut(&(1, 3)).unwrap().meters = inbound;
            let choices = input.solve(false, 1000);
            let greedy = choices.greedy.unwrap();
            let best = choices.best.unwrap();
            assert_eq!(
                (greedy.score.missed, greedy.score.meters, greedy.score.minutes),
                (1, 6000, 23)
            );
            assert_eq!(
                (best.score.missed, best.score.meters, best.score.minutes),
                (1, expected, 14)
            );
            assert_eq!(best.rows[1].crew_id, Some(1));
        }
    }

    #[test]
    fn only_the_last_service_needs_a_return_and_breaks_can_delay_both_moves() {
        let mut input = scarce();
        input.crews.truncate(1);
        input.transfers.remove(&(3, 1));
        input.trips[1].origin = 4;
        input.trips[1].start_min = 460;
        input.trips[1].end_min = 480;
        input.transfers.insert(
            (3, 4),
            Transfer {
                origin: 3,
                destination: 4,
                minutes: 5,
                meters: 700,
                version: None,
                dataset: None,
                feature: None,
                time_basis: None,
                provenance: None,
            },
        );
        for t in &mut input.trips {
            t.pinned = true;
            t.crew_id = Some(1);
        }
        let solve = |x: &Input| x.solve(false, 1000).best;
        let plan = solve(&input).unwrap();
        assert_eq!((plan.score.meters, plan.score.minutes), (2900, 16));
        assert!(plan.rows[0].homebound.is_none());
        assert_eq!(plan.rows[1].homebound.as_ref().unwrap().meters, 1200);
        let mut alternative = plan.clone();
        alternative.rows[0].crew_id = None;
        input.project_reasons(&mut alternative, false);
        assert!(alternative.rows[0].reason.contains("доступен"));
        input.trips[1].start_min = 441;
        input.project_reasons(&mut alternative, false);
        assert!(
            alternative.rows[0]
                .reason
                .contains("конфликт со следующим рейсом — не успевает")
        );
        let link = input.transfers.remove(&(3, 4)).unwrap();
        input.project_reasons(&mut alternative, false);
        assert!(alternative.rows[0].reason.contains("нет пути подачи"));
        input.transfers.insert((3, 4), link);
        input.trips[1].start_min = 460;
        assert!(input.can_depart(&input.trips[0], 430));
        assert!(!input.can_depart(&input.trips[0], 431));
        for (start, end, ok) in [(442, 450, true), (442, 451, false), (483, 494, true), (483, 495, false)] {
            input.crews[0].break_start = Some(start);
            input.crews[0].break_end = Some(end);
            assert_eq!(solve(&input).is_some(), ok);
            assert_eq!(input.can_depart(&input.trips[0], 420), ok);
        }
        assert_eq!(input.conflicts()[1], Some("не успевает вернуться в депо"));
        input.trips[1].cancelled = Some(410);
        assert_eq!(input.conflicts()[0], Some("нет пути возврата в депо"));
        assert!(solve(&input).is_none());
    }

    #[test]
    fn completed_candidates_survive_expiry_before_final_replay() {
        let input: Input = serde_json::from_value(serde_json::json!({
            "prep":5,
            "crews":[{"id":1,"number":"101","capacity":90,"location":1,
                      "available":395,"until_min":540,"reserve":false,"licensed":true,"absent":false}],
            "trips":[{"id":1,"crew_id":1,"start_min":420,"end_min":456,"origin":1,
                      "destination":2,"required":50,"pinned":false,"deadhead":0}],
            "transfers":[]
        }))
        .unwrap();
        let checks = Cell::new(0);
        // Measure the exact deterministic boundary after both complete first-fit passes.
        let measure = || {
            checks.set(checks.get() + 1);
            false
        };
        let baseline = input.first_fit(true, false, &measure).unwrap();
        let greedy = input.first_fit(false, false, &measure).unwrap();
        let boundary = checks.replace(0);
        let expired = || {
            let n = checks.get();
            checks.set(n + 1);
            n >= boundary
        };
        let result = input.solve_with_expiry(false, 120_000, &expired);
        assert!(result.limited && result.visited == 0 && expired());
        assert_eq!(result.termination, Some(Termination::TimeLimit));
        let bounded = input.solve_with_expiry(false, 0, &|| false);
        assert!(bounded.limited);
        assert_eq!(bounded.termination, Some(Termination::NodeLimit));
        let complete = input.solve_with_expiry(false, 100, &|| false);
        assert_eq!(complete.termination, Some(Termination::Complete));
        assert_eq!(complete.algorithm.as_deref(), Some(ALGORITHM_VERSION));
        let mut old = serde_json::to_value(&complete).unwrap();
        for field in ["algorithm", "termination"] {
            old.as_object_mut().unwrap().remove(field);
        }
        let restored: Alternatives = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), old);
        assert_eq!(result.baseline, input.validate(&baseline.rows, false));
        assert_eq!(result.greedy, input.validate(&greedy.rows, false));
        assert_eq!(result.best, result.greedy);
        assert_eq!(result.best.unwrap().score.missed, 0);
    }
}
