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
        if status == 200 && command["type"] != "calculate" {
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
    let blocked = input.solve(false, 10000);
    assert!(!blocked.limited && blocked.best.is_none());
    input.trips[0].pinned = false;
    let limited = input.solve(false, 0);
    assert!(limited.limited);
    assert_eq!(limited.best.unwrap().score.missed, 1);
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
    c.ok(request(1)).await;
    let failed = c.board().await;
    assert!(failed["calculation"]["alternatives"]["best"].is_null());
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
