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
