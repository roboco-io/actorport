use actorport_verify::{
    counter::transition,
    execution::{Delivery, Policy, Reply, Request, Selection},
    process::Program,
    worker::{run_with, Reducer},
};
use serde_json::json;

struct Counter(String);
impl Policy for Counter {
    fn admit(&self, r: &Request) -> bool {
        r.binding.actor[1] == "counter"
            && r.operation == "add"
            && r.state.is_i64()
            && r.input.is_i64()
    }
    fn allows(&self, r: &Request, reply: &Reply) -> bool {
        let expected = transition(r.state.as_i64().unwrap(), r.input.as_i64().unwrap());
        match (expected, reply) {
            (Err(_), Reply::Rejected(reason)) => reason == "range",
            (
                Ok((total, messages)),
                Reply::Proposal {
                    state,
                    result,
                    plan,
                },
            ) => {
                state.as_i64() == Some(total)
                    && result == state
                    && plan.len() == messages.len()
                    && plan.iter().zip(messages).all(|(d, (op, value))| {
                        d.target[0] == r.binding.actor[0]
                            && d.target[1] == "observer"
                            && d.target[2] == r.binding.actor[2]
                            && d.operation == op
                            && d.command_schema == "event-1"
                            && d.input.as_i64() == Some(value)
                            && d.due.is_none()
                    })
            }
            _ => false,
        }
    }
}
impl Reducer for Counter {
    fn selection(&self) -> Selection {
        Selection {
            state_schema: "counter-1".into(),
            command_schema: "add-1".into(),
            reducer_version: "v1".into(),
            artifact_hash: self.0.clone(),
        }
    }
    fn reduce(&self, r: &Request) -> Reply {
        let Ok((state, messages)) =
            transition(r.state.as_i64().unwrap(), r.input.as_i64().unwrap())
        else {
            return Reply::Rejected("range".into());
        };
        let [tenant, _, key] = &r.binding.actor;
        Reply::Proposal {
            state: json!(state),
            result: json!(state),
            plan: messages
                .into_iter()
                .map(|(op, n)| Delivery {
                    target: [tenant.clone(), "observer".into(), key.clone()],
                    operation: op.into(),
                    command_schema: "event-1".into(),
                    input: json!(n),
                    due: None,
                })
                .collect(),
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), lambda_runtime::Error> {
    let wasm;
    let java;
    let classes;
    let args = match std::env::var("ACTORPORT_COUNTER_ENGINE").as_deref() {
        Err(std::env::VarError::NotPresent) | Ok("rust") => None,
        Ok("python") => Some(vec!["-E", "-s", "-B", "protocol/counter_process.py"]),
        Ok("typescript") => Some(vec!["protocol/counter_process.mts"]),
        Ok("java") => {
            java = std::env::var("ACTORPORT_JAVA")?;
            classes = std::env::var("ACTORPORT_CLASSES")?;
            Some(vec!["protocol/java/bridge.mts", &java, &classes])
        }
        Ok("wasm") => {
            wasm = std::env::var("ACTORPORT_WASM")?;
            Some(vec![
                "--wasm-max-mem-pages=2048",
                "protocol/wasm/run.cjs",
                &wasm,
            ])
        }
        Ok("go") => Some(vec![]),
        _ => return Err("engine".into()),
    };
    let program = if let Some(args) = args {
        Some(Program {
            executable: std::env::var("ACTORPORT_INTERPRETER")?.into(),
            arguments: args.into_iter().map(String::from).collect(),
        })
    } else {
        None
    };
    run_with(Counter(std::env::var("ACTORPORT_ARTIFACT_HASH")?), program).await
}
