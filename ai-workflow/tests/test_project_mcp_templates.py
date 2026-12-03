"""Offline template contracts; JDBC stubs never open a database connection."""

import json
import os
import shutil
import socketserver
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path


TEMPLATES = Path(__file__).parents[1] / "references/tasks/config-project-mcp-sync/templates"
SERVERS = {
    "dm": ("com.gzzn.mcp.dmdb.DmDbMcpServer", {"health_check", "list_tables", "describe_table", "query_sql", "execute_sql"}),
    "redis": ("com.gzzn.mcp.redis.RedisMcpServer", {"health_check", "keys", "get", "set", "del", "ttl", "execute_command"}),
    "taos": ("com.gzzn.mcp.taosdb.TaosDbMcpServer", {"health_check", "list_tables", "describe_table", "query_sql", "execute_sql"}),
}


@unittest.skipUnless(shutil.which("javac") and shutil.which("java"), "JDK required for template checks")
class ProjectMcpTemplateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="mcp-template-tests-")
        cls.addClassCleanup(cls.temp.cleanup)
        cls.build = Path(cls.temp.name)
        sources = list(TEMPLATES.glob("*/*.java"))
        for package, name in (("dm.jdbc.driver", "DmDriver"), ("com.taosdata.jdbc.rs", "RestfulDriver")):
            stub = cls.build / (name + ".java")
            stub.write_text(f"package {package}; public class {name} {{}}\n")
            sources.append(stub)
        subprocess.run(
            ["javac", "-encoding", "UTF-8", "-d", str(cls.build), *map(str, sources)],
            capture_output=True, text=True, check=True, timeout=30,
        )

    def rpc(self, kind, requests, env=None):
        # Do not inherit actual database credentials or JVM injection options.
        launch_env = {key: os.environ[key] for key in ("PATH", "JAVA_HOME", "SYSTEMROOT", "TMPDIR") if key in os.environ}
        # Guard checks must never fall through to a developer's local Redis.
        launch_env.update({"REDIS_MCP_HOST": "127.0.0.1", "REDIS_MCP_PORT": "0"})
        launch_env.update(env or {})
        result = subprocess.run(
            ["java", "-cp", str(self.build), SERVERS[kind][0]],
            input="".join(json.dumps(request) + "\n" for request in requests),
            text=True, capture_output=True, env=launch_env, timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in result.stdout.splitlines()]

    @staticmethod
    def call(name, arguments):
        return {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": name, "arguments": arguments}}

    @staticmethod
    def content(response):
        return json.loads(response["result"]["content"][0]["text"])

    def test_all_templates_initialize_and_advertise_original_tools(self):
        requests = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test", "version": "1"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        ]
        for kind, (_, tools) in SERVERS.items():
            with self.subTest(kind=kind):
                replies = self.rpc(kind, requests)
                self.assertEqual([item["id"] for item in replies], [1, 2])
                self.assertEqual(replies[0]["result"]["protocolVersion"], "2024-11-05")
                self.assertEqual({item["name"] for item in replies[1]["result"]["tools"]}, tools)

    def test_native_write_tools_reject_without_writable(self):
        cases = [("dm", "execute_sql", {"sql": "INSERT INTO t VALUES (1)"}),
                 ("taos", "execute_sql", {"sql": "INSERT INTO t VALUES (1)"}),
                 ("redis", "set", {"key": "test", "value": "1"}),
                 ("redis", "del", {"key": "test"})]
        for kind, name, args in cases:
            with self.subTest(kind=kind, tool=name):
                reply, = self.rpc(kind, [self.call(name, {**args, "dry_run": False})])
                self.assertIn("read-only", reply["error"]["message"])

    def test_redis_unlisted_writes_are_blocked_even_when_execution_requested(self):
        commands = ["CONFIG SET maxmemory 0", "RESTORE test 0 data", "EVAL return 1 0", "FLUSHALL", "unknown_command"]
        for command in commands:
            for extra in ({}, {"dry_run": False}):
                with self.subTest(command=command, extra=extra):
                    reply, = self.rpc("redis", [self.call("execute_command", {"command": command, **extra})])
                    self.assertIn("read-only", reply["error"]["message"])

    def test_redis_unlisted_commands_default_to_dry_run_when_writable(self):
        for command in ("CONFIG SET maxmemory 0", "RESTORE test 0 data", "unknown_command"):
            with self.subTest(command=command):
                reply, = self.rpc("redis", [self.call("execute_command", {"command": command})], {"REDIS_MCP_WRITABLE": "true"})
                self.assertIs(self.content(reply)["dry_run"], True)

    def test_sql_dry_run_and_statement_restrictions_remain(self):
        for kind in ("dm", "taos"):
            env = {kind.upper() + "_MCP_WRITABLE": "true"}
            with self.subTest(kind=kind):
                reply, = self.rpc(kind, [self.call("execute_sql", {"sql": "INSERT INTO t VALUES (1)"})], env)
                self.assertIs(self.content(reply)["dry_run"], True)
                rejected, = self.rpc(kind, [self.call("execute_sql", {"sql": "DROP TABLE t"})], env)
                self.assertIn("error", rejected)
        no_where, = self.rpc("dm", [self.call("execute_sql", {"sql": "DELETE FROM t"})], {"DM_MCP_WRITABLE": "true"})
        self.assertIn("WHERE", no_where["error"]["message"])
        update, = self.rpc("taos", [self.call("execute_sql", {"sql": "UPDATE t SET value=1"})], {"TAOS_MCP_WRITABLE": "true"})
        self.assertIn("INSERT", update["error"]["message"])

    def test_redis_read_and_explicit_write_reach_only_disposable_resp_server(self):
        received = []

        class RespHandler(socketserver.StreamRequestHandler):
            def handle(self):
                count = int(self.rfile.readline().strip()[1:])
                command = []
                for _ in range(count):
                    length = int(self.rfile.readline().strip()[1:])
                    command.append(self.rfile.read(length).decode())
                    self.rfile.read(2)
                received.append(command)
                self.wfile.write(b"+PONG\r\n" if command[0].upper() == "PING" else b"+OK\r\n")

        with socketserver.TCPServer(("127.0.0.1", 0), RespHandler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                env = {"REDIS_MCP_HOST": "127.0.0.1", "REDIS_MCP_PORT": str(server.server_address[1]), "REDIS_MCP_PASSWORD": ""}
                reply, = self.rpc("redis", [self.call("execute_command", {"command": "PING"})], env)
                self.assertEqual(self.content(reply)["result"], "PONG")
                health, = self.rpc("redis", [self.call("health_check", {})], env)
                self.assertIn("PONG", health["result"]["content"][0]["text"])
                reply, = self.rpc("redis", [self.call("execute_command", {"command": "CONFIG SET example value", "dry_run": False})], {**env, "REDIS_MCP_WRITABLE": "true"})
                self.assertEqual(self.content(reply)["result"], "OK")
            finally:
                server.shutdown()
                thread.join(timeout=2)
        self.assertEqual(received, [["PING"], ["PING"], ["CONFIG", "SET", "example", "value"]])


if __name__ == "__main__":
    unittest.main()
