"""ActorPort CLI client and standalone verifier for Ed25519 checkpoints."""

import base64
import hashlib
import json
import os
import re
import subprocess
from datetime import datetime
from pathlib import Path

import rfc8785
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import load_pem_public_key


def _identifier(value):
    if not isinstance(value, str) or not re.fullmatch(
        r"[a-zA-Z0-9_.:@/-]{1,200}", value
    ):
        raise ValueError("Invalid ActorPort identifier")
    return value


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return result


def loads(data):
    """Reject duplicate members before interpreting a JSON file."""
    return json.loads(data, object_pairs_hook=_unique)


def verify_history(entries, checkpoint, public_key: bytes, *, actor: str) -> dict:
    """Check the exact signed head, actor and chain using an independent public key."""
    _identifier(actor)
    if not isinstance(entries, list) or not entries:
        raise ValueError("Empty history")
    previous = ""
    commands, attempts = set(), set()
    for version, entry in enumerate(entries, 1):
        if (
            not isinstance(entry, dict)
            or not {"state", "command", "time"} <= entry.keys()
        ):
            raise ValueError("Incomplete transition")
        record = dict(entry)
        claimed = record.pop("hash", None)
        for field in ("id", "caller", "attempt", "code"):
            _identifier(record.get(field))
        timestamp = record["time"]
        if not isinstance(timestamp, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z",
            timestamp,
        ):
            raise ValueError("Invalid transition time")
        datetime.strptime(timestamp, "%Y-%m-%dT%H:%M:%S.%fZ")
        if (
            record.get("actor") != actor
            or type(record.get("version")) is not int
            or record["version"] != version
            or record.get("previous") != previous
            or record["id"] in commands
            or record["attempt"] in attempts
        ):
            raise ValueError(f"Broken chain at version {version}")
        commands.add(record["id"])
        attempts.add(record["attempt"])
        previous = hashlib.sha256(rfc8785.dumps(record)).hexdigest()
        if claimed != previous:
            raise ValueError(f"Digest mismatch at version {version}")
    head = dict(actor=actor, version=len(entries), hash=previous)
    if not isinstance(checkpoint, dict) or type(checkpoint.get("version")) is not int:
        raise ValueError("Invalid checkpoint")
    proof = dict(checkpoint)
    encoded = proof.pop("signature", None)
    if proof != head or not isinstance(encoded, str):
        raise ValueError("Checkpoint mismatch")
    sig = base64.b64decode(encoded, validate=True)
    if base64.b64encode(sig).decode() != encoded:
        raise ValueError("Noncanonical signature")
    key = load_pem_public_key(public_key)
    if not isinstance(key, Ed25519PublicKey):
        raise ValueError("Expected Ed25519 key")
    try:
        key.verify(sig, rfc8785.dumps(head))
    except InvalidSignature as exc:
        raise ValueError("Invalid signature") from exc
    return head


class Client:
    """Run ActorPort in a trusted CLI project directory."""

    def __init__(
        self, directory, *, executable="actorport", caller=None, aws=False, timeout=60
    ):
        self.directory = Path(directory)
        self.executable = executable
        self.caller = None if caller is None else _identifier(caller)
        self.aws = aws
        self.timeout = timeout

    def _run(self, op, actor, *args):
        env = os.environ.copy()
        if self.caller is not None:
            env["ACTORPORT_CALLER"] = self.caller
        try:
            response = subprocess.run(
                [
                    self.executable,
                    *(["--aws"] if self.aws else []),
                    op,
                    _identifier(actor),
                    *args,
                ],
                cwd=self.directory,
                env=env,
                timeout=self.timeout,
                capture_output=True,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise TimeoutError(
                "ActorPort timed out. Reconcile before retrying with the same ID."
            ) from None
        if response.returncode:
            raise RuntimeError(f"ActorPort {op} failed (exit {response.returncode})")
        return loads(response.stdout)

    def call(self, actor, command_id, command):
        return self._run(
            "call", actor, _identifier(command_id), rfc8785.dumps(command).decode()
        )

    def history(self, actor):
        return self._run("history", actor)

    def attempts(self, actor):
        return self._run("attempts", actor)

    def replay(self, actor, version=None):
        if version is None:
            return self._run("replay", actor)
        if type(version) is not int or version < 0:
            raise ValueError("Expected nonnegative version")
        return self._run("replay", actor, str(version))
