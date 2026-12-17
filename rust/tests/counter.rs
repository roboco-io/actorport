use actorport_verify::counter::*;
use serde_json::{json, Value};

fn counter(key: &str) -> Counter {
    Counter::new(["tenant".into(), "counter".into(), key.into()])
}

fn add(id: &str, caller: &str, delta: i64) -> Add {
    Add {
        id: id.into(),
        caller: caller.into(),
        delta,
    }
}

#[test]
fn fixed_histories() {
    let cases: Vec<Vec<Vec<Value>>> =
        serde_json::from_str(include_str!("../../protocol/counter.json")).unwrap();
    for steps in cases {
        let mut model = counter("counter");
        let mut entries = vec![];
        for (i, row) in steps.iter().enumerate() {
            let command = add(
                row[0].as_str().unwrap(),
                row[1].as_str().unwrap(),
                row[2].as_i64().unwrap(),
            );
            let attempt = format!("attempt-{i}");
            match model.submit(command.clone(), attempt.clone()) {
                Err(Error::Conflict) => assert_eq!(row[3], "conflict"),
                Ok(outcome) => {
                    let entry = match outcome {
                        Outcome::Committed(e) => {
                            assert_eq!(row[3], "committed");
                            assert_eq!(e.attempt, attempt);
                            entries.push(e.clone());
                            e
                        }
                        Outcome::Duplicate(e) => {
                            assert_eq!(row[3], "duplicate");
                            assert_eq!(entries[e.version as usize - 1], e);
                            e
                        }
                    };
                    assert_eq!(entry.command, command);
                    assert_eq!(
                        json!([entry.version, entry.state, entry.messages]),
                        json!(row[4..])
                    );
                }
                Err(e) => panic!("{e:?}"),
            }
            assert_eq!(model.history(), entries);
        }
    }
}

#[test]
fn interrupted_and_competing_writes() {
    for delta in -16..=16 {
        let mut model = counter("a");
        let cmd = add("one", "alice", delta);
        drop(model.prepare(cmd.clone(), "lost".into()).unwrap());
        assert!(model.history().is_empty());
        let prepare = |c| model.prepare(c, "late".into()).unwrap();
        let duplicate = prepare(cmd.clone());
        let conflict = prepare(add("one", "alice", delta + 1));
        let stale = prepare(add("two", "alice", 1));
        let mut other = counter("b");
        assert_eq!(other.commit(prepare(cmd.clone())), Err(Error::Stale));
        assert!(other.history().is_empty());
        let Ok(Outcome::Committed(winner)) = model.submit(cmd.clone(), "winner".into()) else {
            panic!()
        };
        assert_eq!(
            model.commit(duplicate),
            Ok(Outcome::Duplicate(winner.clone()))
        );
        assert_eq!(model.commit(conflict), Err(Error::Conflict));
        assert_eq!(model.commit(stale), Err(Error::Stale));
        assert_eq!(
            model.submit(cmd, "retry".into()),
            Ok(Outcome::Duplicate(winner.clone()))
        );
        assert_eq!(model.history(), [winner]);
        let Ok(Outcome::Committed(next)) = model.submit(add("two", "alice", 1), "fresh".into())
        else {
            panic!()
        };
        assert_eq!((next.version, next.state), (2, delta + 1));
    }
}

#[test]
fn lookup_precedes_overflow() {
    let mut model = counter("a");
    let max = add("max", "alice", 9007199254740991);
    model.submit(max.clone(), "first".into()).unwrap();
    assert_eq!(
        model.submit(add("bad", "alice", 1), "overflow".into()),
        Err(Error::Range)
    );
    assert!(matches!(
        model.submit(max, "again".into()),
        Ok(Outcome::Duplicate(_))
    ));
    assert_eq!(model.history().len(), 1);
}
