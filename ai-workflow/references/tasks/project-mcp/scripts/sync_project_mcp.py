#!/usr/bin/env python3
import argparse
import fcntl
import json
import math
import os
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
import tomllib
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


PROTOCOL_VERSION = "2024-11-05"
MAX_FRAME_BYTES = 16 * 1024 * 1024  # Bound memory while waiting for a complete stdout line.


MANAGED_STDIO_KEYS = (
    "args",
    "env",
    "env_vars",
    "cwd",
    "experimental_environment",
)


@dataclass
class Candidate:
    name: str
    command: str
    source: str
    settings: dict[str, Any] = field(default_factory=dict)


@dataclass
class Registration:
    name: str
    command: str
    settings: dict[str, Any] = field(default_factory=dict)


def codex_home() -> Path:
    return Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")).expanduser()


def normalize_command(command: str, base: Path) -> str:
    expanded = os.path.expandvars(os.path.expanduser(command))
    path = Path(expanded)
    if path.is_absolute():
        return str(path.resolve())
    if expanded.startswith(".") or os.sep in expanded:
        return str((base / path).resolve())
    return expanded


def command_identity(command: str) -> str:
    expanded = os.path.expanduser(command)
    if os.sep in expanded or Path(expanded).is_absolute():
        return str(Path(expanded).resolve())
    return expanded


def normalize_string_map(value: Any, field_name: str, server_name: str) -> dict[str, str]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ValueError(f"{server_name}.{field_name} 必须是对象")
    normalized: dict[str, str] = {}
    for key, item in value.items():
        if not isinstance(key, str) or not isinstance(item, (str, int, float, bool)):
            raise ValueError(f"{server_name}.{field_name} 的键和值必须是字符串或标量")
        normalized[key] = str(item)
    return normalized


