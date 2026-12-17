//! Draft RFC 0001 reducer documents. The host owns authentication, negotiation,
//! monotonic time and the final transactional ownership and snapshot checks.
use super::{canonical, id, portable::decode, valid_time, SAFE};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Instant;

type Checked<T> = Result<T, &'static str>;
pub type Actor = [String; 3];

#[derive(Debug, PartialEq, Eq)]
pub struct Selection {
    pub state_schema: String,
    pub command_schema: String,
    pub reducer_version: String,
    pub artifact_hash: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Binding {
    pub actor: Actor,
    pub command_id: String,
    pub attempt_id: String,
    pub execution_id: String,
    pub selection: Selection,
    pub base_version: u64,
    pub state_hash: String,
}

#[derive(Debug)]
pub struct Request {
    pub binding: Binding,
    pub state: Value,
    pub caller: String,
    pub operation: String,
    pub input: Value,
    pub captured: Value,
}

#[derive(Debug)]
pub struct Delivery {
    pub target: Actor,
    pub operation: String,
    pub command_schema: String,
    pub input: Value,
    pub due: Option<String>,
}

#[derive(Debug)]
pub enum Reply {
    Rejected(String),
    Proposal {
        state: Value,
        result: Value,
        plan: Vec<Delivery>,
    },
}

fn fields<const N: usize>(v: &Value, names: [&str; N]) -> Checked<()> {
    if v.as_object()
        .is_some_and(|o| o.len() == N && names.iter().all(|k| o.contains_key(*k)))
    {
        Ok(())
    } else {
        Err("fields")
    }
}

fn actor(v: &Value) -> Checked<Actor> {
    let [tenant, kind, key] = v.as_array().ok_or("actor")?.as_slice() else {
        return Err("actor");
    };
    Ok([id(tenant)?.into(), id(kind)?.into(), id(key)?.into()])
}

fn digest(v: &Value) -> Checked<String> {
    v.as_str()
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .map(String::from)
        .ok_or("digest")
}

fn binding(v: &Value) -> Checked<Binding> {
    fields(
        v,
        [
            "actor",
            "commandId",
            "attemptId",
            "executionId",
            "selection",
            "baseVersion",
            "stateHash",
        ],
    )?;
    let s = &v["selection"];
    fields(
        s,
        [
            "version",
            "profile",
            "stateSchema",
            "commandSchema",
            "reducerVersion",
            "artifactHash",
        ],
    )?;
    if s["version"] != 1 || s["profile"] != "integer-1" {
        return Err("unsupported");
    }
    Ok(Binding {
        actor: actor(&v["actor"])?,
        command_id: id(&v["commandId"])?.into(),
        attempt_id: id(&v["attemptId"])?.into(),
        execution_id: id(&v["executionId"])?.into(),
        selection: Selection {
            state_schema: id(&s["stateSchema"])?.into(),
            command_schema: id(&s["commandSchema"])?.into(),
            reducer_version: id(&s["reducerVersion"])?.into(),
            artifact_hash: digest(&s["artifactHash"])?,
        },
        base_version: v["baseVersion"].as_u64().ok_or("version")?,
        state_hash: digest(&v["stateHash"])?,
    })
}

fn delivery(mut v: Value) -> Checked<Delivery> {
    let due = match v["kind"].as_str() {
        Some("message") => {
            fields(
                &v,
                ["kind", "target", "operation", "commandSchema", "input"],
            )?;
            None
        }
        Some("timer") => {
            fields(
                &v,
                [
                    "kind",
                    "target",
                    "operation",
                    "commandSchema",
                    "input",
                    "due",
                ],
            )?;
            let t = v["due"]
                .as_str()
                .filter(|t| valid_time(t) && t.bytes().take(4).all(|b| b.is_ascii_digit()))
                .ok_or("due")?;
            Some(t.into())
        }
        _ => return Err("kind"),
    };
    Ok(Delivery {
        target: actor(&v["target"])?,
        operation: id(&v["operation"])?.into(),
        command_schema: id(&v["commandSchema"])?.into(),
        input: v["input"].take(),
        due,
    })
}

/// The host supplies application schema checks and target authorization.
pub trait Policy {
    fn admit(&self, request: &Request) -> bool;
    fn allows(&self, request: &Request, reply: &Reply) -> bool;
}

pub struct Assignment<'a> {
    request: Request,
    pub(crate) wire_binding: Value,
    policy: &'a dyn Policy,
    deadline: Instant,
    active: bool,
}

impl<'a> Assignment<'a> {
    pub fn start(
        bytes: &[u8],
        pinned: &Selection,
        policy: &'a dyn Policy,
        deadline: Instant,
    ) -> Checked<Self> {
        let mut v = decode(bytes)?;
        fields(
            &v,
            [
                "binding",
                "state",
                "caller",
                "operation",
                "input",
                "captured",
            ],
        )?;
        let binding = binding(&v["binding"])?;
        if &binding.selection != pinned {
            return Err("selection");
        }
        if format!("{:x}", Sha256::digest(canonical(&v["state"]))) != binding.state_hash {
            return Err("state_hash");
        }
        let request = Request {
            binding,
            state: v["state"].take(),
            caller: id(&v["caller"])?.into(),
            operation: id(&v["operation"])?.into(),
            input: v["input"].take(),
            captured: v["captured"].take(),
        };
        if !policy.admit(&request) {
            return Err("policy");
        }
        if Instant::now() >= deadline {
            return Err("expired");
        }
        Ok(Self {
            request,
            wire_binding: v["binding"].take(),
            policy,
            deadline,
            active: true,
        })
    }

    pub fn request(&self) -> &Request {
        &self.request
    }

    /// Cancel or supersede this assignment before replacing it.
    pub fn invalidate(&mut self) {
        self.active = false;
    }

    pub fn accept(&mut self, bytes: &[u8]) -> Checked<Reply> {
        if !self.active || Instant::now() >= self.deadline {
            return Err("stale_reply");
        }
        let mut v = decode(bytes)?;
        if binding(&v["binding"])? != self.request.binding {
            return Err("stale_reply");
        }
        let reply = match v["kind"].as_str() {
            Some("reject") => {
                fields(&v, ["binding", "kind", "reason"])?;
                Reply::Rejected(
                    v["reason"]
                        .as_str()
                        .filter(|r| !r.trim().is_empty())
                        .ok_or("reason")?
                        .into(),
                )
            }
            Some("proposal") => {
                fields(&v, ["binding", "kind", "state", "result", "plan"])?;
                if self.request.binding.base_version == SAFE {
                    return Err("version");
                }
                let Value::Array(plan) = v["plan"].take() else {
                    return Err("plan");
                };
                Reply::Proposal {
                    state: v["state"].take(),
                    result: v["result"].take(),
                    plan: plan.into_iter().map(delivery).collect::<Checked<_>>()?,
                }
            }
            _ => return Err("kind"),
        };
        if !self.policy.allows(&self.request, &reply) {
            return Err("policy");
        }
        if Instant::now() >= self.deadline {
            return Err("stale_reply");
        }
        self.invalidate();
        Ok(reply)
    }
}
