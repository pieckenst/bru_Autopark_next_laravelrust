use laravel::auth::{Authenticatable, RememberToken};
use laravel::hash::PasswordHash;
use laravel::model::{Faker, IntoCreate, create, factory, model};
use laravel::time::Timestamp;

#[model]
#[derive(Authenticatable)]
pub struct User {
    pub id: u64,
    pub name: String,
    pub email: String,
    pub email_verified_at: Option<Timestamp>,
    #[serde(skip)]
    pub password: PasswordHash,
    #[serde(skip)]
    pub remember_token: Option<RememberToken>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[factory(User)]
pub struct UserFactory;

impl UserFactory {
    fn definition(fake: &mut Faker) -> impl IntoCreate<User> {
        create!(User {
            name: fake.name(),
            email: fake.unique().email(),
            email_verified_at: laravel::now(),
            password: "password",
        })
    }

    pub fn unverified(self) -> Self {
        self.state(|user, _| user.email_verified_at(None::<Timestamp>))
    }
}

pub(crate) fn valid_address(email: &str) -> bool {
    email.len() <= 200 && laravel_http::validation::valid_email(email)
}

pub(crate) fn valid_secret(value: &str) -> bool {
    value.len() <= 72 && value.chars().count() >= 10
}

/// Serialize account creation across web, console and demo entry points.
pub(crate) async fn reserve_email(email: &str) -> laravel::Result<()> {
    use laravel::db;
    db::query!("SELECT pg_advisory_xact_lock(hashtextextended(lower({email}),0))")
        .select()
        .await?;
    if db::query!("SELECT id FROM users WHERE lower(email)=lower({email})")
        .scalar::<i64>()
        .await?
        .is_some()
    {
        laravel::abort!(422, "Эта почта уже зарегистрирована")
    }
    Ok(())
}
