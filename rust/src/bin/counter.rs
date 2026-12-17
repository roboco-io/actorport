use actorport_verify::{
    counter::transition,
    execution::{Delivery, Policy, Reply, Request, Selection},
    worker::{run, Reducer},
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
        match reply {
            Reply::Rejected(reason) => reason == "range",
            Reply::Proposal {
                state,
                result,
                plan,
            } => {
                state.is_i64()
                    && result == state
                    && plan.len() == 2
                    && plan.iter().zip(["total", "change"]).all(|(d, op)| {
                        d.target
                            == [
                                r.binding.actor[0].clone(),
                                "observer".into(),
                                r.binding.actor[2].clone(),
                            ]
                            && d.operation == op
                            && d.command_schema == "event-1"
                            && d.input.is_i64()
                            && d.due.is_none()
                    })
            }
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
    run(Counter(std::env::var("ACTORPORT_ARTIFACT_HASH")?)).await
}
