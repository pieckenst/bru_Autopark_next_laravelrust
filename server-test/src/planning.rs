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
}
#[derive(Clone, Deserialize, Debug)]
pub struct Transfer {
    pub origin: i64,
    pub destination: i64,
    pub minutes: i64,
    pub meters: i64,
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
    pub changes: usize,
    pub reserves: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Row {
    pub trip_id: i64,
    pub crew_id: Option<i64>,
    pub deadhead: i64,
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

#[derive(Serialize, Deserialize)]
pub struct Alternatives {
    #[serde(default)]
    pub active_trips: usize,
    pub requested: Option<RequestCrew>,
    pub allow_reserve: bool,
    pub baseline: Option<Plan>,
    pub greedy: Option<Plan>,
    pub best: Option<Plan>,
    pub visited: usize,
    pub limited: bool,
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
                stop: c.location,
                ready: c.available,
                used: false,
                latest_departure: latest.get(&c.id).copied(),
            })
            .collect()
    }
    // A transfer can wait for a break to finish. Preparation immediately precedes departure.
    fn leg<'a>(&self, c: &'a Crew, p: Position, t: &Trip, reserve: bool) -> Result<i64, &'a str> {
        if t.departed.is_some() {
            return Ok(t.deadhead);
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
        let (minutes, meters) = if p.stop == t.origin {
            (0, 0)
        } else {
            let x = self.transfers.get(&(p.stop, t.origin)).ok_or("нет пути подачи")?;
            (x.minutes, x.meters)
        };
        let latest = t.start_min - self.prep;
        let mut ready = p.ready;
        if let (Some(a), Some(b)) = (c.break_start, c.break_end) {
            if latest < b && t.end_min > a {
                return Err("перерыв");
            }
            if ready < b && ready + minutes > a {
                ready = b;
            }
        }
        if ready + minutes > latest {
            return Err("не успевает");
        }
        Ok(meters)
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
            row.deadhead = self.leg(crew, pos[i], t, allow).ok()?;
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
            if row.deadhead != r.deadhead {
                return None;
            }
            self.describe_row(t, &mut row, i, &pos, allow, false);
            self.advance(t, &row, i, &mut pos, &mut plan.score);
            plan.rows.push(row);
        }
        Some(plan)
    }
    // Explanations use the subject's projection of the saved inputs, not stored free-form text.
    fn describe_row(&self, t: &Trip, row: &mut Row, i: Option<usize>, pos: &[Position], allow: bool, projected: bool) {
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
                        self.leg(c, *p, t, allow).err().unwrap_or(if projected {
                            "доступен по открытым данным, не назначен"
                        } else {
                            "доступен, не назначен"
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
        for (t, row) in self.trips.iter().zip(&mut plan.rows) {
            let i = row.crew_id.and_then(|id| self.crews.iter().position(|c| c.id == id));
            self.describe_row(t, row, i, &pos, allow, true);
            self.advance(t, row, i, &mut pos, &mut score);
        }
    }

    fn advance(&self, t: &Trip, r: &Row, i: Option<usize>, pos: &mut [Position], score: &mut Score) {
        if t.cancelled.is_some() {
            return;
        }
        score.changes += usize::from(t.crew_id != r.crew_id);
        score.meters += r.deadhead;
        if let Some(i) = i {
            score.reserves += usize::from(self.crews[i].reserve && !pos[i].used);
            pos[i] = Self::after_trip(t, pos[i].latest_departure);
        } else {
            score.missed += 1
        }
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
            limited: false,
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
            active_trips: self.trips.iter().filter(|t| t.cancelled.is_none()).count(),
            allow_reserve: allow,
            requested: self.requested,
            baseline,
            greedy,
            best,
            visited: search.visited,
            limited: search.limited,
        }
    }
}
struct Search<'a> {
    input: &'a Input,
    allow: bool,
    budget: usize,
    expired: &'a dyn Fn() -> bool,
    visited: usize,
    limited: bool,
    best: Option<Plan>,
}
impl Search<'_> {
    fn visit(&mut self, pos: &mut [Position], rows: &mut Vec<Row>, score: Score) {
        if self.visited >= self.budget || (self.expired)() {
            self.limited = true;
            return;
        }
        self.visited += 1;
        if self.best.as_ref().is_some_and(|p| p.score <= score) {
            return;
        }
        let Some(t) = self.input.trips.get(rows.len()) else {
            self.best = Some(Plan {
                rows: rows.clone(),
                score,
            });
            return;
        };
        let input = self.input;
        for i in input.options(t, false) {
            if (self.expired)() {
                self.limited = true;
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
            if self.limited {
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
        for t in &self.trips {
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
            } else if t.departed.is_none() {
                // Skipping an impossible leg does not remove its assignment or release the crew.
                failed_start[i].get_or_insert(t.start_min);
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
            stop: c.location,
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
        self.leg(c, p, &actual, true).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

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
        assert_eq!(result.baseline, input.validate(&baseline.rows, false));
        assert_eq!(result.greedy, input.validate(&greedy.rows, false));
        assert_eq!(result.best, result.greedy);
        assert_eq!(result.best.unwrap().score.missed, 0);
    }
}
