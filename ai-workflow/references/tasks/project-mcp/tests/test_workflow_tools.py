"""Exercise config replacement and real stdio framing."""
import json
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import sync_project_mcp as sync


class RegistrationTests(unittest.TestCase):
    def test_split_tables_and_failed_replace(self):
        original = """[mcp_servers.a]
command = "x"
# preserved note
[mcp_servers.b]
command = "y"
[other]
enabled = true
[mcp_servers."a".env]
MODE = "old"
"""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.toml"
            path.write_text(original)
            entry = sync.Registration("a", "x", {"env": {"MODE": "new"}})
            with patch.object(sync.os, "replace", side_effect=OSError):
                with self.assertRaises(OSError):
                    sync.write_registrations(path, original, [], [entry], False)
            self.assertEqual(original, path.read_text())
            with patch.object(sync, "render_registration", return_value="[wrong]\n"):
                with self.assertRaises(ValueError):
                    sync.write_registrations(path, original, [], [entry], False)
            self.assertEqual(original, path.read_text())
            sync.write_registrations(path, original, [], [entry], False)
            expected = tomllib.loads(original)
            expected["mcp_servers"]["a"]["env"]["MODE"] = "new"
            self.assertEqual(expected, tomllib.loads(path.read_text()))
            self.assertIn("# preserved note", path.read_text())

    def test_two_processes_register_against_one_config(self):
        # Align both CLI processes at discovery and widen the old check/replace gap.
        worker = """
import sys, time
from pathlib import Path
sys.path.insert(0, sys.argv.pop(1))
import sync_project_mcp as sync
name = sys.argv[-1]
discover = sync.discover_candidates
replace = sync.os.replace
def ready(project):
    result = discover(project)
    (project / (name + ".ready")).touch()
    while len(list(project.glob("*.ready"))) < 2:
        time.sleep(0.01)
    return result
def delayed_replace(*args):
    time.sleep(0.3)
    replace(*args)
sync.discover_candidates = ready
sync.os.replace = delayed_replace
sys.exit(sync.main())
"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / "config.toml"
            config.write_text("")
            services = {name: {"command": name} for name in ("alpha", "beta")}
            (root / ".mcp.json").write_text(json.dumps({"mcpServers": services}))
            workers = []
            try:
                for name in services:
                    workers.append(subprocess.Popen(
                        [sys.executable, "-B", "-c", worker, str(Path(sync.__file__).parent),
                         "--project", directory, "--config", config, "--no-validate", "--server", name],
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True))
                for proc in workers:
                    out, err = proc.communicate(timeout=8)
                    self.assertEqual(0, proc.returncode, out + err)
            finally:
                for proc in workers:
                    if proc.poll() is None:
                        proc.kill()
                    proc.communicate()
            self.assertEqual(services, tomllib.loads(config.read_text())["mcp_servers"])
            backups = [tomllib.loads(f.read_text()) for f in root.glob("config.toml.bak-*")]
            self.assertEqual([0, 1], sorted(len(b.get("mcp_servers", {})) for b in backups))

    def test_protocol_frames(self):
        server = """
import json,sys,time
mode = sys.argv[1]
def send(**message):
    print(json.dumps(dict(jsonrpc="2.0", **message)), flush=True)
json.loads(input())
send(method="notifications/message")
if mode in ("early", "early-partial", "queued-notice"):
    init = dict(jsonrpc="2.0", id=1, result=dict(protocolVersion="2024-11-05", capabilities={}))
    extra = dict(jsonrpc="2.0", id=2, result=dict(tools=[]))
    if mode == "queued-notice":
        extra = dict(jsonrpc="2.0", method="notifications/message")
    data = json.dumps(init) + chr(10) + json.dumps(extra)
    if mode == "early-partial":
        print(data[:-2], end="", flush=True)
        input()
        input()
        print(data[-2:], flush=True)
    else:
        print(data, flush=True)
    if mode != "queued-notice":
        time.sleep(2)
        sys.exit()
else:
    send(id=1,result={} if mode == "bad-init" else dict(protocolVersion="2024-11-05",capabilities={}))
assert json.loads(input())["method"]=="notifications/initialized"
assert json.loads(input())["method"]=="tools/list"
send(method="notifications/message")
if mode == "partial":
    print("{",end="",flush=True)
    time.sleep(8)
elif mode == "error":
    send(id=2,error=dict(code=-32000))
else:
    send(id=1 if mode == "wrong-id" else 2,result={} if mode == "missing" else dict(tools=[]))
"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = root / "config.toml"
            config.write_text("")
            for mode in ("early", "early-partial", "queued-notice", "partial", "error", "wrong-id", "bad-init", "missing", "ok"):
                with self.subTest(mode=mode):
                    settings = {"command": sys.executable, "args": ["-c", server, mode]}
                    (root / ".mcp.json").write_text(json.dumps({"mcpServers": {"example": settings}}))
                    run = subprocess.run([sys.executable, "-B", sync.__file__, "--project", directory,
                                          "--config", config, "--dry-run", "--timeout", "0.5"],
                                         timeout=4, capture_output=True, text=True)
                    self.assertEqual(0 if mode in ("ok", "queued-notice") else 1, run.returncode, run.stdout + run.stderr)
                    if mode == "partial":
                        self.assertIn("请求超时", run.stdout)
                    if mode == "error":
                        self.assertIn("-32000", run.stdout)
                    self.assertEqual("", config.read_text())
                    self.assertEqual({".mcp.json", "config.toml"}, {p.name for p in root.iterdir()})
