"""Local service lifecycle: one owner per JSON store, detached launch, verified PID.

The lock spans all ports: two instances must never write the same JSON file.
Runtime records identify a process by PID, OS start time, command and working dir.
"""

import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
LOGS = ROOT / "logs"
STATE = LOGS / "server-runtime.json"
PID_FILE = LOGS / "server.pid"
LOG_FILE = LOGS / "server.log"
HTTP = build_opener(ProxyHandler({}))


def command(args):
    """Process inspection failures are distinct from an empty process listing."""
    result = subprocess.run(args, capture_output=True, text=True, timeout=3)
    if result.returncode not in (0, 1):
        raise RuntimeError(f"进程检查失败：{args[0]}，{result.stderr.strip()}")
    return result.stdout.strip()


def identity(pid):
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return None
    start = command(["ps", "-p", str(pid), "-o", "lstart="])
    if not start:
        return None
    args = command(["ps", "-p", str(pid), "-o", "command="])
    executable = command(["ps", "-p", str(pid), "-o", "comm="])
    if Path(executable).name not in ("node", "nodejs"):
        return None
    cwd = command(["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"])
    if f"n{ROOT}" not in cwd.splitlines():
        return None
    # Legacy npm start uses a relative entry; new instances use absolute paths.
    valid = args.endswith(f" {ROOT / 'server.mjs'}") or args == "node server.mjs"
    if not valid:
        return None
    return {"pid": pid, "started": start, "command": args}


def listeners(port):
    output = command(["lsof", "-nP", f"-tiTCP:{port}", "-sTCP:LISTEN"])
    return sorted({int(value) for value in output.split()})


def load_state():
    try:
        state = json.loads(STATE.read_text())
    except FileNotFoundError:
        return None
    except (ValueError, TypeError) as error:
        raise RuntimeError(f"运行档案损坏，请先核对 {STATE}：{error}") from error
    if not isinstance(state, dict):
        raise RuntimeError(f"运行档案格式错误：{STATE}")
    actual = identity(state.get("pid"))
    if actual and all(actual[key] == state.get(key) for key in actual):
        return state
    # A stale or reused PID is never a reason to send a signal.
    return None


def write_state(state):
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(STATE)
    PID_FILE.write_text(f"{state['pid']}\n")


def discover(port):
    state = load_state()
    if state:
        return state
    pids = listeners(port)
    if not pids:
        return None
    actual = identity(pids[0]) if len(pids) == 1 else None
    if not actual:
        raise RuntimeError(f"端口 {port} 被其他进程占用，拒绝启动或停止该进程")
    return {**actual, "port": port, "legacy": True}


def healthy(state):
    path = "/api/store" if state.get("legacy") else "/api/health"
    try:
        with HTTP.open(f"http://127.0.0.1:{state['port']}{path}", timeout=1) as response:
            result = json.load(response)
        if state.get("legacy"):
            return result.get("data", {}).get("version") == 1
        return result.get("service") == "prompt-flow" and result.get("pid") == state["pid"] and result.get("ready") is True
    except (URLError, TimeoutError, ValueError, OSError):
        return False


def same_process(state):
    actual = identity(state["pid"])
    return actual and all(actual[key] == state[key] for key in actual)


def stop(state, force=False):
    if not state:
        STATE.unlink(missing_ok=True)
        PID_FILE.unlink(missing_ok=True)
        print("● Prompt Flow：未运行")
        return
    if not same_process(state):
        raise RuntimeError("进程身份已变化，未发送停止信号")
    # New servers drain accepted requests and JSON writes on SIGTERM.
    os.kill(state["pid"], signal.SIGTERM)
    # A job paused with Ctrl+Z cannot handle TERM until it is resumed.
    if "T" in command(["ps", "-p", str(state["pid"]), "-o", "stat="]) and same_process(state):
        os.kill(state["pid"], signal.SIGCONT)
    deadline = time.monotonic() + 12
    while same_process(state) and time.monotonic() < deadline:
        time.sleep(0.15)
    if same_process(state):
        if not force:
            raise RuntimeError("12 秒内未完成退出，保留运行档案；检查日志，确需中断时用 stop --force")
        os.kill(state["pid"], signal.SIGKILL)
        deadline = time.monotonic() + 3
        while same_process(state) and time.monotonic() < deadline:
            time.sleep(0.1)
        if same_process(state):
            raise RuntimeError("强制停止后进程仍在，保留运行档案")
    STATE.unlink(missing_ok=True)
    PID_FILE.unlink(missing_ok=True)
    print(f"已停止 Prompt Flow (PID {state['pid']})")


