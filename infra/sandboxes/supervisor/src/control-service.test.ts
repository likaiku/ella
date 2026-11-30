import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const controlPath = path.resolve(import.meta.dirname, "../../computer/control.py");

function probe(source: string) {
  const result = spawnSync("python3", ["-c", source, controlPath], {
    encoding: "utf8",
    timeout: 10_000,
  });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

describe("computer control service bounds", () => {
  it("closes a stalled local connection when its socket timeout expires", () => {
    const result = probe(`
import importlib.util, json, socket, sys, threading, time
spec = importlib.util.spec_from_file_location('control_probe', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.CONTROL_SOCKET_TIMEOUT_SEC = 0.05
class Handler(module.Handler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
server = getattr(module, 'ControlServer', module.ThreadingHTTPServer)(('127.0.0.1', 0), Handler)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
client = socket.create_connection(server.server_address, timeout=1)
try:
    client.sendall(b'GET / HTTP/1.1\\r\\n')
    try:
        data = client.recv(1024)
    except socket.timeout:
        data = b'timeout'
finally:
    client.close()
    server.shutdown()
    server.server_close()
    thread.join(1)
print(json.dumps({'data': data.decode('ascii', 'replace')}))
`);
    expect(result.data).toBe("");
  });

  it("refuses connections beyond the bounded worker count and releases capacity", () => {
    const result = probe(`
import importlib.util, json, socket, sys, threading, time
spec = importlib.util.spec_from_file_location('control_probe', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.MAX_CONTROL_CONNECTIONS = 2
module.CONTROL_SOCKET_TIMEOUT_SEC = 5
entered = []
condition = threading.Condition()
release = threading.Event()
class Handler(module.Handler):
    def do_GET(self):
        with condition:
            entered.append(self.client_address)
            condition.notify_all()
        release.wait(2)
        self.send_response(200)
        self.end_headers()
server = getattr(module, 'ControlServer', module.ThreadingHTTPServer)(('127.0.0.1', 0), Handler)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
clients = []
try:
    for _ in range(2):
        client = socket.create_connection(server.server_address, timeout=1)
        client.sendall(b'GET / HTTP/1.1\\r\\n\\r\\n')
        clients.append(client)
    deadline = time.monotonic() + 1
    with condition:
        while len(entered) < 2 and time.monotonic() < deadline:
            condition.wait(deadline - time.monotonic())
    assert len(entered) == 2, 'expected two active control workers'
    extra = socket.create_connection(server.server_address, timeout=1)
    try:
        extra.sendall(b'GET / HTTP/1.1\\r\\n\\r\\n')
        extra.settimeout(0.5)
        try:
            answer = extra.recv(1024)
        except socket.timeout:
            answer = b'timeout'
        except ConnectionResetError:
            answer = b'reset'
    finally:
        extra.close()
    release.set()
    completed = 0
    for client in clients:
        client.settimeout(1)
        if client.recv(1024).startswith(b'HTTP/1.0 200'):
            completed += 1
finally:
    release.set()
    for client in clients:
        client.close()
    server.shutdown()
    server.server_close()
    thread.join(1)
print(json.dumps({'answer': answer.decode('ascii', 'replace'), 'completed': completed}))
`);
    expect(["", "reset", "HTTP/1.0 503", "HTTP/1.1 503"]).toContain(String(result.answer));
    expect(result.completed).toBe(2);
  });
});
