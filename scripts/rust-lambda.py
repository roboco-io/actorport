"""Compare stdin with a warm Rust worker using a loopback Lambda Runtime API."""
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import subprocess
import sys
import time

binary = sys.argv[1]
sample = Path(sys.argv[2]).read_text()
events = [
    (sample, None),
    (sample.replace('"input": 3', '"input": 9007199254740991'), None),
    (sample.replace('"input": 3', '"input": 1, "input": 2'), 'duplicate'),
    (sample.replace('"state": 4', '"state": 5'), 'state_hash'),
    (sample.replace('"add"', '"subtract"'), 'policy'),
    (sample.replace('a' * 64, 'b' * 64), 'selection'),
    (sample, None),
]
responses = []


class Runtime(BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.path == '/2018-06-01/runtime/invocation/next'
        payload = events[len(responses)][0].encode()
        self.send_response(200)
        self.send_header('Lambda-Runtime-Aws-Request-Id', str(len(responses)))
        self.send_header('Lambda-Runtime-Deadline-Ms', str(int(time.time()*1000)+30000))
        self.send_header('Lambda-Runtime-Invoked-Function-Arn', 'test')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        path = f'/2018-06-01/runtime/invocation/{len(responses)}'
        kind = 'error' if events[len(responses)][1] else 'response'
        assert self.path == f'{path}/{kind}'
        responses.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.send_response(202)
        self.end_headers()

    def handle_timeout(self):
        raise TimeoutError('No request from Rust worker')


with HTTPServer(('127.0.0.1', 0), Runtime) as api:
    api.timeout = 5
    env = dict(os.environ, ACTORPORT_ARTIFACT_HASH='a'*64,
               AWS_LAMBDA_RUNTIME_API=f'127.0.0.1:{api.server_port}',
               AWS_LAMBDA_FUNCTION_NAME='counter', AWS_LAMBDA_FUNCTION_MEMORY_SIZE='128',
               AWS_LAMBDA_FUNCTION_VERSION='1')
    with subprocess.Popen([binary], env=env) as worker:
        try:
            for event, error in events:
                local = subprocess.run([binary, '--local'], input=event, text=True,
                                       capture_output=True, env=env, timeout=5)
                api.handle_request()
                api.handle_request()
                reply = responses[-1]
                if error:
                    assert local.returncode and error in local.stderr, local
                    assert reply['errorMessage'] == error, reply
                else:
                    assert local.returncode == 0, local.stderr
                    assert reply == json.loads(local.stdout)
                    assert reply['binding'] == json.loads(event)['binding']
        finally:
            worker.kill()
assert responses[0] == responses[-1]
assert responses[0]['state'] == responses[0]['result'] == 7
assert [(d['operation'], d['input']) for d in responses[0]['plan']] == [('total', 7), ('change', 3)]
assert responses[1]['kind'] == 'reject' and responses[1]['reason'] == 'range'
