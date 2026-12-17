use actorport_verify::{
    counter::{Add, Error, Outcome},
    execution::Actor,
};

fn actor() -> Actor {
    ["tenant".into(), "counter".into(), "one".into()]
}

fn add(id: &str, delta: i64) -> Add {
    Add {
        id: id.into(),
        caller: "alice".into(),
        delta,
    }
}

fn query(path: &std::path::Path, sql: &str) -> Vec<u8> {
    let brew = std::path::Path::new("/opt/homebrew/opt/sqlite/bin/sqlite3");
    let bin = if brew.exists() {
        brew
    } else {
        std::path::Path::new("sqlite3")
    };
    let output = std::process::Command::new(bin)
        .args(["-batch", "-bail", "-init", "/dev/null"])
        .arg(path)
        .arg(sql)
        .output()
        .unwrap();
    assert!(output.status.success());
    output.stdout
}

fn edit(path: &std::path::Path, sql: &str) {
    assert!(query(path, sql).is_empty());
}

#[test]
fn rollback_and_reconcile() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("counter.db");

    initialize(&path).unwrap();

    // FAIL leaves the inserted row in the transaction until rollback.
    edit(
        &path,
        "CREATE TRIGGER interrupt AFTER INSERT ON counter_v1
                     BEGIN SELECT RAISE(FAIL, 'interrupt'); END",
    );
    assert!(matches!(
        submit(&path, actor(), add("a", 3), "lost".into()),
        Err(Failure::Storage(_))
    ));
    assert_eq!(query(&path, "SELECT count(*) FROM counter_v1"), b"0\n");
    assert!(restore(&path, actor()).unwrap().history().is_empty());
    edit(&path, "DROP TRIGGER interrupt");
    let Outcome::Committed(first) = submit(&path, actor(), add("a", 3), "winner".into()).unwrap()
    else {
        panic!()
    };

    initialize(&path).unwrap();
    submit(&path, actor(), add("b", -5), "next".into()).unwrap();
    assert_eq!(
        submit(&path, actor(), add("a", 3), "retry".into()).unwrap(),
        Outcome::Duplicate(first.clone())
    );
    assert!(matches!(
        submit(&path, actor(), add("a", 4), "changed".into()),
        Err(Failure::Command(Error::Conflict))
    ));
    let model = restore(&path, actor()).unwrap();
    assert_eq!(model.history().len(), 2);
    assert_eq!(model.history()[0], first);
    assert_eq!(first.attempt, "winner");
    assert_eq!(model.history()[1].messages, [("total", -2), ("change", -5)]);
    let mut other = actor();
    other[0] = "second".into();
    assert!(restore(&path, other).unwrap().history().is_empty());
    edit(
        &path,
        r#"UPDATE counter_v1 SET plan='[["change",3],["total",3]]' WHERE version=1"#,
    );
    assert!(matches!(restore(&path, actor()), Err(Failure::History)));
}

#[test]
fn competing_writers_share_one_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("counter.db");

    initialize(&path).unwrap();
    let start = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        ["left", "right"]
            .map(|attempt| {
                scope.spawn(|| {
                    start.wait();
                    submit(&path, actor(), add("a", 1), attempt.into()).unwrap()
                })
            })
            .map(|handle| handle.join().unwrap())
    });
    match results {
        [Outcome::Committed(a), Outcome::Duplicate(b)]
        | [Outcome::Duplicate(b), Outcome::Committed(a)] => assert_eq!(a, b),
        _ => panic!("expected one winner"),
    }
    assert_eq!(restore(&path, actor()).unwrap().history().len(), 1);
}

#[test]
fn text_survives_shell_and_sql_syntax() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("counter.db");
    initialize(&path).unwrap();
    let command = add("'\n.quit\n\0한글", 2);
    let Outcome::Committed(entry) = submit(&path, actor(), command.clone(), "one".into()).unwrap()
    else {
        panic!()
    };
    assert_eq!(
        restore(&path, actor()).unwrap().history(),
        std::slice::from_ref(&entry)
    );
    assert_eq!(
        submit(&path, actor(), command, "two".into()).unwrap(),
        Outcome::Duplicate(entry)
    );
}

#[path = "support/sqlite.rs"]
pub mod sqlite;
use sqlite::*;
