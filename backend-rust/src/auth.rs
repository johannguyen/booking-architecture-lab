use std::{collections::HashMap, env, error::Error, sync::Arc, time::Duration};

use axum::http::HeaderMap;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use reqwest::{Client, Url};
use serde::Deserialize;
use tokio::{
    sync::{Mutex, RwLock},
    time::Instant,
};

type AuthError = Box<dyn Error + Send + Sync>;
const TTL: Duration = Duration::from_secs(300);
const REFRESH_INTERVAL: Duration = Duration::from_secs(3);
const MAX_JWKS_SIZE: usize = 96 * 1024;
const MAX_JWT_SIZE: usize = 16 * 1024;

#[derive(Clone)]
pub struct Auth(Arc<Inner>);

struct Inner {
    client: Client,
    uri: Url,
    validation: Validation,
    audience: String,
    web_client: String,
    cache: RwLock<Cache>,
    refresh: Mutex<()>,
}

#[derive(Default)]
struct Cache {
    keys: HashMap<String, DecodingKey>,
    expires: Option<Instant>,
    last_attempt: Option<Instant>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Denial {
    Unauthorized,
    Forbidden,
    Unavailable,
}

#[derive(Deserialize)]
struct KeySet {
    keys: Vec<PublicKey>,
}

#[derive(Deserialize)]
struct PublicKey {
    kid: String,
    kty: String,
    #[serde(default)]
    alg: Option<String>,
    #[serde(default, rename = "use")]
    key_use: Option<String>,
    #[serde(default)]
    n: Option<String>,
    #[serde(default)]
    e: Option<String>,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    azp: String,
    #[serde(default)]
    resource_access: HashMap<String, ResourceRoles>,
}

#[derive(Deserialize)]
struct ResourceRoles {
    roles: Vec<String>,
}

impl Auth {
    pub fn from_env() -> Result<Self, AuthError> {
        Self::new(
            &env::var("Auth__JwksUri")?,
            &env::var("Auth__Issuer")?,
            &env::var("Auth__Audience")?,
            &env::var("Auth__WebClient")?,
            env::var("Auth__AllowHttpMetadata")
                .is_ok_and(|value| value.eq_ignore_ascii_case("true")),
        )
    }

    fn new(
        uri: &str,
        issuer: &str,
        audience: &str,
        web_client: &str,
        allow_http: bool,
    ) -> Result<Self, AuthError> {
        let uri = Url::parse(uri)?;
        let issuer_url = Url::parse(issuer)?;
        if [&uri, &issuer_url].iter().any(|url| {
            !(url.scheme() == "https" || (allow_http && url.scheme() == "http"))
                || !url.has_host()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
        }) || audience.trim().is_empty()
            || web_client.trim().is_empty()
        {
            return Err("invalid booking authentication configuration".into());
        }

        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        validation.set_issuer(&[issuer]);
        validation.set_audience(&[audience]);
        validation.validate_nbf = true;
        validation.leeway = 30;

        Ok(Self(Arc::new(Inner {
            client: Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(2))
                .timeout(Duration::from_secs(4))
                .build()?,
            uri,
            validation,
            audience: audience.to_owned(),
            web_client: web_client.to_owned(),
            cache: RwLock::new(Cache::default()),
            refresh: Mutex::new(()),
        })))
    }

    pub async fn subject(&self, headers: &HeaderMap, operator: bool) -> Result<String, Denial> {
        let mut values = headers.get_all("authorization").iter();
        let value = values.next().ok_or(Denial::Unauthorized)?;
        if values.next().is_some() {
            return Err(Denial::Unauthorized);
        }
        let value = value.to_str().map_err(|_| Denial::Unauthorized)?;
        let (scheme, jwt) = value.split_once(' ').ok_or(Denial::Unauthorized)?;
        if !scheme.eq_ignore_ascii_case("bearer")
            || jwt.is_empty()
            || jwt.len() > MAX_JWT_SIZE
            || jwt.bytes().any(|b| b.is_ascii_whitespace())
        {
            return Err(Denial::Unauthorized);
        }
        let header = decode_header(jwt).map_err(|_| Denial::Unauthorized)?;
        let kid = header
            .kid
            .filter(|kid| !kid.is_empty() && kid.len() <= 128)
            .ok_or(Denial::Unauthorized)?;
        if header.alg != Algorithm::RS256 {
            return Err(Denial::Unauthorized);
        }

        let key = self.key(&kid).await?;
        let verified = decode::<Claims>(jwt, &key, &self.0.validation)
            .map_err(|_| Denial::Unauthorized)?
            .claims;
        self.authorize(verified, operator)
    }

    fn authorize(&self, verified: Claims, operator: bool) -> Result<String, Denial> {
        if verified.azp != self.0.web_client
            || verified.sub.encode_utf16().count() > 200
            || verified.sub.trim().is_empty()
            || verified.sub.chars().any(char::is_control)
        {
            return Err(Denial::Unauthorized);
        }
        let roles = verified
            .resource_access
            .get(&self.0.audience)
            .ok_or(Denial::Forbidden)?;
        let can = |role: &str| roles.roles.iter().any(|candidate| candidate == role);
        if !can("customer") || (operator && !can("operator")) {
            return Err(Denial::Forbidden);
        }
        Ok(verified.sub)
    }

