mod api;
mod auth;
mod cache;
mod cache_key;
mod listing_search;
mod database;
mod suggestions;

use std::{env, error::Error};

use tokio::{net::TcpListener, signal};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let connection = env::var("ConnectionStrings__Booking")
        .map_err(|_| "ConnectionStrings__Booking must be set")?;
    let limit = env::var("BOOKING_SQL_CONCURRENCY")
        .ok()
        .map(|value| value.parse::<usize>())
        .transpose()?
        .unwrap_or(24);
    if !(1..=128).contains(&limit) {
        return Err("BOOKING_SQL_CONCURRENCY must be between 1 and 128".into());
    }
    let database = database::Database::new(&connection, limit)?;
    let auth = auth::Auth::from_env()?;
    let payment_mode = api::PaymentMode::from_env()?;
    let cache = cache::Cache::from_env();
    let address = env::var("BOOKING_BIND").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let listener = TcpListener::bind(&address).await?;
    tracing::info!(%address, limit, payment_mode = payment_mode.as_str(), "booking API listening");
    axum::serve(listener, api::router(database, auth, payment_mode, cache))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        if let Ok(mut terminate) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
            tokio::select! {
                _ = signal::ctrl_c() => {},
                _ = terminate.recv() => {},
            }
            return;
        }
    }
    let _ = signal::ctrl_c().await;
}
