#!/usr/bin/env bash
# 日常服务统一入口；后台进程由管理器创建独立 session，不依赖调用终端。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${PYTHON:-python3}" "$ROOT/scripts/service.py" "$@"
