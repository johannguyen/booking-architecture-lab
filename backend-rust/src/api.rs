use std::{collections::HashSet, fmt};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::{
    Deserialize, Deserializer,
    de::{Error, MapAccess, Visitor},
};
use serde_json::{Map, Value, json};

use crate::{
    auth::{Auth, Denial},
    cache::Cache,
    database::{Database, Reply},
};

const MAX_JSON: usize = 32 * 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PaymentMode {
    Bundled,
    #[default]
    Hosted,
}

impl PaymentMode {
    pub fn from_env() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        match std::env::var("BOOKING_PAYMENT_MODE") {
            Ok(raw) => Ok(Self::parse(Some(&raw))?),
            Err(std::env::VarError::NotPresent) => Ok(Self::default()),
            Err(std::env::VarError::NotUnicode(_)) => {
                Err("BOOKING_PAYMENT_MODE must be bundled or hosted".into())
            }
        }
    }

    fn parse(value: Option<&str>) -> Result<Self, &'static str> {
        match value.map(str::trim) {
            None => Ok(Self::default()),
            Some(text) if text.eq_ignore_ascii_case("bundled") => Ok(Self::Bundled),
            Some(text) if text.eq_ignore_ascii_case("hosted") => Ok(Self::Hosted),
            Some(_) => Err("BOOKING_PAYMENT_MODE must be bundled or hosted"),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bundled => "bundled",
            Self::Hosted => "hosted",
        }
    }
}

fn valid_bank_url(value: &str, allow_http: bool, is_return: bool) -> bool {
    let Ok(url) = reqwest::Url::parse(value) else {
        return false;
    };
    let allowed_scheme = url.scheme() == "https"
        || (allow_http
            && url.scheme() == "http"
            && url.host_str().is_some_and(|host| {
                host == "localhost"
                    || (!is_return && host == "host.docker.internal")
                    || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
            }));
    allowed_scheme
        && url.host_str().is_some()
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && (!is_return || url.path() == "/payment-return")
}

fn hosted_payments_configured() -> bool {
    let enabled = |key| {
        std::env::var(key).is_ok_and(|value| value.trim().eq_ignore_ascii_case("true"))
    };
    let optional = |key, policy: fn(&str) -> bool| match std::env::var(key) {
        Ok(value) => policy(&value),
        Err(std::env::VarError::NotPresent) => true,
        Err(std::env::VarError::NotUnicode(_)) => false,
    };
    let allow_http = enabled("BANK_ALLOW_INSECURE_HTTP");
    let valid_return = match std::env::var("BOOKING_BANK_RETURN_URL") {
        Ok(value) => value.is_empty() || valid_bank_url(&value, allow_http, true),
        Err(std::env::VarError::NotPresent) => true,
        Err(std::env::VarError::NotUnicode(_)) => false,
    };
    enabled("BANK_MERCHANT_CONFIGURED")
        && std::env::var("BANK_API_URL").is_ok_and(|value| valid_bank_url(&value, allow_http, false))
        && std::env::var("BANK_TOKEN_ENDPOINT").is_ok_and(|value| valid_bank_url(&value, allow_http, false))
        && optional("BANK_MERCHANT_CLIENT_ID", |value| !value.trim().is_empty())
        && valid_return
}

#[derive(Clone)]
struct Api {
    db: Database,
    auth: Auth,
    payment_mode: PaymentMode,
    payments_configured: bool,
    cache: Cache,
}

pub fn router(db: Database, auth: Auth, payment_mode: PaymentMode, cache: Cache) -> Router {
    Router::new()
        .route("/api/destinations", get(destination_suggestions))
        .route("/api/health", get(health))
        .route("/api/{resource}", get(read).post(write))
        .fallback(|| async { problem(StatusCode::NOT_FOUND, "Endpoint not found.") })
        .layer(DefaultBodyLimit::max(MAX_JSON))
        .with_state(Api {
            db,
            auth,
            payment_mode,
            payments_configured: hosted_payments_configured(),
            cache,
        })
}

async fn destination_suggestions(
    State(api): State<Api>,
    axum::extract::Query(query): axum::extract::Query<crate::suggestions::DestinationQuery>,
    headers: HeaderMap,
) -> Response {
    let subject = match api.auth.subject(&headers, false).await {
        Ok(subject) => subject,
        Err(denial) => return denied(denial),
    };
    crate::suggestions::respond(&api.db, &subject, query.q.as_deref().unwrap_or_default()).await
}

