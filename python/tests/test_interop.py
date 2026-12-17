import json
import os
import subprocess
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory

from actorport import Client, loads, verify_history

root = Path(__file__).resolve().parents[2]
cli = root / "dist/cli.js"


class Interop(unittest.TestCase):
    def test_cross_language(self):
        with TemporaryDirectory() as folder:
            directory = Path(folder) / "project"
            subprocess.run(["node", cli, "init", directory], check=True)
            # npm normally sets executable permissions on its CLI shim.
            shim = Path(folder) / "actorport"
            shim.write_text('#!/bin/sh\nexec node "$ACTORPORT_TEST_CLI" "$@"\n')
            shim.chmod(0o700)
            from unittest.mock import patch

            with patch.dict(os.environ, {"ACTORPORT_TEST_CLI": str(cli)}):
                client = Client(directory, executable=shim, caller="python")
                command = {
                    "add": 4,
                    "text": "안녕",
                    "metadata": {"😀": 1e-7, "\ue000": "ok"},
                }
                first = client.call("x", "cmd", command)
                self.assertEqual(first, client.call("x", "cmd", command))
                client.call("x", "next", {"add": 5})
                self.assertEqual(len(client.attempts("x")), 3)
                self.assertEqual(client.replay("x", 1)["state"], 4)
                entries = client.history("x")
                self.assertEqual(entries[-1]["state"], 9)
                (directory / "history.json").write_text(json.dumps(entries))

                def run(*args):
                    return subprocess.check_output(["node", cli, *args], cwd=directory)

                run("keygen", "key")
                proof = loads(run("sign", "history.json", "key.private.pem"))
                key = (directory / "key.public.pem").read_bytes()
                self.assertEqual(
                    verify_history(entries, proof, key, actor="x"),
                    {k: v for k, v in proof.items() if k != "signature"},
                )
                corrupted = deepcopy(entries)
                corrupted[0]["state"] = 0
                for bad in [entries[:1], entries[::-1], corrupted]:
                    with self.assertRaises(ValueError):
                        verify_history(bad, proof, key, actor="x")
                run("keygen", "other")
                with self.assertRaisesRegex(ValueError, "signature"):
                    verify_history(
                        entries,
                        proof,
                        (directory / "other.public.pem").read_bytes(),
                        actor="x",
                    )
                with self.assertRaises(ValueError):
                    verify_history(entries, proof, key, actor="y")
                with self.assertRaises(ValueError):
                    loads('{"a":2,"a":3}')
