#!/usr/bin/env bash
# 日常服务统一入口；macOS 经临时 launchd 作业启动，其他平台创建独立 session。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${PYTHON:-python3}" "$ROOT/scripts/service.py" "$@"
