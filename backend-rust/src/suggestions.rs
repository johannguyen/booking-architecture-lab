use std::{collections::HashMap, sync::LazyLock, time::Duration};

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::database::Database;

const LIMIT: usize = 8;
const SOURCE: &str = "x-booking-suggestions";

#[derive(Deserialize)]
pub struct DestinationQuery {
    pub q: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Suggestion {
    kind: String,
    label: String,
    city_id: i32,
    country: String,
    query: String,
}

struct SearchClient {
    http: reqwest::Client,
    url: reqwest::Url,
}

static SEARCH: LazyLock<Option<SearchClient>> = LazyLock::new(|| {
    let raw = std::env::var("OPENSEARCH_URL").ok()?;
    let mut url = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || url.path() != "/"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    url.set_path("/booking-autocomplete/_search");
    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(500))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?;
    Some(SearchClient { http, url })
});

pub async fn respond(db: &Database, subject: &str, input: &str) -> Response {
    let query = input.trim();
    let length = query.chars().count();
    if length > 64 || query.chars().any(char::is_control) {
        return (
            StatusCode::BAD_REQUEST,
            [(SOURCE, "FALLBACK")],
            Json(json!({"error":"Destination query must be at most 64 characters."})),
        )
            .into_response();
    }
    if length < 2 {
        return response("FALLBACK", Vec::new());
    }
    if let Some(results) = indexed(query).await {
        return response("OPENSEARCH", results);
    }
    let payload = json!({ "subject": subject }).to_string();
    let results = match tokio::time::timeout(
        Duration::from_millis(1500),
        db.call("catalog", &payload),
    )
    .await
    {
        Ok(Ok(reply)) if (200..300).contains(&reply.status) => {
            fallback(&reply.body, query).unwrap_or_default()
        }
        _ => Vec::new(),
    };
    response("FALLBACK", results)
}

fn response(source: &'static str, suggestions: Vec<Suggestion>) -> Response {
    ([(SOURCE, source)], Json(json!({ "suggestions":suggestions }))).into_response()
}

async fn indexed(query: &str) -> Option<Vec<Suggestion>> {
    let client = SEARCH.as_ref()?;
    let request = json!({
        "size": LIMIT,
        "_source": ["display"],
        "track_total_hits": false,
        "query": {"match_bool_prefix":{"searchText":{"query":query,"operator":"and"}}},
        "sort": ["_score","kind","labelSort","stableId"]
    });
    let bytes = client
        .http
        .post(client.url.clone())
        .header("content-type","application/json")
        .body(serde_json::to_string(&request).ok()?)
        .send().await.ok()?
        .error_for_status().ok()?
        .bytes().await.ok()?;
    let body: Value = serde_json::from_slice(&bytes).ok()?;
    let hits = body.pointer("/hits/hits")?.as_array()?;
    Some(hits.iter().filter_map(|hit| {
        let display = hit.pointer("/_source/display")?;
        serde_json::from_value::<Suggestion>(display.clone()).ok()
    }).filter(|x| matches!(x.kind.as_str(),"city" | "listing")).take(LIMIT).collect())
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    countries: Option<Vec<Country>>,
    cities: Option<Vec<City>>,
    rooms: Option<Vec<Listing>>,
}

#[derive(Deserialize)]
struct Country {
    code: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct City {
    id: i32,
    name: String,
    country_code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Listing {
    city_id: i32,
    name: String,
}

fn fallback(body: &str, query: &str) -> Option<Vec<Suggestion>> {
    let catalog: Catalog = serde_json::from_str(body).ok()?;
    let words = words(query);
    let (last, exact) = words.split_last()?;
    let country_names: HashMap<_, _> = catalog.countries.unwrap_or_default().into_iter()
        .map(|x| (x.code,x.name)).collect();
    let cities: HashMap<_, _> = catalog.cities.unwrap_or_default().into_iter().map(|x| (x.id,x)).collect();
    let mut matches = Vec::new();
    let mut consider = |kind: &str, label: &str, city: &City| {
        let country = country_names.get(&city.country_code).map_or("",String::as_str);
        let tokens = self::words(&format!("{label} {} {} {country}",city.name,city.country_code));
        if exact.iter().all(|term| tokens.contains(term)) && tokens.iter().any(|token| token.starts_with(last)) {
            matches.push(Suggestion {
                kind: kind.into(), label: label.into(), city_id: city.id,
                country: city.country_code.clone(), query: label.into(),
            });
        }
    };
    for city in cities.values() {
        consider("city",&city.name,city);
    }
    for room in catalog.rooms.unwrap_or_default() {
        if let Some(city) = cities.get(&room.city_id) {
            consider("listing",&room.name,city);
        }
    }
    let needle = query.to_lowercase();
    matches.sort_by_cached_key(|x| {
        let label = x.label.to_lowercase();
        (!label.starts_with(&needle), x.kind.clone(), label, x.city_id, x.label.clone())
    });
    matches.dedup();
    matches.truncate(LIMIT);
    Some(matches)
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty())
        .map(str::to_lowercase).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    const PUBLIC: &str = r#"{ "countries":[{"code":"PT","name":"Portugal"}],
       "cities":[{"id":3,"name":"Lisbon","countryCode":"PT"}],
       "rooms":[{"id":11,"name":"Alfama Apartment","cityId":3,"hostUsername":"private-not-indexed"}] }"#;

    #[test]
    fn public_catalog_scopes_suggestions_and_escapes_query_input() {
        let results = fallback(PUBLIC,"lis").unwrap();
        assert_eq!(results.len(),2);
        assert_eq!(results[0].kind,"city");
        assert_eq!(results[0].query,"Lisbon");
        assert_eq!(results[1].city_id,3);
        assert_eq!(results[1].country,"PT");
        assert_eq!(fallback(PUBLIC,"Portugal Alfa").unwrap().len(),1);
        assert!(fallback(PUBLIC,"private-not-indexed").unwrap().is_empty());
        assert!(fallback(PUBLIC,"<script>").unwrap().is_empty());
    }
}
