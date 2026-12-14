use std::{
    env,
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use redis::{Client, aio::MultiplexedConnection};
use serde_json::Value;
use tokio::{
    sync::Mutex,
    time::{Instant, timeout, timeout_at},
};

use crate::{cache_key, database::Reply};

const BUDGET: Duration = Duration::from_millis(100);
const COALESCE_BUDGET: Duration = Duration::from_millis(80);
const RETRY_DELAY: Duration = Duration::from_secs(2);
const MAX_BODY_BYTES: usize = 256 * 1024;

#[derive(Clone)]
pub struct Cache(Option<Arc<RedisCache>>);

struct RedisCache {
    client: Client,
    session: Mutex<Session>,
    stripes: [Mutex<()>; 64],
}

#[derive(Default)]
struct Session {
    connection: Option<Arc<MultiplexedConnection>>,
    next_retry: Option<Instant>,
}

impl Cache {
    pub fn from_env() -> Self {
        let config = env::var("REDIS_URL").ok().filter(|url| !url.is_empty());
        Self(config.and_then(|url| {
            let uri = match reqwest::Url::parse(&url) {
                Ok(uri) if matches!(uri.scheme(), "redis" | "rediss")
                    && uri.has_host()
                    && uri.query().is_none()
                    && uri.fragment().is_none() => uri,
                _ => {
                    tracing::warn!("Redis cache disabled: REDIS_URL is invalid (expected redis:// or rediss://)");
                    return None;
                }
            };
            match Client::open(uri.as_str()) {
                Ok(client) => Some(Arc::new(RedisCache {
                    client,
                    session: Mutex::new(Session::default()),
                    stripes: std::array::from_fn(|_| Mutex::new(())),
                })),
                Err(_) => {
                    tracing::warn!("Redis cache disabled: REDIS_URL is invalid (expected redis:// or rediss://)");
                    None
                }
            }
        }))
    }

    pub async fn read<F, Fut, E>(
        &self,
        action: &str,
        input: &str,
        load: F,
    ) -> Result<(Reply, &'static str), E>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<Reply, E>>,
    {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let Some(redis) = &self.0 else {
            return Ok((load().await?, "BYPASS"));
        };
        let Some(key) = cache_key::build(action, input, now.as_secs() / 86_400) else {
            return Ok((load().await?, "BYPASS"));
        };
        match redis.get(action, &key).await {
            Err(()) => return Ok((load().await?, "BYPASS")),
            Ok(Some(body)) => return Ok((Reply { status: 200, body }, "HIT")),
            Ok(None) => {}
        }

        // Each process coalesces likely concurrent misses without holding an
        // unbounded per-filter map. Queueing never becomes a request dependency.
        let mut hash = DefaultHasher::new();
        key.hash(&mut hash);
        let stripe = &redis.stripes[hash.finish() as usize % redis.stripes.len()];
        let Ok(_guard) = timeout(COALESCE_BUDGET, stripe.lock()).await else {
            return Ok((load().await?, "BYPASS"));
        };
        match redis.get(action, &key).await {
            Err(()) => return Ok((load().await?, "BYPASS")),
            Ok(Some(body)) => return Ok((Reply { status: 200, body }, "HIT")),
            Ok(None) => {}
        }
        let fresh = load().await?;
        if fresh.status == 200 && cacheable(action, &fresh.body) {
            let nanos = now.subsec_nanos() as u64;
            let seconds = if action == "catalog" {
                55 + nanos % 11
            } else {
                4 + nanos % 3
            };
            redis.set(&key, &fresh.body, seconds).await;
        }
        Ok((fresh, "MISS"))
    }
}

impl RedisCache {
    async fn connection(&self) -> Result<Arc<MultiplexedConnection>, ()> {
        let mut session = self.session.lock().await;
        if let Some(connection) = &session.connection {
            return Ok(connection.clone());
        }
        if session
            .next_retry
            .is_some_and(|retry| retry > Instant::now())
        {
            return Err(());
        }
        session.next_retry = Some(Instant::now() + RETRY_DELAY);
        let connection = self
            .client
            .get_multiplexed_async_connection()
            .await
            .map_err(|_| ())?;
        let shared = Arc::new(connection);
        session.connection = Some(shared.clone());
        Ok(shared)
    }

    async fn command<T: redis::FromRedisValue>(&self, cmd: &redis::Cmd) -> Result<T, ()> {
        let deadline = Instant::now() + BUDGET;
        let shared = timeout_at(deadline, self.connection())
            .await
            .map_err(|_| ())??;
        let mut connection = (*shared).clone();
        let response = timeout_at(deadline, cmd.query_async(&mut connection)).await;
        match response {
            Ok(Ok(value)) => Ok(value),
            _ => {
                if let Ok(mut session) = self.session.try_lock()
                    && session
                        .connection
                        .as_ref()
                        .is_some_and(|old| Arc::ptr_eq(old, &shared))
                {
                    session.connection = None;
                    session.next_retry = Some(Instant::now() + RETRY_DELAY);
                }
                Err(())
            }
        }
    }

    async fn get(&self, action: &str, key: &str) -> Result<Option<String>, ()> {
        let body: Option<String> = self.command(redis::cmd("GET").arg(key)).await?;
        Ok(body.filter(|text| cacheable(action, text)))
    }

    async fn set(&self, key: &str, body: &str, seconds: u64) {
        let _: Result<(), ()> = self
            .command(redis::cmd("SET").arg(key).arg(body).arg("EX").arg(seconds))
            .await;
    }
}

fn cacheable(action: &str, body: &str) -> bool {
    if body.len() > MAX_BODY_BYTES {
        return false;
    }
    let Ok(payload) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    payload.is_object()
        && payload.get("error").is_none()
        && payload.get("rooms").is_some_and(Value::is_array)
        && (action != "catalog"
            || payload.get("cities").is_some_and(Value::is_array)
                && payload.get("countries").is_some_and(Value::is_array))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn only_valid_bounded_success_shape_is_cacheable() {
        assert!(cacheable("search", r#"{ "rooms": [] }"#));
        assert!(!cacheable("catalog", r#"{ "rooms": [] }"#));
        assert!(!cacheable(
            "search",
            r#"{ "error": "invalid", "rooms": [] }"#
        ));
        assert!(!cacheable("search", &"x".repeat(MAX_BODY_BYTES + 1)));
    }

    #[tokio::test]
    async fn optional_live_redis_integration() {
        if env::var("REDIS_URL").is_err() {
            return;
        }
        let cache = Cache::from_env();
        let body = r#"{ "rooms": [{"id":101}] }"#;
        let input = format!(
            r#"{{"checkIn":"2026-12-24","checkOut":"2026-12-27","guests":2,"q":"rust-cache-smoke-{}"}}"#,
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        );
        let hits = AtomicUsize::new(0);
        let load = || async {
            hits.fetch_add(1, Ordering::SeqCst);
            Ok::<_, ()>(Reply {
                status: 200,
                body: body.to_owned(),
            })
        };
        let (first, state) = cache.read("search", &input, load).await.unwrap();
        assert_eq!(state, "MISS");
        assert_eq!(first.body, body);
        let (second, state) = cache.read("search", &input, load).await.unwrap();
        assert_eq!(state, "HIT");
        assert_eq!(second.body, body);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(cache.read("quote", &input, load).await.unwrap().1, "BYPASS");
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        let error_input = input.replace(r#""guests":2"#, r#""guests":0"#);
        let errors = AtomicUsize::new(0);
        let reject = || async {
            errors.fetch_add(1, Ordering::SeqCst);
            Ok::<_, ()>(Reply {
                status: 400,
                body: r#"{"error":"Choose a guest count."}"#.into(),
            })
        };
        let _ = cache.read("search", &error_input, reject).await.unwrap();
        let _ = cache.read("search", &error_input, reject).await.unwrap();
        assert_eq!(errors.load(Ordering::SeqCst), 2);

        if let Ok(shared) = env::var("BOOKING_CACHE_CROSS_FIXTURE") {
            let (response, state) = cache.read("search", &shared, load).await.unwrap();
            assert_eq!(state, "HIT");
            assert_eq!(response.body, r#"{ "rooms": [{"id":321}] }"#);
        }
    }

    #[tokio::test]
    async fn redis_unreachable_falls_back_to_database() {
        let cache = Cache(Some(Arc::new(RedisCache {
            client: Client::open("redis://127.0.0.1:1/").unwrap(),
            session: Mutex::new(Session::default()),
            stripes: std::array::from_fn(|_| Mutex::new(())),
        })));
        let reply = cache
            .read("catalog", "{}", || async {
                Ok::<_, ()>(Reply {
                    status: 200,
                    body: r#"{"rooms":[],"cities":[],"countries":[]}"#.into(),
                })
            })
            .await
            .unwrap();
        assert_eq!(reply.1, "BYPASS");
        assert_eq!(reply.0.status, 200);
    }
}
