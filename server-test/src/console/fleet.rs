use crate::models::User;
use laravel::console::{Console, command};
use laravel::{db, model::create};

async fn credentials(console: &mut Console) -> laravel::Result<(String, String)> {
    let email = console
        .ask("Email")
        .required(true)
        .validate(|s: &String| {
            if crate::models::valid_address(&s.trim().to_lowercase()) {
                Ok(())
            } else {
                Err("Укажи адрес почты")
            }
        })
        .await?
        .trim()
        .to_lowercase();
    let password = console
        .password("Пароль")
        .required(true)
        .validate(|s: &String| {
            if crate::models::valid_secret(s) {
                Ok(())
            } else {
                Err("Минимум 10 символов, максимум 72 байта")
            }
        })
        .await?;
    Ok((email, password))
}

/// Создать парк с начальным набором записей и его администратора
#[command("fleet:initial", alias = "fleet:demo")]
pub async fn initial(console: &mut Console) -> laravel::Result<()> {
    let (email, password) = credentials(console).await?;
    crate::seeders::demo(&email, &password).await?;
    console.success("Автопарк создан. Начальный набор записей загружен. Исходные сведения смоделированы.");
    Ok(())
}

/// Добавить сотрудника в существующий парк
#[command("fleet:user")]
pub async fn user(console: &mut Console) -> laravel::Result<()> {
    let depot = console.ask("Название парка").required(true).await?;
    let d = db::query!("SELECT id FROM depots WHERE name={depot}")
        .scalar::<i64>()
        .await?
        .ok_or_else(|| std::io::Error::other("Парк не найден"))?;
    let name = console.ask("Имя сотрудника").required(true).await?;
    let role = console
        .choice(
            "Роль",
            [
                "dispatcher",
                "mechanic",
                "stock",
                "cashier",
                "viewer",
                "hr",
                "supervisor",
                "finance",
                "employee",
                "admin",
            ],
        )
        .await?;
    let (email, password) = credentials(console).await?;
    db::transaction(async |_| {
        crate::models::reserve_email(&email).await?;
        let user = create!(User {
            name: &name,
            email: &email,
            password: &password
        })
        .await?;
        let id = user.id as i64;
        db::query!("INSERT INTO depot_access(depot_id,user_id,role) VALUES({d},{id},{role})")
            .insert()
            .await?;
        Ok(())
    })
    .await?;
    console.success("Сотрудник добавлен");
    Ok(())
}

/// Создать чистый парк, первую смену и учётную запись администратора
#[command("fleet:init")]
pub async fn init(console: &mut Console) -> laravel::Result<()> {
    let depot = console.ask("Название парка").required(true).await?;
    let name = console.ask("Имя администратора").required(true).await?;
    let (email, password) = credentials(console).await?;
    db::transaction(async |_| {
        crate::models::reserve_email(&email).await?;
        let user = create!(User {
            name: &name,
            email: &email,
            password: &password
        })
        .await?;
        let id = user.id as i64;
        db::query!(
            "WITH d AS (INSERT INTO depots(name) VALUES({depot}) RETURNING id),
          granting AS (INSERT INTO depot_access SELECT id,{id},'admin' FROM d)
          INSERT INTO shifts(depot_id,service_date) SELECT id,current_date FROM d"
        )
        .insert()
        .await?;
        Ok(())
    })
    .await?;
    console.success("Парк создан. Добавь остановки, маршруты и экипажи.");
    Ok(())
}

/// Заполнить кадровый реестр парка, созданного командой fleet:initial
#[command("fleet:people")]
pub async fn people(console: &mut Console) -> laravel::Result<()> {
    crate::seeders::people().await?;
    console.success("Начальные записи кадрового реестра готовы. Повторный запуск не добавляет дубликатов.");
    Ok(())
}