async fn health(State(api): State<Api>) -> Response {
    execute(
        &api,
        "health",
        json!({"paymentMode": api.payment_mode.as_str()}).to_string(),
    )
    .await
}

async fn read(
    State(api): State<Api>,
    Path(resource): Path<String>,
    headers: HeaderMap,
) -> Response {
    match action(&resource, false) {
        Some(action) => {
            let subject = match api.auth.subject(&headers, action == "channelStatus").await {
                Ok(subject) => subject,
                Err(denial) => return denied(denial),
            };
            run_authorized(api, action, headers, Map::new(), &subject).await
        }
        None => problem(StatusCode::NOT_FOUND, "Endpoint not found."),
    }
}

struct RequestFields(Map<String, Value>);

impl<'de> Deserialize<'de> for RequestFields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectOnly;

        impl<'de> Visitor<'de> for ObjectOnly {
            type Value = RequestFields;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a JSON object without duplicate fields")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut fields = Map::new();
                let mut names = HashSet::new();
                while let Some((name, value)) = map.next_entry::<String, Value>()? {
                    if trusted_field(&name) {
                        continue;
                    }
                    if !names.insert(name.to_ascii_lowercase()) {
                        return Err(A::Error::custom("Duplicate fields are not supported."));
                    }
                    fields.insert(name, value);
                }
                Ok(RequestFields(fields))
            }
        }

        deserializer.deserialize_map(ObjectOnly)
    }
}

fn trusted_field(name: &str) -> bool {
    ["token", "subject", "roles", "requestId", "paymentMode", "_listingIds"]
        .iter()
        .any(|field| name.eq_ignore_ascii_case(field))
}

async fn write(
    State(api): State<Api>,
    Path(resource): Path<String>,
    headers: HeaderMap,
    body: Result<Json<RequestFields>, JsonRejection>,
) -> Response {
    let Some(action) = action(&resource, true) else {
        return problem(StatusCode::NOT_FOUND, "Endpoint not found.");
    };
    let operator = matches!(action, "pricing" | "channel" | "payout");
    let subject = match api.auth.subject(&headers, operator).await {
        Ok(subject) => subject,
        Err(denial) => return denied(denial),
    };
    match body {
        Ok(Json(RequestFields(fields))) => {
            run_authorized(api, action, headers, fields, &subject).await
        }
        Err(err) if err.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            problem(StatusCode::PAYLOAD_TOO_LARGE, "Request is too large.")
        }
        Err(err) if err.status() == StatusCode::UNSUPPORTED_MEDIA_TYPE => problem(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Expected application/json.",
        ),
        Err(_) => problem(StatusCode::BAD_REQUEST, "Invalid JSON request."),
    }
}

fn action(resource: &str, writes: bool) -> Option<&'static str> {
    match (writes, resource) {
        (false, "catalog") => Some("catalog"),
        (false, "accounts") => Some("accounts"),
        (false, "reservations") => Some("reservations"),
        (false, "channels") => Some("channelStatus"),
        (true, "accounts") => Some("createAccount"),
        (true, "search") => Some("search"),
        (true, "quotes") => Some("quote"),
        (true, "reservations") => Some("reserve"),
        (true, "messages") => Some("message"),
        (true, "reviews") => Some("review"),
        (true, "pricing") => Some("pricing"),
        (true, "scenarios") => Some("scenario"),
        (true, "channels") => Some("channel"),
        (true, "cancellations") => Some("cancel"),
        (true, "payouts") => Some("payout"),
        _ => None,
    }
}

async fn run_authorized(
    api: Api,
    action: &str,
    headers: HeaderMap,
    fields: Map<String, Value>,
    subject: &str,
) -> Response {
    if action == "reserve" && api.payment_mode == PaymentMode::Hosted && !api.payments_configured {
        return json_response(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "Payments not configured. This app's operator must connect a Bank merchant account.",
                "code": "PAYMENTS_NOT_CONFIGURED"
            }),
        );
    }
    let payload = match trusted_payload(&headers, fields, subject, api.payment_mode) {
        Ok(payload) => payload,
        Err(message) => return problem(StatusCode::BAD_REQUEST, message),
    };
    execute(&api, action, payload).await
}

