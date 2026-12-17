use actorport_verify::{canonical_bytes, verify};
use serde_json::Value;
#[test]
fn portable_bytes() {
    for bad in [
        r#"{"a":1,"\u0061":2}"#,
        "-0",
        "1e20",
        "0.1",
        "9007199254740992",
        "-9007199254740992",
        r#""\ud800""#,
        "1e-400",
        "0 1",
    ] {
        assert!(canonical_bytes(bad.as_bytes()).is_err(), "{bad}")
    }
    assert!(canonical_bytes(&[0xff]).is_err());
    assert_eq!(
        canonical_bytes("{\"\\ue000\":1,\"😀\":null}".as_bytes()).unwrap(),
        "{\"😀\":null,\"\u{e000}\":1}"
    );
}
#[test]
fn original_preview_export() {
    let sample: Value = serde_json::from_str(include_str!("../../protocol/preview.json")).unwrap();
    let pem = sample["key"].as_str().unwrap();
    let mut history = sample["history"].clone();
    let proof = sample["proof"].to_string();
    let check =
        |h: &Value, actor: &str| verify(h.to_string().as_bytes(), proof.as_bytes(), pem, actor);
    assert!(check(&history, "counter").is_ok());
    assert!(check(&history, "other").is_err());
    assert!(verify(
        history.to_string().as_bytes(),
        proof.as_bytes(),
        "bad",
        "counter"
    )
    .is_err());
    history[1]["state"] = 8.into();
    assert!(check(&history, "counter").is_err());
    history.as_array_mut().unwrap().pop();
    assert!(check(&history, "counter").is_err());
}

#[test]
fn legacy_input_bounds() {
    let limit = 16 * 1024 * 1024;
    let mut padded = vec![b' '; limit + 1];
    padded[0] = b'0';
    for size in [limit - 1, limit] {
        assert_eq!(canonical_bytes(&padded[..size]).unwrap(), "0");
    }
    assert!(canonical_bytes(&padded).is_err());

    const MAX: i64 = 9_007_199_254_740_991;
    for magnitude in MAX - 32..=MAX + 32 {
        for number in [magnitude, -magnitude] {
            let raw = format!(r#"{{"command":[{number}]}}"#);
            let result = canonical_bytes(raw.as_bytes());
            if magnitude <= MAX {
                assert_eq!(result.unwrap(), raw);
            } else {
                assert!(result.is_err(), "{raw}");
            }
        }
    }
}
