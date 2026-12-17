//! Disposable, trusted integer counter trial against the released v0.1.0 row layout.
use actorport_verify::counter::transition;
use aws_sdk_dynamodb::{
    types::{AttributeValue as A, ConditionCheck, Put, TransactWriteItem as Write},
    Client,
};
use lambda_runtime::{service_fn, Error, LambdaEvent};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use time::{macros::format_description, OffsetDateTime};

type Result<T> = std::result::Result<T, Error>;
type Row = HashMap<String, A>;
fn s(v: &str) -> A {
    A::S(v.to_owned())
}
fn digest(v: &V) -> String {
    format!("{:x}", Sha256::digest(v.to_string()))
}
fn row(r: &Row) -> Result<V> {
    Ok(serde_json::from_str(
        r.get("data")
            .and_then(|x| x.as_s().ok())
            .ok_or("missing data")?,
    )?)
}
fn id(v: &V) -> Result<&str> {
    v.as_str()
        .filter(|x| {
            !x.is_empty()
                && x.len() <= 100
                && x.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .ok_or_else(|| "id".into())
}
fn key(v: u64) -> String {
    format!("v{v:016}")
}
fn checked(mut e: V, actor: &str) -> Result<V> {
    let hash = e
        .as_object_mut()
        .and_then(|o| o.remove("hash"))
        .ok_or("hash")?;
    if digest(&e) != hash
        || e["actor"] != actor
        || e["code"] != "counter-1"
        || e["state"].as_i64().is_none()
        || e["version"].as_u64().is_none()
    {
        return Err("corrupt entry".into());
    }
    e["hash"] = hash;
    Ok(e)
}
async fn get(db: &Client, table: &str, actor: &str, k: &str) -> Result<Option<V>> {
    let response = db
        .get_item()
        .table_name(table)
        .key("actor", s(actor))
        .key("k", s(k))
        .consistent_read(true)
        .send()
        .await?;
    response.item().map(row).transpose()
}
async fn history(db: &Client, table: &str, actor: &str, last: bool) -> Result<Vec<V>> {
    let mut cursor = None;
    let mut result = vec![];
    loop {
        let page = db
            .query()
            .table_name(table)
            .key_condition_expression("actor = :a AND begins_with(k,:v)")
            .expression_attribute_values(":a", s(actor))
            .expression_attribute_values(":v", s("v"))
            .consistent_read(true)
            .scan_index_forward(!last)
            .set_limit(last.then_some(1))
            .set_exclusive_start_key(cursor)
            .send()
            .await?;
        for item in page.items() {
            let e = checked(row(item)?, actor)?;
            if item.get("k") != Some(&s(&key(e["version"].as_u64().ok_or("version")?))) {
                return Err("wrong key".into());
            }
            result.push(e);
        }
        cursor = page.last_evaluated_key;
        if last || cursor.is_none() {
            break;
        }
    }
    Ok(result)
}
fn replay(rows: &[V]) -> Result<V> {
    let mut state = 0;
    let mut previous = json!("");
    let mut ids = std::collections::HashSet::new();
    for (i, r) in rows.iter().enumerate() {
        state = transition(state, r["command"]["add"].as_i64().ok_or("delta")?)
            .map_err(|_| "range")?
            .0;
        if r["version"] != i + 1
            || r["state"] != state
            || r["previous"] != previous
            || !ids.insert(id(&r["id"])?)
        {
            return Err("replay".into());
        }
        previous = r["hash"].clone();
    }
    Ok(json!({"version":rows.len(),"state":state,"hash":previous}))
}
fn writes(table: &str, actor: &str, epoch: &str, items: Vec<(String, V)>) -> Result<Vec<Write>> {
    let fence = ConditionCheck::builder()
        .table_name(table)
        .key("actor", s("_control"))
        .key("k", s("writer"))
        .condition_expression("#d = :w")
        .expression_attribute_names("#d", "data")
        .expression_attribute_values(":w", s(&format!("rust-{epoch}")))
        .build()?;
    let mut tx = vec![Write::builder().condition_check(fence).build()];
    for (k, v) in items {
        let put = Put::builder()
            .table_name(table)
            .item("actor", s(actor))
            .item("k", s(&k))
            .item("data", s(&v.to_string()))
            .condition_expression("attribute_not_exists(k)")
            .build()?;
        tx.push(Write::builder().put(put).build());
    }
    Ok(tx)
}
async fn handle(db: &Client, table: &str, event: LambdaEvent<V>) -> Result<V> {
    let v = event.payload;
    let a = id(&v["actor"])?;
    if v["op"] == "shadow" {
        return replay(&history(db, table, a, false).await?);
    }
    let cmd = id(&v["id"])?;
    let epoch = id(&v["epoch"])?;
    let delta = v["add"].as_i64().ok_or("delta")?;
    let pad = v["pad"]
        .as_str()
        .filter(|p| p.len() <= 32768 && p.bytes().all(|b| b == b'x'))
        .ok_or("padding")?;
    let attempt = event.context.request_id;
    let now = OffsetDateTime::now_utc().format(format_description!(
        "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
    ))?;
    let request = json!({"actor":a,"id":cmd,"caller":"trial","command":{"add":delta,"pad":pad}});
    let hash = digest(&request);
    let meta = json!({"id":cmd,"caller":"trial","attempt":attempt,"requestHash":hash,"time":now});
    let receipt_key = format!("c{cmd}");
    for retry in 0..8 {
        let mut terminal = meta.clone();
        let mut items = vec![];
        let (entry, duplicate, conflict) = if let Some(receipt) =
            get(db, table, a, &receipt_key).await?
        {
            let version = receipt["version"].as_u64().ok_or("version")?;
            let original = checked(get(db, table, a, &key(version)).await?.ok_or("receipt")?, a)?;
            if original["hash"] != receipt["hash"]
                || original["id"] != cmd
                || original["version"] != version
                || digest(
                    &json!({"actor":a,"id":cmd,"caller":original["caller"],"command":original["command"]}),
                ) != receipt["requestHash"]
            {
                return Err("receipt mismatch".into());
            }
            let conflict = receipt["requestHash"] != hash;
            terminal["outcome"] = json!(if conflict { "conflict" } else { "duplicate" });
            (original, true, conflict)
        } else {
            let head = history(db, table, a, true).await?.pop();
            let (base, version, previous) = match head {
                None => (0, 1, json!("")),
                Some(e) => (
                    e["state"].as_i64().ok_or("state")?,
                    e["version"]
                        .as_u64()
                        .filter(|n| *n < 9007199254740991)
                        .ok_or("version")?
                        + 1,
                    e["hash"].clone(),
                ),
            };
            let state = transition(base, delta).map_err(|_| "range")?.0;
            let mut entry = request.clone();
            entry.as_object_mut().ok_or("request")?.extend(json!({"version":version,"state":state,"previous":previous,"code":"counter-1","time":now,"attempt":attempt}).as_object().unwrap().clone());
            entry["hash"] = json!(digest(&entry));
            items.push((key(version), entry.clone()));
            items.push((
                receipt_key.clone(),
                json!({"version":version,"requestHash":hash,"hash":entry["hash"]}),
            ));
            terminal["outcome"] = json!("committed");
            terminal["version"] = json!(version);
            (entry, false, false)
        };
        items.push((format!("a{attempt}"), terminal));
        let tx = writes(table, a, epoch, items)?;
        match db
            .transact_write_items()
            .set_transact_items(Some(tx))
            .send()
            .await
        {
            Ok(_) => {
                if conflict {
                    return Err("conflict".into());
                }
                if !duplicate && v["loseAck"] == true {
                    return Err("lost_ack".into());
                }
                return Ok(entry);
            }
            Err(error) => {
                use aws_sdk_dynamodb::operation::transact_write_items::TransactWriteItemsError;
                if let Some(TransactWriteItemsError::TransactionCanceledException(e)) =
                    error.as_service_error()
                {
                    let reasons = e.cancellation_reasons();
                    if reasons.first().and_then(|r| r.code()) == Some("ConditionalCheckFailed") {
                        return Err("fenced".into());
                    }
                    if reasons.iter().any(|r| {
                        matches!(
                            r.code(),
                            Some("ConditionalCheckFailed" | "TransactionConflict")
                        )
                    }) {
                        tokio::time::sleep(std::time::Duration::from_millis(2 << retry)).await;
                        continue;
                    }
                }
                return Err("unknown_commit".into());
            }
        }
    }
    Err("contention".into())
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<()> {
    let table = std::env::var("ACTOR_TABLE")?;
    let config = aws_config::defaults(aws_config::BehaviorVersion::latest())
        .load()
        .await;
    let db = Client::new(&config);
    lambda_runtime::run(service_fn(|e| handle(&db, &table, e))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guard_is_inside_every_transaction() {
        let items = vec![
            ("v1".into(), json!(1)),
            ("c1".into(), json!(2)),
            ("a1".into(), json!(3)),
        ];
        let tx = writes("table", "one", "e1", items).unwrap();
        assert_eq!(tx.len(), 4);
        let guard = tx[0].condition_check().unwrap();
        assert_eq!(
            guard.expression_attribute_values().unwrap()[":w"],
            s("rust-e1")
        );
        assert!(tx[1..]
            .iter()
            .all(|w| w.put().unwrap().condition_expression() == Some("attribute_not_exists(k)")));
    }
    #[test]
    fn snapshot_and_chain_are_independent_checks() {
        let mut row = json!({"actor":"x","version":1,"previous":"","command":{"add":2},"id":"a","state":2,"code":"counter-1"});
        row["hash"] = json!(digest(&row));
        assert_eq!(
            replay(&[checked(row.clone(), "x").unwrap()]).unwrap()["state"],
            2
        );
        assert!(checked(row.clone(), "y").is_err());
        row["state"] = json!(8);
        assert!(checked(row.clone(), "x").is_err());
        assert!(replay(&[row]).is_err());
    }
}
