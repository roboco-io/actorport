use actorport_verify::execution::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

struct Counter;
impl Policy for Counter {
    fn admit(&self, r: &Request) -> bool {
        r.state.is_u64() && r.input.is_null()
    }
    fn allows(&self, r: &Request, reply: &Reply) -> bool {
        match reply {
            Reply::Rejected(_) => true,
            Reply::Proposal { state, plan, .. } => {
                state.is_u64()
                    && plan.iter().all(|d| {
                        d.target[0] == r.binding.actor[0]
                            && d.command_schema == "add-1"
                            && d.input.is_null()
                    })
            }
        }
    }
}

fn request() -> Value {
    json!({"binding":{"actor":["t","counter","blue"],"commandId":"c7","attemptId":"a1","executionId":"e1",
        "selection":{"version":1,"profile":"integer-1","stateSchema":"counter-1","commandSchema":"add-1",
        "reducerVersion":"v1","artifactHash":"a".repeat(64)},
        "baseVersion":8,"stateHash":"4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a"},
        "state":4,"caller":"sam","operation":"add","input":null,"captured":[]})
}
fn start(v: &Value) -> Result<Assignment<'static>, &'static str> {
    until(v, Instant::now() + Duration::from_secs(60))
}
fn until(v: &Value, deadline: Instant) -> Result<Assignment<'static>, &'static str> {
    Assignment::start(
        v.to_string().as_bytes(),
        &Selection {
            state_schema: "counter-1".into(),
            command_schema: "add-1".into(),
            reducer_version: "v1".into(),
            artifact_hash: "a".repeat(64),
        },
        &Counter,
        deadline,
    )
}
fn proposal() -> Value {
    json!({"binding":request()["binding"],"kind":"proposal","state":7,"result":null,"plan":[
        {"kind":"message","target":["t","counter","red"],"operation":"add","commandSchema":"add-1","input":null},
        {"kind":"timer","target":["t","counter","green"],"operation":"add","commandSchema":"add-1","input":null,"due":"2028-02-29T00:00:00.000Z"}]})
}
fn send(a: &mut Assignment, v: &Value) -> Result<Reply, &'static str> {
    a.accept(v.to_string().as_bytes())
}

#[test]
fn ordered_once() {
    let mut a = start(&request()).unwrap();
    let Reply::Proposal { plan, result, .. } = send(&mut a, &proposal()).unwrap() else {
        panic!()
    };
    assert!(result.is_null());
    assert_eq!(plan[0].target[2], "red");
    assert!(plan[0].due.is_none());
    assert_eq!(plan[1].due.as_deref(), Some("2028-02-29T00:00:00.000Z"));
    assert_eq!(send(&mut a, &proposal()).unwrap_err(), "stale_reply");
}

#[test]
fn binding_and_lifetime() {
    let mut a = start(&request()).unwrap();
    for path in [
        "/actor/2",
        "/commandId",
        "/attemptId",
        "/executionId",
        "/selection/reducerVersion",
        "/selection/commandSchema",
        "/selection/stateSchema",
        "/selection/artifactHash",
        "/baseVersion",
        "/stateHash",
    ] {
        let mut v = proposal();
        *v["binding"].pointer_mut(path).unwrap() = match path {
            "/baseVersion" => json!(9),
            "/stateHash" | "/selection/artifactHash" => json!("b".repeat(64)),
            _ => json!("other"),
        };
        assert_eq!(send(&mut a, &v).unwrap_err(), "stale_reply", "{path}");
    }
    let rejection = json!({"binding":request()["binding"],"kind":"reject","reason":"limit"});
    assert!(matches!(send(&mut a,&rejection),Ok(Reply::Rejected(s)) if s=="limit"));
    assert_eq!(send(&mut a, &rejection).unwrap_err(), "stale_reply");
    let mut a = start(&request()).unwrap();
    a.invalidate();
    assert_eq!(send(&mut a, &proposal()).unwrap_err(), "stale_reply");
}

#[test]
fn admission() {
    for (path, value, code) in [
        ("/binding/selection/version", json!(2), "unsupported"),
        ("/binding/selection/profile", json!("other"), "unsupported"),
        (
            "/binding/selection/artifactHash",
            json!("b".repeat(64)),
            "selection",
        ),
        ("/binding/baseVersion", json!(-1), "version"),
        ("/binding/actor/1", json!("bad id"), "invalid identifier"),
        ("/state", json!(5), "state_hash"),
        ("/input", json!(false), "policy"),
    ] {
        let mut v = request();
        *v.pointer_mut(path).unwrap() = value;
        assert_eq!(start(&v).err(), Some(code));
    }
    let mut v = request();
    v.as_object_mut().unwrap().remove("input");
    assert_eq!(start(&v).err(), Some("fields"));
}

#[test]
fn invalid_plans_and_variants() {
    let mut a = start(&request()).unwrap();
    for (path, value, code) in [
        ("/plan/1/due", json!("2027-02-29T00:00:00.000Z"), "due"),
        ("/plan/1/target/0", json!("foreign"), "policy"),
        ("/plan/1/commandSchema", json!("unknown"), "policy"),
        ("/plan/0/kind", json!("timer"), "fields"),
        ("/plan/1/kind", json!("message"), "fields"),
        ("/plan", Value::Null, "plan"),
        ("/state", Value::Null, "policy"),
    ] {
        let mut v = proposal();
        *v.pointer_mut(path).unwrap() = value;
        assert_eq!(send(&mut a, &v).unwrap_err(), code);
    }
    let mut v = proposal();
    v["reason"] = json!("limit");
    assert_eq!(send(&mut a, &v).unwrap_err(), "fields");
    assert_eq!(
        a.accept(br#"{"kind":null,"kind":"proposal"}"#).unwrap_err(),
        "duplicate"
    );
    assert_eq!(a.accept(br#"{"state":1e-400}"#).unwrap_err(), "number");
}

#[test]
fn expired_assignment() {
    let v = request();
    assert_eq!(until(&v, Instant::now()).err(), Some("expired"));
    let deadline = Instant::now() + Duration::from_millis(250);
    let mut a = until(&v, deadline).unwrap();
    std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
    assert_eq!(send(&mut a, &proposal()).unwrap_err(), "stale_reply");
}

#[test]
fn cannot_advance_past_integer_profile() {
    let mut v = request();
    v["binding"]["baseVersion"] = json!(9007199254740991_u64);
    let mut a = start(&v).unwrap();
    let mut reply = proposal();
    reply["binding"] = v["binding"].take();
    assert_eq!(send(&mut a, &reply).unwrap_err(), "version");
}