def normalize_string_list(value: Any, field_name: str, server_name: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError(f"{server_name}.{field_name} 必须是字符串数组")
    return value


def candidate_settings(cfg: dict[str, Any], project: Path, server_name: str) -> dict[str, Any]:
    settings: dict[str, Any] = {}

    args = normalize_string_list(cfg.get("args"), "args", server_name)
    if args:
        settings["args"] = args

    env = normalize_string_map(cfg.get("env"), "env", server_name)
    if env:
        settings["env"] = env

    env_vars = cfg.get("env_vars")
    if env_vars is not None:
        if not isinstance(env_vars, list):
            raise ValueError(f"{server_name}.env_vars 必须是数组")
        settings["env_vars"] = env_vars

    cwd = cfg.get("cwd")
    if cwd is not None:
        if not isinstance(cwd, str):
            raise ValueError(f"{server_name}.cwd 必须是字符串")
        cwd_path = Path(cwd).expanduser()
        settings["cwd"] = str(cwd_path.resolve() if cwd_path.is_absolute() else (project / cwd_path).resolve())

    experimental_environment = cfg.get("experimental_environment")
    if experimental_environment is not None:
        if not isinstance(experimental_environment, str):
            raise ValueError(f"{server_name}.experimental_environment 必须是字符串")
        settings["experimental_environment"] = experimental_environment

    return settings


def discover_candidates(project: Path) -> list[Candidate]:
    # A shared launcher (npx/python/etc.) is not a service identity.
    candidates: list[Candidate] = []
    mcp_json = project / ".mcp.json"
    if mcp_json.exists():
        data = json.loads(mcp_json.read_text(encoding="utf-8"))
        mcp_servers = data.get("mcpServers", {})
        if not isinstance(mcp_servers, dict):
            raise ValueError(".mcp.json 的 mcpServers 必须是对象")
        for name, cfg in mcp_servers.items():
            if not isinstance(cfg, dict):
                raise ValueError(f"{name} 的 MCP 配置必须是对象")
            command = cfg.get("command")
            if not command:
                continue
            if not isinstance(command, str):
                raise ValueError(f"{name}.command 必须是字符串")
            candidate = Candidate(
                name=name,
                command=normalize_command(command, project),
                source=".mcp.json",
                settings=candidate_settings(cfg, project, name),
            )
            candidates.append(candidate)

    mcp_dir = project / ".codex-mcp"
    if mcp_dir.exists():
        for run_sh in sorted(mcp_dir.glob("*/run.sh")):
            command = str(run_sh.resolve())
            identity = command_identity(command)
            if not any(command_identity(item.command) == identity for item in candidates):
                name = f"{project.name}-{run_sh.parent.name}".replace("_", "-")
                candidates.append(Candidate(name=name, command=command, source=".codex-mcp"))

    if len({item.name for item in candidates}) != len(candidates):
        raise ValueError("项目候选服务名称冲突，请在 .mcp.json 中为启动入口指定不同名称")
    return sorted(candidates, key=lambda candidate: candidate.name)


def parse_registrations(config_text: str) -> dict[str, Registration]:
    data = tomllib.loads(config_text)
    raw_servers = data.get("mcp_servers", {})
    if not isinstance(raw_servers, dict):
        return {}

    registrations: dict[str, Registration] = {}
    for name, cfg in raw_servers.items():
        if not isinstance(cfg, dict):
            continue
        command = cfg.get("command")
        if not isinstance(command, str):
            # Reserve HTTP/other registration names without treating them as stdio.
            registrations[name] = Registration(name=name, command="", settings=dict(cfg))
            continue
        settings = {key: value for key, value in cfg.items() if key not in {"command", "url"}}
        registrations[name] = Registration(
            name=name,
            command=normalize_command(command, Path.cwd()),
            settings=settings,
        )
    return registrations


def unique_name(preferred: str, project_name: str, registrations: set[str]) -> str:
    clean = preferred
    if clean not in registrations:
        return clean
    prefixed = f"{project_name}-{clean}"
    if prefixed not in registrations:
        return prefixed
    index = 2
    while f"{prefixed}-{index}" in registrations:
        index += 1
    return f"{prefixed}-{index}"


def merge_candidate(existing: Registration, candidate: Candidate) -> Registration:
    settings = dict(existing.settings)
    # .mcp.json 只接管 STDIO 启动字段，避免覆盖 Codex 独有的启停、超时和审批策略。
    for key in MANAGED_STDIO_KEYS:
        settings.pop(key, None)
    settings.update(candidate.settings)
    return Registration(name=existing.name, command=candidate.command, settings=settings)


def same_launch(candidate: Candidate, registration: Registration) -> bool:
    """Use the full launch description only to disambiguate known name aliases."""
    defaults = {"args": [], "env": {}, "env_vars": []}
    return (command_identity(candidate.command) == command_identity(registration.command)
            and all(candidate.settings.get(key, defaults.get(key))
                    == registration.settings.get(key, defaults.get(key))
                    for key in MANAGED_STDIO_KEYS))


def match_registrations(candidates: list[Candidate], registrations: dict[str, Registration],
                        project_name: str) -> dict[str, str]:
    """Resolve an injective mapping against the original snapshot, before writes.

    Exact declared names take precedence. Legacy underscore normalization and
    generated project prefixes are aliases, not proof of ownership when shared.
    Ambiguous aliases fail closed rather than merging candidates or duplicating
    an existing service under a new name.
    """
    matches = {}
    for candidate in candidates:
        named = registrations.get(candidate.name)
        if named and command_identity(named.command) == command_identity(candidate.command):
            matches[candidate.name] = named.name
    claimed = set(matches.values())
    declared = {item.name for item in candidates}
    pending = {item.name: item for item in candidates if item.name not in matches}
    options = {}
    blocked_legacy = set()
    for name, candidate in pending.items():
        legacy = name.replace("_", "-")
        prefixes = {f"{project_name}-{name}", f"{project_name}-{name}".replace("_", "-")}
        options[name] = set()
        for key, registration in registrations.items():
            if command_identity(candidate.command) != command_identity(registration.command):
                continue
            if legacy != name and key == legacy and key in claimed:
                blocked_legacy.add(name)
            alias = key == legacy or any(
                re.fullmatch(re.escape(prefix) + r"(?:-(?:[2-9]|[1-9]\d+))?", key)
                for prefix in prefixes
            )
            if alias and key not in claimed and key not in declared:
                options[name].add(key)

    # Full launch equality can establish which candidate owns a shared alias.
    for key in set().union(*options.values()) if options else set():
        owners = [name for name in options if key in options[name]]
        exact = [name for name in owners if same_launch(pending[name], registrations[key])]
        if len(exact) == 1:
            for name in set(owners) - set(exact):
                options[name].discard(key)
    for name, choices in options.items():
        exact = {key for key in choices if same_launch(pending[name], registrations[key])}
        if exact:
            options[name] = exact
        if not options[name] and name in blocked_legacy:
            raise ValueError(f"历史注册名称归属冲突：{name}；请先明确服务名称")

    unresolved = {name: choices for name, choices in options.items() if choices}
    while unresolved:
        singles = {name: next(iter(choices)) for name, choices in unresolved.items() if len(choices) == 1}
        if not singles or len(set(singles.values())) != len(singles):
            raise ValueError("MCP 注册别名归属不唯一，请明确冲突服务名称后重试")
        matches.update(singles)
        used = set(singles.values())
        for name in singles:
            del unresolved[name]
        for choices in unresolved.values():
            choices.difference_update(used)
            if not choices:
                raise ValueError("多个 MCP 候选竞争同一注册，请明确服务名称后重试")
    return matches


def validate_selection(candidates: list[Candidate], selected_names: set[str] | None) -> set[str]:
    """Reject invalid project-only input before creating any host-side file."""
    candidate_names = {item.name for item in candidates}
    if len(candidate_names) != len(candidates):
        raise ValueError("MCP 候选名称重复")
    if selected_names is not None and not selected_names <= candidate_names:
        raise ValueError("未找到指定 MCP 候选：" + "、".join(sorted(selected_names - candidate_names)))
    return candidate_names


def plan_registrations(
    candidates: list[Candidate],
    registrations: dict[str, Registration],
    project_name: str,
    selected_names: set[str] | None = None,
) -> tuple[list[Registration], list[Registration], list[Registration]]:
    additions: list[Registration] = []
    updates: list[Registration] = []
    project_regs: list[Registration] = []
    candidate_names = validate_selection(candidates, selected_names)
    selected = [candidate for candidate in candidates if selected_names is None or candidate.name in selected_names]
    # Keep all candidates in ownership resolution and name reservation so a
    # partial registration cannot claim an unselected service's existing alias.
    matches = match_registrations(candidates, registrations, project_name)
    # Reserve every candidate's generated base, not just its declared name.
    bases = {f"{project_name}-{name}" for name in candidate_names}
    reserved = candidate_names | bases | {name.replace("_", "-") for name in candidate_names | bases}
    planned = dict(registrations)

    for candidate in selected:
        existing = registrations[matches[candidate.name]] if candidate.name in matches else None
        if existing is not None:
            if candidate.source == ".mcp.json":
                desired = merge_candidate(existing, candidate)
                if desired.command != existing.command or desired.settings != existing.settings:
                    planned[existing.name] = desired
                    updates.append(desired)
            project_regs.append(planned[existing.name])
            continue

        own_names = {candidate.name}
        if f"{project_name}-{candidate.name}" not in candidate_names:
            own_names.add(f"{project_name}-{candidate.name}")
        unavailable = (reserved - own_names) | set(planned)
        name = unique_name(candidate.name, project_name, unavailable)
        registration = Registration(name=name, command=candidate.command, settings=dict(candidate.settings))
        planned[name] = registration
        additions.append(registration)
        project_regs.append(registration)

    if (len({item.name for item in project_regs}) != len(selected)
            or {item.name for item in additions} & {item.name for item in updates}):
        raise ValueError("MCP 注册计划不是一对一映射，未写入配置")
    registrations.update(planned)
    return additions, updates, project_regs


def toml_key(value: str) -> str:
    return value if re.fullmatch(r"[A-Za-z0-9_-]+", value) else json.dumps(value, ensure_ascii=False)


def toml_value(value: Any) -> str:
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, list):
        return "[" + ", ".join(toml_value(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{ " + ", ".join(f"{toml_key(str(key))} = {toml_value(item)}" for key, item in value.items()) + " }"
    raise TypeError(f"不支持写入 TOML 的值类型：{type(value).__name__}")


def render_registration(registration: Registration) -> str:
    name = toml_key(registration.name)
    lines = [
        f"[mcp_servers.{name}]",
        f"command = {toml_value(registration.command)}",
    ]
    for key, value in registration.settings.items():
        if key == "env":
            continue
        lines.append(f"{toml_key(key)} = {toml_value(value)}")

    env = registration.settings.get("env")
    if isinstance(env, dict) and env:
        lines.extend(["", f"[mcp_servers.{name}.env]"])
        lines.extend(f"{toml_key(str(key))} = {toml_value(value)}" for key, value in env.items())
    return "\n".join(lines) + "\n"


def registration_blocks(lines: list[str]):
    """Locate independent TOML tables, including nonadjacent service subtables."""
    start = None
    owner = None
    for index, line in enumerate(lines):
        header = line.strip()
        if not header.startswith("["):
            continue
        try:
            table = tomllib.loads(header + "\n")
        except tomllib.TOMLDecodeError:
            continue
        if not table:
            continue
        if start is not None:
            yield start, index, owner
        start = index
        servers = table.get("mcp_servers")
        owner = next(iter(servers), None) if isinstance(servers, dict) else None
    if start is not None:
        yield start, len(lines), owner


@contextmanager
def registration_lock(config_path: Path):
    """Serialize read/plan/replace on a stable inode shared by all writers."""
    # Replacing config.toml changes its inode. Never unlink the companion lock
    # while other processes may already have the old lock file open.
    lock = config_path.with_name(f".{config_path.name}.sync-project-mcp.lock")
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def write_registrations(
    config_path: Path,
    config_text: str,
    additions: list[Registration],
    updates: list[Registration],
    dry_run: bool,
) -> None:
    """Validate the entire proposed document before replacing the original."""
    if not additions and not updates:
        return
    expected = tomllib.loads(config_text)
    servers = expected.setdefault("mcp_servers", {})
    if not isinstance(servers, dict):
        raise ValueError("mcp_servers 必须是配置表")
    for item in additions + updates:
        servers[item.name] = {"command": item.command, **item.settings}

    lines = config_text.splitlines(keepends=True)
    pending = {item.name: item for item in updates}
    targets = set(pending)
    for start, end, owner in registration_blocks(lines):
        if owner in targets:
            # Keep line indices stable while replacing all blocks of one service.
            item = pending.pop(owner, None)
            lines[start] = render_registration(item) if item else ""
            for i in range(start + 1, end):
                if not lines[i].lstrip().startswith("#"):
                    lines[i] = ""
    if pending:
        raise ValueError("无法定位待更新服务的独立 TOML 配置块")
    updated_text = "".join(lines)
    if additions:
        updated_text += "\n" + "\n".join(render_registration(item) for item in additions)
    if tomllib.loads(updated_text) != expected:
        raise ValueError("生成的配置与计划不一致，保留原文件")
    if dry_run:
        return

    timestamp = time.strftime("%Y%m%d-%H%M%S")
    backup = config_path.with_suffix(config_path.suffix + f".bak-sync-project-mcp-{timestamp}-{time.time_ns()}")
    out = tempfile.NamedTemporaryFile(dir=config_path.parent, delete=False, mode="w", encoding="utf-8")
    temp = Path(out.name)
    try:
        with out:
            out.write(updated_text)
            out.flush()
            os.fsync(out.fileno())
        if config_path.read_text(encoding="utf-8") != config_text:
            raise ValueError("配置已被其他操作更新，请重新核对")
        shutil.copy2(config_path, backup)
        shutil.copymode(config_path, temp)
        os.replace(temp, config_path)
    finally:
        temp.unlink(missing_ok=True)


def json_rpc_request(proc, request, timeout_seconds, buffer):
    """Read complete frames under one monotonic deadline, preserving read-ahead."""
    deadline = time.monotonic() + timeout_seconds
    # Drain queued notices before sending. A frame that started before the
    # request can only be a notification, even if its newline arrives later.
    sent = False
    early_bytes = 0
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        end = buffer.find(b"\n")
        if (len(buffer) if end < 0 else end) > MAX_FRAME_BYTES:
            raise ValueError("响应过大")
        if end < 0:
            if not sent and not select.select([proc.stdout], [], [], 0)[0]:
                early_bytes = len(buffer)
                proc.stdin.write(json.dumps(request).encode() + b"\n")
                proc.stdin.flush()
                sent = True
            if not select.select([proc.stdout], [], [], remaining)[0]:
                raise TimeoutError
            chunk = os.read(proc.stdout.fileno(), 65536)
            if not chunk:
                raise EOFError
            buffer.extend(chunk)
            continue
        early = not sent or early_bytes > 0
        early_bytes = 0
        response = json.loads(buffer[:end])
        del buffer[:end + 1]
        if not isinstance(response, dict) or response.get("jsonrpc") != "2.0":
            raise ValueError("无效协议消息")
        if (isinstance(response.get("method"), str) and "id" not in response
                and "error" not in response and "result" not in response):
            continue
        if early:
            raise ValueError("请求发出前已收到响应")
        if (type(response.get("id")) is not int or response["id"] != request["id"]
                or "method" in response or ("error" in response) == ("result" in response)):
            raise ValueError("响应与请求不匹配")
        return response


def validate_registration(registration: Registration, timeout_seconds: float) -> tuple[bool, str]:
    executable = registration.command
    if os.sep in executable or Path(executable).is_absolute():
        if not Path(executable).exists():
            return False, f"command does not exist: {executable}"
    elif shutil.which(executable) is None:
        return False, f"command not found in PATH: {executable}"

    args = registration.settings.get("args", [])
    env = os.environ.copy()
    configured_env = registration.settings.get("env", {})
    if isinstance(configured_env, dict):
        env.update({str(key): str(value) for key, value in configured_env.items()})
    cwd = registration.settings.get("cwd")
    if cwd is None and (os.sep in executable or Path(executable).is_absolute()):
        cwd = str(Path(executable).parent)

    proc = None
    stage = "启动"
    try:
        # Untrusted service diagnostics can contain credentials. Discard stderr
        # rather than attempting an incomplete pattern-based secret scrubber.
        proc = subprocess.Popen(
            [executable, *args],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
            cwd=cwd,
            env=env,
        )
        stage = "initialize"
        buffer = bytearray()
        init_response = json_rpc_request(
            proc,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "config-project-mcp-sync", "version": "0.2.0"},
                },
            },
            timeout_seconds, buffer,
        )
        if "error" in init_response:
            return False, rpc_error_summary(stage, init_response["error"])

        init = init_response["result"]
        if (not isinstance(init, dict) or init.get("protocolVersion") != PROTOCOL_VERSION
                or not isinstance(init.get("capabilities"), dict)):
            raise ValueError("初始化响应无效")
        stage = "tools/list"
        proc.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
        tools_response = json_rpc_request(
            proc,
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            timeout_seconds, buffer,
        )
        if "error" in tools_response:
            return False, rpc_error_summary(stage, tools_response["error"])
        tools = tools_response["result"].get("tools")
        if not isinstance(tools, list) or any(
            not isinstance(tool, dict) or not isinstance(tool.get("name"), str)
            or not tool["name"].strip() or not isinstance(tool.get("inputSchema"), dict)
            for tool in tools
        ):
            raise ValueError("工具列表无效")
        return True, f"{len(tools)} 个工具"
    except Exception as exc:
        # Exception text may embed malformed responses, args, URLs or env values.
        if isinstance(exc, TimeoutError):
            reason = f"请求超时（{timeout_seconds}s）"
        elif isinstance(exc, OSError):
            reason = f"系统调用失败（errno={exc.errno}）"
        elif isinstance(exc, (ValueError, TypeError, AttributeError)):
            reason = "服务响应格式无效"
        elif proc is not None and proc.poll() is not None:
            reason = f"服务已退出（退出码={proc.returncode}）"
        else:
            reason = "协议交互失败"
        return False, f"{stage}：{reason}；服务错误正文与 stderr 不回显"
    finally:
        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            for stream in (proc.stdin, proc.stdout):
                if stream is not None:
                    try:
                        stream.close()
                    except OSError:
                        # Closing buffered stdin may retry a failed flush after
                        # the peer closed its pipe. Preserve the primary result
                        # and still close the other stream / validate next service.
                        pass