def start(port, existing):
    if existing:
        write_state(existing)
        if not healthy(existing):
            raise RuntimeError(f"进程已存在但服务未就绪 (PID {existing['pid']})；未重复启动，请检查日志或使用 restart")
        print(f"已在运行 (PID {existing['pid']}) — http://127.0.0.1:{existing['port']}")
        return
    if listeners(port):
        raise RuntimeError(f"端口 {port} 已被占用，未启动")
    node = shutil.which(os.environ.get("NODE", "node"))
    if not node:
        raise RuntimeError("未找到 Node.js，请安装 Node.js 18+ 或设置 NODE")
    major = int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"], text=True).strip())
    if major < 18:
        raise RuntimeError("需要 Node.js 18 或更高版本")
    with LOG_FILE.open("ab", buffering=0) as log:
        child = subprocess.Popen(
            [node, str(ROOT / "server.mjs")], cwd=ROOT,
            env={**os.environ, "PORT": str(port)}, stdin=subprocess.DEVNULL,
            stdout=log, stderr=log, start_new_session=True,
        )
    state = None
    try:
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise RuntimeError(f"服务提前退出，详见 {LOG_FILE}")
            actual = identity(child.pid)
            if actual:
                state = {**actual, "port": port, "legacy": False}
                write_state(state)
                if healthy(state):
                    print(f"已启动 (PID {child.pid}) — http://127.0.0.1:{port}\n日志：{LOG_FILE}")
                    return
            time.sleep(0.15)
        raise RuntimeError(f"启动后健康检查未通过，详见 {LOG_FILE}")
    except BaseException:
        # Only this newly created child can be cleaned up after a failed launch.
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=3)
        STATE.unlink(missing_ok=True)
        PID_FILE.unlink(missing_ok=True)
        raise


def main():
    args = sys.argv[1:]
    action = args[0] if args else "start"
    extra = args[1:]
    if action in ("help", "--help", "-h") and not extra:
        print("用法：./start.sh [start|dev|stop [--force]|restart [--force]|status|logs]")
        return
    if action not in ("start", "dev", "stop", "restart", "status", "logs") or (extra and not (action in ("stop", "restart") and extra == ["--force"])):
        raise RuntimeError("参数无效，请运行 ./start.sh --help")
    if not shutil.which("lsof"):
        raise RuntimeError("需要 lsof 检查进程归属")
    port = int(os.environ.get("PORT", "4173"))
    if not 1024 <= port <= 65535:
        raise RuntimeError("PORT 必须为 1024–65535 的整数")
    os.umask(0o077)
    LOGS.mkdir(exist_ok=True)
    if action == "logs":
        LOG_FILE.touch(exist_ok=True)
        os.execvp("tail", ["tail", "-n", "60", "-F", str(LOG_FILE)])
    # Keep the lock inode: deleting it can let concurrent commands use different locks.
    with (LOGS / "service.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("另一个启停命令正在执行，请稍后重试") from error
        state = discover(port)
        if action == "status":
            if not state:
                print("● Prompt Flow：未运行")
            elif healthy(state):
                print(f"● Prompt Flow：运行中 (PID {state['pid']}) — http://127.0.0.1:{state['port']}")
            else:
                raise RuntimeError(f"Prompt Flow：异常（进程存活但服务未就绪，PID {state['pid']}）")
        elif action == "stop":
            stop(state, extra == ["--force"])
        elif action == "restart":
            # Restart keeps the actual port unless an explicit override is supplied.
            target = port if "PORT" in os.environ or not state else state["port"]
            if state and target != state["port"] and listeners(target):
                raise RuntimeError(f"新端口 {target} 被占用，保留现有服务")
            stop(state, extra == ["--force"])
            start(target, None)
        else:
            start(port, state)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"错误：{error}", file=sys.stderr)
        sys.exit(1)
