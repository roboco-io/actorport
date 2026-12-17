//! Single-use RFC 0001 subprocess transport for trusted reducer programs.
use crate::{
    execution::Assignment,
    portable::decode,
    worker::{Reducer, MAX_FRAME},
};
use serde_json::Value;
use std::{path::PathBuf, process::Stdio, time::Instant};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout_at,
};

pub struct Program {
    pub executable: PathBuf,
    pub arguments: Vec<String>,
}

impl Program {
    pub async fn invoke(
        &self,
        reducer: &impl Reducer,
        bytes: &[u8],
        deadline: Instant,
    ) -> Result<Value, &'static str> {
        if bytes.len() > MAX_FRAME {
            return Err("size");
        }
        let mut job = Assignment::start(bytes, &reducer.selection(), reducer, deadline)?;
        if !self.executable.is_absolute() {
            return Err("executable");
        }
        let mut child = Command::new(&self.executable)
            .args(&self.arguments)
            .env_clear()
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "spawn")?;
        let result = timeout_at(deadline.into(), async {
            let mut input = child.stdin.take().ok_or("pipe")?;
            let mut output = child.stdout.take().ok_or("pipe")?;
            input
                .write_u32(bytes.len() as u32)
                .await
                .map_err(|_| "write")?;
            input.write_all(bytes).await.map_err(|_| "write")?;
            drop(input);
            let size = output.read_u32().await.map_err(|_| "frame")? as usize;
            if size == 0 || size > MAX_FRAME {
                return Err("size");
            }
            let mut response = vec![0; size];
            output
                .read_exact(&mut response)
                .await
                .map_err(|_| "frame")?;
            if output.read(&mut [0]).await.map_err(|_| "frame")? != 0 {
                return Err("trailing");
            }
            if !child.wait().await.map_err(|_| "wait")?.success() {
                return Err("exit");
            }
            Ok(response)
        })
        .await
        .unwrap_or(Err("expired"));
        if result.is_err() {
            let _ = child.kill().await;
        }
        let response = result?;
        let value = decode(&response)?;
        job.accept(&response)?;
        Ok(value)
    }
}
