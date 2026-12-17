//! Local counter only. Each row is a receipt, state and pending plan.
use actorport_verify::{
    counter::{Add, Counter, Entry, Error, Outcome},
    execution::Actor,
};
use std::{
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
};

#[derive(Debug)]
pub enum Failure {
    Command(Error),
    History,
    Storage(io::Error),
    UnknownCommit(io::Error),
}

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        Self::Storage(error)
    }
}

/// Check the shell before giving it a database path.
fn shell() -> io::Result<Command> {
    let brew = Path::new("/opt/homebrew/opt/sqlite/bin/sqlite3");
    let bin = if cfg!(target_os = "macos") && brew.exists() {
        brew
    } else {
        Path::new("sqlite3")
    };
    let version = Command::new(bin).arg("-version").output()?;
    let numbers = String::from_utf8_lossy(&version.stdout);
    let mut fields = numbers.split('.');
    if !version.status.success()
        || fields.next() != Some("3")
        || !matches!(
            fields.next().and_then(|s| s.parse::<u32>().ok()),
            Some(54..)
        )
    {
        return Err(io::Error::other("requires SQLite 3.54 or later in 3.x"));
    }
    let mut cmd = Command::new(bin);
    cmd.args(["-batch", "-bail", "-init", "/dev/null", "-list"]);
    Ok(cmd)
}

// One shell owns one transaction. Closing stdin rolls back unfinished work.
struct Session {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Drop for Session {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

impl Session {
    fn open(path: &Path) -> io::Result<Self> {
        let mut child = shell()?
            .arg(std::path::absolute(path)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, output })
    }

    // Only internal SQL. Each result is a single JSON array or an integer.
    fn run(&mut self, sql: &str) -> io::Result<Vec<String>> {
        writeln!(
            self.child.stdin.as_mut().unwrap(),
            ".timeout 5000\n{sql};\n.print done"
        )?;
        let mut rows = vec![];
        loop {
            let mut line = String::new();
            if self.output.read_line(&mut line)? == 0 {
                return Err(io::Error::other("SQLite stopped before completion"));
            }
            if line == "done\n" {
                return Ok(rows);
            }
            rows.push(line);
        }
    }
}

// Keep all caller bytes out of SQL and shell syntax, including LF and NUL.
fn literal(value: &str) -> String {
    use std::fmt::Write;
    let mut sql = String::from("CAST(X'");
    for byte in value.bytes() {
        write!(sql, "{byte:02x}").unwrap();
    }
    sql.push_str("' AS TEXT)");
    sql
}

pub fn initialize(path: &Path) -> Result<(), Failure> {
    Session::open(path)?.run(
        "CREATE TABLE IF NOT EXISTS counter_v1 (
            actor TEXT NOT NULL, version INTEGER NOT NULL, command TEXT NOT NULL,
            caller TEXT NOT NULL, delta INTEGER NOT NULL, attempt TEXT NOT NULL,
            state INTEGER NOT NULL, plan TEXT NOT NULL,
            PRIMARY KEY(actor, version), UNIQUE(actor, command), UNIQUE(actor, attempt)
        ) STRICT",
    )?;
    Ok(())
}

fn plan(entry: &Entry) -> String {
    serde_json::json!(entry.messages).to_string()
}

fn key(actor: &Actor) -> String {
    literal(&serde_json::json!(actor).to_string())
}

/// Recompute every transition without delivering any messages.
pub fn restore(path: &Path, actor: Actor) -> Result<Counter, Failure> {
    replay(&mut Session::open(path)?, actor)
}

fn replay(db: &mut Session, actor: Actor) -> Result<Counter, Failure> {
    let rows = db.run(&format!(
        "SELECT json_array(command,caller,delta,attempt,version,state,plan)
        FROM counter_v1 WHERE actor = {} ORDER BY version",
        key(&actor)
    ))?;
    let mut model = Counter::new(actor);
    for row in rows {
        let (id, caller, delta, attempt, version, state, stored): (
            String,
            String,
            i64,
            String,
            u64,
            i64,
            String,
        ) = serde_json::from_str(&row).map_err(|_| Failure::History)?;
        let Ok(Outcome::Committed(entry)) = model.submit(Add { id, caller, delta }, attempt) else {
            return Err(Failure::History);
        };
        if entry.version != version || entry.state != state || plan(&entry) != stored {
            return Err(Failure::History);
        }
    }
    Ok(model)
}

/// Serialize local writers before reading receipts. Retry an uncertain commit
/// with the original command and a fresh attempt on a new connection.
pub fn submit(
    path: &Path,
    actor: Actor,
    command: Add,
    attempt: String,
) -> Result<Outcome, Failure> {
    let mut db = Session::open(path)?;
    db.run("BEGIN IMMEDIATE")?;
    let mut model = replay(&mut db, actor.clone())?;
    let outcome = model.submit(command, attempt).map_err(Failure::Command)?;
    if let Outcome::Committed(entry) = &outcome {
        let inserted = db.run(&format!(
            "INSERT INTO counter_v1 (actor,version,command,caller,delta,attempt,state,plan)
             VALUES ({},{},{},{},{},{},{},{}); SELECT changes()",
            key(&actor),
            entry.version,
            literal(&entry.command.id),
            literal(&entry.command.caller),
            entry.command.delta,
            literal(&entry.attempt),
            entry.state,
            literal(&plan(entry))
        ))?;
        if inserted != ["1\n"] {
            return Err(Failure::History);
        }
    }
    db.run("COMMIT").map_err(Failure::UnknownCommit)?;
    Ok(outcome)
}

/// All plans remain pending in this fixture. Discover actors and validate
/// their histories in one read snapshot before exposing any work.
pub fn recover_pending(path: &Path) -> Result<Vec<(Actor, Entry)>, Failure> {
    let mut db = Session::open(path)?;
    db.run("BEGIN")?;
    let mut pending = Vec::new();
    for row in db.run("SELECT DISTINCT actor FROM counter_v1 ORDER BY actor")? {
        let actor: Actor = serde_json::from_str(&row).map_err(|_| Failure::History)?;
        let model = replay(&mut db, actor.clone())?;
        if model.history().is_empty() {
            return Err(Failure::History);
        }
        for entry in model.history() {
            pending.push((actor.clone(), entry.clone()));
        }
    }
    db.run("COMMIT")?;
    Ok(pending)
}
