"""Exercise project-local detection, config replacement and real stdio framing."""
import json
import shlex
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import detect_project_commands as detector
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


class DetectionTests(unittest.TestCase):
    def run_unittest_candidate(self, cmd):
        args = shlex.split(cmd["command"])
        self.assertEqual(args[:3], ["python", "-m", "unittest"])
        return subprocess.run(
            [sys.executable, "-B", *args[1:]], cwd=cmd["cwd"],
            capture_output=True, text=True, timeout=8,
        )

    def test_unittest_candidates_run_each_matching_case_once(self):
        for names in (
            ("test_order.py",),
            ("order_test.py",),
            ("test_order.py", "payment_test.py"),
            ("test_order.py", "payment_test.py", "test_shared_test.py"),
            ("test_order.py", "unit cases/payment_test.py"),
        ):
            with self.subTest(names=names), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                tests = root / "tests"
                tests.mkdir()
                for name in names:
                    (tests / name).parent.mkdir(exist_ok=True)
                    (tests / name).write_text(
                        "import unittest\nclass Case(unittest.TestCase):\n"
                        f"    def test_run(self): print({name!r})\n"
                    )
                component, = detector.build_report(root)["components"]
                executed = []
                for cmd in component["commands"]:
                    if cmd["purpose"] != "test":
                        continue
                    result = self.run_unittest_candidate(cmd)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertTrue(result.stdout, result.stderr)
                    executed.extend(result.stdout.splitlines())
                self.assertCountEqual(executed, names)

    def test_unittest_suffix_candidate_reports_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "pyproject.toml").touch()
            (root / "order_test.py").write_text(
                "import unittest\nclass Order(unittest.TestCase):\n"
                "    def test_order(self): self.fail('expected order failure')\n"
            )
            component, = detector.build_report(root)["components"]
            cmd, = [item for item in component["commands"] if item["purpose"] == "test"]
            result = self.run_unittest_candidate(cmd)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn("AssertionError: expected order failure", result.stderr)

    def test_python_project_evidence_stays_local(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "helper.py").touch()
            self.assertEqual([], detector.build_report(root)["components"])
            for name in ("a", "b"):
                (root / name / "tests").mkdir(parents=True)
                (root / name / "pyproject.toml").touch()
            (root / "a" / "pytest.ini").touch()
            report = detector.build_report(root)
            for item in report["components"]:
                self.assertEqual(item["path"] == "a", any("pytest" in cmd["command"] for cmd in item["commands"]))
                self.assertTrue(all(cmd["status"]=="candidate" for cmd in item["commands"]))
            self.assertNotIn("必验", detector.format_markdown(report))

    def test_pytest_without_config_is_local(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("both", "imports", "dependency", "other"):
                component = root / name
                (component / "tests").mkdir(parents=True)
                dependency = "pytest>=7" if name in ("both", "dependency") else "pytest-cov"
                (component / "requirements.txt").write_text(dependency)
                source = "import pytest" if name in ("both", "imports") else "# import pytest"
                (component / "tests/test_unit.py").write_text(source + "\ndef test_one(): pass\n")
            report = detector.build_report(root)
            found = {item["path"] for item in report["components"]
                     if any(cmd["command"] == "python -m pytest tests -q" for cmd in item["commands"])}
            self.assertEqual({"both", "imports", "dependency"}, found)

    def test_gradle_comments_are_not_jvm_plugins(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "build.gradle").write_text("// java\n/* plugins { id 'java' } */\nplugins { id 'base' }")
            self.assertEqual([], detector.build_report(root)["components"])

    def test_standalone_unittest_and_non_jvm_gradle(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "tests").mkdir()
            (root / "tests/test_a.py").write_text("import unittest\n")
            (root / "build.gradle").write_text("plugins { id 'base' }")
            report = detector.build_report(root)
            self.assertEqual(["python"], [item["stack"] for item in report["components"]])
            self.assertIn("unittest discover", detector.format_markdown(report))
            (root / "build.gradle").write_text("plugins { id 'java' }")
            self.assertIn("java", [item["stack"] for item in detector.build_report(root)["components"]])
