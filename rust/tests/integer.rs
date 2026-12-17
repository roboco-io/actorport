use actorport_verify::portable::preimage;
use serde_json::Value;

fn expand(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .map(|p| {
                if p.is_string() {
                    expand(p)
                } else {
                    expand(&p[0]).repeat(p[1].as_u64().unwrap() as usize)
                }
            })
            .collect(),
        _ => panic!("invalid vector"),
    }
}

#[test]
fn integer_corpus() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../protocol/integer-1.json")).unwrap();
    assert!(!cases.is_empty());
    for c in cases {
        let input = if let Some(hex) = c["hex"].as_str() {
            (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
                .collect()
        } else {
            expand(&c["raw"]).into_bytes()
        };
        let expected = match c["error"].as_str() {
            Some(code) => Err(code),
            None => Ok(expand(&c["canonical"])),
        };
        assert_eq!(preimage(&input), expected, "{}", c["id"]);
    }
}