async fn execute(api: &Api, action: &str, payload: String) -> Response {
    if action=="search" && crate::listing_search::enabled() {
        let candidate=api.cache.read("search-index",&payload,||async {
            let Some(restricted)=crate::listing_search::restrict(&payload,false).await else {
                return Ok(Reply{status:503,body:"{}".into()});
            };
            let mut reply=api.db.call("search",&restricted).await?;
            if reply.status==200 && crate::listing_search::should_widen(&restricted,&reply.body)
                && let Some(expanded)=crate::listing_search::restrict(&payload,true).await {
                reply=api.db.call("search",&expanded).await?;
            }
            if reply.status==200 && crate::listing_search::needs_sql_fallback(&payload,&reply.body) {
                return Ok(Reply{status:503,body:"{}".into()});
            }
            Ok::<Reply,crate::database::DbError>(reply)
        }).await;
        if let Ok((reply,cache_status))=candidate && reply.status==200 {
            let mut response=from_database(reply);
            response.headers_mut().insert("x-booking-search",HeaderValue::from_static("OPENSEARCH"));
            response.headers_mut().insert("x-booking-cache",HeaderValue::from_static(cache_status));
            return response;
        }
    }
    match api
        .cache
        .read(action, &payload, || api.db.call(action, &payload))
        .await
    {
        Ok((reply, cache_status)) => {
            let mut response = from_database(reply);
            if action=="search" { response.headers_mut().insert("x-booking-search",HeaderValue::from_static("SQL")); }
            response
                .headers_mut()
                .insert("x-booking-cache", HeaderValue::from_static(cache_status));
            response
        }
        Err(_) => {
            // Do not log request content, credentials, or raw database errors.
            tracing::warn!(action, "booking database unavailable");
            problem(
                StatusCode::SERVICE_UNAVAILABLE,
                "Booking database unavailable. Retry writes only with the original idempotency key.",
            )
        }
    }
}

fn trusted_payload(
    headers: &HeaderMap,
    mut fields: Map<String, Value>,
    subject: &str,
    payment_mode: PaymentMode,
) -> Result<String, &'static str> {
    fields.retain(|name, _| !trusted_field(name));
    fields.insert("subject".into(), Value::String(subject.to_owned()));
    fields.insert(
        "paymentMode".into(),
        Value::String(payment_mode.as_str().to_owned()),
    );
    let mut keys = headers.get_all("idempotency-key").iter();
    if let Some(key) = keys.next() {
        if keys.next().is_some() {
            return Err("Duplicate request headers are not allowed.");
        }
        let key = key.to_str().map_err(|_| "Invalid request header.")?;
        if key.len() > 256
            || key.is_empty()
            || key.bytes().any(|b| b <= b' ' || b >= 127 || b == b',')
        {
            return Err("Invalid request header.");
        }
        fields.insert("requestId".into(), Value::String(key.to_owned()));
    }
    Ok(Value::Object(fields).to_string())
}

fn denied(denial: Denial) -> Response {
    match denial {
        Denial::Unauthorized => {
            let mut response = problem(
                StatusCode::UNAUTHORIZED,
                "A valid access token is required.",
            );
            response
                .headers_mut()
                .insert("www-authenticate", HeaderValue::from_static("Bearer"));
            response
        }
        Denial::Forbidden => problem(
            StatusCode::FORBIDDEN,
            "This account cannot perform that action.",
        ),
        Denial::Unavailable => problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "Sign-in verification is temporarily unavailable.",
        ),
    }
}

fn from_database(reply: Reply) -> Response {
    let status = u16::try_from(reply.status)
        .ok()
        .and_then(|code| StatusCode::from_u16(code).ok())
        .filter(|status| {
            status.is_success() || status.is_client_error() || status.is_server_error()
        });
    match (
        status,
        serde_json::from_str::<serde::de::IgnoredAny>(&reply.body),
    ) {
        (Some(status), Ok(_)) => {
            let mut response = (status, reply.body).into_response();
            response.headers_mut().insert(
                "content-type",
                HeaderValue::from_static("application/json; charset=utf-8"),
            );
            response_headers(response)
        }
        _ => {
            tracing::error!("booking.Api returned an invalid response");
            problem(
                StatusCode::BAD_GATEWAY,
                "Invalid response from the booking database.",
            )
        }
    }
}

fn json_response(status: StatusCode, body: Value) -> Response {
    response_headers((status, Json(body)).into_response())
}