    async fn key(&self, kid: &str) -> Result<DecodingKey, Denial> {
        // Cached valid keys can still be used while another request refreshes JWKS.
        {
            let cache = self.0.cache.read().await;
            if cache.expires.is_some_and(|expiry| expiry > Instant::now()) {
                if let Some(key) = cache.keys.get(kid) {
                    return Ok(key.clone());
                }
            }
        }

        // Serialize refreshes. A bad key ID cannot trigger a request per incoming token.
        let _refresh = self.0.refresh.lock().await;
        {
            let cache = self.0.cache.read().await;
            let now = Instant::now();
            let fresh = cache.expires.is_some_and(|expiry| expiry > now);
            if fresh {
                if let Some(key) = cache.keys.get(kid) {
                    return Ok(key.clone());
                }
            }
            if cache
                .last_attempt
                .is_some_and(|attempt| now.duration_since(attempt) < REFRESH_INTERVAL)
            {
                return Err(if fresh {
                    Denial::Unauthorized
                } else {
                    Denial::Unavailable
                });
            }
        }

        let keys = self.fetch_keys().await;
        let mut cache = self.0.cache.write().await;
        cache.last_attempt = Some(Instant::now());
        cache.keys = keys.map_err(|_| Denial::Unavailable)?;
        cache.expires = Some(Instant::now() + TTL);
        cache.keys.get(kid).cloned().ok_or(Denial::Unauthorized)
    }

    async fn fetch_keys(&self) -> Result<HashMap<String, DecodingKey>, AuthError> {
        let mut response = self
            .0
            .client
            .get(self.0.uri.clone())
            .send()
            .await?
            .error_for_status()?;
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|length| length > MAX_JWKS_SIZE as u64)
        {
            return Err("invalid JWKS response".into());
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if bytes.len().saturating_add(chunk.len()) > MAX_JWKS_SIZE {
                return Err("oversized JWKS response".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let mut keys = HashMap::new();
        for key in serde_json::from_slice::<KeySet>(&bytes)?.keys {
            if key.kty != "RSA"
                || key.kid.is_empty()
                || key.kid.len() > 128
                || key.alg.as_deref().is_some_and(|alg| alg != "RS256")
                || key.key_use.as_deref().is_some_and(|usage| usage != "sig")
            {
                continue;
            }
            if let (Some(n), Some(e)) = (key.n, key.e) {
                let next_key = DecodingKey::from_rsa_components(&n, &e)?;
                if keys.insert(key.kid, next_key).is_some() {
                    return Err("ambiguous JWKS key IDs".into());
                }
            }
        }
        if keys.is_empty() {
            return Err("no signing keys in JWKS".into());
        }
        Ok(keys)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::HeaderValue, routing::get};
    use jsonwebtoken::{EncodingKey, Header, encode};
    use serde_json::{Value, json};
    use std::time::{SystemTime, UNIX_EPOCH};

    const ISSUER: &str = "http://localhost:8190/realms/booking-lab";

    async fn authenticator() -> (Auth, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = listener.local_addr().unwrap();
        let app = Router::new().route(
            "/certs",
            get(|| async {
                Json(
                    serde_json::from_str::<Value>(include_str!(
                        "../tests/fixtures/auth-test-jwks.json"
                    ))
                    .unwrap(),
                )
            }),
        );
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        (
            Auth::new(
                &format!("http://{host}/certs"),
                ISSUER,
                "booking-api",
                "booking-web",
                true,
            )
            .unwrap(),
            server,
        )
    }

    fn claims(roles: &[&str]) -> Value {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        json!({
            "exp": now + 90,
            "iss": ISSUER,
            "aud": ["account", "booking-api"],
            "sub": "verified-customer",
            "azp": "booking-web",
            "resource_access": {"booking-api": {"roles": roles}}
        })
    }

    fn jwt(claims: &Value) -> String {
        let mut header = Header::new(Algorithm::RS256);
        header.kid = Some("booking-test-rsa".into());
        encode(
            &header,
            claims,
            &EncodingKey::from_rsa_pem(include_bytes!("../tests/fixtures/auth-test-key.pem"))
                .unwrap(),
        )
        .unwrap()
    }

    fn bearer(jwt: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {jwt}")).unwrap(),
        );
        headers
    }

    #[tokio::test]
    async fn a_signed_customer_can_read_but_only_operators_can_modify_inventory() {
        let (auth, server) = authenticator().await;
        let customer = bearer(&jwt(&claims(&["customer"])));
        assert_eq!(
            auth.subject(&customer, false).await.unwrap(),
            "verified-customer"
        );
        assert_eq!(auth.subject(&customer, true).await, Err(Denial::Forbidden));
        let operator = bearer(&jwt(&claims(&["customer", "operator"])));
        assert_eq!(
            auth.subject(&operator, true).await.unwrap(),
            "verified-customer"
        );
        let account_role_only = bearer(&jwt(&claims(&[])));
        assert_eq!(
            auth.subject(&account_role_only, false).await,
            Err(Denial::Forbidden)
        );
        server.abort();
    }

    #[tokio::test]
    async fn expiry_issuer_audience_authorized_party_and_signature_fail_closed() {
        let (auth, server) = authenticator().await;
        for (claim, value) in [
            ("exp", json!(1)),
            ("iss", json!("http://foreign/realms/booking-lab")),
            ("aud", json!("foreign-api")),
            ("azp", json!("foreign-client")),
        ] {
            let mut invalid = claims(&["customer"]);
            invalid[claim] = value;
            assert_eq!(
                auth.subject(&bearer(&jwt(&invalid)), false).await,
                Err(Denial::Unauthorized),
                "{claim}"
            );
        }
        let valid = jwt(&claims(&["customer"]));
        let prefix = valid.rsplit_once('.').unwrap().0;
        assert_eq!(
            auth.subject(&bearer(&format!("{prefix}.AAAA")), false)
                .await,
            Err(Denial::Unauthorized)
        );
        let mut legacy = HeaderMap::new();
        legacy.insert(
            "x-account-token",
            HeaderValue::from_static("not-an-access-token"),
        );
        assert_eq!(
            auth.subject(&legacy, false).await,
            Err(Denial::Unauthorized)
        );
        server.abort();
    }
}
