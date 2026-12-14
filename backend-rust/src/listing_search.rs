use std::{
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

use serde_json::{Value, json};

const LIMIT: i64 = 1024;
const BUDGET: Duration = Duration::from_millis(500);

struct Search {
    client: reqwest::Client,
    endpoint: reqwest::Url,
    retry_after: Mutex<Option<Instant>>,
}

static INDEX: LazyLock<Option<Search>> = LazyLock::new(|| {
    if std::env::var("BOOKING_LISTING_SEARCH").is_ok_and(|value| value.eq_ignore_ascii_case("false")) {
        return None;
    }
    let raw = std::env::var("OPENSEARCH_URL").ok()?;
    let origin = reqwest::Url::parse(raw.trim()).ok()?;
    if !matches!(origin.scheme(), "http" | "https") || !origin.has_host()
        || origin.path() != "/" || !origin.username().is_empty() || origin.password().is_some()
        || origin.query().is_some() || origin.fragment().is_some() {
        return None;
    }
    let client = reqwest::Client::builder().timeout(BUDGET)
        .redirect(reqwest::redirect::Policy::none()).build().ok()?;
    Some(Search { client, endpoint: origin.join("booking-listings/_search?request_cache=true&filter_path=timed_out,_shards.failed,hits.hits._id").ok()?, retry_after: Mutex::new(None) })
});

pub fn enabled() -> bool { INDEX.is_some() }

fn query(payload: &Value, wide: bool) -> Option<Value> {
    let offset = payload["offset"].as_i64().unwrap_or(0);
    let limit = payload["limit"].as_i64().unwrap_or(100);
    let guests = payload["guests"].as_i64()?;
    if !(1..=12).contains(&guests) || !(1..=100).contains(&limit) || !(0..=LIMIT-limit).contains(&offset) {
        return None;
    }
    let sort_by = payload["sort"].as_str().unwrap_or("price");
    if !matches!(sort_by,"price"|"rating"|"distance"|"relevance") { return None; }
    let mut filters = vec![json!({"range":{"capacity":{"gte":guests}}})];
    if let Some(country) = payload["country"].as_str().map(|s|s.trim().to_ascii_uppercase())
        && country.len()==2 && country.bytes().all(|c|c.is_ascii_uppercase()) {
        filters.push(json!({"term":{"country":country}}));
    }
    if let Some(id) = payload["cityId"].as_i64().filter(|n|*n>0 && *n<=i64::from(i32::MAX)) {
        filters.push(json!({"term":{"cityId":id}}));
    }
    if let Some(kind) = payload["propertyType"].as_str().filter(|s| matches!(*s,"hotel"|"apartment")) {
        filters.push(json!({"term":{"propertyType":kind}}));
    }
    let location = match (payload["lat"].as_f64(),payload["lon"].as_f64()) {
        (Some(lat),Some(lon)) if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) => Some(json!({"lat":lat,"lon":lon})),
        _ => None,
    };
    if let Some(point)=&location
        && let Some(radius)=payload["radiusKm"].as_f64().filter(|r|(0.1..=500.0).contains(r)) {
        filters.push(json!({"geo_distance":{"location":point,"distance":format!("{radius}km")}}));
    }
    let mut boolean = json!({"filter":filters});
    if let Some(words)=payload["q"].as_str().map(str::trim).filter(|s|!s.is_empty()&&s.encode_utf16().count()<=100) {
        boolean["must"]=json!([{"multi_match":{"query":words,"fields":["name^3","city^2","countryName"],"type":"bool_prefix","operator":"and"}}]);
    }
    let mut sort=Vec::new();
    match sort_by {
        "rating"=>sort.push(json!({"rating":{"order":"desc","missing":"_last"}})),
        "relevance" if boolean.get("must").is_some()=>sort.push(json!({"_score":"desc"})),
        "distance"=>sort.push(json!({"_geo_distance":{"location":location?,"order":"asc","unit":"km","ignore_unmapped":true}})),
        _=>{},
    }
    sort.push(json!({"basePrice":"asc"}));
    sort.push(json!({"id":"asc"}));
    Some(json!({"size":if wide { LIMIT } else { LIMIT.min(192.max((offset+limit+1)*4)) },"_source":false,"track_total_hits":false,"query":{"bool":boolean},"sort":sort}))
}

pub async fn restrict(input: &str, wide: bool) -> Option<String> {
    let index=INDEX.as_ref()?;
    if index.retry_after.lock().ok()?.is_some_and(|until|Instant::now()<until){ return None; }
    let mut payload:Value=serde_json::from_str(input).ok()?;
    let query=query(&payload, wide)?;
    let result = async {
        let response = index.client.post(index.endpoint.clone())
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(query.to_string())
            .send().await?.error_for_status()?;
        let body = response.bytes().await?;
        Ok::<Value, crate::database::DbError>(serde_json::from_slice(&body)?)
    }.await;
    let found=match result{
        Ok(value)=>value,
        Err(error)=>{
            if !error.downcast_ref::<reqwest::Error>().is_some_and(reqwest::Error::is_timeout)
                && let Ok(mut next)=index.retry_after.lock() {
                *next=Some(Instant::now()+Duration::from_millis(2500));
            }
            return None;
        }
    };
    if found["timed_out"].as_bool().unwrap_or(false) || found["_shards"]["failed"].as_i64().unwrap_or(0)>0 {
        return None;
    }
    let hits=found["hits"]["hits"].as_array()?;
    if hits.is_empty() || hits.len()>LIMIT as usize { return None; }
    let ids=hits.iter().map(|row|row["_id"].as_str()?.parse::<i32>().ok().filter(|id|*id>0)).collect::<Option<Vec<_>>>()?;
    payload["_listingIds"]=json!(ids);
    Some(payload.to_string())
}
pub fn should_widen(request: &str, response: &str) -> bool {
    let request: Value = serde_json::from_str(request).unwrap_or_default();
    let response: Value = serde_json::from_str(response).unwrap_or_default();
    let limit = request["limit"].as_i64().unwrap_or(100);
    let offset = request["offset"].as_i64().unwrap_or(0);
    let small = LIMIT.min(192.max((offset+limit+1)*4));
    small < LIMIT
        && request["_listingIds"].as_array().is_some_and(|ids| ids.len()==small as usize)
        && response["rooms"].as_array().is_some_and(|rooms| rooms.len()<limit as usize)
}
pub fn needs_sql_fallback(request: &str,response: &str) -> bool {
    let request: Value=serde_json::from_str(request).unwrap_or_default();
    if request["offset"].as_i64().is_some_and(|value|value>0) { return false; }
    let response: Value=serde_json::from_str(response).unwrap_or_default();
    response["rooms"].as_array().is_none_or(Vec::is_empty)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_static_filters_preselect_listings_and_deep_pages_fall_back() {
        let q=query(&json!({"guests":3,"cityId":50,"country":" jp ","propertyType":"hotel","minPrice":10000,
            "checkIn":"2027-01-02","checkOut":"2027-01-05","sort":"rating","limit":12}),false).unwrap();
        assert_eq!(q["query"]["bool"]["filter"][2]["term"]["country"], "JP");
        assert_eq!(q["query"]["bool"]["filter"][3]["term"]["propertyType"],"hotel");
        assert_eq!(q["size"],192);
        assert!(q.to_string().find("minPrice").is_none());
        assert!(query(&json!({"guests":3,"offset":1020,"limit":12}),false).is_none());
    }
}