def rpc_error_summary(stage: str, error: Any) -> str:
    """Expose only a numeric protocol code, never arbitrary remote error fields."""
    code = error.get("code") if isinstance(error, dict) else None
    suffix = f"（错误码={code}）" if type(code) is int else ""
    return f"{stage}：服务返回错误{suffix}；错误正文已省略"


def parameter_summary(registration: Registration) -> str:
    args_count = len(registration.settings.get("args", []))
    env_count = len(registration.settings.get("env", {}))
    env_vars_count = len(registration.settings.get("env_vars", []))
    cwd = "，含 cwd" if registration.settings.get("cwd") else ""
    return f"args {args_count} 项，env {env_count} 项，env_vars {env_vars_count} 项{cwd}"


def main() -> int:
    parser = argparse.ArgumentParser(description="为当前项目注册或更新 Codex MCP 服务并验证。")
    parser.add_argument("--project", default=os.getcwd(), help="包含 .codex-mcp 或 .mcp.json 的项目根目录。")
    parser.add_argument("--config", default=str(codex_home() / "config.toml"), help="Codex config.toml 路径。")
    parser.add_argument("--server", action="append", help="仅注册/验证指定项目候选名，可重复；省略时处理全部候选。")
    parser.add_argument("--dry-run", action="store_true", help="只报告将要新增或更新的注册项，不写入 config.toml。")
    parser.add_argument("--no-validate", action="store_true", help="不启动 MCP 服务做验证。")
    parser.add_argument("--timeout", type=float, default=8.0, help="每次 JSON-RPC 请求的超时时间，单位秒。")
    args = parser.parse_args()

    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error("--timeout 必须是有限正数")
    project = Path(args.project).expanduser().resolve()
    config_path = Path(args.config).expanduser().resolve()
    if not config_path.exists():
        print(f"未找到 Codex 配置：{config_path}", file=sys.stderr)
        return 2

    try:
        candidates = discover_candidates(project)
        if not candidates and not args.server:
            print(f"未在项目下发现 MCP 候选项：{project}")
            return 0

        selected_names = set(args.server) if args.server else None
        validate_selection(candidates, selected_names)
        # A preview reads a single snapshot and must not create a lock file.
        with nullcontext() if args.dry_run else registration_lock(config_path):
            config_text = config_path.read_text(encoding="utf-8")
            registrations = parse_registrations(config_text)
            additions, updates, project_regs = plan_registrations(
                candidates, registrations, project.name, selected_names,
            )
            write_registrations(config_path, config_text, additions, updates, args.dry_run)
    except (OSError, ValueError, TypeError, json.JSONDecodeError, tomllib.TOMLDecodeError) as exc:
        print(f"注册 MCP 配置失败：{exc}", file=sys.stderr)
        return 2

    print(f"项目：{project}")
    print(f"Codex 配置：{config_path}")
    print("")
    if additions:
        action = "将注册" if args.dry_run else "已注册"
        print(f"{action} {len(additions)} 个缺失的 MCP 服务：")
        for registration in additions:
            print(f"- {registration.name}: {registration.command}（{parameter_summary(registration)}）")
    if updates:
        action = "将更新" if args.dry_run else "已更新"
        print(f"{action} {len(updates)} 个参数不一致的 MCP 服务：")
        for registration in updates:
            print(f"- {registration.name}: {registration.command}（{parameter_summary(registration)}）")
    if not additions and not updates:
        print("没有需要注册或更新的 MCP。")

    added_names = {item.name for item in additions}
    updated_names = {item.name for item in updates}

    print("")
    print("所选项目 MCP 注册列表：" if args.server else "当前项目 MCP 注册列表：")
    for registration in project_regs:
        if registration.name in added_names:
            marker = "新增"
        elif registration.name in updated_names:
            marker = "更新"
        else:
            marker = "已存在"
        print(f"- {registration.name}: {registration.command} [{marker}]（{parameter_summary(registration)}）")

    if args.no_validate:
        return 0

    print("")
    print("验证结果：")
    failures = 0
    for registration in project_regs:
        ok, message = validate_registration(registration, args.timeout)
        status = "通过" if ok else "失败"
        print(f"- {registration.name}: {status} ({message})")
        if not ok:
            failures += 1

    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
