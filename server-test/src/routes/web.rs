use crate::http::handlers::{
    accounts, datasets, depots, member_candidates, network_imports, passenger, shifts, uploads, welcome,
};
use laravel::{auth::Authenticate, prelude::*};

pub fn routes(route: &mut Router) {
    route.get("/", welcome::show);
    route.post("/login", welcome::store);
    route.middleware(Authenticate).group(|route| {
        route.post("/logout", welcome::destroy);
        route.post("/api/v1/depots", depots::store);
        route.post("/api/v1/depots/{id}/members", depots::grant);
        route.get(
            "/api/v1/depots/{id}/member-candidates/{source}",
            member_candidates::index,
        );
        route.get("/api/v1/depots/{id}/network-imports/{batch}", network_imports::show);
        route.get("/api/v1/depots/{id}/passenger-preview/{batch}", passenger::show);
        route.post("/api/v1/shifts/{id}/users", accounts::store);
        route.post("/api/v1/shifts/{id}/users/{user}/password", accounts::update);
        route.post("/api/v1/password", accounts::password);
        route.get("/api/v1/shifts", shifts::index);
        route.get("/api/v1/shifts/{id}", shifts::show);
        route.get("/api/v1/shifts/{id}/road-map", shifts::road_map);
        route.get("/api/v1/shifts/{id}/osm-stops", shifts::osm_stops);
        route.get("/api/v1/shifts/{id}/uploads/{bundle}", uploads::show);
        route.get("/api/v1/shifts/{id}/datasets/{dataset}", datasets::show);
        route.get("/api/v1/shifts/{id}/calculations/{calculation}", shifts::proposal);
        route.get("/api/v1/shifts/{id}/timetable/{first}/{last}", shifts::timetable);
        route.get("/api/v1/shifts/{id}/vehicles/{bus}", shifts::vehicle);
        route.get("/api/v1/shifts/{id}/employees/{employee}/history", shifts::history);
        route.post("/api/v1/shifts/{id}/operations", shifts::store);
    });
    route.fallback(async || laravel::abort(404));
}