fn response_headers(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert("x-booking-cache", HeaderValue::from_static("BYPASS"));
    response
        .headers_mut()
        .insert("x-booking-backend", HeaderValue::from_static("rust"));
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

fn problem(status: StatusCode, message: &str) -> Response {
    json_response(status, json!({ "error": message }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_override_untrusted_identity_and_idempotency() {
        let mut fields = Map::new();
        fields.insert("token".into(), Value::String("forged".into()));
        fields.insert("RequestId".into(), Value::String("forged".into()));
        fields.insert("Subject".into(), Value::String("forged".into()));
        fields.insert("roles".into(), json!(["operator"]));
        fields.insert("rooms".into(), json!([4, 8]));
        let mut headers = HeaderMap::new();
        headers.insert("x-account-token", HeaderValue::from_static("real"));
        let payload = trusted_payload(&headers, fields, "verified", PaymentMode::Bundled).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&payload).unwrap(),
            json!({"subject":"verified","rooms":[4,8],"paymentMode":"bundled"})
        );
    }

    #[test]
    fn only_server_configuration_sets_payment_mode() {
        let submitted = serde_json::from_str::<RequestFields>(
            r#"{"pAyMeNtMoDe":"bundled","paymentMode":"bundled","roomId":1}"#,
        )
        .unwrap();
        assert_eq!(submitted.0.len(), 1);
        let mut headers = HeaderMap::new();
        headers.insert("idempotency-key", HeaderValue::from_static("keep-this-key"));
        let payload =
            trusted_payload(&headers, submitted.0, "customer", PaymentMode::Hosted).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&payload).unwrap(),
            json!({"subject":"customer","paymentMode":"hosted","requestId":"keep-this-key","roomId":1})
        );
    }

    #[test]
    fn payment_mode_defaults_only_when_configuration_is_absent() {
        assert_eq!(PaymentMode::parse(None), Ok(PaymentMode::Hosted));
        assert_eq!(
            PaymentMode::parse(Some(" HoStEd ")),
            Ok(PaymentMode::Hosted)
        );
        assert!(PaymentMode::parse(Some("")).is_err());
        assert!(PaymentMode::parse(Some("third-party")).is_err());
    }

    #[test]
    fn ambiguous_top_level_fields_are_rejected() {
        assert!(serde_json::from_str::<RequestFields>(r#"{"roomId":1,"RoomId":2}"#).is_err());
    }

    #[test]
    fn duplicate_idempotency_headers_are_rejected() {
        let mut headers = HeaderMap::new();
        headers.append("idempotency-key", HeaderValue::from_static("left"));
        headers.append("idempotency-key", HeaderValue::from_static("right"));
        assert!(trusted_payload(&headers, Map::new(), "verified", PaymentMode::Bundled).is_err());
    }

    #[test]
    fn provider_urls_keep_insecure_opt_in_local_and_callbacks_fixed() {
        assert!(valid_bank_url("https://bank.example:443/api", false, false));
        assert!(valid_bank_url("http://host.docker.internal:8191/realms/banking-lab", true, false));
        assert!(!valid_bank_url("http://host.docker.internal:8191", false, false));
        assert!(!valid_bank_url("http://bank.example", true, false));
        assert!(!valid_bank_url("https://bank.example:0", true, false));
        assert!(valid_bank_url("https://booking.example/payment-return", false, true));
        assert!(!valid_bank_url("https://booking.example/payment-return?url=evil", false, true));
        assert!(!valid_bank_url("http://host.docker.internal/payment-return", true, true));
    }

    #[test]
    fn database_reply_preserves_http_status_and_backend_identity() {
        let reply = from_database(Reply {
            status: 409,
            body: r#"{"error":"Already booked."}"#.into(),
        });
        assert_eq!(reply.status(), StatusCode::CONFLICT);
        assert_eq!(reply.headers()["x-booking-backend"], "rust");
        assert_eq!(reply.headers()["cache-control"], "no-store");
    }

    #[test]
    fn database_contract_cannot_leak_invalid_status_or_non_json() {
        for (status, body) in [(0, "{}"), (200, "not json")] {
            assert_eq!(
                from_database(Reply {
                    status,
                    body: body.into()
                })
                .status(),
                StatusCode::BAD_GATEWAY
            );
        }
    }

    #[test]
    fn read_and_write_use_different_actions() {
        assert_eq!(action("reservations", false), Some("reservations"));
        assert_eq!(action("reservations", true), Some("reserve"));
        assert_eq!(action("accounts", false), Some("accounts"));
        assert_eq!(action("accounts", true), Some("createAccount"));
        assert_eq!(action("pricing", false), None);
    }
}
