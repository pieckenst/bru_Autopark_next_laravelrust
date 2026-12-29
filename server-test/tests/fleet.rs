use app::models::User;
use laravel::{db, testing::prelude::*};
use serde_json::Value;

async fn setup() -> laravel::Result<(User, i64)> {
    app::seeders::demo("demo@example.test", "test-123456").await?;
    let uid = db::query!("SELECT user_id FROM depot_access WHERE role='admin'")
        .scalar::<i64>()
        .await?
        .unwrap();
    let user = User::find(uid as u64).await?.unwrap();
    let sid = db::query!("SELECT id FROM shifts").scalar::<i64>().await?.unwrap();
    Ok((user, sid))
}

#[laravel::test]
async fn demo_board(app: Application) -> laravel::Result<()> {
    let (user, sid) = setup().await?;
    let url = format!("/api/v1/shifts/{sid}");
    app.get(&url)
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json_path("role", "admin")
        .assert_json_path("depot", "Автопарк №1")
        .assert_json_path("demo", true)
        .assert_json_count_at("lines", 2)
        .assert_json_count_at("trips", 3);
    app.post(format!("{url}/operations"))
        .acting_as(&user)
        .json(json!({
            "key":"first","revision":1,"command":{"type":"calculate","reserve":false}
        }))
        .await
        .assert_ok();
    let response = app.get(&url).acting_as(&user).await;
    response
        .assert_ok()
        .assert_json_path("calculation.alternatives.algorithm", "duty-chain/1")
        .assert_json_path("calculation.alternatives.termination", "complete")
        .assert_json_path("calculation.alternatives.best.score.missed", 0);
    Ok(())
}

struct Client<'a> {
    app: &'a Application,
    user: User,
    sid: i64,
    rev: i64,
    seq: usize,
}
impl<'a> Client<'a> {
    async fn new(app: &'a Application) -> laravel::Result<Self> {
        let (user, sid) = setup().await?;
        Ok(Self {
            app,
            user,
            sid,
            rev: 1,
            seq: 0,
        })
    }
    async fn reviewer(&mut self) -> laravel::Result<()> {
        let user = User::factory().create().await?;
        let uid = user.id as i64;
        let sid = self.sid;
        db::query!(
            "INSERT INTO depot_access(depot_id,user_id,role) SELECT depot_id,{uid},'admin' FROM shifts WHERE id={sid}"
        )
        .insert()
        .await?;
        self.user = user;
        Ok(())
    }
    async fn board(&self) -> Value {
        let r = self
            .app
            .get(format!("/api/v1/shifts/{}", self.sid))
            .acting_as(&self.user)
            .await;
        r.assert_ok();
        r.json().clone()
    }
    async fn post(&mut self, command: Value, status: u16) -> Value {
        self.seq += 1;
        let r = self
            .app
            .post(format!("/api/v1/shifts/{}/operations", self.sid))
            .acting_as(&self.user)
            .json(json!({"key":self.seq.to_string(),"revision":self.rev,"command":command}))
            .await;
        r.assert_status(status);
        if status == 200
            && command["type"] != "calculate"
            && (command["type"] != "dataset"
                || matches!(
                    command["change"]["action"].as_str(),
                    Some("activate" | "restore" | "archive")
                ))
        {
            self.rev += 1
        }
        r.json().clone()
    }
    async fn ok(&mut self, c: Value) -> Value {
        self.post(c, 200).await
    }
    async fn ban(&mut self, number: &str) -> Value {
        let b = self.board().await;
        let id = &b["buses"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["number"] == number)
            .unwrap()["id"];
        self.ok(json!({"type":"defect","bus":id,"note":"Утечка охлаждающей жидкости"}))
            .await["id"]
            .clone()
    }
}
fn geo_import(kind: &str, version: &str, features: Value) -> Value {
    json!({"type":"dataset","change":{"action":"import","manifest":{
        "kind":kind,"format":1,"version":version,"source":"Смоделированный контрольный сценарий",
        "retrieved":"2025-01-01","starts":"2025-01-01","ends":"2099-12-31","quality":"estimate","license":"internal",
        "routing":{"provider":"fixture","profile":"bus","graph":"v1"}
    },"features":features}})
}

fn geo_step(id: i64, action: &str) -> Value {
    json!({"type":"dataset","change":{"action":action,"id":id}})
}

async fn publish_geo(c: &mut Client<'_>, cmd: Value) -> i64 {
    let id = c.ok(cmd).await["dataset"].as_i64().unwrap();
    let checked = c.ok(geo_step(id, "check")).await;
    assert_eq!(checked["issues"], json!([]), "{checked}");
    c.ok(geo_step(id, "activate")).await;
    id
}

fn platforms(b: &Value) -> Value {
    let mut list = vec![];
    for (i, key) in ["yard", "west", "east", "center"].into_iter().enumerate() {
        list.push(
            json!({"id":key,"stop":b["stops"][i]["id"],"direction":"Контрольное направление",
            "geometry":{"type":"Point","coordinates":[10+i,20]}}),
        );
    }
    json!(list)
}

