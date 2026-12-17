//! Shared worker boundary. The host must independently validate and commit replies.
use crate::execution::{Assignment, Policy, Reply, Request, Selection};
use serde_json::{json, Value};
use std::time::Instant;

pub trait Reducer: Policy {
    fn selection(&self) -> Selection;
    fn reduce(&self, request: &Request) -> Reply;
}

// Leave room below the synchronous transport limit for framing.
pub const MAX_FRAME: usize = 5_000_000;

pub fn invoke(
    reducer: &impl Reducer,
    bytes: &[u8],
    deadline: Instant,
) -> Result<Value, &'static str> {
    if bytes.len() > MAX_FRAME {
        return Err("size");
    }
    let mut job = Assignment::start(bytes, &reducer.selection(), reducer, deadline)?;
    let binding = &job.wire_binding;
    let output = match reducer.reduce(job.request()) {
        Reply::Rejected(reason) => json!({"binding":binding,"kind":"reject","reason":reason}),
        Reply::Proposal {
            state,
            result,
            plan,
        } => {
            let plan: Vec<_> = plan.into_iter().map(|d| {
                let mut item = json!({"kind":"message","target":d.target,"operation":d.operation,
                    "commandSchema":d.command_schema,"input":d.input});
                if let Some(due) = d.due {
                    item["kind"]=json!("timer");
                    item["due"]=json!(due);
                }
                item
            }).collect();
            json!({"binding":binding,"kind":"proposal","state":state,"result":result,"plan":plan})
        }
    };
    let encoded = serde_json::to_vec(&output).map_err(|_| "encoding")?;
    if encoded.len() > MAX_FRAME {
        return Err("size");
    }
    job.accept(&encoded)?;
    Ok(output)
}

/// Only the transport and the source of the deadline vary between environments.
#[cfg(feature = "lambda")]
pub async fn run(
    reducer: impl Reducer + Sync + Send + 'static,
) -> Result<(), lambda_runtime::Error> {
    run_with(reducer, None).await
}

#[cfg(feature = "lambda")]
pub async fn run_with(
    reducer: impl Reducer + Sync + Send + 'static,
    program: Option<crate::process::Program>,
) -> Result<(), lambda_runtime::Error> {
    let evaluate = |input: Vec<u8>, deadline| {
        let reducer = &reducer;
        let program = &program;
        async move {
            match program {
                Some(p) => p.invoke(reducer, &input, deadline).await,
                None => invoke(reducer, &input, deadline),
            }
        }
    };
    use lambda_runtime::{service_fn, LambdaEvent};
    use serde_json::value::RawValue;
    use std::{io::Read, time::Duration};
    if std::env::args().nth(1).as_deref() == Some("--local") {
        let mut input = Vec::new();
        std::io::stdin()
            .take(MAX_FRAME as u64 + 1)
            .read_to_end(&mut input)?;
        let result = evaluate(input, Instant::now() + Duration::from_secs(30)).await?;
        serde_json::to_writer(std::io::stdout(), &result)?;
        return Ok(());
    }
    lambda_runtime::run(service_fn(|event: LambdaEvent<Box<RawValue>>| async move {
        let now = Instant::now();
        let remaining = event
            .context
            .deadline()
            .duration_since(std::time::SystemTime::now())
            .unwrap_or_default();
        let deadline = now.checked_add(remaining).ok_or("expired")?;
        evaluate(event.payload.get().as_bytes().to_vec(), deadline).await
    }))
    .await
}
