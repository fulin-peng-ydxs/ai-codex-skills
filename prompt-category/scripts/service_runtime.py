"""Launch through a transient macOS launchd job, outside the calling app's coalition.

Other platforms use an independent session. No login item or automatic restart is
installed. Environment handoff is private and never appears in launchctl arguments.
"""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import uuid


def _write_private(path, value):
    with open(path, "x", opener=lambda p, flags: os.open(p, flags, 0o600)) as stream:
        json.dump(value, stream)


def _publish(path, value):
    temporary = path.with_suffix(".tmp")
    _write_private(temporary, value)
    temporary.replace(path)


def _remove_job(label):
    result = subprocess.run(
        ["/bin/launchctl", "remove", label], capture_output=True, timeout=10,
    )
    # An already removed job is harmless; other failures must remain visible.
    if result.returncode not in (0, 3):
        raise RuntimeError(f"撤销 launchd 作业失败（退出码 {result.returncode}）")


def _stop_child(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=3)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=3)


def launch_service(command, *, cwd, env, log):
    """Return (business PID, cleanup function); only failed starts use cleanup."""
    if sys.platform != "darwin":
        with log.open("ab", buffering=0) as output:
            child = subprocess.Popen(
                command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                stdout=output, stderr=output, start_new_session=True,
            )
        return child.pid, lambda: _stop_child(child)

    label = f"local.prompt-category.server.{uuid.uuid4().hex}"
    with tempfile.TemporaryDirectory(prefix="prompt-category-service-") as directory:
        envelope = Path(directory) / "environment.json"
        state = Path(directory) / "started.json"
        _write_private(envelope, {
            "command": command, "cwd": str(cwd), "env": env, "log": str(log),
        })
        try:
            result = subprocess.run(
                ["/bin/launchctl", "submit", "-l", label, "--", sys.executable,
                 str(Path(__file__).resolve()), str(envelope), str(state), label],
                capture_output=True, timeout=10,
            )
            if result.returncode:
                raise RuntimeError(f"launchd 启动失败（退出码 {result.returncode}）；未回退到应用内启动")
            deadline = time.monotonic() + 12
            while not state.exists():
                if time.monotonic() >= deadline:
                    raise RuntimeError("launchd 服务启动握手超时")
                time.sleep(0.02)
            started = json.loads(state.read_text())
            if "pid" not in started:
                raise RuntimeError(f"launchd 服务启动失败：{started['error']}")
            return int(started["pid"]), lambda: _remove_job(label)
        except BaseException as error:
            try:
                _remove_job(label)
            except Exception as cleanup_error:
                # Python 3.10 remains supported.
                raise RuntimeError(f"{error}；清理失败：{cleanup_error}") from error
            raise


def _run_service(envelope, state, label):
    """Reap the server and remove this one-shot job when it exits."""
    child = None

    def terminate(signum, frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    try:
        context = json.loads(envelope.read_text())
        envelope.unlink()
        os.chdir(context["cwd"])
        os.environ.clear()
        os.environ.update(context["env"])
        with open(context["log"], "ab", buffering=0) as output:
            child = subprocess.Popen(
                context["command"], stdin=subprocess.DEVNULL, stdout=output,
                stderr=output, start_new_session=True,
            )
        _publish(state, {"pid": child.pid})
        child.wait()
    except Exception as error:
        if state.parent.exists() and not state.exists():
            _publish(state, {"error": type(error).__name__})
        raise
    finally:
        # Removing our own job sends TERM; finish cleanup without interruption.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        try:
            if child is not None:
                _stop_child(child)
        finally:
            _remove_job(label)


if __name__ == "__main__":
    _run_service(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