#[laravel::test]
async fn dataset_import_compare_activate_restore_and_replay(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let points = platforms(&b);
    let load = geo_import("stops", "p1", points.clone());
    let first = publish_geo(&mut c, load.clone()).await;
    assert_eq!(c.ok(load.clone()).await["dataset"], first);
    let mut collision = load.clone();
    collision["change"]["features"][0]["direction"] = json!("Другое");
    c.post(collision, 409).await;
    let mut bad = load;
    bad["change"]["checksum"] = json!("incorrect");
    c.post(bad, 422).await;
    let road = |key: &str, a: &str, z: &str, m: i32| {
        let xy = |name: &str| {
            points.as_array().unwrap().iter().find(|f| f["id"] == name).unwrap()["geometry"]["coordinates"].clone()
        };
        json!({"id":key,"from":a,"to":z,"meters":m,"seconds":301,
        "time_basis":"model","geometry":{"type":"LineString","coordinates":[xy(a),xy(z)]}})
    };
    let fixed = road("b", "west", "yard", 2500);
    let v1 = publish_geo(
        &mut c,
        geo_import(
            "matrix",
            "m1",
            json!([road("a", "yard", "west", 2100), fixed, road("c", "yard", "east", 3700)]),
        ),
    )
    .await;
    c.ok(json!({"type":"depot_run","yard":b["stops"][0]["id"],"verified_only":false}))
        .await;
    let proposal = c.ok(json!({"type":"calculate","reserve":false})).await;
    let calc = proposal["calculation"].as_i64().unwrap();
    c.ok(json!({"type":"approve","method":"best","calculation":calc,"reason":"Выпуск"}))
        .await;
    let history = c.board().await;
    assert_eq!(history["plan_sources"]["2"][0]["id"], v1);
    let input_before = db::query!("SELECT snapshot FROM calculations WHERE id={calc}")
        .scalar::<Value>()
        .await?
        .unwrap();
    let v2 = c
        .ok(geo_import(
            "matrix",
            "m2",
            json!([fixed, road("a", "yard", "west", 5200), road("d", "east", "west", 1200)]),
        ))
        .await["dataset"]
        .as_i64()
        .unwrap();
    let diff = app
        .get(format!("/api/v1/shifts/{}/datasets/{v2}", c.sid))
        .acting_as(&c.user)
        .await;
    diff.assert_ok().assert_json_count_at("changes", 3);
    let mut expected = points.clone();
    expected
        .as_array_mut()
        .unwrap()
        .sort_by_key(|item| item["id"].as_str().unwrap().to_owned());
    assert_eq!(diff.json()["positions"], expected);
    app.get(format!("/api/v1/shifts/{}/datasets/{v2}?against={first}", c.sid))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    assert_eq!(diff.json()["changes"][0]["before"]["meters"], 2100);
    assert_eq!(diff.json()["changes"][0]["after"]["meters"], 5200);
    assert!(diff.json()["changes"][1]["after"].is_null());
    assert!(diff.json()["changes"][2]["before"].is_null());
    assert_eq!(
        db::query!("SELECT count(*) FROM geo_objects").scalar::<i64>().await?,
        Some(9)
    );
    c.post(geo_step(v2, "activate"), 422).await;
    c.ok(geo_step(v2, "check")).await;
    c.ok(geo_step(v2, "approve")).await;
    c.ok(geo_step(v2, "activate")).await;
    let updated = c.board().await;
    assert_eq!(updated["plans"], history["plans"]);
    assert_eq!(updated["plan_sources"], history["plan_sources"]);
    assert_ne!(updated["transfers"], history["transfers"]);
    let after = db::query!("SELECT snapshot FROM calculations WHERE id={calc}")
        .scalar::<Value>()
        .await?
        .unwrap();
    assert_eq!(after, input_before);
    let replay: app::planning::Input = serde_json::from_value(after)?;
    let result = replay.solve(false, 120000).best.unwrap();
    let saved = db::query!("SELECT alternatives->'best' FROM calculations WHERE id={calc}")
        .scalar::<Value>()
        .await?
        .unwrap();
    assert_eq!(json!(result), saved);
    c.ok(geo_step(v1, "restore")).await;
    assert_eq!(c.board().await["transfers"], history["transfers"]);
    let mut incomplete = points.clone();
    incomplete.as_array_mut().unwrap().remove(1);
    let invalid = c.ok(geo_import("stops", "p2", incomplete)).await["dataset"]
        .as_i64()
        .unwrap();
    c.ok(geo_step(invalid, "check")).await;
    c.post(geo_step(invalid, "activate"), 422).await;
    c.ok(geo_step(invalid, "reject")).await;
    assert_eq!(c.board().await["sources"], history["sources"]);
    c.post(geo_step(first, "archive"), 422).await;
    c.ok(geo_step(v1, "archive")).await;
    assert_eq!(c.board().await["transfers"], b["transfers"]);
    c.ok(geo_step(v1, "restore")).await;
    assert_eq!(c.board().await["transfers"], history["transfers"]);
    let mut reversed = road("x", "yard", "west", 500);
    reversed["geometry"]["coordinates"].as_array_mut().unwrap().reverse();
    let failed = c.ok(geo_import("matrix", "m3", json!([reversed]))).await["dataset"]
        .as_i64()
        .unwrap();
    assert_eq!(
        c.ok(geo_step(failed, "check")).await["issues"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let uid = c.user.id as i64;
    db::query!("UPDATE depot_access SET role='viewer' WHERE user_id={uid}")
        .update()
        .await?;
    c.post(geo_step(v1, "archive"), 403).await;
    app.get(format!("/api/v1/shifts/{}/datasets/{v1}", c.sid))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn dataset_direction_gates_restrictions_and_frozen_schedule(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let stops = platforms(&b);
    let p = publish_geo(&mut c, geo_import("stops", "v1", stops)).await;
    let yard = &b["stops"][0]["id"];
    let west = &b["stops"][1]["id"];
    let east = &b["stops"][2]["id"];
    let middle = &b["stops"][3]["id"];
    publish_geo(
        &mut c,
        geo_import(
            "depots",
            "g1",
            json!([{"id":"gate","yard":yard,"from":"west","to":"east"}]),
        ),
    )
    .await;
    c.ok(json!({"type":"depot_run","yard":yard,"verified_only":false}))
        .await;
    let g = c.board().await;
    assert_eq!(&g["yard_exit"], west);
    assert_eq!(&g["yard_entry"], east);
    publish_geo(
        &mut c,
        geo_import(
            "restrictions",
            "r1",
            json!([{"id":"closed","from":"east","to":"west","reason":"Закрыт поворот"}]),
        ),
    )
    .await;
    let g = c.board().await;
    assert!(
        !g["transfers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| &a["origin"] == east && &a["destination"] == west)
    );
    let line = &b["trips"][0]["line_id"];
    let route = |version: &str, m: i64| {
        geo_import(
            "routes",
            version,
            json!([{"id":"out","line":line,"meters":m,"duration_min":35,
        "path":["west","center","east"],"points":[{"stop":middle,"arrival":5,"departure":6,"meters":3000}],
        "geometry":{"type":"LineString","coordinates":[[11,20],[13,20],[12,20]]}}]),
        )
    };
    let r1 = publish_geo(&mut c, route("t1", 9100)).await;
    let short = geo_import(
        "schedules",
        "too-short",
        json!([{"id":"slot","line":line,"label":"S1","start":1430,"end":1464,"weekdays":127,"demand":20,"fare":100}]),
    );
    let wrong = c.ok(short).await["dataset"].as_i64().unwrap();
    c.ok(geo_step(wrong, "check")).await;
    c.post(geo_step(wrong, "activate"), 422).await;
    let sch = publish_geo(
        &mut c,
        geo_import(
            "schedules",
            "s1",
            json!([{"id":"slot","line":line,"label":"S1","start":800,"end":840,"weekdays":127,"demand":20,"fare":100}]),
        ),
    )
    .await;
    c.ok(json!({"type":"timetable_generate","first":b["date"],"last":b["date"],"line":line}))
        .await;
    publish_geo(&mut c, route("t2", 10100)).await;
    let now = c.board().await;
    let trip = now["trips"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["label"] == "S1")
        .unwrap();
    assert_eq!(trip["meters"], 9100);
    for id in [p, r1, sch] {
        assert!(now["sources"].as_array().unwrap().iter().any(|x| x["id"] == id));
    }
    let mut broken = route("t3", 11200);
    broken["change"]["features"][0]["path"] = json!(["west", "east"]);
    let id = c.ok(broken).await["dataset"].as_i64().unwrap();
    assert_eq!(c.ok(geo_step(id, "check")).await["issues"].as_array().unwrap().len(), 1);
    c.post(geo_step(id, "activate"), 422).await;
    Ok(())
}

#[laravel::test]
async fn reassignment_preserves_tickets_and_history(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0]["id"];
    let ticket = c.ok(json!({"type":"sell","trip":trip,"channel":"qr"})).await;
    c.ban("103").await;
    let first = c.ok(json!({"type":"calculate","reserve":false})).await;
    let result = c.board().await;
    assert_eq!(result["incidents"][0]["affected"].as_array().unwrap().len(), 2);
    let plans = &result["calculation"]["alternatives"];
    assert_eq!(plans["greedy"]["score"]["missed"], 1);
    assert_eq!(plans["greedy"]["score"]["meters"], 8000);
    assert_eq!(plans["best"]["score"]["missed"], 0);
    assert_eq!(plans["best"]["score"]["meters"], 3000);
    c.ok(json!({"type":"calculate","reserve":true})).await;
    let result = c.board().await;
    let plans = &result["calculation"]["alternatives"];
    assert_eq!(plans["greedy"]["score"]["meters"], 14000);
    assert_eq!(plans["best"]["score"]["meters"], 3000);
    assert_eq!(plans["greedy"]["score"]["reserves"], 1);
    let approval =
        json!({"type":"approve","calculation":first["calculation"],"method":"best","reason":"Минимальная подача"});
    let res = c.ok(approval.clone()).await;
    c.seq -= 1;
    let prev = c.rev;
    assert_eq!(res, c.ok(approval.clone()).await);
    c.rev = prev;
    c.post(approval, 409).await;
    let next = c.board().await;
    assert_eq!(next["plans"].as_array().unwrap().len(), 2);
    assert_eq!(next["tickets"][0]["trip_id"], *trip);
    assert_ne!(next["trips"][0]["crew_id"], b["trips"][0]["crew_id"]);
    let refund = json!({"type":"refund","ticket":ticket["id"],"note":"По заявлению"});
    c.ok(refund.clone()).await;
    c.post(refund, 422).await;
    assert_eq!(c.board().await["trips"][0]["revenue"], 0);
    Ok(())
}

#[laravel::test]
async fn workshop_shortage_reservation_and_inspection(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let i = c.ban("103").await;
    let j = c.ban("101").await;
    let bay = &b["bays"][0]["id"];
    let o = c
        .ok(json!({"type":"order","incident":i,"bay":bay,"start":500,"end":600}))
        .await;
    c.post(
        json!({"type":"order","incident":j,"bay":bay,"start":599,"end":650}),
        422,
    )
    .await;
    c.ok(json!({"type":"order","incident":j,"bay":bay,"start":600,"end":650}))
        .await;
    let check = json!({"type":"inspect","incident":i,"note":"Проверка пройдена"});
    c.post(check.clone(), 422).await;
    let movement =
        |kind: &str| json!({"type":"movement","kind":kind,"order":o["id"],"part":b["parts"][1]["id"],"qty":2});
    c.post(movement("reserve"), 422).await;
    for kind in ["request", "fulfill", "reserve"] {
        c.ok(movement(kind)).await;
    }
    let finish = json!({"type":"finish","order":o["id"],"work":"Замена","labor":1500});
    c.post(finish.clone(), 422).await;
    c.ok(movement("consume")).await;
    c.post(movement("consume"), 422).await;
    c.post(finish.clone(), 422).await;
    let position = b["office"]["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["specialty"] == "mechanic")
        .unwrap();
    let hire = c
        .ok(
            office(json!({"action":"hire","number":"М-1","surname":"Петров","given":"Василий","position":position["id"],"date":b["date"],"basis":"Договор","order":"1"})),
        )
        .await;
    c.ok(json!({"type":"technician","employee":hire["id"],"order":o["id"]}))
        .await;
    let course = c
        .ok(
            office(json!({"action":"course","kind":"safety","title":"Инструктаж","provider":"Парк","start":b["date"],"end":b["date"],"capacity":1})),
        )
        .await;
    c.post(
        office(json!({"action":"enroll","employee":hire["id"],"course":course["id"]})),
        422,
    )
    .await;
    c.ok(movement("request")).await;
    c.post(finish.clone(), 422).await;
    let mut excess = movement("withdraw");
    excess["qty"] = json!(3);
    c.post(excess, 422).await;
    c.ok(movement("withdraw")).await;
    c.ok(finish).await;
    let board = c.board().await;
    assert_eq!(board["crews"][2]["ban"], i);
    assert_eq!(board["balances"][0]["cost"], 9340);
    assert_eq!(board["parts"][1]["on_hand"], 0);
    c.ok(check).await;
    assert!(c.board().await["crews"][2]["ban"].is_null());
    Ok(())
}

#[laravel::test]
async fn delayed_departures_and_permissions(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    c.ban("103").await;
    let event = |index: usize, kind: &str, minute: i64| json!({"type":"event","trip":b["trips"][index]["id"],"kind":kind,"minute":minute,"note":if kind=="cancel"{"Отказ"}else{""}});
    c.post(event(0, "depart", 420), 422).await;
    c.ok(json!({"type":"availability","crew":b["crews"][1]["id"],"available":415,"absent":false}))
        .await;
    c.ok(json!({"type":"calculate","reserve":false})).await;
    let board = c.board().await;
    assert_eq!(board["calculation"]["alternatives"]["best"]["score"]["missed"], 1);
    assert_eq!(board["calculation"]["alternatives"]["greedy"]["score"]["missed"], 1);
    c.post(
        json!({"type":"event","trip":b["trips"][0]["id"],"kind":"cancel","minute":425,"note":""}),
        422,
    )
    .await;
    c.post(event(1, "arrive", 455), 422).await;
    c.ok(event(1, "depart", 431)).await;
    c.post(event(1, "cancel", 433), 422).await;
    c.ok(event(1, "arrive", 470)).await;
    c.ok(event(0, "cancel", 430)).await;
    let fuel = json!({"type":"fuel","crew":b["crews"][0]["id"],"odometer":156820,"ml":6500,"cost":1350});
    c.ok(fuel).await;
    assert_eq!(c.board().await["fuel"][0]["km"], 20);
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    c.post(event(2, "cancel", 430), 403).await;
    db::query!("DELETE FROM depot_access").delete().await?;
    c.app
        .get(format!("/api/v1/shifts/{}", c.sid))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn custom_service_day_and_cross_midnight(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let new = c.ok(json!({"type":"shift","date":"2030-10-10","copy":false})).await;
    c.sid = new["id"].as_i64().unwrap();
    let bus = c
        .ok(json!({"type":"bus","number":"301","model":"203","capacity":90,"odometer":0,"norm":320}))
        .await;
    let driver = c
        .ok(json!({"type":"driver","name":"Сотрудник","license_until":"2031-02-01"}))
        .await;
    let a = c.ok(json!({"type":"stop","name":"Новая"})).await;
    let b = c.ok(json!({"type":"stop","name":"Конечная"})).await;
    let line = c
        .ok(json!({"type":"line","code":"37","meters":5500,"path":[a["id"],b["id"]]}))
        .await;
    c.ok(json!({"type":"transfer","origin":b["id"],"destination":a["id"],"minutes":6,"meters":2200}))
        .await;
    let crew = |start: i64, end: i64| json!({"type":"crew","bus":bus["id"],"driver":driver["id"],"location":b["id"],"available":start,"until":end,"reserve":false});
    c.ok(crew(1380, 1510)).await;
    c.ok(json!({"type":"trip","label":"Н1","line":line["id"],"start":1420,"end":1480,"demand":50,"fare":100}))
        .await;
    c.ok(json!({"type":"calculate","reserve":false})).await;
    assert_eq!(
        c.board().await["calculation"]["alternatives"]["best"]["score"]["meters"],
        2200
    );
    let day = c.ok(json!({"type":"shift","date":"2030-10-11","copy":false})).await;
    c.sid = day["id"].as_i64().unwrap();
    c.post(crew(60, 200), 422).await;
    c.ok(crew(70, 200)).await;
    Ok(())
}

#[laravel::test]
async fn initial_personnel_register_requires_the_initial_depot(app: Application) {
    app.command("fleet:people")
        .await
        .assert_failed()
        .assert_error_output_contains("Парк с начальным набором записей не найден");
}

#[laravel::test]
async fn initial_personnel_register_rejects_ambiguous_depots(app: Application) -> laravel::Result<()> {
    db::query!("INSERT INTO depots(name,demo) VALUES('Первый',true),('Второй',true)")
        .insert()
        .await?;
    app.command("fleet:people")
        .await
        .assert_failed()
        .assert_error_output_contains("Найдено несколько парков с начальным набором записей");
    app.assert_database_count("employees", 0).await;
    Ok(())
}

#[laravel::test]
async fn absence_projection_definition_can_be_reapplied(app: Application) -> laravel::Result<()> {
    let (admin, sid) = setup().await?;
    db::transaction(async |tx| {
        tx.query(include_str!("../database/sql/absence_privacy.sql"))
            .unprepared()
            .await?;
        Ok(())
    })
    .await?;
    app.get(format!("/api/v1/shifts/{sid}"))
        .acting_as(&admin)
        .await
        .assert_ok()
        .assert_json_count_at("trips", 3);
    Ok(())
}

#[laravel::test]
async fn initial_records_keep_a_user_chosen_legacy_name(app: Application) -> laravel::Result<()> {
    db::query!("INSERT INTO depots(name) VALUES('Учебный парк')")
        .insert()
        .await?;
    app.command("fleet:initial")
        .expects_question("Email", "initial@example.test")
        .expects_password("Пароль", "example-2026")
        .await
        .assert_successful();
    db::transaction(async |tx| {
        tx.query(include_str!("../database/sql/depot_display_name.sql"))
            .unprepared()
            .await?;
        Ok(())
    })
    .await?;
    app.assert_database_has("depots", json!({"name":"Учебный парк","demo":false}))
        .await;
    app.assert_database_has("depots", json!({"name":"Автопарк №1","demo":true}))
        .await;
    Ok(())
}

#[laravel::test]
async fn legacy_depot_name_preserves_membership_and_other_depots(app: Application) -> laravel::Result<()> {
    let (admin, sid) = setup().await?;
    db::query!("UPDATE depots SET name='Учебный парк' WHERE demo")
        .update()
        .await?;
    db::query!("INSERT INTO depots(name) VALUES('Автопарк №1')")
        .insert()
        .await?;
    db::transaction(async |tx| {
        tx.query(include_str!("../database/sql/depot_display_name.sql"))
            .unprepared()
            .await?;
        Ok(())
    })
    .await?;
    app.get(format!("/api/v1/shifts/{sid}"))
        .acting_as(&admin)
        .await
        .assert_ok()
        .assert_json_path("depot", "Автопарк №2")
        .assert_json_path("demo", true)
        .assert_json_count_at("trips", 3);
    app.assert_database_has("depots", json!({"name":"Автопарк №1","demo":false}))
        .await;
    app::seeders::people().await?;
    Ok(())
}

#[laravel::test]
async fn empty_depot_and_staff_are_separate_from_demo(app: Application) -> laravel::Result<()> {
    let (admin, sid) = setup().await?;
    app.command("fleet:init")
        .expects_question("Название парка", "Второй парк")
        .expects_question("Имя администратора", "Администратор")
        .expects_question("Email", "other@example.test")
        .expects_password("Пароль", "example-2026")
        .await
        .assert_successful();
    app.command("fleet:user")
        .expects_question("Название парка", "Второй парк")
        .expects_question("Имя сотрудника", "Кассир")
        .expects_choice("Роль", "cashier")
        .expects_question("Email", "tickets@example.test")
        .expects_password("Пароль", "example-2026")
        .await
        .assert_successful();
    let uid = db::query!("SELECT user_id FROM depot_access WHERE role='cashier'")
        .scalar::<i64>()
        .await?
        .unwrap();
    let staff = User::find(uid as u64).await?.unwrap();
    let new = db::query!("SELECT id FROM shifts WHERE id<>{sid}")
        .scalar::<i64>()
        .await?
        .unwrap();
    app.get("/api/v1/shifts")
        .acting_as(&staff)
        .await
        .assert_ok()
        .assert_json_path("0.id", new);
    app.get(format!("/api/v1/shifts/{new}"))
        .acting_as(&staff)
        .await
        .assert_ok()
        .assert_json_count_at("trips", 0);
    app.get(format!("/api/v1/shifts/{new}"))
        .acting_as(&admin)
        .await
        .assert_status(404);
    app.post(format!("/api/v1/shifts/{sid}/operations"))
        .acting_as(&staff)
        .json(json!({"key":"other","revision":1,"command":{"type":"sell","channel":"qr","trip":1}}))
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn optimizer_preserves_pins_and_checks_missing_transfers_and_limits(app: Application) -> laravel::Result<()> {
    use app::planning::Input;
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    c.ok(json!({"type":"pin","trip":b["trips"][0]["id"],"pinned":true}))
        .await;
    let saved = c.ok(json!({"type":"calculate","reserve":false})).await;
    c.ban("103").await;
    c.post(
        json!({"type":"approve","method":"best","calculation":saved["calculation"],"reason":"Заявка до запрета"}),
        409,
    )
    .await;
    let mut input: Input = serde_json::from_value(c.board().await)?;
    let expired = input.solve_until(false, 120_000, std::time::Instant::now());
    assert!(expired.limited && expired.visited == 0);
    assert!(expired.baseline.is_none() && expired.greedy.is_none() && expired.best.is_none());
    let blocked = input.solve(false, 10000);
    assert!(!blocked.limited && blocked.best.is_none());
    input.trips[0].pinned = false;
    let limited = input.solve(false, 0);
    assert!(limited.limited);
    let best = limited.best.unwrap();
    assert_eq!(best.score.missed, 1);
    assert_eq!(input.validate(&best.rows, false), Some(best));
    assert!(limited.baseline.is_some() && limited.greedy.is_some());
    let mut rows = input.solve(false, 10000).best.unwrap().rows;
    rows[0].deadhead = 0;
    assert!(input.validate(&rows, false).is_none());
    input.transfers.clear();
    assert_eq!(input.solve(false, 10000).best.unwrap().score.missed, 2);
    Ok(())
}

#[laravel::test]
async fn copied_shift_has_no_facts_and_checks_breaks(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    c.ok(json!({"type":"event","trip":b["trips"][0]["id"],"kind":"depart","minute":423}))
        .await;
    let new = c.ok(json!({"type":"shift","date":"2027-01-21","copy":true})).await;
    c.sid = new["id"].as_i64().unwrap();
    let board = c.board().await;
    assert!(board["trips"][0]["departed"].is_null());
    assert!(board["trips"][0]["crew_id"].is_null());
    assert_eq!(board["crews"].as_array().unwrap().len(), 4);
    let id = &board["crews"][0]["id"];
    c.ok(json!({"type":"availability","crew":id,"available":395,"absent":false,"break_start":416,"break_end":480}))
        .await;
    let mut input: app::planning::Input = serde_json::from_value(c.board().await)?;
    for crew in &mut input.crews {
        crew.licensed = true;
    }
    input.crews[2].absent = true;
    assert_eq!(input.solve(false, 10000).best.unwrap().score.missed, 1);
    assert_eq!(input.solve(true, 10000).best.unwrap().score.missed, 0);
    Ok(())
}

#[laravel::test]
async fn proposed_crew_requires_feasibility_and_explicit_approval(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let before = c.board().await;
    let request = |k: usize| {
        json!({"type":"calculate","reserve":false,
        "requested":{"trip":before["trips"][k]["id"],"crew":before["crews"][1]["id"]}})
    };
    let failed_id = c.ok(request(1)).await["calculation"].as_i64().unwrap();
    let failed = c.board().await;
    assert!(failed["calculation"]["alternatives"]["best"].is_null());
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    let filtered = c.board().await;
    let saved_failed = app
        .get(format!("/api/v1/shifts/{}/calculations/{failed_id}", c.sid))
        .acting_as(&c.user)
        .await;
    saved_failed.assert_ok();
    for board in [&filtered, &saved_failed.json()] {
        assert_eq!(board["calculation"]["alternatives"]["best"], Value::Null);
        assert_eq!(board["calculation"]["alternatives"]["greedy"], Value::Null);
        assert!(board.get("calculation_projection").is_none());
    }
    db::query!("UPDATE depot_access SET role='admin'").update().await?;
    let saved = c.ok(request(0)).await;
    let proposal = c.board().await;
    assert_eq!(proposal["trips"][0]["crew_id"], before["trips"][0]["crew_id"]);
    assert_eq!(
        proposal["calculation"]["alternatives"]["best"]["rows"][0]["crew_id"],
        before["crews"][1]["id"]
    );
    c.ok(json!({"type":"approve","method":"best","calculation":saved["calculation"],"reason":"Назначение диспетчера"}))
        .await;
    assert_eq!(c.board().await["trips"][0]["crew_id"], before["crews"][1]["id"]);
    Ok(())
}

#[laravel::test]
async fn late_arrival_invalidates_the_next_trip_and_never_rewrites_the_fact(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0]["id"];
    c.ok(json!({"type":"event","trip":trip,"kind":"depart","minute":440}))
        .await;
    let facts = c.board().await;
    assert_eq!(facts["trips"][2]["conflict"], "не успевает");
    let input: app::planning::Input = serde_json::from_value(facts)?;
    let proposal = input.solve(false, 10000).best.unwrap();
    let fixed = proposal
        .rows
        .iter()
        .find(|r| r.trip_id == trip.as_i64().unwrap())
        .unwrap();
    assert_eq!(fixed.crew_id.unwrap(), b["trips"][0]["crew_id"]);
    assert_ne!(proposal.rows[0].crew_id, fixed.crew_id);
    c.ok(json!({"type":"event","trip":trip,"kind":"arrive","minute":474}))
        .await;
    c.post(
        json!({"type":"event","trip":b["trips"][2]["id"],"kind":"depart","minute":476}),
        422,
    )
    .await;
    c.ok(json!({"type":"event","trip":b["trips"][2]["id"],"kind":"depart","minute":479}))
        .await;
    Ok(())
}
fn office(change: Value) -> Value {
    json!({"type":"office","change":change})
}

#[laravel::test]
async fn role_matrix_delegation_and_blocking(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let url = format!("/api/v1/shifts/{}", c.sid);
    let form = json!({"name":"Оператор","email":"Staff@example.test","password":"testing-secret123","revision":1,"role":"cashier","employee":null});
    let r = app
        .post(format!("{url}/users"))
        .acting_as(&c.user)
        .json(form.clone())
        .await;
    r.assert_ok();
    let uid = r.json()["id"].as_u64().unwrap();
    assert_eq!(c.board().await["revision"], c.rev);
    let staff = User::find(uid).await?.unwrap();
    app.post("/login")
        .json(json!({"email":"staff@example.test","password":"testing-secret123"}))
        .await
        .assert_authenticated_as(&staff);
    let r = app.get(&url).acting_as(&staff).await;
    assert_ne!(b["office"]["uid"], uid);
    r.assert_ok()
        .assert_json_path("office.uid", uid)
        .assert_json_count_at("office.people", 0)
        .assert_json_count_at("office.users", 0)
        .assert_json_count_at("office.credentials", 0)
        .assert_json_path("office.positions.0.hourly", Value::Null);
    let r = app
        .post(format!("{url}/operations"))
        .acting_as(&staff)
        .json(json!({"key":"denied","revision":c.rev,
        "command":office(json!({"action":"policy","require_check":true}))}))
        .await;
    r.assert_status(403);
    c.ok(office(
        json!({"action":"role_permission","role":"cashier","capability":"cashier","grant":false}),
    ))
    .await;
    let sale =
        json!({"key":"test","revision":c.rev,"command":{"type":"sell","trip":b["trips"][0]["id"],"channel":"qr"}});
    app.post(format!("{url}/operations"))
        .acting_as(&staff)
        .json(sale)
        .await
        .assert_status(403);
    let secondary =
        |role: &str, grant: bool| office(json!({"action":"secondary","target":uid,"role":role,"grant":grant}));
    c.post(secondary("admin", true), 422).await;
    c.ok(secondary("stock", true)).await;
    app.get(&url).acting_as(&staff).await.assert_json_count_at("parts", 2);
    c.ok(secondary("stock", false)).await;
    app.get(&url).acting_as(&staff).await.assert_json_count_at("parts", 0);
    let today = &b["office"]["today"];
    c.ok(office(
        json!({"action":"delegate","target":uid,"capability":"cashier","start":today,"end":today,"reason":"Замещение"}),
    ))
    .await;
    let r = app.get(&url).acting_as(&staff).await;
    assert!(
        r.json()["office"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&json!("cashier"))
    );
    let delegation = c.board().await["office"]["delegations"][0]["id"].clone();
    c.ok(office(json!({"action":"withdraw","target":uid,"id":delegation})))
        .await;
    let security = c.board().await["security_revision"].clone();
    app.post(format!("{url}/users/{uid}/password"))
        .acting_as(&c.user)
        .json(json!({"revision":security,"password":"new-testing-secret123"}))
        .await
        .assert_ok();
    assert_eq!(c.board().await["revision"], c.rev);
    c.ok(office(
        json!({"action":"membership","role":"employee","target":uid,"enabled":false}),
    ))
    .await;
    app.get(&url).acting_as(&staff).await.assert_status(404);
    c.post(
        office(json!({"action":"membership","role":"employee","target":b["office"]["uid"],"enabled":false})),
        422,
    )
    .await;
    let board = c.board().await;
    assert!(!board.to_string().contains("testing-secret"));
    assert_eq!(board["office"]["security"].as_array().unwrap().len(), 8);
    Ok(())
}
#[laravel::test]
async fn personnel_lifecycle_and_timesheet(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let dept = c
        .ok(office(
            json!({"action":"department","code":"ADM","name":"Управление","active":true}),
        ))
        .await["id"]
        .clone();
    c.post(
        office(json!({"action":"department","id":dept,"parent":dept,"code":"ADM","name":"Управление","active":true})),
        422,
    )
    .await;
    let post = c
        .ok(
            office(json!({"action":"position","department":dept,"specialty":"office","title":"Инспектор","hourly":1250,"slots":1,"active":true})),
        )
        .await["id"].clone();
    let hire = |n: &str| {
        office(
            json!({"action":"hire","number":n,"surname":"Иванов","given":"Иван","date":"2025-01-15","position":post,"order":n,"basis":"Контракт"}),
        )
    };
    let employee = c.ok(hire("P1")).await["id"].clone();
    c.post(hire("P2"), 422).await;
    let b = c.board().await;
    assert_eq!(b["office"]["people"].as_array().unwrap().len(), 5);
    let date = &b["date"];
    let hours = office(
        json!({"action":"hours","date":date,"employee":employee,"kind":"regular","start":480,"end":1020,"pause":60}),
    );
    c.ok(hours.clone()).await;
    c.post(hours, 422).await;
    let h = c.board().await["office"]["hours"][0].clone();
    assert_eq!(h["amount"], 10000);
    c.ok(office(
        json!({"action":"approve_hours","id":h["id"],"employee":employee}),
    ))
    .await;
    c.post(
        office(json!({"action":"delete_hours","id":h["id"],"employee":employee})),
        422,
    )
    .await;
    let driver = b["office"]["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["specialty"] == "driver")
        .unwrap();
    c.ok(office(json!({"action":"transfer","employee":employee,"position":driver["id"],"date":"2035-02-01","order":"Т3","basis":"Перевод"}))).await;
    c.ok(office(
        json!({"action":"dismiss","employee":employee,"date":"2035-03-01","order":"Т4","basis":"По заявлению"}),
    ))
    .await;
    assert_eq!(c.board().await["office"]["contracts"][0]["ends"], "2035-03-01");
    Ok(())
}
#[laravel::test]
async fn absence_and_certification_affect_dispatch(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let driver = b["office"]["people"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["name"] == "Водитель 103")
        .unwrap();
    let e = &driver["id"];
    let day = &b["date"];
    let blocked = |v: &Value| {
        v["crews"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["number"] == "103" && r["licensed"] == false)
    };
    assert!(!blocked(&b));
    let req = c
        .ok(office(
            json!({"action":"leave","employee":e,"kind":"unpaid","start":day,"end":day,"reason":"График"}),
        ))
        .await;
    let decide =
        |status: &str| office(json!({"action":"decide","id":req["id"],"employee":e,"status":status,"note":"Приказ"}));
    c.post(decide("approved"), 422).await;
    c.reviewer().await?;
    c.ok(decide("approved")).await;
    assert!(blocked(&c.board().await));
    c.ok(decide("cancelled")).await;
    assert!(!blocked(&c.board().await));
    c.ok(office(
        json!({"action":"rule","position":driver["position_id"],"title":"Курс","kind":"training"}),
    ))
    .await;
    assert!(blocked(&c.board().await));
    let cert = c
        .ok(office(
            json!({"action":"credential","employee":e,"issued":day,"title":"Курс","kind":"training",
        "serial":"A-1","issuer":"Центр","mandatory":false}),
        ))
        .await;
    assert!(!blocked(&c.board().await));
    c.ok(office(json!({"action":"policy","require_check":true}))).await;
    assert!(blocked(&c.board().await));
    c.ok(office(
        json!({"action":"check","employee":e,"passed":true,"note":"Допущен"}),
    ))
    .await;
    assert!(!blocked(&c.board().await));
    c.ok(office(
        json!({"action":"revoke","employee":e,"id":cert["id"],"date":day,"reason":"Ошибка"}),
    ))
    .await;
    assert!(blocked(&c.board().await));
    Ok(())
}
#[laravel::test]
async fn recurring_roster_and_relief_driver(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["crews"][2];
    let e = &crew["employee_id"];
    let dt = &b["date"];
    c.ok(office(json!({"action":"schedule","employee":e,"scheduled":true})))
        .await;
    assert_eq!(c.board().await["crews"][2]["personnel_issue"], "вне рабочего графика");
    let duty = office(
        json!({"action":"duty","employee":e,"first":dt,"last":dt,"pattern":"daily","start":360,"end":900,"pause":60,"kind":"regular"}),
    );
    c.ok(duty.clone()).await;
    c.post(duty, 422).await;
    let next = c.board().await;
    assert_eq!(next["crews"][2]["licensed"], true);
    assert_eq!(next["office"]["duties"][0]["minutes"], 480);
    c.ok(json!({"type":"driver","name":"Сменщик","license_until":"2036-01-01"}))
        .await;
    let next = c.board().await;
    let substitute = next["drivers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "Сменщик")
        .unwrap();
    c.ok(json!({"type":"substitute","crew":crew["id"],"driver":substitute["id"],"reason":"Заболел"}))
        .await;
    let next = c.board().await;
    assert_eq!(next["crews"][2]["driver"], "Сменщик");
    assert_eq!(next["office"]["driver_changes"][0]["old_name"], "Водитель 103");
    assert_eq!(next["trips"][0]["crew_id"], crew["id"]);
    Ok(())
}
#[laravel::test]
async fn maintenance_requires_inspection_and_available_mechanic(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let p = b["office"]["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["specialty"] == "mechanic")
        .unwrap();
    let hire = c
        .ok(
            office(json!({"action":"hire","number":"М-1","surname":"Петров","given":"Василий","position":p["id"],"date":b["date"],"basis":"Договор","order":"1"})),
        )
        .await;
    let plan = c
        .ok(
            json!({"type":"service_plan","bus":b["crews"][2]["bus_id"],"title":"ТО-1","due_date":b["date"],"due_km":999999,"every_days":90,"every_km":5000}),
        )
        .await;
    assert_eq!(c.board().await["crews"][2]["service_issue"], "требуется ТО · ТО-1");
    c.post(json!({"type":"sell","channel":"qr","trip":b["trips"][0]["id"]}), 422)
        .await;
    c.post(
        json!({"type":"event","kind":"depart","trip":b["trips"][0]["id"],"minute":420}),
        422,
    )
    .await;
    let i = c.ok(json!({"type":"service_start","plan":plan["id"]})).await;
    let j = c.ban("101").await;
    let o = c
        .ok(json!({"type":"order","incident":i["id"],"bay":b["bays"][0]["id"],"start":420,"end":600}))
        .await;
    let o2 = c
        .ok(json!({"type":"order","incident":j,"bay":b["bays"][1]["id"],"start":550,"end":650}))
        .await;
    let assign = |order: &Value| json!({"type":"technician","employee":hire["id"],"order":order["id"]});
    c.ok(assign(&o)).await;
    c.post(assign(&o2), 422).await;
    c.ok(json!({"type":"finish","order":o["id"],"work":"Проверка","labor":2500}))
        .await;
    assert!(c.board().await["crews"][2]["service_issue"].is_string());
    c.ok(json!({"type":"inspect","incident":i["id"],"note":"Готов"})).await;
    let board = c.board().await;
    assert!(board["crews"][2]["service_issue"].is_null());
    assert_eq!(board["office"]["service"][0]["remaining"], 5000);
    assert_eq!(board["office"]["service"][0]["days"], 90);
    Ok(())
}
#[laravel::test]
async fn sale_snapshots_tariff_and_refunds_once(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let tariff = c
        .ok(
            json!({"type":"tariff","title":"Студенческий","price":80,"start":b["date"],"end":b["date"],"line":b["trips"][0]["line_id"]}),
        )
        .await;
    let sell = |i: usize| json!({"type":"sell","channel":"cashdesk","trip":b["trips"][i]["id"],"method":"card","tariff":tariff["id"]});
    c.post(sell(1), 422).await;
    let t = c.ok(sell(0)).await;
    c.ok(json!({"type":"tariff_active","tariff":tariff["id"],"active":false}))
        .await;
    c.post(sell(0), 422).await;
    let refund = json!({"type":"refund","ticket":t["id"],"note":"Возврат"});
    c.ok(refund.clone()).await;
    c.post(refund, 422).await;
    let b = c.board().await;
    let ledger = &b["office"]["payments"];
    assert_eq!(ledger[0]["amount"], -80);
    assert_eq!(ledger[1]["amount"], 80);
    assert_eq!(ledger[1]["method"], "card");
    assert_eq!(b["trips"][0]["revenue"], 0);
    Ok(())
}
#[laravel::test]
async fn annual_allowance_is_split_by_year_and_released_on_cancellation(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let emp = c.board().await["office"]["people"][0]["id"].clone();
    let budget = |year: i64, days: i64| {
        office(json!({"action":"entitlement","employee":emp,"year":year,"allotted":days,"carry":0,"basis":"График"}))
    };
    c.ok(budget(2032, 2)).await;

    let req = c
        .ok(
            office(json!({"action":"leave","employee":emp,"kind":"annual","start":"2032-12-30","end":"2033-01-02","reason":"График"})),
        )
        .await;
    let decide = |status: &str| {
        office(json!({"action":"decide","id":req["id"],"employee":emp,"status":status,"note":"Согласовано"}))
    };
    c.reviewer().await?;
    c.post(decide("approved"), 422).await;
    c.ok(budget(2033, 1)).await;
    c.post(decide("approved"), 422).await;
    assert_eq!(c.board().await["office"]["leave"][0]["status"], "pending");
    c.ok(budget(2033, 3)).await;
    c.ok(decide("approved")).await;
    let board = c.board().await;
    assert_eq!(board["office"]["entitlements"][0]["remaining"], 1);
    assert_eq!(board["office"]["entitlements"][1]["remaining"], 0);
    c.post(budget(2033, 1), 422).await;
    c.ok(decide("cancelled")).await;
    assert_eq!(c.board().await["office"]["entitlements"][1]["remaining"], 2);
    Ok(())
}
#[laravel::test]
async fn course_attendance_and_agreements(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let emp = &b["crews"][0]["employee_id"];
    let dt = &b["date"];
    let hire = c
        .ok(office(
            json!({"action":"agreement","employee":emp,"number":"C-1","start":dt,"end":dt,"terms":"Срочный"}),
        ))
        .await;
    c.post(
        office(json!({"action":"agreement","employee":emp,"number":"C-2","start":dt,"terms":"Продление"})),
        422,
    )
    .await;
    let id = hire["id"].as_i64().unwrap();
    let valid = db::query!("SELECT contracted(employee_id,ends+1) FROM agreements WHERE id={id}")
        .scalar::<bool>()
        .await?;
    assert_eq!(valid, Some(false));
    let course = c
        .ok(
            office(json!({"action":"course","kind":"safety","title":"Инструктаж","provider":"Парк","start":dt,"end":dt,"capacity":1})),
        )
        .await;
    let assign = |emp: &Value| office(json!({"action":"enroll","employee":emp,"course":course["id"]}));
    let r = c.ok(assign(emp)).await;
    c.ok(office(
        json!({"action":"result","employee":emp,"id":r["id"],"status":"cancelled","note":"Перенос"}),
    ))
    .await;
    assert_eq!(c.ok(assign(emp)).await["id"], r["id"]);
    c.post(assign(&b["crews"][1]["employee_id"]), 422).await;
    assert_eq!(c.board().await["crews"][0]["personnel_issue"], "обучение");
    let pass =
        office(json!({"action":"result","employee":emp,"id":r["id"],"status":"passed","serial":"S-1","note":"Зачёт"}));
    c.ok(pass.clone()).await;
    c.post(pass, 422).await;
    let board = c.board().await;
    assert_eq!(board["office"]["enrollment"][0]["status"], "passed");
    assert_eq!(
        board["office"]["credentials"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|x| x["serial"] == "S-1")
            .count(),
        1
    );
    Ok(())
}
#[laravel::test]
async fn measured_consumption_and_finance_totals(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["crews"][0]["id"];
    let refill = json!({"type":"fuel","crew":crew,"odometer":156820,"ml":10000,"cost":2500});
    c.ok(refill.clone()).await;
    let reading = |after: i64| json!({"type":"meter","crew":crew,"initial":156800,"final_km":156900,"before":55000,"after":after});
    let mut wrong = reading(32000);
    wrong["initial"] = json!(150000);
    c.post(wrong, 422).await;
    c.post(reading(75000), 422).await;
    c.ok(reading(32000)).await;
    c.post(refill, 422).await;
    let ticket = json!({"type":"sell","channel":"qr","trip":b["trips"][0]["id"]});
    c.ok(ticket.clone()).await;
    c.ok(ticket).await;
    let b = c.board().await;
    assert_eq!(b["office"]["month"][0]["revenue"], 200);
    assert_eq!(b["office"]["month"][0]["fuel"], 2500);
    assert_eq!(b["office"]["consumption"][0]["used_ml"], 33000);
    assert_eq!(b["office"]["consumption"][0]["variance"], -400);
    c.ok(json!({"type":"reopen_fuel","crew":crew,"reason":"Уточнение"}))
        .await;
    let mut high = reading(31500);
    high["final_km"] = json!(500000);
    c.ok(high).await;
    c.ok(json!({"type":"reopen_fuel","crew":crew,"reason":"Пробег"})).await;
    c.ok(reading(31500)).await;
    assert_eq!(c.board().await["office"]["consumption"][0]["variance"], 100);
    Ok(())
}

#[laravel::test]
async fn optional_hr_examples_are_repeatable(app: Application) -> laravel::Result<()> {
    let c = Client::new(&app).await?;
    app::seeders::people().await?;
    app::seeders::people().await?;
    let b = c.board().await;
    assert_eq!(b["revision"], 2);
    assert_eq!(b["office"]["people"].as_array().unwrap().len(), 14);
    assert_eq!(b["office"]["users"].as_array().unwrap().len(), 1);
    assert_eq!(b["office"]["staffing_orders"].as_array().unwrap().len(), 10);
    assert_eq!(b["office"]["courses"][0]["filled"], 2);
    for list in ["courses", "people", "contracts", "entitlements", "credentials"] {
        let items = b["office"][list].as_array().unwrap();
        assert!(
            !items.is_empty() && items.iter().all(|x| x["record_origin"] == "initial"),
            "{list}"
        );
    }
    db::query!("UPDATE employees SET personnel_no='NEW-201' WHERE personnel_no='У-201'")
        .update()
        .await?;
    assert_eq!(
        db::query!("SELECT record_origin FROM employees WHERE personnel_no='NEW-201'")
            .scalar::<String>()
            .await?
            .as_deref(),
        Some("initial")
    );
    db::query!(
        "INSERT INTO training_sessions(depot_id,title,kind,provider,starts,ends,capacity)
        SELECT depot_id,title,kind,provider,starts+2,ends+2,capacity FROM training_sessions LIMIT 1"
    )
    .insert()
    .await?;
    assert_eq!(
        db::query!("SELECT record_origin FROM training_sessions ORDER BY id DESC LIMIT 1")
            .scalar::<String>()
            .await?
            .as_deref(),
        Some("entered")
    );
    assert_eq!(b["office"]["duties"].as_array().unwrap().len(), 10);
    assert_eq!(
        b["drivers"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|x| x["issue"].is_string())
            .count(),
        1
    );
    assert_eq!(b["trips"][0]["conflict"], Value::Null);
    Ok(())
}

#[laravel::test]
async fn login_logout_and_throttle(app: Application) -> laravel::Result<()> {
    let (user, _) = setup().await?;
    let credentials = |password: &str| json!({"email":user.email,"password":password});
    let good = app.post("/login").json(credentials("test-123456")).await;
    good.assert_redirect_to("/").assert_authenticated_as(&user);
    app.post("/logout")
        .with_cookies_from(&good)
        .await
        .assert_redirect_to("/")
        .assert_guest();
    let uid = user.id as i64;
    db::query!("UPDATE depot_access SET enabled=false WHERE user_id={uid}")
        .update()
        .await?;
    let denied = app.post("/login").json(credentials("test-123456")).await;
    denied.assert_status(422).assert_guest();
    for _ in 0..4 {
        let wrong = app.post("/login").json(credentials("bad")).await;
        wrong.assert_status(422).assert_guest();
        assert_eq!(wrong.json(), denied.json());
    }
    app.post("/login")
        .json(credentials("bad"))
        .await
        .assert_status(429)
        .assert_guest();
    Ok(())
}

#[laravel::test]
async fn acknowledged_plan_and_full_employee_history(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let first = c.ok(json!({"type":"calculate","reserve":false})).await;
    let second = c.ok(json!({"type":"calculate","reserve":true})).await;
    assert_ne!(first["calculation"], second["calculation"]);
    let url = format!("/api/v1/shifts/{}", c.sid);
    let b = c.board().await;
    assert_eq!(b["calculation"]["id"], second["calculation"]);
    let proposal = app
        .get(format!("{url}/calculations/{}", first["calculation"]))
        .acting_as(&c.user)
        .await;
    proposal
        .assert_ok()
        .assert_json_path("calculation.alternatives.allow_reserve", false);
    assert_eq!(proposal.json()["calculation"]["id"], first["calculation"]);
    let emp = b["crews"][0]["employee_id"].as_i64().unwrap();
    let uid = c.user.id as i64;
    db::query!("INSERT INTO personnel_events(depot_id,actor,employee_id,action,details)
        SELECT depot_id,{uid},id,'schedule',jsonb_build_object() FROM employees CROSS JOIN generate_series(1,501) WHERE id={emp}").insert().await?;
    app.get(format!("{url}/employees/{emp}/history"))
        .acting_as(&c.user)
        .await
        .assert_ok()
        .assert_json_count(501);
    Ok(())
}

#[laravel::test]
async fn membership_changes_keep_dismissed_links_and_enforce_handover(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let emp = b["crews"][0]["employee_id"].as_i64().unwrap();
    let url = format!("/api/v1/shifts/{}/users", c.sid);
    let form = json!({"revision":1,"name":"Сотрудник","email":"Staff@example.test","password":"testing-secret123",
        "role":"employee","employee":emp});
    let mut oversized = form.clone();
    oversized["password"] = json!("я".repeat(37));
    app.post(&url)
        .acting_as(&c.user)
        .json(oversized)
        .await
        .assert_status(422);
    let response = app.post(&url).acting_as(&c.user).json(form).await;
    response.assert_ok();
    let target = response.json()["id"].as_i64().unwrap();
    let board = c.board().await;
    assert_eq!(
        board["office"]["security"][0]["details"],
        json!({"employee":emp,"role":"employee"})
    );
    let membership = |role: &str, enabled: bool, employee: Value| {
        office(json!({"action":"membership","target":target,
        "role":role,"enabled":enabled,"employee":employee}))
    };
    db::query!("UPDATE employees SET dismissed=current_date+1 WHERE id={emp}")
        .update()
        .await?;
    c.post(membership("admin", true, json!(emp)), 422).await;
    c.ok(membership("viewer", true, json!(emp))).await;
    db::query!("UPDATE employees SET dismissed=current_date WHERE id={emp}")
        .update()
        .await?;
    c.post(membership("employee", true, Value::Null), 422).await;
    c.ok(membership("employee", true, json!(emp))).await;
    assert_eq!(
        db::query!("SELECT employee_id FROM depot_access WHERE user_id={target}")
            .scalar::<i64>()
            .await?,
        Some(emp)
    );
    app.post("/login")
        .json(json!({"email":"staff@example.test","password":"testing-secret123"}))
        .await
        .assert_status(422)
        .assert_guest();
    c.ok(membership("employee", false, json!(emp))).await;
    c.post(
        office(json!({"action":"delegate","target":target,"capability":"cashier",
        "start":b["date"],"end":b["date"],"reason":"Тест"})),
        422,
    )
    .await;
    let unlink = |enabled: bool, employee: Value| {
        office(json!({"action":"membership","target":target,"role":"employee",
            "enabled":enabled,"employee":employee,"unlink":true}))
    };
    c.post(unlink(true, Value::Null), 422).await;
    c.post(unlink(false, json!(emp)), 422).await;
    assert_eq!(
        db::query!("SELECT employee_id FROM depot_access WHERE user_id={target}")
            .scalar::<i64>()
            .await?,
        Some(emp)
    );
    c.ok(unlink(false, Value::Null)).await;
    let state = db::query!(
        "SELECT jsonb_build_object('employee',employee_id,'enabled',enabled)
        FROM depot_access WHERE user_id={target}"
    )
    .scalar::<Value>()
    .await?
    .unwrap();
    assert_eq!(state, json!({"employee":null,"enabled":false}));
    let details = &c.board().await["office"]["security"][0]["details"];
    assert_eq!(details["previous_employee_id"], emp);
    assert_eq!(details["unlink"], true);
    assert!(details["employee"].is_null());
    app.post("/login")
        .json(json!({"email":"staff@example.test","password":"testing-secret123"}))
        .await
        .assert_status(422)
        .assert_guest();
    c.post(unlink(false, Value::Null), 422).await;
    Ok(())
}

#[laravel::test]
async fn password_rotation_rejects_stale_credentials(app: Application) -> laravel::Result<()> {
    let (user, _) = setup().await?;
    let change = |new: &str| json!({"current_password":"test-123456","password":new});
    app.post("/api/v1/password")
        .acting_as(&user)
        .json(change(&"a".repeat(73)))
        .await
        .assert_status(422);
    app.post("/api/v1/password")
        .acting_as(&user)
        .json(change("new-12345678"))
        .await
        .assert_ok();
    let fresh = User::find(user.id).await?.unwrap();
    app.post("/api/v1/password")
        .acting_as(&fresh)
        .json(change("later-12345678"))
        .await
        .assert_status(422);
    app.post("/login")
        .json(json!({"email":user.email,"password":"new-12345678"}))
        .await
        .assert_authenticated_as(&fresh);
    Ok(())
}

#[laravel::test]
async fn time_approver_cannot_read_pay_checks_sales_or_personnel_events(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let emp = b["crews"][0]["employee_id"].as_i64().unwrap();
    let trip = b["trips"][0]["id"].as_i64().unwrap();
    db::query!("UPDATE trips SET demand=1 WHERE id={trip}").update().await?;
    for _ in 0..2 {
        c.ok(json!({"type":"sell","channel":"qr","trip":trip})).await;
    }
    c.ok(office(
        json!({"action":"check","employee":emp,"passed":true,"note":"Допущен"}),
    ))
    .await;
    c.ok(office(
        json!({"action":"hours","employee":emp,"date":b["date"],"kind":"regular","start":400,"end":500,"pause":0}),
    ))
    .await;
    c.ok(office(
        json!({"action":"check","employee":emp,"passed":false,"note":"Не допущен"}),
    ))
    .await;
    let other = b["crews"][2]["employee_id"].as_i64().unwrap();
    db::query!("UPDATE employees SET scheduled=true WHERE id={other}")
        .update()
        .await?;
    let unqualified = b["crews"][1]["employee_id"].as_i64().unwrap();
    db::query!("UPDATE credentials SET revoked_at=current_date WHERE employee_id={unqualified} AND kind='license'")
        .update()
        .await?;
    let saved_id = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let full = c.board().await;
    assert_eq!(full["crews"][0]["personnel_issue"], "нет предсменного допуска");
    assert_eq!(full["crews"][2]["personnel_issue"], "вне рабочего графика");
    assert_eq!(full["crews"][1]["personnel_issue"], "нет допуска · Категория D");
    assert!(
        full["calculation"]["alternatives"]
            .to_string()
            .contains("нет предсменного допуска")
    );
    assert_eq!(full["trips"][0]["required"], 2);
    assert!(full["office"]["hours"][0]["rate"].is_number());
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    db::query!("INSERT INTO role_capabilities SELECT id,'viewer','approve_time' FROM depots")
        .insert()
        .await?;
    let filtered = c.board().await;
    assert_eq!(filtered["crews"][0]["personnel_issue"], "экипаж недоступен");
    assert_eq!(filtered["crews"][0]["licensed"], false);
    assert_eq!(filtered["office"]["checks"], json!([]));
    let proposal = filtered["calculation"]["alternatives"].to_string();
    assert!(proposal.contains("экипаж недоступен"));
    assert!(!proposal.contains("нет предсменного допуска"));
    assert!(!proposal.contains("вне рабочего графика"));
    assert!(!proposal.contains("нет допуска · Категория D"));
    assert_eq!(filtered["crews"][1]["personnel_issue"], "экипаж недоступен");
    assert!(
        filtered["drivers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["employee_id"] == unqualified && d["issue"] == "сотрудник недоступен")
    );
    assert_eq!(filtered["crews"][2]["personnel_issue"], "экипаж недоступен");
    assert_eq!(filtered["office"]["drivers"], filtered["drivers"]);
    for driver in filtered["drivers"].as_array().unwrap() {
        assert!(driver["license_until"].is_null() && driver.get("depot_id").is_none());
        assert_eq!(driver["windows"], json!([]));
    }
    assert!(filtered["crews"][0]["license_until"].is_null());
    assert_eq!(filtered["trips"][0]["required"], 1);
    assert_eq!(filtered["tickets"], json!([]));
    let hours = &filtered["office"]["hours"][0];
    assert_eq!(hours["minutes"], 100);
    assert!(hours["rate"].is_null() && hours["amount"].is_null());
    let people = filtered["office"]["people"].as_array().unwrap();
    assert!(people.iter().any(|e| e["id"] == emp && e["check"].is_null()));
    assert!(
        people
            .iter()
            .any(|e| e["id"] == unqualified && e["issue"] == "сотрудник недоступен")
    );
    db::query!("UPDATE depot_access SET role='hr'").update().await?;
    let hr = c.board().await;
    assert_eq!(hr["crews"][1]["personnel_issue"], "нет допуска · Категория D");
    assert!(
        hr["calculation"]["alternatives"]
            .to_string()
            .contains("вне рабочего графика")
    );
    assert_eq!(hr["trips"][0]["required"], 1);
    db::query!("UPDATE depot_access SET role='viewer',employee_id={emp}")
        .update()
        .await?;
    let own = c.board().await;
    assert_eq!(own["crews"][0]["personnel_issue"], "нет предсменного допуска");
    assert_eq!(own["office"]["checks"][0]["passed"], false);
    let own_proposal = own["calculation"]["alternatives"].to_string();
    assert!(own_proposal.contains("нет предсменного допуска"));
    assert!(!own_proposal.contains("вне рабочего графика"));
    // The historical explanation must not be reconstructed from today's crew/check records.
    db::query!("UPDATE duty_checks SET passed=true WHERE employee_id={emp}")
        .update()
        .await?;
    assert!(c.board().await["crews"][0]["personnel_issue"].is_null());
    let historical = app
        .get(format!("/api/v1/shifts/{}/calculations/{saved_id}", c.sid))
        .acting_as(&c.user)
        .await;
    historical.assert_ok();
    assert!(
        historical.json()["calculation"]["alternatives"]
            .to_string()
            .contains("нет предсменного допуска")
    );
    assert!(historical.json().get("calculation_projection").is_none());
    app.get(format!("/api/v1/shifts/{}/employees/{emp}/history", c.sid))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    Ok(())
}

#[laravel::test]
async fn saved_and_active_planning_diagnostics_respect_sales_permissions(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let before = c.board().await;
    let trip = before["trips"][0]["id"].as_i64().unwrap();
    db::query!("UPDATE trips SET demand=1 WHERE id={trip}").update().await?;
    for _ in 0..2 {
        c.ok(json!({"type":"sell","channel":"qr","trip":trip})).await;
    }
    db::query!("UPDATE buses SET capacity=1").update().await?;
    let saved = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let full = c.board().await;
    assert_eq!(full["trips"][0]["required"], 2);
    assert_eq!(full["trips"][0]["conflict"], "мало мест");
    let original = &full["calculation"]["alternatives"];
    assert!(
        original["best"]["rows"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("мало мест")
    );
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    let viewer = c.board().await;
    assert_eq!(viewer["trips"][0]["required"], 1);
    assert!(viewer["trips"][0]["conflict"].is_null());
    let saved_response = app
        .get(format!("/api/v1/shifts/{}/calculations/{saved}", c.sid))
        .acting_as(&c.user)
        .await;
    saved_response.assert_ok();
    for board in [&viewer, &saved_response.json()] {
        assert!(board.get("calculation_projection").is_none() && board.get("dispatch_requirements").is_none());
        assert!(board["calculation"].get("snapshot").is_none());
        let public = &board["calculation"]["alternatives"];
        for method in ["baseline", "greedy", "best"] {
            assert_eq!(public[method]["score"], original[method]["score"]);
            let row = &public[method]["rows"][0];
            assert_eq!(row["crew_id"], original[method]["rows"][0]["crew_id"]);
            assert!(!row["reason"].as_str().unwrap().contains("мало мест"));
        }
    }
    db::query!("UPDATE depot_access SET role='dispatcher'").update().await?;
    let dispatcher = c.board().await;
    assert_eq!(dispatcher["trips"][0]["conflict"], "нужна проверка назначения");
    assert_eq!(dispatcher["trips"][0]["required"], 1);
    for key in ["sold", "refunds", "revenue"] {
        assert_eq!(dispatcher["trips"][0][key], 0);
    }
    assert_eq!(dispatcher["tickets"], json!([]));
    db::query!("UPDATE trips SET demand=2 WHERE id={trip}").update().await?;
    assert_eq!(
        c.board().await["trips"][0]["conflict"],
        dispatcher["trips"][0]["conflict"]
    );
    db::query!("UPDATE trips SET demand=1 WHERE id={trip}").update().await?;
    db::query!("UPDATE depot_access SET role='cashier'").update().await?;
    let cashier = c.board().await;
    assert_eq!(cashier["trips"][0]["required"], 2);
    assert!(
        cashier["calculation"]["alternatives"]["best"]["rows"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("мало мест")
    );
    // A previous calculation must keep its own snapshot even after a new feasible plan exists.
    db::query!("UPDATE depot_access SET role='admin'").update().await?;
    db::query!("UPDATE buses SET capacity=90").update().await?;
    let newer = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    assert_ne!(saved, newer);
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    assert_eq!(c.board().await["calculation"]["id"], newer);
    let older = app
        .get(format!("/api/v1/shifts/{}/calculations/{saved}", c.sid))
        .acting_as(&c.user)
        .await;
    older.assert_ok();
    assert_eq!(older.json()["calculation"]["id"], saved);
    assert_eq!(
        older.json()["calculation"]["alternatives"]["best"]["score"],
        original["best"]["score"]
    );
    assert!(
        !older.json()["calculation"]["alternatives"]["best"]["rows"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("мало мест")
    );
    db::query!("UPDATE depot_access SET role='cashier'").update().await?;
    let older = app
        .get(format!("/api/v1/shifts/{}/calculations/{saved}", c.sid))
        .acting_as(&c.user)
        .await;
    older.assert_ok();
    assert!(
        older.json()["calculation"]["alternatives"]["best"]["rows"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("мало мест")
    );
    Ok(())
}

#[laravel::test]
async fn overnight_driving_protects_the_arrival_day(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0]["id"];
    let emp = &b["crews"][2]["employee_id"];
    let next = db::query!("SELECT (current_date+1)::text")
        .scalar::<String>()
        .await?
        .unwrap();
    let later = db::query!("SELECT (current_date+2)::text")
        .scalar::<String>()
        .await?
        .unwrap();
    c.post(
        json!({"type":"event","kind":"depart","trip":trip,"minute":420,"note":"x\u{0}y"}),
        422,
    )
    .await;
    c.ok(json!({"type":"event","kind":"depart","trip":trip,"minute":420}))
        .await;
    let course = |day: &str| {
        office(json!({"action":"course","kind":"safety","title":"Инструктаж",
        "provider":"Парк","start":day,"end":day,"capacity":3}))
    };
    let arrival = c.ok(course(&next)).await;
    let enroll = |course: &Value| office(json!({"action":"enroll","employee":emp,"course":course["id"]}));
    c.post(enroll(&arrival), 422).await;
    c.ok(json!({"type":"event","kind":"arrive","trip":trip,"minute":1470}))
        .await;
    c.post(enroll(&arrival), 422).await;
    c.post(
        office(json!({"action":"dismiss","employee":emp,"date":next,"order":"1","basis":"Заявление"})),
        422,
    )
    .await;
    let free = c.ok(course(&later)).await;
    c.ok(enroll(&free)).await;
    Ok(())
}

#[laravel::test]
async fn correction_owns_fuel_window_until_replacement(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["crews"][2]["id"];
    let original = c.sid;
    let meter =
        |km: i64| json!({"type":"meter","crew":crew,"initial":102900,"final_km":km,"before":80000,"after":50000});
    c.ok(meter(500000)).await;
    c.post(
        json!({"type":"event","kind":"depart","trip":b["trips"][0]["id"],"minute":420}),
        422,
    )
    .await;
    c.ok(json!({"type":"reopen_fuel","crew":crew,"reason":"Пробег"})).await;
    let copy = c.ok(json!({"type":"shift","date":"2032-01-02","copy":true})).await;
    let later = copy["id"].as_i64().unwrap();
    c.sid = later;
    let next = c.board().await;
    let fuel = json!({"type":"fuel","crew":next["crews"][2]["id"],"odometer":103100,"ml":10000,"cost":2500});
    c.post(fuel.clone(), 422).await;
    c.sid = original;
    c.ok(meter(103000)).await;
    c.sid = later;
    c.ok(fuel).await;
    c.sid = original;
    c.post(json!({"type":"reopen_fuel","crew":crew,"reason":"Повтор"}), 422)
        .await;
    Ok(())
}

#[laravel::test]
async fn driver_picker_uses_next_day_for_late_duties(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let position = b["office"]["positions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["specialty"] == "driver")
        .unwrap();
    let tomorrow = db::query!("SELECT (current_date+1)::text")
        .scalar::<String>()
        .await?
        .unwrap();
    let hire = c
        .ok(office(json!({
            "action":"hire","number":"N-1","surname":"Сменщик","given":"Антон",
            "date":tomorrow,"position":position["id"],"order":"N-1","basis":"Договор"
        })))
        .await;
    let emp = hire["id"].as_i64().unwrap();
    c.ok(office(json!({
        "action":"credential","kind":"license","employee":emp,"title":"Категория D",
        "issued":tomorrow,"expires":"2035-01-01","issuer":"Парк","serial":"ND-1","mandatory":true
    })))
    .await;
    let late = b["crews"][0]["id"].as_i64().unwrap();
    db::query!("UPDATE crews SET available=1500,until_min=1740 WHERE id={late}")
        .update()
        .await?;
    let next = c.board().await;
    let candidate = next["drivers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["employee_id"] == emp)
        .unwrap();
    assert_eq!(candidate["windows"], json!([{"first":1,"last":1}]));
    assert_eq!(candidate["replacement_for"], json!([late]));
    c.ok(json!({"type":"substitute","crew":late,"driver":candidate["id"],"reason":"Ночная смена"}))
        .await;
    assert_eq!(c.board().await["crews"][0]["employee_id"], emp);
    Ok(())
}

#[laravel::test]
async fn personnel_dates_and_reserved_numbers(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let emp = b["crews"][0]["employee_id"].as_i64().unwrap();
    c.post(
        office(json!({"action":"profile","employee":emp,"number":"DRV-999999",
        "surname":"Водитель","given":"Иван"})),
        422,
    )
    .await;
    c.ok(office(json!({"action":"schedule","employee":emp,"scheduled":true})))
        .await;
    let board = c.board().await;
    assert!(
        board["office"]["people"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == emp && e["scheduled"] == true)
    );
    c.ok(office(
        json!({"action":"agreement","employee":emp,"number":"С-7","start":"2030-01-10",
        "end":"2030-12-30","terms":"Срочный","probation":"2030-03-01"}),
    ))
    .await;
    assert_eq!(
        db::query!("SELECT contracted({emp},'2030-01-09')")
            .scalar::<bool>()
            .await?,
        Some(false)
    );
    assert_eq!(
        db::query!("SELECT eligibility({emp},'2030-01-09')")
            .scalar::<String>()
            .await?
            .as_deref(),
        Some("нет действующего договора")
    );
    assert_eq!(
        db::query!("SELECT contracted({emp},'2030-01-10')")
            .scalar::<bool>()
            .await?,
        Some(true)
    );
    c.ok(office(
        json!({"action":"dismiss","employee":emp,"date":"2030-02-01","order":"O-3","basis":"Заявление"}),
    ))
    .await;
    assert_eq!(
        db::query!("SELECT ends=probation_until AND ends=date '2030-01-31' FROM agreements WHERE employee_id={emp}")
            .scalar::<bool>()
            .await?,
        Some(true)
    );
    Ok(())
}

#[laravel::test]
async fn copies_and_direct_crews_require_assignment_for_entire_duty(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let sid = c.sid;
    let crew = &b["crews"][0];
    let emp = crew["employee_id"].as_i64().unwrap();
    let dates = db::query!("SELECT jsonb_build_array(service_date+1,service_date+2) FROM shifts WHERE id={sid}")
        .scalar::<Value>()
        .await?
        .unwrap();
    let end = dates[1].as_str().unwrap();
    db::query!("UPDATE employment SET ends={end}::text::date WHERE employee_id={emp} AND ends IS NULL")
        .update()
        .await?;
    // An unavailable copied driver rejects the whole operation, including the new shift and trips.
    c.post(json!({"type":"shift","date":end,"copy":true}), 422).await;
    let depot = db::query!("SELECT depot_id FROM shifts WHERE id={sid}")
        .scalar::<i64>()
        .await?
        .unwrap();
    assert_eq!(
        db::query!("SELECT count(*) FROM shifts WHERE depot_id={depot} AND service_date={end}::text::date")
            .scalar::<i64>()
            .await?,
        Some(0)
    );
    let new = c.ok(json!({"type":"shift","date":dates[0],"copy":false})).await;
    c.sid = new["id"].as_i64().unwrap();
    let command = |until: i64| {
        json!({"type":"crew","bus":crew["bus_id"],"driver":crew["driver_id"],
        "location":crew["location"],"available":1380,"until":until,"reserve":false})
    };
    c.post(command(1500), 422).await;
    c.ok(command(1440)).await;
    assert_eq!(c.board().await["crews"].as_array().unwrap().len(), 1);
    Ok(())
}

#[laravel::test]
async fn earlier_failed_trip_blocks_assigned_successor_until_resolved(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let first = &b["trips"][0]["id"];
    let later = &b["trips"][2]["id"];
    let crew = &b["trips"][0]["crew_id"];
    c.ok(json!({"type":"availability","crew":crew,"available":445,"absent":false}))
        .await;
    let blocked = c.board().await;
    assert_eq!(blocked["trips"][0]["conflict"], "не успевает");
    assert!(blocked["trips"][1]["conflict"].is_null());
    assert_eq!(blocked["trips"][2]["conflict"], "не выполнен предыдущий рейс");
    let depart = json!({"type":"event","trip":later,"kind":"depart","minute":476});
    c.post(depart.clone(), 422).await;
    c.ok(json!({"type":"event","trip":first,"kind":"cancel","minute":445,"note":"Нет экипажа"}))
        .await;
    let unblocked = c.board().await;
    assert!(unblocked["trips"][0]["conflict"].is_null());
    assert!(unblocked["trips"][2]["conflict"].is_null());
    c.ok(depart).await;
    assert_eq!(c.board().await["trips"][2]["departed"], 476);
    Ok(())
}

#[laravel::test]
async fn saved_absence_diagnostics_do_not_reveal_personnel_status(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["crews"][2]["id"];
    let employee = b["crews"][2]["employee_id"].as_i64().unwrap();
    c.ok(json!({"type":"availability","crew":crew,"available":395,"absent":true}))
        .await;
    let saved = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let admin = c.board().await;
    assert_eq!(admin["crews"][2]["absent"], true);
    assert_eq!(admin["trips"][0]["conflict"], "водитель отсутствует");
    let original = &admin["calculation"]["alternatives"];
    assert!(original.to_string().contains("водитель отсутствует"));
    for role in ["viewer", "cashier", "dispatcher", "hr", "mechanic"] {
        db::query!("UPDATE depot_access SET role={role}").update().await?;
        let current = c.board().await;
        let historical = app
            .get(format!("/api/v1/shifts/{}/calculations/{saved}", c.sid))
            .acting_as(&c.user)
            .await;
        historical.assert_ok();
        for board in [&current, &historical.json()] {
            let can_read_history = ["hr", "mechanic"].contains(&role);
            let can_edit_or_read = role == "dispatcher" || can_read_history;
            assert_eq!(board["crews"][2]["absent"], can_edit_or_read);
            if can_edit_or_read {
                assert_eq!(board["trips"][0]["conflict"], "водитель отсутствует");
            } else {
                assert_eq!(board["crews"][2]["licensed"], false);
                assert_eq!(board["trips"][0]["conflict"], "экипаж недоступен");
            }
            let alternatives = &board["calculation"]["alternatives"];
            assert_eq!(
                alternatives.to_string().contains("водитель отсутствует"),
                can_read_history
            );
            if !can_read_history {
                assert!(alternatives.to_string().contains("экипаж недоступен"));
            }
            for method in ["baseline", "greedy", "best"] {
                assert_eq!(alternatives[method]["score"], original[method]["score"]);
            }
        }
    }
    // Historical self-access is based on the snapshot employee, even after the flag changes.
    db::query!("UPDATE depot_access SET role='viewer',employee_id={employee}")
        .update()
        .await?;
    assert!(
        c.board().await["calculation"]["alternatives"]
            .to_string()
            .contains("водитель отсутствует")
    );
    let crew = crew.as_i64().unwrap();
    db::query!("UPDATE crews SET absent=false WHERE id={crew}")
        .update()
        .await?;
    let current = c.board().await;
    assert_eq!(current["crews"][2]["absent"], false);
    assert!(current["trips"][0]["conflict"].is_null());
    let history = app
        .get(format!("/api/v1/shifts/{}/calculations/{saved}", c.sid))
        .acting_as(&c.user)
        .await;
    history.assert_ok();
    assert!(
        history.json()["calculation"]["alternatives"]
            .to_string()
            .contains("водитель отсутствует")
    );
    Ok(())
}

#[laravel::test]
async fn reassigned_predecessor_no_longer_blocks_original_crew(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let first = &b["trips"][0]["id"];
    let later = &b["trips"][2]["id"];
    let crew = &b["trips"][0]["crew_id"];
    let replacement = &b["crews"][1]["id"];
    c.ok(json!({"type":"pin","trip":later,"pinned":true})).await;
    c.ok(json!({"type":"availability","crew":crew,"available":445,"absent":false}))
        .await;
    assert_eq!(c.board().await["trips"][2]["conflict"], "не выполнен предыдущий рейс");
    let saved = c
        .ok(json!({"type":"calculate","reserve":false,"requested":{"trip":first,"crew":replacement}}))
        .await;
    c.ok(json!({"type":"approve","method":"best","calculation":saved["calculation"],"reason":"Замена первого рейса"}))
        .await;
    let revised = c.board().await;
    assert_eq!(revised["trips"][0]["crew_id"], *replacement);
    assert_eq!(revised["trips"][2]["crew_id"], *crew);
    assert!(revised["trips"][2]["conflict"].is_null());
    c.ok(json!({"type":"event","trip":later,"kind":"depart","minute":476}))
        .await;
    assert_eq!(c.board().await["trips"][2]["departed"], 476);
    Ok(())
}

#[laravel::test]
async fn approved_calculation_remains_linked_to_its_plan_version(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let first = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let approve =
        |calculation| json!({"type":"approve","method":"best","calculation":calculation,"reason":"Проверка версии"});
    c.ok(approve(first)).await;
    let active = c.board().await;
    assert_eq!(active["calculation"]["id"], first);
    assert_eq!(active["calculation"]["revision"], 1);
    assert_eq!(active["revision"], 2);
    assert_eq!(active["plans"][0]["calculation_id"], first);
    assert_eq!(active["plans"][0]["version"], 2);
    assert_eq!(active["plans"][0]["method"], "best");
    c.post(approve(first), 409).await;
    let second = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let competing = c.ok(json!({"type":"calculate","reserve":true})).await["calculation"]
        .as_i64()
        .unwrap();
    c.ok(approve(second)).await;
    let latest = c.board().await;
    assert_eq!(latest["calculation"]["id"], competing);
    assert_eq!(latest["calculation"]["revision"], 2);
    assert_eq!(latest["revision"], 3);
    assert_eq!(latest["plans"][0]["calculation_id"], second);
    c.post(approve(competing), 409).await;
    let history = app
        .get(format!("/api/v1/shifts/{}/calculations/{first}", c.sid))
        .acting_as(&c.user)
        .await;
    history.assert_ok();
    assert_eq!(history.json()["calculation"]["id"], first);
    assert_eq!(history.json()["plans"][0]["version"], 3);
    assert_eq!(history.json()["plans"][1]["calculation_id"], first);
    assert_eq!(history.json()["plans"][1]["version"], 2);
    Ok(())
}

fn timetable_template(line: &Value, label: &str) -> Value {
    json!({"type":"timetable_template","line":line,"label":label,"start":1500,"end":1560,
        "demand":50,"fare":100,"first":"2027-01-04","last":"2027-01-10","weekdays":31})
}
fn timetable_command() -> Value {
    json!({"type":"timetable_generate","first":"2027-01-04","last":"2027-01-10"})
}
async fn timetable_preview(c: &Client<'_>) -> Value {
    let r = c
        .app
        .get(format!("/api/v1/shifts/{}/timetable/2027-01-04/2027-01-10", c.sid))
        .acting_as(&c.user)
        .await;
    r.assert_ok();
    r.json().clone()
}

// The calendar fixtures reserve 4–10 January, independent of the database clock.
async fn timetable_client(app: &Application) -> laravel::Result<Client<'_>> {
    let c = Client::new(app).await?;
    let sid = c.sid;
    db::query!(
        "UPDATE shifts SET service_date='2027-01-11' WHERE id={sid}
        AND service_date BETWEEN '2027-01-04' AND '2027-01-10'"
    )
    .update()
    .await?;
    Ok(c)
}

#[laravel::test]
async fn timetable_generates_calendar_once_and_preserves_existing_trips(app: Application) -> laravel::Result<()> {
    let mut c = timetable_client(&app).await?;
    let b = c.board().await;
    let line = &b["lines"][0]["id"];
    let mut rule = timetable_template(line, "Н-01");
    rule["weekdays"] = json!(0);
    c.post(rule.clone(), 422).await;
    rule["weekdays"] = json!(31);
    let template = c.ok(rule.clone()).await["id"].clone();
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-05","mode":"exclude"}))
        .await;
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-09","mode":"include"}))
        .await;
    c.post(
        json!({"type":"timetable_exception","template":template,"date":"2027-02-01","mode":"include"}),
        422,
    )
    .await;
    let source = c.sid;
    c.sid = c.ok(json!({"type":"shift","date":"2027-01-06","copy":false})).await["id"]
        .as_i64()
        .unwrap();
    let manual = c
        .ok(json!({"type":"trip","label":"Н-01","line":line,"start":1500,"end":1560,"demand":50,"fare":100}))
        .await["id"]
        .clone();
    let manual_shift = c.sid;
    c.sid = source;
    let preview = timetable_preview(&c).await;
    assert_eq!(preview["revision"], c.rev);
    assert_eq!(preview["new"], 4);
    assert_eq!(preview["existing"], 1);
    assert_eq!(preview["new_shifts"], 4);
    assert_eq!(preview["conflicts"], 0);
    assert_eq!(
        preview["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["day"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["2027-01-04", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]
    );
    assert_eq!(
        db::query!("SELECT count(*) FROM shifts").scalar::<i64>().await?,
        Some(2)
    );

    let old_rev = c.rev;
    let result = c.ok(timetable_command()).await;
    assert_eq!(result["created"], 4);
    assert_eq!(result["existing"], 1);
    assert_eq!(result["new_shifts"], 4);
    let run = result["run"].as_i64().unwrap();
    let generated =
        db::query!("SELECT count(*) FROM trips WHERE timetable_run_id={run} AND start_min=1500 AND end_min=1560")
            .scalar::<i64>()
            .await?;
    assert_eq!(generated, Some(4));
    let replay = app
        .post(format!("/api/v1/shifts/{source}/operations"))
        .acting_as(&c.user)
        .json(json!({"key":c.seq.to_string(),"revision":old_rev,"command":timetable_command()}))
        .await;
    replay.assert_ok();
    assert_eq!(replay.json(), result);
    let again = timetable_preview(&c).await;
    assert_eq!(again["new"], 0);
    assert_eq!(again["existing"], 5);
    assert_eq!(again["rows"][1]["trip_id"], manual);
    let revision = c.rev;
    let repeat = c.ok(timetable_command()).await;
    assert_eq!(repeat["created"], 0);
    c.rev = revision; // No-op generation must not invalidate calculations.
    assert_eq!(c.board().await["revision"], revision);
    assert_eq!(
        db::query!("SELECT count(*) FROM timetable_runs")
            .scalar::<i64>()
            .await?,
        Some(1)
    );
    c.sid = manual_shift;
    let unchanged = c.board().await;
    assert_eq!(unchanged["trips"][0]["id"], manual);
    assert_eq!(unchanged["trips"][0]["start_min"], 1500);
    c.sid = source;
    rule["template"] = template.clone();
    rule["label"] = json!("Н-02");
    c.ok(rule).await;
    let changed = timetable_preview(&c).await;
    assert_eq!(changed["conflicts"], 4);
    c.post(timetable_command(), 422).await;
    c.ok(json!({"type":"timetable_active","template":template,"active":false}))
        .await;
    assert_eq!(timetable_preview(&c).await["new"], 0);
    assert_eq!(
        db::query!("SELECT count(*) FROM trips WHERE timetable_run_id={run}")
            .scalar::<i64>()
            .await?,
        Some(4)
    );
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-05","mode":"normal"}))
        .await;
    let board = c.board().await;
    assert_eq!(board["timetable"][0]["exceptions"].as_array().unwrap().len(), 1);
    Ok(())
}

#[laravel::test]
async fn timetable_conflicts_permissions_and_stale_preview_are_enforced(app: Application) -> laravel::Result<()> {
    let mut c = timetable_client(&app).await?;
    let b = c.board().await;
    let line = &b["lines"][0]["id"];
    let first = c.ok(timetable_template(line, "Н-01")).await["id"].clone();
    let old_rev = c.rev;
    let preview = timetable_preview(&c).await;
    assert_eq!(preview["conflicts"], 0);
    let second = c.ok(timetable_template(line, "Н-01")).await["id"].clone();
    let r = app
        .post(format!("/api/v1/shifts/{}/operations", c.sid))
        .acting_as(&c.user)
        .json(json!({"key":"stale-calendar","revision":old_rev,"command":timetable_command()}))
        .await;
    r.assert_status(409);
    assert_eq!(timetable_preview(&c).await["conflicts"], 10);
    c.post(timetable_command(), 422).await;
    assert_eq!(
        db::query!("SELECT count(*) FROM shifts").scalar::<i64>().await?,
        Some(1)
    );
    c.ok(json!({"type":"timetable_active","template":second,"active":false}))
        .await;
    let source = c.sid;
    c.sid = c.ok(json!({"type":"shift","date":"2027-01-06","copy":false})).await["id"]
        .as_i64()
        .unwrap();
    c.ok(json!({"type":"trip","label":"Н-01","line":line,"start":1510,"end":1560,"demand":50,"fare":100}))
        .await;
    c.sid = source;
    let conflict = timetable_preview(&c).await;
    assert_eq!(conflict["conflicts"], 1);
    assert_eq!(conflict["new"], 4);
    c.post(timetable_command(), 422).await;
    assert_eq!(
        db::query!("SELECT count(*) FROM shifts").scalar::<i64>().await?,
        Some(2)
    );
    let other = db::query!("INSERT INTO depots(name) VALUES('Другой парк') RETURNING id")
        .scalar::<i64>()
        .await?
        .unwrap();
    let other_line = db::query!("INSERT INTO lines(depot_id,code,meters) VALUES({other},'99',5000) RETURNING id")
        .scalar::<i64>()
        .await?
        .unwrap();
    let other_template = db::query!(
        "INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,weekdays)
        VALUES({other},{other_line},'Другой рейс',420,450,50,100,'2027-01-04',127) RETURNING id"
    )
    .scalar::<i64>()
    .await?
    .unwrap();
    c.post(timetable_template(&json!(other_line), "Чужой"), 422).await;
    c.post(
        json!({"type":"timetable_active","template":other_template,"active":false}),
        422,
    )
    .await;
    c.post(
        json!({"type":"timetable_exception","template":other_template,"date":"2027-01-04","mode":"exclude"}),
        422,
    )
    .await;
    assert_eq!(c.board().await["timetable"].as_array().unwrap().len(), 2);
    assert_eq!(timetable_preview(&c).await["rows"].as_array().unwrap().len(), 5);
    let viewer = User::factory().create().await?;
    let uid = viewer.id as i64;
    let sid = c.sid;
    db::query!(
        "INSERT INTO depot_access(depot_id,user_id,role) SELECT depot_id,{uid},'viewer' FROM shifts WHERE id={sid}"
    )
    .insert()
    .await?;
    let url = format!("/api/v1/shifts/{sid}");
    app.get(format!("{url}/timetable/2027-01-04/2027-01-10"))
        .acting_as(&viewer)
        .await
        .assert_status(404);
    for command in [
        timetable_template(line, "Запрет"),
        timetable_command(),
        json!({"type":"timetable_active","template":first,"active":false}),
        json!({"type":"timetable_exception","template":first,"date":"2027-01-04","mode":"exclude"}),
    ] {
        app.post(format!("{url}/operations"))
            .acting_as(&viewer)
            .json(json!({"key":"denied","revision":c.rev,"command":command}))
            .await
            .assert_status(403);
    }
    app.get(format!("{url}/timetable/2027-01-04/2027-02-04"))
        .acting_as(&c.user)
        .await
        .assert_status(422);
    app.get(format!("{url}/timetable/2027-02-30/2027-03-02"))
        .acting_as(&c.user)
        .await
        .assert_status(422);
    Ok(())
}

#[laravel::test]
async fn timetable_series_supports_peak_and_overnight_departures(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let line = &b["lines"][0]["id"];
    let mut series = json!({"type":"timetable_series","line":line,"label":"Ночной",
        "start":1430,"last_start":1490,"duration":35,"headway":20,"demand":30,"fare":100,
        "first":"2027-01-04","last":"2027-01-04","weekdays":1});
    let created = c.ok(series.clone()).await;
    assert_eq!(created["created"], 4);
    let preview = timetable_preview(&c).await;
    assert_eq!(preview["new"], 4);
    let rows = preview["rows"].as_array().unwrap();
    assert_eq!(
        rows.iter().map(|r| r["label"].as_str().unwrap()).collect::<Vec<_>>(),
        ["Ночной 23:50", "Ночной 24:10", "Ночной 24:30", "Ночной 24:50"]
    );
    assert_eq!(rows[3]["end_min"], 1525);
    c.post(series.clone(), 422).await;
    series["headway"] = json!(0);
    c.post(series.clone(), 422).await;
    series["headway"] = json!(1);
    series["last_start"] = json!(2800);
    c.post(series, 422).await;
    assert_eq!(c.board().await["timetable"].as_array().unwrap().len(), 4);
    Ok(())
}

#[laravel::test]
async fn timetable_direction_filter_and_batch_bound(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let a = &b["lines"][0]["id"];
    let z = &b["lines"][1]["id"];
    c.ok(timetable_template(a, "Первый")).await;
    let other = c.ok(timetable_template(z, "Первый")).await["id"].clone();
    let url = format!("/api/v1/shifts/{}/timetable/2027-01-04/2027-01-10?line={a}", c.sid);
    let response = app.get(&url).acting_as(&c.user).await;
    response
        .assert_ok()
        .assert_json_path("conflicts", 5)
        .assert_json_count_at("rows", 5);
    c.ok(json!({"type":"timetable_active","template":other,"active":false}))
        .await;
    c.ok(timetable_template(z, "Второй")).await;
    let response = app.get(&url).acting_as(&c.user).await;
    response
        .assert_ok()
        .assert_json_path("new", 5)
        .assert_json_count_at("rows", 5);
    let mut command = timetable_command();
    command["line"] = a.clone();
    assert_eq!(c.ok(command).await["created"], 5);
    assert_eq!(timetable_preview(&c).await["new"], 5);
    let sid = c.sid;
    let line = a.as_i64().unwrap();
    // 162 daily rules exceed 5000 candidates across 31 days.
    db::query!(
        "INSERT INTO timetable_templates(depot_id,line_id,label,start_min,end_min,demand,fare,first_date,weekdays)
        SELECT s.depot_id,{line},'Массовый '||n,420,450,50,100,'2027-01-01',127
        FROM shifts s CROSS JOIN generate_series(1,162) n WHERE s.id={sid}"
    )
    .insert()
    .await?;
    app.get(format!("/api/v1/shifts/{sid}/timetable/2027-01-01/2027-01-31"))
        .acting_as(&c.user)
        .await
        .assert_status(422);
    c.post(
        json!({"type":"timetable_generate","first":"2027-01-01","last":"2027-01-31"}),
        422,
    )
    .await;
    Ok(())
}

fn vehicle(change: Value) -> Value {
    json!({"type":"vehicle","change":change})
}
fn network(change: Value) -> Value {
    json!({"type":"network","change":change})
}
fn ledger(change: Value) -> Value {
    json!({"type":"ledger","change":change})
}

#[laravel::test]
async fn extension_vehicle_history_documents_and_numbered_tickets(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0];
    let crew = b["crews"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == trip["crew_id"])
        .unwrap();
    let bus = &crew["bus_id"];
    let mut card = json!({"action":"card","bus":bus,"number":"103","plate":"АЕ 1234-6","vin":"Y3M20300000000001",
        "maker":"МАЗ","model":"203","category":"городской","owner":"Парк","year":2020,"state":"active",
        "seated":30,"standing":60,"columns":4,"exits":3,"accessible":"1,2","ramp":true,"ac":false,"wifi":true,"charging":false,"reason":"Паспорт"});
    c.ok(vehicle(card.clone())).await;
    assert_eq!(c.board().await["cards"][0]["plate"], "AE12346");
    let mut second = card.clone();
    second["bus"] = b["buses"][0]["id"].clone();
    second["number"] = json!("101");
    second["plate"] = json!("AA1111-6");
    c.post(vehicle(second.clone()), 422).await;
    second["vin"] = json!("Y3M20300000000002");
    second["plate"] = json!("AE12346");
    c.post(vehicle(second), 422).await;
    let sell = json!({"type":"sell","channel":"qr","trip":trip["id"],"seat":2});
    let ticket = c.ok(sell.clone()).await;
    let sold_board = c.board().await;
    let assigned = sold_board["trips"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == trip["id"])
        .unwrap();
    assert_eq!(assigned["pinned"], true);
    c.post(sell.clone(), 422).await;
    c.post(json!({"type":"pin","trip":trip["id"],"pinned":false}), 422)
        .await;
    card["seated"] = json!(29);
    c.post(vehicle(card.clone()), 422).await;
    c.ok(json!({"type":"refund","ticket":ticket["id"],"note":"Ошибка"}))
        .await;
    c.ok(vehicle(card)).await;
    c.ok(vehicle(json!({"action":"document","bus":bus,"kind":"Страховка","number":"1","issued":"2000-01-01","expires":"2001-01-01","mandatory":true}))).await;
    c.post(sell.clone(), 422).await;
    c.post(
        json!({"type":"event","trip":trip["id"],"kind":"depart","minute":420}),
        422,
    )
    .await;
    c.ok(vehicle(json!({"action":"document","bus":bus,"kind":"Страховка","number":"2","issued":b["date"],"expires":b["date"],"mandatory":true}))).await;
    c.ok(sell).await;
    let component = c
        .ok(vehicle(
            json!({"action":"install","bus":bus,"title":"Шина","serial":"001"}),
        ))
        .await;
    let remove = vehicle(json!({"action":"remove","bus":bus,"component":component["id"],"reason":"Износ"}));
    c.ok(remove.clone()).await;
    c.post(remove, 422).await;
    c.ok(vehicle(
        json!({"action":"position","bus":bus,"location":b["stops"][0]["id"],"source":"Диспетчер","fuel_ml":20000}),
    ))
    .await;
    let url = format!("/api/v1/shifts/{}/vehicles/{}", c.sid, bus);
    let response = app.get(&url).acting_as(&c.user).await;
    response
        .assert_ok()
        .assert_json_count_at("events", 7)
        .assert_json_count_at("documents", 2);
    assert_eq!(response.json()["events"][0]["details"]["place"], b["stops"][0]["name"]);
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    app.get(&url).acting_as(&c.user).await.assert_status(404);
    assert_eq!(c.board().await["cards"], json!([]));
    Ok(())
}

#[laravel::test]
async fn extension_mogilev_import_and_publish(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let mut data: Value = serde_json::from_str(include_str!("../database/data/mogilev-20261217.json"))?;
    data["action"] = json!("import");
    assert_eq!(data["routes"].as_array().unwrap().len(), 88);
    let mut invalid = data.clone();
    invalid["routes"][0]["schedules"][0]["minutes"] = json!([30, 30]);
    c.post(network(invalid), 422).await;
    let batch = c.ok(network(data.clone())).await["id"].clone();
    data["version"] = json!("new");
    c.post(network(data.clone()), 422).await;
    let b = c.board().await;
    assert_eq!(b["lines"].as_array().unwrap().len(), 2);
    let logged = &b["history"][0]["payload"]["change"];
    assert_eq!(logged["directions"], 88);
    assert!(logged.get("routes").is_none());
    let route = data["routes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["external_id"] == "6-1")
        .unwrap();
    let publish = network(
        json!({"action":"publish","batch":batch,"external_id":"6-1","names":route["stops"],
        "meters":15000,"duration":40,"demand":20,"fare":100,"first":"2027-01-04","last":"2027-01-10"}),
    );
    let line = c.ok(publish.clone()).await["id"].clone();
    c.post(publish, 422).await;
    c.post(network(json!({"action":"discard","batch":batch})), 422).await;
    let b = c.board().await;
    assert_eq!(b["lines"][2]["path"].as_array().unwrap().len(), 17);
    assert_eq!(b["network"]["batches"][0]["published"]["6-1"], line);
    assert_eq!(b["timetable"][0]["start_min"], 395);
    assert_eq!(timetable_preview(&c).await["new"], 25);
    let no_times = data["routes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["external_id"] == "3-2")
        .unwrap();
    let route_only = c
        .ok(network(json!({"action":"publish","batch":batch,"external_id":"3-2",
        "names":no_times["stops"],"meters":12000})))
        .await;
    let b = c.board().await;
    assert_eq!(b["network"]["batches"][0]["published"]["3-2"], route_only["id"]);
    assert_eq!(b["timetable"].as_array().unwrap().len(), 5);
    assert_eq!(timetable_preview(&c).await["new"], 25);
    Ok(())
}

#[laravel::test]
async fn plan_snapshots_keep_their_own_cancellations(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0]["id"];
    let command = json!({"type":"calculate","reserve":false});
    let before = c.ok(command.clone()).await["calculation"].clone();
    c.ok(json!({"type":"approve","method":"best","calculation":before,"reason":"Утренний план"}))
        .await;
    c.ok(json!({"type":"event","trip":trip,"kind":"cancel","minute":425,"note":"Нет экипажа"}))
        .await;
    let after = c.ok(command).await["calculation"].to_string();
    let b = c.board().await;
    assert_eq!(b["cancelled_by_calculation"][before.to_string()], json!([]));
    assert_eq!(b["cancelled_by_calculation"][&after], json!([trip]));
    assert_eq!(b["calculation"]["alternatives"]["active_trips"], 2);
    Ok(())
}

#[laravel::test]
async fn historical_matrix_stays_readable_and_viewers_cannot_manage_roads(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let sid = c.sid;
    let uid = c.user.id as i64;
    let fresh = c.ok(json!({"type":"calculate","reserve":false})).await["calculation"]
        .as_i64()
        .unwrap();
    let stale = db::query!("INSERT INTO calculations(shift_id,actor,revision,snapshot,alternatives)
        SELECT shift_id,actor,revision,snapshot-'verified_only'-'yard',alternatives FROM calculations WHERE id={fresh} RETURNING id")
        .scalar::<i64>().await?.unwrap();
    c.post(
        json!({"type":"approve","method":"best","calculation":stale,"reason":"Проверка снимка"}),
        409,
    )
    .await;
    c.ok(json!({"type":"approve","method":"best","calculation":fresh,"reason":"Те же назначения"}))
        .await;
    let legacy = json!({"active_trips":3,"allow_reserve":false,"limited":false,"visited":1,
        "best":{"rows":[],"score":{"missed":3,"meters":0,"changes":0,"reserves":0}}});
    let id = db::query!(
        "INSERT INTO calculations(shift_id,actor,revision,snapshot,alternatives)
        VALUES({sid},{uid},1,planning_input({sid})-'verified_only'-'yard',{legacy}) RETURNING id"
    )
    .scalar::<i64>()
    .await?
    .unwrap();
    assert_eq!(c.board().await["calculation"]["legacy_matrix"], true);
    c.post(
        json!({"type":"approve","method":"best","calculation":id,"reason":"Старый снимок"}),
        409,
    )
    .await;
    db::query!("UPDATE depot_access SET role='viewer' WHERE user_id={uid}")
        .update()
        .await?;
    let b = c.board().await;
    assert_eq!(b["calculation"]["alternatives"]["best"]["score"]["missed"], 3);
    let yard = &b["stops"][0]["id"];
    c.post(json!({"type":"depot_run","yard":yard,"verified_only":true}), 403)
        .await;
    c.post(
        json!({"type":"transfer","origin":yard,"destination":b["stops"][1]["id"],"minutes":7,"meters":2100}),
        403,
    )
    .await;
    Ok(())
}

#[laravel::test]
async fn strict_depot_runs_use_only_verified_roads_and_freeze_approval(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let yard = &b["stops"][0]["id"];
    let west = &b["stops"][1]["id"];
    let east = &b["stops"][2]["id"];
    let schedule = json!({"type":"depot_run","yard":yard,"verified_only":true});
    let calculate = json!({"type":"calculate","reserve":false});
    let road = |a: &Value, z: &Value, m: i64, q: &str| {
        json!({"type":"transfer","origin":a,"destination":z,
        "minutes":6,"meters":m,"provenance":{"quality":q,"source":"Синтетический тест","retrieved":"2025-01-02"}})
    };
    let approve = |id: &Value| json!({"type":"approve","method":"best","calculation":id,"reason":"Проверка возврата"});
    let old = c.ok(calculate.clone()).await;
    c.ok(schedule.clone()).await;
    c.post(approve(&old["calculation"]), 409).await;
    c.ok(road(yard, west, 2100, "estimate")).await;
    c.ok(calculate.clone()).await;
    let blocked = c.board().await;
    assert_eq!(blocked["calculation"]["alternatives"]["best"]["score"]["missed"], 3);
    assert_eq!(blocked["trips"][0]["conflict"], "нет проверенной подачи");
    for (a, z, m) in [
        (yard, west, 2100),
        (west, yard, 2300),
        (yard, east, 4300),
        (east, yard, 4500),
    ] {
        c.ok(road(a, z, m, "verified")).await;
    }
    let proposed = c.ok(calculate.clone()).await;
    let id = &proposed["calculation"];
    let best = c.board().await["calculation"]["alternatives"]["best"].clone();
    assert_eq!(best["score"]["missed"], 0);
    assert_eq!(best["score"]["meters"], 11000);
    assert_eq!(best["score"]["minutes"], 24);
    assert_eq!(best["rows"][0]["inbound"]["meters"], 2100);
    assert!(best["rows"][0]["homebound"].is_null());
    assert_eq!(best["rows"][2]["homebound"]["meters"], 2300);
    c.ok(approve(id)).await;
    let approved = c.board().await;
    assert_eq!(approved["plans"][1], b["plans"][0]);
    assert_eq!(approved["trips"][2]["homebound"], best["rows"][2]["homebound"]);
    c.ok(json!({"type":"event","trip":b["trips"][0]["id"],"kind":"depart","minute":420}))
        .await;
    c.post(schedule, 422).await;
    c.ok(road(yard, west, 2900, "verified")).await;
    c.ok(road(west, yard, 3300, "verified")).await;
    c.ok(calculate).await;
    let updated = c.board().await;
    assert_eq!(updated["plans"], approved["plans"]);
    let rows = &updated["calculation"]["alternatives"]["best"]["rows"];
    assert_eq!(rows[0]["inbound"], best["rows"][0]["inbound"]);
    assert_eq!(rows[2]["homebound"]["meters"], 3300);
    let archived = app
        .get(format!("/api/v1/shifts/{}/calculations/{id}", c.sid))
        .acting_as(&c.user)
        .await;
    archived.assert_ok();
    assert_eq!(archived.json()["calculation"]["alternatives"]["best"], best);
    Ok(())
}

#[laravel::test]
async fn road_versions_are_directed_dated_and_depot_scoped(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let yard = &b["stops"][0]["id"];
    let west = &b["stops"][1]["id"];
    let source = json!({"source":"Контрольный замер","retrieved":"2025-03-01","quality":"verified"});
    let mut road = json!({"type":"transfer","origin":yard,"destination":west,"minutes":7,"meters":2300,
        "provenance":source});
    for (field, invalid) in [
        ("source", " "),
        ("retrieved", "2025-02-29"),
        ("retrieved", "9999-12-31"),
        ("quality", "manual"),
    ] {
        let mut bad = road.clone();
        bad["provenance"][field] = json!(invalid);
        c.post(bad, 422).await;
    }
    let other = db::query!(
        "WITH d AS (INSERT INTO depots(name) VALUES('Другой') RETURNING id)
        INSERT INTO stops(depot_id,name) SELECT id,'Чужая' FROM d RETURNING id"
    )
    .scalar::<i64>()
    .await?
    .unwrap();
    let mut foreign = road.clone();
    foreign["destination"] = json!(other);
    c.post(foreign, 422).await;
    c.post(json!({"type":"depot_run","yard":other,"verified_only":true}), 422)
        .await;
    let original = c.sid;
    let first = c.ok(road.clone()).await;
    let sid = c.ok(json!({"type":"shift","date":"2098-01-03","copy":false})).await;
    c.sid = sid["id"].as_i64().unwrap();
    road["meters"] = json!(3100);
    c.ok(road.clone()).await;
    road["meters"] = json!(3200);
    c.ok(road).await;
    let matrix = |board: &Value, a: &Value, z: &Value| {
        board["transfers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["origin"] == *a && x["destination"] == *z)
            .unwrap()
            .clone()
    };
    let later = c.board().await;
    assert_eq!(matrix(&later, yard, west)["meters"], 3200);
    assert_eq!(matrix(&later, west, yard)["meters"], 3000);
    assert!(matrix(&later, west, yard)["provenance"].is_null());
    c.sid = original;
    let before = matrix(&c.board().await, yard, west);
    assert_eq!(before["version"], first["transfer"]["version"]);
    assert_eq!(before["meters"], 2300);
    assert_eq!(before["provenance"], source);
    Ok(())
}

#[laravel::test]
async fn coordinates_and_versioned_lines_keep_their_source(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let source = json!({"source":"Синтетический пример","retrieved":"2025-01-01","quality":"estimate"});
    let mut stop = json!({"action":"stop","stop":b["stops"][0]["id"],"code":"D","provenance":source});
    c.post(network(stop.clone()), 422).await;
    stop["latitude"] = json!(1.0);
    stop["longitude"] = json!(2.0);
    c.ok(network(stop)).await;
    let mut edition = json!({"action":"edition","line":b["lines"][0]["id"],"starts":b["date"],"ends":b["date"],
        "detour":false,"reason":"Проверка","meters":12000,"points":[],
        "geometry":{"type":"LineString","coordinates":[[2,1],[3,4]]}});
    c.post(network(edition.clone()), 422).await;
    edition["provenance"] = source.clone();
    for path in [
        json!([[2, 1]]),
        json!([[2, 1], [181, 0]]),
        json!([[2, 1], [3, 91]]),
        json!([[2, 1], [2, 1]]),
    ] {
        let mut bad = edition.clone();
        bad["geometry"]["coordinates"] = path;
        c.post(network(bad), 422).await;
    }
    c.ok(network(edition)).await;
    let b = c.board().await;
    assert_eq!(b["stops"][0]["provenance"], source);
    let stored = &b["network"]["editions"][0];
    assert_eq!(stored["provenance"], source);
    assert_eq!(stored["geometry"]["coordinates"][1][0].as_f64(), Some(3.0));
    Ok(())
}

#[laravel::test]
async fn extension_routing_freezes_distance_and_checks_offset(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let line = &b["lines"][0]["id"];
    let stop = &b["stops"][0]["id"];
    let mut location = json!({"action":"stop","stop":stop,"code":"A","latitude":100.0,"longitude":30.0});
    c.post(network(location.clone()), 422).await;
    location["latitude"] = json!(53.9);
    c.ok(network(location)).await;
    let mut edition = json!({"action":"edition","line":line,"starts":b["date"],"ends":b["date"],"detour":false,"reason":"График","meters":14000,
        "points":[{"stop":stop,"arrival":15,"departure":17,"meters":7500}]});
    c.ok(network(edition.clone())).await;
    c.post(network(edition.clone()), 422).await;
    edition["detour"] = json!(true);
    edition["meters"] = json!(16000);
    let id = c.ok(network(edition)).await["id"].clone();
    let mut trip = json!({"type":"trip","line":line,"label":"Объезд","start":600,"end":617,"demand":5,"fare":10});
    assert!(
        c.post(trip.clone(), 422)
            .await
            .to_string()
            .contains("Время рейса меньше времени объезда")
    );
    trip["end"] = json!(640);
    c.ok(trip).await;
    let b = c.board().await;
    assert_eq!(b["trips"][0]["meters"], 12500);
    assert_eq!(b["trips"][3]["meters"], 16000);
    assert_eq!(b["trips"][3]["edition_id"], id);
    assert_eq!(b["network"]["effective"][line.to_string()]["edition"], id);
    assert_eq!(b["stops"][0]["latitude"], 53.9);
    Ok(())
}

#[laravel::test]
async fn extension_purchases_and_payroll(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let purchase = c
        .ok(ledger(
            json!({"action":"purchase","part":b["parts"][0]["id"],"supplier":"Поставщик","reference":"З-1",
        "qty":10,"price":700,"due":b["date"]}),
        ))
        .await["id"]
        .clone();
    let receive = |qty: i64, r: &str| ledger(json!({"action":"receive","purchase":purchase,"qty":qty,"reference":r}));
    c.ok(receive(3, "1")).await;
    c.post(receive(3, "1"), 422).await;
    c.post(receive(8, "2"), 422).await;
    let payment =
        |amount: i64| ledger(json!({"action":"pay_supplier","purchase":purchase,"reference":"П-1","amount":amount}));
    c.post(payment(2101), 422).await;
    c.ok(payment(1400)).await;
    let updated = c.board().await;
    assert_eq!(updated["ledger"]["purchases"][0]["debt"], 700);
    assert_eq!(updated["parts"][0]["on_hand"], 6);
    let employee = &b["crews"][0]["employee_id"];
    let prepare =
        ledger(json!({"action":"prepare","employee":employee,"bonus":1000,"deduction":100,"reason":"Доплата"}));
    let hours = |start: i64| {
        office(
            json!({"action":"hours","employee":employee,"date":b["date"],"start":start,"end":start+60,"pause":0,"kind":"regular"}),
        )
    };
    let confirm = |h: Value| office(json!({"action":"approve_hours","employee":employee,"id":h["id"]}));
    let h = c.ok(hours(400)).await;
    c.post(prepare.clone(), 422).await;
    c.ok(confirm(h)).await;
    let eid = employee.as_i64().unwrap();
    db::query!("UPDATE depot_access SET employee_id={eid}").update().await?;
    c.post(prepare.clone(), 422).await;
    db::query!("UPDATE depot_access SET employee_id=NULL").update().await?;
    let sheet = c.ok(prepare.clone()).await["id"].clone();
    let h = c.ok(hours(500)).await;
    c.ok(confirm(h)).await;
    let approve = ledger(json!({"action":"approve","sheet":sheet}));
    c.post(approve.clone(), 422).await;
    assert_eq!(c.ok(prepare.clone()).await["id"], sheet);
    c.ok(approve).await;
    assert!(c.post(hours(600), 422).await.to_string().contains("закрыт"));
    c.post(prepare, 422).await;
    let pay = ledger(json!({"action":"pay","sheet":sheet,"reference":"В-1"}));
    c.ok(pay.clone()).await;
    c.post(pay.clone(), 422).await;
    let wages = &c.board().await["ledger"]["wages"][0];
    assert_eq!(wages["sheet"]["net"], wages["base"].as_i64().unwrap() + 900);
    db::query!("UPDATE depot_access SET role='stock'").update().await?;
    let warehouse = c.board().await;
    let supply = &warehouse["ledger"]["purchases"][0];
    assert_eq!(supply["received"], 3);
    assert_eq!(supply["payments"], json!([]));
    assert!(supply.get("paid").is_none() && supply.get("debt").is_none());
    assert_eq!(warehouse["ledger"]["wages"], json!([]));
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    assert_eq!(c.board().await["ledger"], json!({"purchases":[],"wages":[]}));
    c.post(pay, 403).await;
    Ok(())
}

#[laravel::test]
async fn series_checks_effective_dates_and_actual_last_departure(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let line = &b["lines"][0]["id"];
    let template = c.ok(timetable_template(line, "Ночь 47:30")).await["id"].clone();
    let mut series = json!({"type":"timetable_series","line":line,"label":"Ночь",
        "start":2850,"last_start":2879,"duration":30,"headway":30,"demand":20,"fare":100,
        "first":"2027-01-04","last":"2027-01-04","weekdays":1});
    let mut mixed = series.clone();
    mixed["start"] = json!(2820);
    c.post(mixed, 422).await;
    assert_eq!(
        db::query!("SELECT count(*) FROM timetable_templates")
            .scalar::<i64>()
            .await?,
        Some(1)
    );
    c.post(series.clone(), 422).await;
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-04","mode":"exclude"}))
        .await;
    assert_eq!(c.ok(series.clone()).await["created"], 1);
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-10","mode":"include"}))
        .await;
    series["weekdays"] = json!(64);
    series["last"] = json!("2027-01-10");
    c.post(series.clone(), 422).await;
    c.ok(json!({"type":"timetable_exception","template":template,"date":"2027-01-10","mode":"normal"}))
        .await;
    assert_eq!(c.ok(series.clone()).await["created"], 1);
    series["label"] = json!("Длинный");
    series["duration"] = json!(31);
    c.post(series, 422).await;
    assert_eq!(timetable_preview(&c).await["conflicts"], 0);
    Ok(())
}

#[laravel::test]
async fn depots_mogilev_is_separate_and_retains_source_data(app: Application) -> laravel::Result<()> {
    let c = Client::new(&app).await?;
    let old = c.board().await;
    let create = json!({"source":old["depot_id"],"name":"  Автопарк Могилёва  ","preset":"mogilev"});
    let created = app.post("/api/v1/depots").acting_as(&c.user).json(create.clone()).await;
    created.assert_ok();
    let sid = created.json()["id"].as_i64().unwrap();
    let current = format!("/api/v1/shifts/{sid}");
    let res = app.get(&current).acting_as(&c.user).await;
    res.assert_ok()
        .assert_json_path("depot", "Автопарк Могилёва")
        .assert_json_path("demo", false)
        .assert_json_path("role", "admin")
        .assert_json_count_at("stops", 329)
        .assert_json_path("network.batches.0.directions", 88)
        .assert_json_count_at("trips", 0)
        .assert_json_count_at("buses", 0)
        .assert_json_count_at("office.people", 0)
        .assert_json_count_at("office.users", 1)
        .assert_json_path("office.security.0.action", "depot_create");
    let board = res.json();
    assert_ne!(board["depot_id"], old["depot_id"]);
    let snapshot: Value = serde_json::from_str(include_str!("../database/data/mogilev-20261217.json"))?;
    assert!(board["network"]["batches"][0].get("routes").is_none());
    let batch = &board["network"]["batches"][0]["id"];
    let source = format!("/api/v1/depots/{}/network-imports/{batch}", board["depot_id"]);
    let data = app.get(&source).acting_as(&c.user).await;
    data.assert_ok();
    assert_eq!(data.json(), snapshot["routes"]);
    app.get(format!("/api/v1/depots/{}/network-imports/{batch}", old["depot_id"]))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    let preview = format!("/api/v1/depots/{}/passenger-preview/{batch}", board["depot_id"]);
    let schedule = app.get(&preview).acting_as(&c.user).await;
    schedule.assert_ok();
    let mut routes = snapshot["routes"].clone();
    for route in routes.as_array_mut().unwrap() {
        route.as_object_mut().unwrap().remove("external_id");
    }
    assert_eq!(
        schedule.json(),
        json!({"depot":board["depot"], "retrieved":snapshot["retrieved"],"routes":routes})
    );
    let stranger = User::factory().create().await?;
    app.get(&source).acting_as(&stranger).await.assert_status(404);
    app.get(&preview).acting_as(&stranger).await.assert_status(404);
    app.get(format!("/api/v1/depots/{}/passenger-preview/{batch}", old["depot_id"]))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    assert_eq!(board["office"]["users"][0]["shared"], true);
    assert!(board["office"]["users"][0]["sessions"].is_null());
    app.post("/api/v1/depots")
        .acting_as(&c.user)
        .json(create)
        .await
        .assert_status(422);
    let list = app.get("/api/v1/shifts").acting_as(&c.user).await;
    let value = list.json();
    let shifts = value.as_array().unwrap();
    assert_eq!(shifts.len(), 2);
    assert!(
        shifts
            .iter()
            .any(|s| s["id"] == sid && s["role"] == "admin" && s["depot_id"] == board["depot_id"])
    );
    app.post(format!("{current}/operations"))
        .acting_as(&c.user)
        .json(json!({"key":"other","revision":1,"command":{"type":"stop","name":"Западная"}}))
        .await
        .assert_ok();
    let after = c.board().await;
    for field in [
        "depot",
        "revision",
        "security_revision",
        "stops",
        "network",
        "trips",
        "buses",
        "parts",
        "history",
    ] {
        assert_eq!(after[field], old[field], "{field}");
    }
    Ok(())
}

#[laravel::test]
async fn depots_require_separate_active_memberships_and_admin_grants(app: Application) -> laravel::Result<()> {
    let c = Client::new(&app).await?;
    let before = c.board().await;
    let source = before["depot_id"].as_i64().unwrap();
    let other = User::factory().create().await?;
    let target = other.id as i64;
    db::query!("INSERT INTO depot_access(depot_id,user_id,role) VALUES({source},{target},'viewer')")
        .insert()
        .await?;
    let create = json!({"source":source,"name":"Ещё один парк","preset":"empty"});
    app.post("/api/v1/depots")
        .acting_as(&other)
        .json(create.clone())
        .await
        .assert_status(403);
    app.post("/api/v1/depots")
        .acting_as(&c.user)
        .json(json!({"source":source,"name":"Ошибка","preset":"copy"}))
        .await
        .assert_status(422);
    let res = app.post("/api/v1/depots").acting_as(&c.user).json(create).await;
    res.assert_ok();
    let sid = res.json()["id"].as_i64().unwrap();
    let url = format!("/api/v1/shifts/{sid}");
    let new = app.get(&url).acting_as(&c.user).await;
    new.assert_ok()
        .assert_json_count_at("stops", 0)
        .assert_json_count_at("network.batches", 0);
    let depot = new.json()["depot_id"].as_i64().unwrap();
    let grant = format!("/api/v1/depots/{depot}/members");
    let candidates = format!("/api/v1/depots/{depot}/member-candidates/{source}");
    let directory = app.get(&candidates).acting_as(&c.user).await;
    directory.assert_ok();
    assert_eq!(
        directory.json(),
        json!([{"id":target, "name":other.name, "email":other.email,
        "role":null,"enabled":null,"active":false}])
    );
    app.get(&candidates).acting_as(&other).await.assert_status(404);
    app.get(format!("/api/v1/depots/{source}/member-candidates/{source}"))
        .acting_as(&c.user)
        .await
        .assert_status(404);
    let form = json!({"source":source,"target":target,"role":"viewer"});
    let list = app.get("/api/v1/shifts").acting_as(&other).await;
    assert_eq!(list.json().as_array().unwrap().len(), 1);
    app.get(&url).acting_as(&other).await.assert_status(404);
    db::query!("UPDATE depot_access SET role='admin' WHERE user_id={target}")
        .update()
        .await?;
    app.post(&grant)
        .acting_as(&other)
        .json(json!({"source":source,"target":c.user.id,"role":"admin"}))
        .await
        .assert_status(403);
    app.post(&grant).acting_as(&c.user).json(form.clone()).await.assert_ok();
    app.post(&grant).acting_as(&c.user).json(form).await.assert_status(422);
    app.get(&candidates)
        .acting_as(&c.user)
        .await
        .assert_ok()
        .assert_json_path("0.role", "viewer")
        .assert_json_path("0.active", true);
    app.get(&candidates).acting_as(&other).await.assert_status(404);
    app.get(&url)
        .acting_as(&other)
        .await
        .assert_ok()
        .assert_json_path("role", "viewer")
        .assert_json_count_at("office.users", 0);
    app.post(format!("{url}/operations"))
        .acting_as(&other)
        .json(json!({"key":"forbidden","revision":1,"command":{"type":"stop","name":"Чужая"}}))
        .await
        .assert_status(403);
    app.post(format!("/api/v1/shifts/{}/users/{target}/password", c.sid))
        .acting_as(&c.user)
        .json(json!({"revision":before["security_revision"],"password":"denied-secret123"}))
        .await
        .assert_status(403);
    db::query!("UPDATE depot_access SET enabled=false WHERE user_id={target} AND depot_id={depot}")
        .update()
        .await?;
    app.get(&url).acting_as(&other).await.assert_status(404);
    app.get(&candidates)
        .acting_as(&c.user)
        .await
        .assert_ok()
        .assert_json_path("0.enabled", false)
        .assert_json_path("0.active", false);
    app.post(&grant)
        .acting_as(&c.user)
        .json(json!({"source":source,"target":target,"role":"admin"}))
        .await
        .assert_status(422);
    app.get(format!("/api/v1/shifts/{}", c.sid))
        .acting_as(&other)
        .await
        .assert_ok()
        .assert_json_path("role", "admin");
    let list = app.get("/api/v1/shifts").acting_as(&other).await;
    assert_eq!(list.json().as_array().unwrap().len(), 1);
    Ok(())
}

#[laravel::test]
async fn mogilev_protects_active_depot_and_requires_admin(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let old = c.board().await;
    let created = app
        .post("/api/v1/depots")
        .acting_as(&c.user)
        .json(json!({"source":old["depot_id"],"name":"Мой парк","preset":"mogilev"}))
        .await;
    created.assert_ok();
    c.sid = created.json()["id"].as_i64().unwrap();
    let staff = User::factory().create().await?;
    let uid = staff.id as i64;
    let depot = c.board().await["depot_id"].as_i64().unwrap();
    db::query!("INSERT INTO depot_access(depot_id,user_id,role) VALUES({depot},{uid},'dispatcher')")
        .insert()
        .await?;
    let populate = json!({"type":"populate_mogilev"});
    app.post(format!("/api/v1/shifts/{}/operations", c.sid))
        .acting_as(&staff)
        .json(json!({"key":"attempt","revision":1,"command":populate}))
        .await
        .assert_status(403);
    c.ok(json!({"type":"bus","number":"301","model":"203","capacity":90,"odometer":0,"norm":320}))
        .await;
    c.post(populate, 422).await;
    let board = c.board().await;
    assert_eq!(board["buses"].as_array().unwrap().len(), 1);
    assert_eq!(board["buses"][0]["number"], "301");
    assert_eq!(board["mogilev_populated"], false);
    assert_eq!(board["office"]["people"], json!([]));
    Ok(())
}

#[laravel::test]
async fn mogilev_populates_existing_depot_once(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let old = c.board().await;
    let original_sid = c.sid;
    let op = json!({"type":"populate_mogilev"});
    c.post(op.clone(), 422).await;
    let created = app
        .post("/api/v1/depots")
        .acting_as(&c.user)
        .json(json!({"source":old["depot_id"],"name":"Могилёв","preset":"mogilev"}))
        .await;
    created.assert_ok();
    c.sid = created.json()["id"].as_i64().unwrap();
    let before = c.board().await;
    let counts = c.ok(op.clone()).await;
    assert_eq!(counts["buses"], 233);
    assert_eq!(counts["staff"], 976);
    let park = before["depot_id"].as_i64().unwrap();
    assert_eq!(
        db::query!("SELECT count(*) FROM employees WHERE depot_id={park} AND record_origin='mogilev_model'")
            .scalar::<i64>()
            .await?,
        Some(976)
    );
    assert_eq!(counts["templates"], 3150);
    assert_eq!(counts["trips"], 120);
    app.post(format!("/api/v1/shifts/{}/operations", c.sid))
        .acting_as(&c.user)
        .json(json!({"key":c.seq.to_string(),"revision":1,"command":op}))
        .await
        .assert_ok()
        .assert_json_path("buses", 233);
    c.post(op, 422).await;
    let b = c.board().await;
    assert_eq!(b["mogilev_populated"], true);
    assert_eq!(
        b["network"]["batches"][0]["fingerprint"],
        before["network"]["batches"][0]["fingerprint"]
    );
    for (field, total) in [
        ("buses", 233),
        ("lines", 88),
        ("timetable", 3150),
        ("cards", 233),
        ("crews", 120),
        ("trips", 120),
        ("drivers", 500),
    ] {
        assert_eq!(b[field].as_array().unwrap().len(), total, "{field}");
    }
    assert!(
        b["trips"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["crew_id"].is_number() && t["conflict"].is_null())
    );
    assert_eq!(b["office"]["people"].as_array().unwrap().len(), 976);
    assert_eq!(b["office"]["users"].as_array().unwrap().len(), 1);
    c.ok(json!({"type":"calculate","reserve":false})).await;
    c.sid = original_sid;
    let still = c.board().await;
    for key in ["buses", "lines", "trips", "revision"] {
        assert_eq!(old[key], still[key], "{key}");
    }
    Ok(())
}

#[laravel::test]
async fn mogilev_full_preset_links_public_departures_and_model_records(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let old = c.board().await;
    let created = app
        .post("/api/v1/depots")
        .acting_as(&c.user)
        .json(json!({"source":old["depot_id"],"name":"Городской парк","preset":"mogilev_full"}))
        .await;
    created.assert_ok();
    c.sid = created.json()["id"].as_i64().unwrap();
    let b = c.board().await;
    let depot = b["depot_id"].as_i64().unwrap();
    let rows = b["plans"][0]["rows"].as_array().unwrap();
    let trips = b["trips"].as_array().unwrap();
    assert_eq!(rows.len(), 120);
    for row in rows {
        let trip = trips.iter().find(|t| t["id"] == row["trip_id"]).unwrap();
        let line = b["lines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == trip["line_id"])
            .unwrap();
        assert_eq!(row["deadhead"], 0);
        assert!(row["crew_id"].is_number() && trip["meters"].as_i64().unwrap() > 0);
        assert_eq!(trip["meters"], line["meters"]);
    }
    let roster: Value = serde_json::from_str(include_str!("../database/data/mogilev-vehicles-20261217.json"))?;
    let cards = b["cards"].as_array().unwrap();
    assert_eq!(cards.len(), 233);
    for source in roster.as_array().unwrap() {
        let card = cards.iter().find(|x| x["sourcePlate"] == source["plate"]).unwrap();
        assert_eq!(card["model"], source["model"]);
        assert_eq!(card["year"], source["year"]);
        assert!(card["vin"].is_null());
        if source["status"] != "operating" {
            assert_eq!(card["state"], "idle");
        }
    }
    let mut card = cards.iter().find(|x| x["year"].is_null()).unwrap().clone();
    let source_plate = card["sourcePlate"].take();
    let obj = card.as_object_mut().unwrap();
    for field in ["sourcePlate", "sourceStatus"] {
        obj.remove(field);
    }
    card["reason"] = json!("Изменение комплектации без VIN");
    card["wifi"] = json!(true);
    c.ok(vehicle(card.clone())).await;
    card["vin"] = json!("Y3M20300000000001");
    card["year"] = json!(2016);
    c.ok(vehicle(card.clone())).await;
    card["vin"] = Value::Null;
    c.post(vehicle(card.clone()), 422).await;
    let bus = card["bus"].as_i64().unwrap();
    let saved = db::query!("SELECT details FROM vehicle_cards WHERE bus_id={bus}")
        .scalar::<Value>()
        .await?
        .unwrap();
    assert_eq!(saved["sourcePlate"], source_plate);
    assert_eq!(saved["vin"], "Y3M20300000000001");
    let valid=db::query!("WITH source AS (
        SELECT p.line_id,minutes.value::int AS minute,bit_or(x.days) AS mask
        FROM network_imports i CROSS JOIN LATERAL jsonb_array_elements(i.routes) r
        JOIN network_promotions p ON p.external_id=r->>'external_id'
        CROSS JOIN LATERAL jsonb_to_recordset(r->'schedules') x(days int,minutes jsonb)
        CROSS JOIN LATERAL jsonb_array_elements_text(x.minutes) minutes
        WHERE i.depot_id={depot} AND p.batch=i.id GROUP BY p.line_id,minutes.value
    )
    SELECT (SELECT count(*) FROM source)=(SELECT count(*) FROM timetable_templates WHERE depot_id={depot})
        AND NOT EXISTS(SELECT FROM source s FULL JOIN (SELECT * FROM timetable_templates WHERE depot_id={depot}) t
        ON t.line_id=s.line_id AND t.start_min=s.minute AND t.weekdays=s.mask WHERE s.line_id IS NULL OR t.id IS NULL)
        AND NOT EXISTS(SELECT FROM trips t JOIN shifts sh ON t.shift_id=sh.id
            LEFT JOIN source s ON s.line_id=t.line_id AND s.minute=t.start_min
            AND s.mask & (1 << (extract(isodow FROM sh.service_date)::int-1)) <> 0
            WHERE t.depot_id={depot} AND s.line_id IS NULL)
        AND (SELECT count(*) FROM shifts WHERE depot_id={depot})=3
        AND (SELECT count(*) FROM vehicle_documents WHERE depot_id={depot})=699
        AND (SELECT count(*) FROM service_plans WHERE depot_id={depot})=233
        AND (SELECT count(*) FROM work_orders WHERE depot_id={depot} AND finished_at IS NOT NULL)=466
        AND (SELECT count(*) FROM work_orders WHERE depot_id={depot} AND finished_at IS NULL)=3
        AND NOT EXISTS(SELECT FROM work_orders a JOIN work_orders b ON a.id<b.id AND
            (a.bay_id=b.bay_id OR a.technician=b.technician) AND tsrange(a.starts,a.ends) && tsrange(b.starts,b.ends)
            WHERE a.depot_id={depot})
        AND (SELECT count(*) FROM stock_moves WHERE depot_id={depot} AND kind='consume')=466
        AND EXISTS(SELECT FROM purchase_balance WHERE depot_id={depot} AND debt>0)
        AND EXISTS(SELECT FROM payroll WHERE depot_id={depot} AND net>0 AND approved_at IS NULL)
        AND EXISTS(SELECT FROM payments p JOIN tickets k ON k.id=p.ticket_id JOIN trips t ON t.id=k.trip_id WHERE t.depot_id={depot} AND p.amount=105)
        AND EXISTS(SELECT FROM fuel_statements f JOIN shifts s ON s.id=f.shift_id WHERE s.depot_id={depot})")
        .scalar::<bool>().await?;
    assert_eq!(valid, Some(true));
    Ok(())
}

#[laravel::test]
async fn numbered_sale_checks_driver_breaks_and_blocked_previous_trips(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["trips"][0]["crew_id"];
    assert_eq!(b["trips"][2]["crew_id"], *crew);
    db::query!("UPDATE buses SET seated=20 WHERE number='103'")
        .update()
        .await?;
    c.ok(json!({"type":"availability","crew":crew,"available":395,"absent":false,"break_start":416,"break_end":430}))
        .await;
    let sale = |i: usize| json!({"type":"sell","channel":"qr","trip":b["trips"][i]["id"],"seat":1});
    c.post(sale(0), 422).await;
    c.post(sale(2), 422).await;
    let board = c.board().await;
    for i in [0, 2] {
        assert_eq!(board["trips"][i]["sold"], 0);
        assert_eq!(board["trips"][i]["pinned"], false);
    }
    c.ok(json!({"type":"availability","crew":crew,"available":395,"absent":false}))
        .await;
    // The first service is feasible on its own, but the last one cannot reach the yard.
    let yard = &b["stops"][0]["id"];
    c.ok(json!({"type":"depot_run","yard":yard,"verified_only":false}))
        .await;
    let last = &b["trips"][2]["destination"];
    assert_ne!(last, yard);
    c.ok(json!({"type":"transfer","origin":last,"destination":yard,"minutes":40,"meters":10000}))
        .await;
    c.post(sale(0), 422).await;
    assert_eq!(c.board().await["trips"][0]["pinned"], false);
    c.ok(json!({"type":"transfer","origin":last,"destination":yard,"minutes":5,"meters":1000}))
        .await;
    c.ok(sale(0)).await;
    assert_eq!(c.board().await["trips"][0]["pinned"], true);
    Ok(())
}

#[laravel::test]
async fn numbered_sale_must_not_freeze_an_unusable_assignment(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let trip = &b["trips"][0]["id"];
    db::query!("UPDATE buses SET seated=20,capacity=25 WHERE number='103'")
        .update()
        .await?;
    c.post(json!({"type":"sell","channel":"qr","trip":trip,"seat":1}), 422)
        .await;
    c.ok(json!({"type":"sell","channel":"qr","trip":trip})).await;
    let current = c.board().await;
    assert_eq!(current["trips"][0]["pinned"], false);
    assert_eq!(current["trips"][0]["sold"], 1);
    Ok(())
}

#[laravel::test]
async fn document_correction_replaces_coverage_and_keeps_history(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let crew = &b["crews"][0];
    let bus = &crew["bus_id"];
    let doc = c
        .ok(vehicle(
            json!({"action":"document","bus":bus,"kind":"Страховка","number":"А-1",
        "issued":"2000-01-01","expires":"2099-01-01","mandatory":true}),
        ))
        .await;
    let correct = |bus: &Value, expires: &str| {
        vehicle(
            json!({"action":"correct_document","bus":bus,"document":doc["id"],"expires":expires,"reason":"Опечатка в годе"}),
        )
    };
    c.post(correct(&b["crews"][1]["bus_id"], "2001-01-01"), 422).await;
    c.post(correct(bus, "1999-01-01"), 422).await;
    c.ok(correct(bus, "2001-01-01")).await;
    c.post(correct(bus, "2001-01-01"), 422).await;
    let blocked=c.post(json!({"type":"crew","bus":bus,"driver":crew["driver_id"],"location":crew["location"],"available":395,"until":540,"reserve":false}),422).await;
    assert!(blocked.to_string().contains("Страховка"), "{blocked}");
    let url = format!("/api/v1/shifts/{}/vehicles/{}", c.sid, bus);
    let response = app.get(&url).acting_as(&c.user).await;
    response
        .assert_ok()
        .assert_json_count_at("documents", 1)
        .assert_json_path("documents.0.expires", "2001-01-01")
        .assert_json_path("events.0.details.previous.expires", "2099-01-01")
        .assert_json_path("events.0.details.reason", "Опечатка в годе");
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    c.post(correct(bus, "2099-01-01"), 403).await;
    Ok(())
}

#[laravel::test]
async fn initial_commands_share_one_park(app: Application) -> laravel::Result<()> {
    let password = format!("fixture-{}", 123456);
    let initial = app
        .command("fleet:initial")
        .expects_question("Email", "initial@example.test")
        .expects_password("Пароль", password.clone());
    let alias = app
        .command("fleet:demo")
        .expects_question("Email", "alias@example.test")
        .expects_password("Пароль", password);
    let (a, b) = tokio::join!(
        std::future::IntoFuture::into_future(initial),
        std::future::IntoFuture::into_future(alias)
    );
    assert_ne!(a.exit_code(), b.exit_code());
    assert_eq!(
        db::query!("SELECT count(*) FROM depots WHERE demo")
            .scalar::<i64>()
            .await?,
        Some(1)
    );
    assert_eq!(db::query!("SELECT count(*) FROM users").scalar::<i64>().await?, Some(1));
    Ok(())
}

#[laravel::test]
async fn legacy_initial_alias_creates_the_park(app: Application) -> laravel::Result<()> {
    app.command("fleet:demo")
        .expects_question("Email", "alias@example.test")
        .expects_password("Пароль", "test-123456")
        .await
        .assert_successful();
    assert_eq!(
        db::query!("SELECT name FROM depots WHERE demo")
            .scalar::<String>()
            .await?
            .as_deref(),
        Some("Автопарк №1")
    );
    Ok(())
}

#[laravel::test]
async fn geographic_calendar_keeps_periods_and_failure_is_atomic(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let d = b["depot_id"].as_i64().unwrap();
    let uid = c.user.id as i64;
    let mut stops = geo_import("stops", "base", platforms(&b));
    stops["change"]["manifest"]["quality"] = json!("verified");
    let base = publish_geo(&mut c, stops.clone()).await;
    let mut incoming = geo_import(
        "matrix",
        "m",
        json!([{"id":"a","from":"west","to":"east","meters":4000,"seconds":600,"time_basis":"model","geometry":{"type":"LineString","coordinates":[[11,20],[12,20]]}}]),
    );
    incoming["change"]["manifest"]["quality"] = json!("verified");
    let matrix = publish_geo(&mut c, incoming).await;
    let mut future = stops.clone();
    future["change"]["manifest"]["version"] = json!("future");
    future["change"]["manifest"]["starts"] = json!("2030-01-01");
    future["change"]["manifest"]["ends"] = json!("2030-01-31");
    let next = publish_geo(&mut c, future).await;
    let periods=db::query!("SELECT to_jsonb(ARRAY(SELECT g.id FROM (VALUES (date '2029-12-31'),(date '2030-01-01'),(date '2030-01-31'),(date '2030-02-01')) v(day)
      JOIN geo_sets g ON g.depot_id={d} AND g.kind='stops' AND g.coverage @> v.day ORDER BY v.day))").scalar::<Value>().await?.unwrap();
    assert_eq!(periods, json!([base, next, next, base]));
    for day in ["2029-12-31", "2030-01-04", "2030-02-01"] {
        assert_eq!(db::query!("SELECT count(*) FROM jsonb_array_elements(road_matrix({d},{day}::text::date)) x WHERE (x->>'dataset')::bigint={matrix}").scalar::<i64>().await?,Some(1));
    }
    for key in ["direction", "geometry", "quality"] {
        let mut bad = stops.clone();
        bad["change"]["manifest"]["version"] = json!(key);
        if key == "quality" {
            bad["change"]["manifest"][key] = json!("estimate");
        } else if key == "geometry" {
            bad["change"]["features"][1][key]["coordinates"] = json!([11, 21]);
        } else {
            bad["change"]["features"][1][key] = json!("Обратное");
        }
        let id = c.ok(bad).await["dataset"].as_i64().unwrap();
        c.ok(geo_step(id, "check")).await;
        let before = db::query!("SELECT geo_catalog({d})").scalar::<Value>().await?;
        assert_eq!(
            db::query!("SELECT geo_publish({id},{uid})").scalar::<bool>().await?,
            Some(false)
        );
        assert_eq!(db::query!("SELECT geo_catalog({d})").scalar::<Value>().await?, before);
        c.post(geo_step(id, "activate"), 422).await;
        assert_eq!(db::query!("SELECT geo_catalog({d})").scalar::<Value>().await?, before);
    }
    c.ok(geo_step(matrix, "archive")).await;
    c.ok(geo_step(next, "archive")).await;
    c.post(geo_step(matrix, "restore"), 422).await;
    c.ok(geo_step(next, "restore")).await;
    c.ok(geo_step(matrix, "restore")).await;
    Ok(())
}

#[laravel::test]
async fn direct_routes_need_a_terminal_arrival_and_valid_geometry(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    publish_geo(&mut c, geo_import("stops", "p", platforms(&b))).await;
    let line=db::query!("WITH added AS (INSERT INTO lines(depot_id,code,meters) SELECT id,'DIRECT',1000 FROM depots WHERE demo RETURNING id,depot_id),
      paths AS (INSERT INTO line_stops SELECT a.depot_id,a.id,row_number() OVER(ORDER BY s.id),s.id FROM added a JOIN stops s ON s.depot_id=a.depot_id WHERE s.name IN ('Западная','Восточная'))
      SELECT id FROM added").scalar::<i64>().await?.unwrap();
    let route = geo_import(
        "routes",
        "direct",
        json!([{"id":"d","line":line,"meters":1000,"path":["west","east"],"points":[],"duration_min":14,"geometry":{"type":"LineString","coordinates":[[11,20],[12,20]]}}]),
    );
    let mut bad = route.clone();
    let mut legacy = route.clone();
    legacy["change"]["features"][0]
        .as_object_mut()
        .unwrap()
        .remove("duration_min");
    legacy["change"]["manifest"]["version"] = json!("previous");
    c.post(legacy.clone(), 422).await;
    let d = b["depot_id"].as_i64().unwrap();
    let uid = c.user.id as i64;
    let meta = &legacy["change"]["manifest"];
    let rows = &legacy["change"]["features"];
    let prior = db::query!("SELECT geo_load({d},{uid},{meta},{rows},NULL)")
        .scalar::<i64>()
        .await?
        .unwrap();
    let sha = db::query!("SELECT checksum FROM geo_sets WHERE id={prior}")
        .scalar::<String>()
        .await?
        .unwrap();
    legacy["change"]["checksum"] = json!(sha);
    assert_eq!(c.ok(legacy.clone()).await["dataset"], prior);
    // Reconstruct a published pre-duration record without altering its members.
    db::query!(
        "UPDATE geo_sets SET state='active',coverage=datemultirange(daterange(starts,ends,'[]')) WHERE id={prior}"
    )
    .update()
    .await?;
    c.ok(geo_step(prior, "archive")).await;
    c.post(geo_step(prior, "restore"), 422).await;
    assert_eq!(
        db::query!(
            "SELECT checksum={sha} AND state='archived' AND isempty(coverage)
         AND geo_issues(id)<>'[]'::jsonb FROM geo_sets WHERE id={prior}"
        )
        .scalar::<bool>()
        .await?,
        Some(true)
    );
    assert_eq!(c.ok(legacy.clone()).await["dataset"], prior);
    legacy["change"]["features"][0]["meters"] = json!(888);
    c.post(legacy, 422).await;
    bad["change"]["features"][0]["duration_min"] = Value::Null;
    c.post(bad, 422).await;
    publish_geo(&mut c, route).await;
    assert_eq!(db::query!("SELECT last_offset=0 AND duration_min=14 AND route_fits(line_id,current_date,14) AND NOT route_fits(line_id,current_date,13) FROM route_editions WHERE line_id={line}").scalar::<bool>().await?,Some(true));
    for g in [
        json!({}),
        json!({"coordinates":[[11,20],[12,20]]}),
        json!({"type":"LineString"}),
        json!({"type":"LineString","coordinates":[[11,20],[11,20]]}),
        json!({"type":"LineString","coordinates":[[11,91],[12,20]]}),
        json!({"type":"LineString","coordinates":[[11,"20"],[12,20]]}),
    ] {
        assert_eq!(
            db::query!("SELECT geo_shape_valid({g},'LineString')")
                .scalar::<bool>()
                .await?,
            Some(false)
        );
    }
    db::transaction(async |tx| {
        tx.query(
            "DO $$ BEGIN
          BEGIN UPDATE route_editions SET geometry='{}'; RAISE EXCEPTION 'invalid geometry accepted';
          EXCEPTION WHEN check_violation THEN NULL; END;
          BEGIN UPDATE geo_objects SET body='{}'; RAISE EXCEPTION 'immutable data changed';
          EXCEPTION WHEN check_violation THEN NULL; END;
        END $$",
        )
        .unprepared()
        .await?;
        Ok(())
    })
    .await
}

#[laravel::test]
async fn large_geodata_upload_is_order_independent_atomic_and_repeatable(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let mut cmd = geo_import("stops", "large", platforms(&b));
    cmd["change"]["features"][0]["comment"] = json!("я".repeat(780000));
    db::query!("UPDATE depot_access SET role='viewer'").update().await?;
    c.post(cmd.clone(), 403).await;
    db::query!("UPDATE depot_access SET role='admin'").update().await?;
    c.post(cmd.clone(), 422).await;
    let mut data = cmd["change"].take();
    data.as_object_mut().unwrap().remove("action");
    let payload = data.to_string();
    async fn digest(s: &str) -> String {
        db::query!("SELECT encode(sha256(convert_to({s},'UTF8')),'hex')")
            .scalar::<String>()
            .await
            .unwrap()
            .unwrap()
    }
    let bundle = digest(&payload).await;
    let complete = json!({"type":"dataset","change":{"action":"complete","bundle":bundle}});
    let mut parts = vec![];
    let mut tail = payload.as_str();
    while !tail.is_empty() {
        let (chunk, rest) = tail.split_at(tail.floor_char_boundary(550000));
        parts.push(chunk);
        tail = rest;
    }
    let status_path = format!("/api/v1/shifts/{}/uploads/{bundle}", c.sid);
    let mut receipts = json!({});
    let other = User::factory().create().await?;
    let uid = other.id as i64;
    let sid = c.sid;
    app.get(&status_path).acting_as(&other).await.assert_status(404);
    db::query!(
        "INSERT INTO depot_access(depot_id,user_id,role) SELECT depot_id,{uid},'admin' FROM shifts WHERE id={sid}"
    )
    .insert()
    .await?;
    for (i, chunk) in parts.iter().enumerate().rev() {
        let item = json!({"type":"dataset","change":{"action":"upload","bundle":bundle,"total":parts.len(),"part":i+1,"chunk":chunk,"signature":digest(chunk).await}});
        if i == 1 {
            let mut bad = item.clone();
            bad["change"]["signature"] = json!("invalid");
            c.post(bad, 422).await;
        }
        c.ok(item.clone()).await;
        c.ok(item).await;
        receipts[(i + 1).to_string()] = json!(digest(chunk).await);
        assert_eq!(
            app.get(&status_path).acting_as(&c.user).await.json(),
            json!({"parts":receipts,"total":parts.len(),"dataset":null})
        );
        assert_eq!(
            app.get(&status_path).acting_as(&other).await.json(),
            json!({"parts":{},"total":null,"dataset":null})
        );
        if i > 0 {
            c.post(complete.clone(), 422).await;
            assert_eq!(
                db::query!("SELECT count(*) FROM geo_sets").scalar::<i64>().await?,
                Some(0)
            );
        }
    }
    let id = c.ok(complete.clone()).await["dataset"].as_i64().unwrap();
    assert_eq!(c.ok(complete).await["dataset"], id);
    assert_eq!(
        app.get(&status_path).acting_as(&c.user).await.json(),
        json!({"parts":{},"total":parts.len(),"dataset":id})
    );
    let mut again = json!({"type":"dataset","change":{"action":"upload","bundle":bundle,"total":parts.len(),"part":1,"chunk":parts[0],"signature":digest(parts[0]).await}});
    c.ok(again.clone()).await;
    again["change"]["total"] = json!(parts.len() + 1);
    c.post(again.clone(), 422).await;
    again["change"]["total"] = json!(parts.len());
    again["change"]["chunk"] = json!("changed");
    c.post(again.clone(), 422).await;
    again["change"]["signature"] = json!(digest("changed").await);
    c.post(again, 422).await;
    c.post(
        json!({"type":"dataset","change":{"action":"discard","bundle":bundle}}),
        422,
    )
    .await;
    assert_eq!(
        db::query!("SELECT count(*) FROM geo_parts").scalar::<i64>().await?,
        Some(0)
    );
    assert_eq!(
        db::query!("SELECT count(*) FROM operations WHERE payload->'change'->'chunk' IS NOT NULL")
            .scalar::<i64>()
            .await?,
        Some(0)
    );
    c.post(geo_step(id, "activate"), 422).await;
    c.ok(geo_step(id, "check")).await;
    c.ok(geo_step(id, "activate")).await;
    Ok(())
}

#[laravel::test]
async fn expired_parts_are_revalidated_even_for_an_old_key(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let payload = geo_import("stops", "renew", platforms(&c.board().await));
    let mut data = payload["change"].clone();
    data.as_object_mut().unwrap().remove("action");
    let chunk = data.to_string();
    let bundle = db::query!("SELECT encode(sha256(convert_to({chunk},'UTF8')),'hex')")
        .scalar::<String>()
        .await?
        .unwrap();
    let part = json!({"type":"dataset","change":{"action":"upload","bundle":bundle,"part":1,"total":1,"chunk":chunk,"signature":bundle}});
    let done = json!({"type":"dataset","change":{"action":"complete","bundle":bundle}});
    c.ok(part.clone()).await;
    let key = c.seq;
    assert_eq!(c.board().await["uploads"][0]["received"], 1);
    db::query!("UPDATE geo_uploads SET touched=now()-interval '25 hours'")
        .update()
        .await?;
    assert_eq!(c.board().await["uploads"], json!([]));
    let status_path = format!("/api/v1/shifts/{}/uploads/{bundle}", c.sid);
    assert_eq!(
        app.get(&status_path).acting_as(&c.user).await.json(),
        json!({"parts":{},"total":null,"dataset":null})
    );
    c.post(done.clone(), 422).await;
    let retry = json!({"key":key.to_string(),"revision":c.rev,"command":part});
    let path = format!("/api/v1/shifts/{}/operations", c.sid);
    app.post(path.as_str())
        .acting_as(&c.user)
        .json(retry.clone())
        .await
        .assert_ok();
    assert_eq!(c.board().await["uploads"][0]["bundle"], bundle);
    c.ok(json!({"type":"dataset","change":{"action":"discard","bundle":bundle}}))
        .await;
    assert_eq!(c.board().await["uploads"], json!([]));
    app.post(path.as_str()).acting_as(&c.user).json(retry).await.assert_ok();
    c.ok(done).await;
    assert_eq!(c.board().await["uploads"], json!([]));
    Ok(())
}

#[laravel::test]
async fn publication_respects_detour_boundaries_and_partial_schedule_replacement(
    app: Application,
) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    publish_geo(&mut c, geo_import("stops", "p", platforms(&b))).await;
    let line=db::query!("WITH added AS (INSERT INTO lines(depot_id,code,meters) SELECT id,'DIRECT',1000 FROM depots WHERE demo RETURNING id,depot_id),
      paths AS (INSERT INTO line_stops SELECT a.depot_id,a.id,row_number() OVER(ORDER BY s.id),s.id FROM added a JOIN stops s ON s.depot_id=a.depot_id WHERE s.name IN ('Западная','Восточная'))
      SELECT id FROM added").scalar::<i64>().await?.unwrap();
    let route = geo_import(
        "routes",
        "direct",
        json!([{"id":"d","line":line,"meters":1000,"path":["west","east"],"points":[],"duration_min":40,"geometry":{"type":"LineString","coordinates":[[11,20],[12,20]]}}]),
    );

    let d = b["depot_id"].as_i64().unwrap();
    let uid = c.user.id as i64;
    publish_geo(&mut c, route.clone()).await;
    db::query!("INSERT INTO route_editions(depot_id,line_id,actor,starts,ends,detour,reason,meters,points,last_offset,duration_min)
        VALUES({d},{line},{uid},'2027-01-04','2027-01-04',true,'Объезд',900,'[]',0,20)").insert().await?;
    let schedule = |version: &str, first: &str, last: &str, mask: i32, label: &str, duration: i32| {
        let mut pack = geo_import(
            "schedules",
            version,
            json!([{"id":"s","label":label,"line":line,"start":500,"end":500+duration,"weekdays":mask,"demand":2,"fare":10}]),
        );
        pack["change"]["manifest"]["starts"] = json!(first);
        pack["change"]["manifest"]["ends"] = json!(last);
        pack
    };
    let monday = publish_geo(&mut c, schedule("mon", "2027-01-04", "2027-01-05", 1, "A 08:20", 30)).await;
    assert_eq!(
        db::query!(
            "SELECT route_fits({line},'2027-01-04',30) AND NOT route_fits({line},'2027-01-05',30)
        AND timetable_preview({d},'2027-01-04','2027-01-05',{line})->>'new'='1'"
        )
        .scalar::<bool>()
        .await?,
        Some(true)
    );
    let wrong = c
        .ok(schedule("both", "2027-01-04", "2027-01-05", 3, "A 08:20", 30))
        .await["dataset"]
        .as_i64()
        .unwrap();
    c.ok(geo_step(wrong, "check")).await;
    c.post(geo_step(wrong, "activate"), 422).await;
    assert_eq!(
        db::query!("SELECT state='active' FROM geo_sets WHERE id={monday}")
            .scalar::<bool>()
            .await?,
        Some(true)
    );
    let full = publish_geo(&mut c, schedule("full", "2027-01-01", "2027-01-31", 127, "A 08:20", 40)).await;
    let mid = publish_geo(&mut c, schedule("mid", "2027-01-10", "2027-01-20", 127, "B", 40)).await;
    let series = |day: &str| json!({"type":"timetable_series","line":line,"label":"A","start":500,"last_start":500,"duration":40,"headway":20,"demand":2,"fare":10,"first":day,"last":day,"weekdays":127});
    c.post(series("2027-01-09"), 422).await;
    c.post(series("2027-01-21"), 422).await;
    c.ok(series("2027-01-15")).await;
    c.ok(geo_step(mid, "archive")).await;
    c.post(series("2027-01-15"), 422).await;
    c.ok(geo_step(mid, "restore")).await;
    assert_eq!(
        db::query!("SELECT count(*) FROM geo_sets g,unnest(g.coverage) w WHERE id={full}")
            .scalar::<i64>()
            .await?,
        Some(2)
    );
    let mut duplicate = schedule("dup", "2027-01-01", "2027-01-31", 127, "repeat", 40);
    let mut second = duplicate["change"]["features"][0].clone();
    second["id"] = json!("second");
    duplicate["change"]["features"].as_array_mut().unwrap().push(second);
    let id = c.ok(duplicate).await["dataset"].as_i64().unwrap();
    assert_eq!(c.ok(geo_step(id, "check")).await["issues"].as_array().unwrap().len(), 1);
    Ok(())
}

#[laravel::test]
async fn public_stop_candidates_preserve_observations_without_publication(app: Application) -> laravel::Result<()> {
    let (user, sid) = setup().await?;
    let places =
        json!([{"id":"node/77","kind":"stop","name":"Площадь","date":"2026-01-02T00:00:00Z","points":[[27,53]]}]);
    for expected in [1, 0] {
        let added = db::query!("SELECT geo_cache_osm_stops(depot_id,{places}::jsonb) FROM shifts WHERE id={sid}")
            .scalar::<i32>()
            .await?;
        assert_eq!(added, Some(expected));
    }
    let received =
        db::query!("SELECT to_char(received_at AT TIME ZONE 'UTC','YYYY-MM-DD') FROM geo_osm_stops WHERE node_id=77")
            .scalar::<String>()
            .await?
            .unwrap();
    app.get(format!("/api/v1/shifts/{sid}/osm-stops"))
        .acting_as(&user)
        .await
        .assert_ok()
        .assert_json_path("0.id", "node/77")
        .assert_json_path("0.date", "2026-01-02T00:00:00Z")
        .assert_json_path("0.received", received)
        .assert_json_path("0.points.0.0", 27);
    db::transaction(async |tx| {
        tx.query(
            r#"DO $$ DECLARE bad jsonb; d bigint; item jsonb; BEGIN
            SELECT min(id) INTO d FROM depots;
            item := '{"id":"node/78","kind":"stop","name":"A","date":"2026-01-02T00:00:00Z","points":[[27,53]]}';
            FOR bad IN SELECT value FROM jsonb_array_elements(
              '[{"points":{}},{"points":null},{"points":[[181,0]]},{"date":"2026-02-29T00:00:00Z"},
                {"date":"2026-01-01T24:00:00Z"},{"id":"node/9999999999999999999999"}]') LOOP
              BEGIN
                PERFORM geo_cache_osm_stops(d,jsonb_build_array(item,item||bad));
                RAISE EXCEPTION 'invalid observation accepted';
              EXCEPTION WHEN check_violation THEN
                IF bad ? 'id' AND SQLERRM NOT LIKE '%идентификатор%' THEN RAISE; END IF;
              END;
            END LOOP;
            IF EXISTS (SELECT FROM geo_osm_stops WHERE node_id=78) THEN RAISE EXCEPTION 'partial insert'; END IF;
            END $$"#,
        )
        .unprepared()
        .await?;
        Ok(())
    })
    .await?;
    let count = db::query!("SELECT count(*) FROM geo_verified_platforms")
        .scalar::<i64>()
        .await?;
    assert_eq!(count, Some(0));
    Ok(())
}

#[laravel::test]
async fn merged_platforms_must_preserve_the_service_day_base(app: Application) -> laravel::Result<()> {
    let mut c = Client::new(&app).await?;
    let b = c.board().await;
    let points = platforms(&b);
    let first = publish_geo(&mut c, geo_import("stops", "base", points.clone())).await;
    let current = c.board().await;
    let mut partial = geo_import("stops", "partial", json!([points[0]]));
    let m = &mut partial["change"]["manifest"];
    m["starts"] = current["date"].clone();
    m["ends"] = current["date"].clone();
    m["routing"] = json!({"platform_merge":1,"depot":current["depot_id"]});
    m["parent"] = json!({"version":"base","checksum":current["datasets"][0]["checksum"]});
    c.post(partial.clone(), 422).await;
    partial["change"]["features"] = points.clone();
    partial["change"]["features"][0]["direction"] = json!("Изменено");
    c.post(partial.clone(), 422).await;
    partial["change"]["features"] = points.clone();
    let sid = c.sid;
    let received = db::query!(
        "INSERT INTO geo_osm_stops(depot_id,node_id,observed_at,name,geometry)
        SELECT depot_id,99,'2025-01-01 10:00+00','Парк',jsonb_build_object('type','Point','coordinates',ARRAY[30,53])
        FROM shifts WHERE id={sid} RETURNING to_char(received_at AT TIME ZONE 'UTC','YYYY-MM-DD')"
    )
    .scalar::<String>()
    .await?
    .unwrap();
    let l = &current["lines"][0];
    partial["change"]["manifest"]["retrieved"] = json!(received);
    partial["change"]["features"].as_array_mut().unwrap().push(json!({
        "id":"new","stop":l["path"][0],"direction":"К вокзалу","line":l["id"],"ordinal":1,
        "observation":{"id":"node/99","at":"2025-01-01T10:00:00Z","received":received,"name":"Парк"},
        "geometry":{"type":"Point","coordinates":[30,53]}}));
    let mut forged = partial.clone();
    forged["change"]["manifest"]["retrieved"] = json!("2024-01-01");
    c.post(forged, 422).await;
    let mut missing = partial.clone();
    missing["change"]["features"].as_array_mut().unwrap().remove(0);
    c.post(missing, 422).await;
    let mut stale = partial.clone();
    stale["change"]["manifest"]["parent"]["checksum"] = json!("stale");
    c.post(stale, 422).await;
    let mut wrong = partial.clone();
    wrong["change"]["features"][4]["ordinal"] = json!(999);
    c.post(wrong, 422).await;
    assert_eq!(c.board().await["datasets"][0]["id"], first);
    let id = c.ok(partial.clone()).await["dataset"].as_i64().unwrap();
    assert_eq!(c.ok(geo_step(id, "check")).await["issues"], json!([]));
    let other = publish_geo(&mut c, geo_import("stops", "replacement", points)).await;
    c.post(geo_step(id, "activate"), 422).await;
    assert_eq!(c.ok(partial).await["dataset"], id);
    assert_eq!(c.board().await["datasets"][0]["id"], other);
    Ok(())
}

#[laravel::test]
async fn calendar_pages_are_depot_scoped_and_sorted(app: Application)->laravel::Result<()>{
    let mut c=timetable_client(&app).await?;
    let b=c.board().await;
    for label in ["Рейс Ёлка 2","Рейс Ёлка 1","Другой"]{
        c.ok(timetable_template(&b["lines"][0]["id"],label)).await;
    }
    let url=format!("/api/v1/shifts/{}/templates?q=%D0%B5%D0%BB%D0%BA%D0%B0&sort=label&limit=1&offset=1",c.sid);
    app.get(url.clone()).acting_as(&c.user).await.assert_ok().assert_json_path("total",2).assert_json_path("rows.0.label","Рейс Ёлка 2");
    let other=User::factory().create().await?;
    app.get(url).acting_as(&other).await.assert_status(404);
    app.get(format!("/api/v1/shifts/{}/templates?sort=nope",c.sid)).acting_as(&c.user).await.assert_status(422);
    app.get(format!("/api/v1/shifts/{}?paged=true",c.sid)).acting_as(&c.user).await.assert_ok().assert_json_path("timetable",json!([])).assert_json_path("paged",true);
    Ok(())
}
