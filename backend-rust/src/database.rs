use std::{error::Error, sync::Arc, time::Duration};

use tiberius::{Client, Config};
use tokio::{
    net::TcpStream,
    sync::{Mutex, Semaphore},
    time::{Instant, timeout},
};
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

type DbClient = Client<Compat<TcpStream>>;
pub(crate) type DbError = Box<dyn Error + Send + Sync>;
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(2);
const QUERY_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone)]
pub struct Database(Arc<Pool>);

struct Pool {
    config: Config,
    permits: Semaphore,
    idle: Mutex<Vec<(Instant, DbClient)>>,
}

pub struct Reply {
    pub status: i32,
    pub body: String,
}

impl Database {
    pub fn new(ado: &str, limit: usize) -> Result<Self, DbError> {
        let config =
            Config::from_ado_string(ado).map_err(|_| "invalid SQL Server connection string")?;
        Ok(Self(Arc::new(Pool {
            config,
            permits: Semaphore::new(limit),
            idle: Mutex::new(Vec::new()),
        })))
    }

    pub async fn call(&self, action: &str, payload: &str) -> Result<Reply, DbError> {
        let _permit = timeout(ACQUIRE_TIMEOUT, self.0.permits.acquire()).await??;
        timeout(QUERY_TIMEOUT, self.execute(action, payload)).await?
    }

    async fn execute(&self, action: &str, payload: &str) -> Result<Reply, DbError> {
        // Never repeat a stored procedure after a network failure: it may have committed.
        // On an error (or timeout), the connection is dropped instead of being pooled.
        let saved = {
            let mut idle = self.0.idle.lock().await;
            idle.retain(|(since, _)| since.elapsed() < IDLE_TIMEOUT);
            idle.pop().map(|(_, client)| client)
        };
        let mut client = match saved {
            Some(client) => client,
            None => {
                let tcp = TcpStream::connect(self.0.config.get_addr()).await?;
                tcp.set_nodelay(true)?;
                Client::connect(self.0.config.clone(), tcp.compat_write()).await?
            }
        };
        let row = client
            .query(
                "EXEC booking.Api @action = @P1, @payload = @P2",
                &[&action, &payload],
            )
            .await?
            .into_row()
            .await?
            .ok_or("booking.Api returned no row")?;
        let reply = Reply {
            status: row.try_get("StatusCode")?.ok_or("missing status")?,
            body: row
                .try_get::<&str, _>("Body")?
                .ok_or("missing body")?
                .to_owned(),
        };
        self.0.idle.lock().await.push((Instant::now(), client));
        Ok(reply)
    }
}
