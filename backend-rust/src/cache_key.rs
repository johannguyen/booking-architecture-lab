use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub fn build(action: &str, input: &str, utc_day: u64) -> Option<String> {
    if action == "catalog" {
        return Some("booking:v1:catalog".to_owned());
    }
    if !matches!(action,"search"|"search-index") {
        return None;
    }
    let input: Value = serde_json::from_str(input).ok()?;
    let fields = input.as_object()?;
    let mut filters = BTreeMap::new();
    for (name, value) in fields {
        let kind = match name.as_str() {
            "subject" | "paymentMode" | "requestId" => continue,
            "country" | "q" | "checkIn" | "checkOut" | "sort" | "propertyType" => 's',
            "cityId" | "guests" | "minPrice" | "maxPrice" | "minRating" | "offset" | "limit"
            | "lat" | "lon" | "radiusKm" => 'n',
            _ => return None,
        };
        let text = match value {
            Value::Null => continue,
            Value::String(text) if kind == 's' => {
                if text.encode_utf16().count() > 100 || text.bytes().any(|b| b <= 0x1f || b == 0x7f)
                {
                    return None;
                }
                text.clone()
            }
            Value::Number(number) if kind == 'n' => {
                let text = number.to_string();
                if text.len() > 30 || text.contains(['e', 'E']) {
                    return None;
                }
                text
            }
            _ => return None,
        };
        filters.insert(name, (kind, text));
    }
    if !["checkIn", "checkOut", "guests"]
        .iter()
        .all(|required| filters.keys().any(|name| name.as_str() == *required))
    {
        return None;
    }

    // Same exact byte format as BookingCacheKey in .NET. Length-framing keeps
    // filter text separate from the key format; UTC day partitions date validity.
    let mut canonical = utc_day.to_string();
    for (name, (kind, value)) in filters {
        use std::fmt::Write as _;
        write!(&mut canonical, "|{name}={kind}{}:{value}", value.len()).ok()?;
    }
    Some(format!(
        "booking:v1:{action}:{:x}",
        Sha256::digest(canonical.as_bytes())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOLDEN: &str =
        "booking:v1:search:46df062cf2a89bdeffd5517baa109198395d2862ea9d92ea68ad95f9226c920f";
    const INPUT: &str = r#"{"q":"Pispalä|=雪","lat":61.4980,"lon":23.7610,"checkOut":"2026-12-27","checkIn":"2026-12-24","guests":4,"country":"FI","radiusKm":20,"sort":"distance","offset":null,"subject":"first","requestId":"x","paymentMode":"hosted"}"#;

    #[test]
    fn search_key_uses_same_golden_bytes_as_dotnet() {
        let alternative = INPUT
            .replace("first", "second")
            .replace("hosted", "bundled");
        assert_eq!(build("search", INPUT, 20801).as_deref(), Some(GOLDEN));
        assert_eq!(
            build("search", &alternative, 20801).as_deref(),
            Some(GOLDEN)
        );
        assert_ne!(build("search", INPUT, 20802).as_deref(), Some(GOLDEN));
        assert_ne!(
            build("search", &INPUT.replace("61.4980", "61.4981"), 20801).as_deref(),
            Some(GOLDEN)
        );
    }

    #[test]
    fn private_actions_unknown_fields_and_ambiguous_types_bypass() {
        assert!(build("quote", INPUT, 20801).is_none());
        assert!(build("search", &INPUT.replace("61.4980", "\"61.4980\""), 20801).is_none());
        assert!(build("search", &INPUT.replace("country", "newFilter"), 20801).is_none());
    }
}
