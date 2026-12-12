#!/usr/bin/env python3
"""Inventory repositories and check local Maven and npm references without running builds."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
from collections.abc import Iterable
from fnmatch import fnmatchcase
from glob import escape
from pathlib import Path
from typing import Any

SKIP_DIRS = {
    ".git",
    ".hg",
    ".svn",
    ".idea",
    ".obsidian",
    ".vscode",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "node_modules",
    "uni_modules",
    "vendor",
    "vendors",
    "third_party",
    "third-party",
    "libreofficeportable",
    "target",
    "dist",
    "build",
    "coverage",
    ".gradle",
    ".next",
    ".nuxt",
    ".output",
    ".dart_tool",
    "pods",
}

BUILD_MANIFESTS = {
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
    "package.json",
    "pnpm-workspace.yaml",
    "yarn.lock",
    "pnpm-lock.yaml",
    "package-lock.json",
    "pyproject.toml",
    "requirements.txt",
    "Pipfile",
    "poetry.lock",
    "go.mod",
    "go.sum",
    "Cargo.toml",
    "Cargo.lock",
    "Gemfile",
    "composer.json",
}

SENSITIVE_NAME_RE = re.compile(
    r"(^|[._-])(env|secret|secrets|credential|credentials|private|keystore|truststore)([._-]|$)",
    re.IGNORECASE,
)


def is_sensitive_candidate(path: Path) -> bool:
    name = path.name
    return bool(
        name.lower().startswith(".env")
        or SENSITIVE_NAME_RE.search(name)
        or path.suffix.lower() in {".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"}
    )


def listing(paths: Iterable[str], limit: int) -> dict[str, Any]:
    items = sorted(set(paths), key=lambda p: (p.count("/"), p.lower(), p))
    return {"items": items[:limit], "omitted": max(0, len(items) - limit)}


def declarations(path: Path, issues: list[str]) -> Iterable[tuple[str, str, str, str]]:
    """Yield name, target, check kind and source field. Isolate malformed siblings."""
    if path.name == "pom.xml":
        project = ET.parse(path).getroot()
        for index, module in enumerate(project.findall("./{*}modules/{*}module")):
            target = (module.text or "").strip()
            yield target, target, "module", f"modules.module[{index}]"
        return

    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise TypeError("expected a package object")
    field = "workspaces"
    workspaces = data.get(field, [])
    if isinstance(workspaces, dict):
        field = "workspaces.packages"
        workspaces = workspaces.get("packages")
    if not isinstance(workspaces, list):
        issues.append(f"{field}: 应为数组")
        workspaces = []
    for index, pattern in enumerate(workspaces):
        location = f"{field}[{index}]"
        if not isinstance(pattern, str):
            issues.append(f"{location}: 应为字符串")
            continue
        yield pattern, pattern, "workspace", location
    for section in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
        dependencies = data.get(section, {})
        if not isinstance(dependencies, dict):
            issues.append(f"{section}: 应为对象")
            continue
        for index, (name, spec) in enumerate(dependencies.items()):
            location = (
                f"{section}.{name}"
                if re.fullmatch(r"(?:@[\w.-]+/)?[\w.-]+", name)
                else f"{section}[{index}]"
            )
            if not isinstance(spec, str):
                issues.append(f"{location}: 应为字符串")
            elif spec.startswith(("file:", "link:")):
                yield name, spec.split(":", 1)[1], "local", location


def workspace_matches(pattern: tuple[str, ...], parts: tuple[str, ...], *, prefix=False) -> bool:
    """Match ** without recursing, or check if a skipped subtree could contain a match."""
    positions = {0}
    for segment in pattern:
        if not positions:
            return False
        if prefix and len(parts) in positions:
            return True
        if segment == "**":
            positions = set(range(min(positions), len(parts) + 1))
        else:
            positions = {
                i + 1 for i in positions if i < len(parts) and fnmatchcase(parts[i], segment)
            }
    return len(parts) in positions


def walk_project(root: Path, max_depth: int, skip_dirs: set[str]):
    repos, manifests, sensitive, skipped, errors = [], [], [], set(), []
    # Keep paths relative to the delivery root. Never read through a symlink.
    present = {Path(".")}

    def walk_error(error: OSError) -> None:
        target = Path(error.filename or root).relative_to(root)
        skipped.add(target)
        errors.append(f"{target}: {error.strerror or type(error).__name__}")

    for current, dirs, names in os.walk(root, onerror=walk_error):
        parent = Path(current).relative_to(root)
        if ".git" in dirs or ".git" in names:
            repos.append(parent.as_posix())
        retained = []
        for name in dirs:
            child = parent / name
            if (
                name.lower() in skip_dirs
                or len(parent.parts) >= max_depth
                or (root / child).is_symlink()
            ):
                skipped.add(child)
            else:
                retained.append(name)
                present.add(child)
        dirs[:] = retained
        for name in names:
            if name == ".git":
                continue
            child = parent / name
            if is_sensitive_candidate(child):
                sensitive.append(child.as_posix())
            try:
                regular = not (root / child).is_symlink() and (root / child).is_file()
            except OSError as error:
                walk_error(error)
                continue
            if not regular:
                skipped.add(child)
                continue
            present.add(child)
            if name in BUILD_MANIFESTS or child.suffix in {".sln", ".csproj"}:
                manifests.append(child)

    return sorted(repos), sorted(manifests), sensitive, skipped, errors, present


def build_inventory(
    root: Path,
    max_depth: int,
    max_items: int,
    extra_excludes: Iterable[str] = (),
    include_absolute_root: bool = False,
) -> dict[str, Any]:
    root = root.resolve()
    exclusions = sorted(set(extra_excludes))
    repos, manifests, sensitive, skipped, errors, present = walk_project(
        root, max_depth, SKIP_DIRS | {name.lower() for name in exclusions}
    )
    packages = [p.parent.parts for p in manifests if p.name == "package.json"]
    poms = {p for p in manifests if p.name == "pom.xml"}
    gaps, unchecked, parse_errors = [], [], []
    for manifest in manifests:
        if manifest.name not in {"pom.xml", "package.json"}:
            continue
        source = manifest.as_posix()
        issues = []
        try:
            for name, target, kind, field in declarations(root / manifest, issues):
                location = f"{source}: {field}"
                if (
                    not target
                    or Path(target).is_absolute()
                    or "{" in target
                    or target.startswith(("!", "~"))
                    or "://" in target
                ):
                    unchecked.append(f"{location} 含变量、特殊模式或非相对路径")
                    continue
                local = Path(os.path.normpath(manifest.parent / target))
                if kind == "module" and local.name != "pom.xml":
                    local = local / "pom.xml"
                if ".." in local.parts or (
                    kind != "workspace" and any(p in skipped for p in (local, *local.parents))
                ):
                    unchecked.append(f"{location} 位于扫描范围外或已跳过")
                    continue
                if kind == "workspace":
                    # Only the declared pattern is a glob, even for parents like client[1].
                    parent = Path(escape(manifest.parent.as_posix()))
                    pattern = Path(os.path.normpath(parent / target)).parts
                    if any(workspace_matches(pattern, parts) for parts in packages):
                        continue
                    if any(
                        workspace_matches((*pattern, "package.json"), p.parts, prefix=True)
                        for p in skipped
                    ):
                        unchecked.append(f"{location} 匹配已跳过的路径")
                        continue
                    reason = "扫描范围内未匹配到 workspace 的 package.json"
                elif kind == "module":
                    if local in poms:
                        continue
                    reason = "扫描范围内未找到 Maven 模块的 pom.xml"
                else:
                    if local in present:
                        continue
                    reason = "扫描范围内未找到本地依赖路径"
                gaps.append(
                    {"manifest": source, "reference": name, "target": target, "reason": reason}
                )
        except (OSError, ValueError, TypeError, ET.ParseError, LookupError) as error:
            # Parser messages can contain fragments of local configuration.
            message = type(error).__name__
            if isinstance(error, ET.ParseError):
                message += f" at {error.position}"
            elif isinstance(error, json.JSONDecodeError):
                message += f" at line {error.lineno}, column {error.colno}"
            issues.append(message)
        parse_errors.extend({"manifest": source, "error": issue} for issue in issues)

    report = {
        "root": ".",
        "root_name": root.name,
        "scan_limits": {
            "max_depth": max_depth,
            "max_items_per_category": max_items,
            "extra_excluded_directories": exclusions,
        },
        "git_roots": repos,
        "build_manifests": listing((p.as_posix() for p in manifests), max_items),
        "declared_local_reference_gaps": gaps,
        "unchecked_references": unchecked,
        "manifest_parse_errors": parse_errors,
        "sensitive_file_candidates": {
            **listing(sensitive, max_items),
            "note": "仅按文件名列出路径，不能据此判断是否存在敏感值。",
        },
        "skipped_directories": listing((p.as_posix() for p in skipped), max_items),
        "walk_errors": sorted(errors),
    }
    if include_absolute_root:
        report["absolute_root"] = str(root)
    return report


def format_markdown(report: dict[str, Any]) -> str:
    lines = [
        f"# 项目接手盘点 · {report['root_name']}",
        "",
        "仅核对扫描范围内的本地声明，未发现缺口不代表交付完整。",
    ]

    def section(title, items, omitted=0):
        if items:
            lines.extend(["", f"## {title}", ""])
            lines.extend(f"- {item}" for item in items)
            if omitted:
                lines.append(f"- 另有 {omitted} 项未展开")

    section("Git 仓库", report["git_roots"])
    section(
        "本地引用缺口候选",
        [
            f"{g['manifest']} · {g['reference']} → {g['target']}（{g['reason']}）"
            for g in report["declared_local_reference_gaps"]
        ],
    )
    section("未核对的声明", report["unchecked_references"])
    section(
        "清单解析错误", [f"{e['manifest']} · {e['error']}" for e in report["manifest_parse_errors"]]
    )
    section("无法读取的路径", report["walk_errors"])
    section("构建清单及锁文件", **report["build_manifests"])
    candidates = report["sensitive_file_candidates"]
    section("敏感文件候选（仅路径）", candidates["items"], candidates["omitted"])
    section("跳过的路径", **report["skipped_directories"])
    return "\n".join(lines) + "\n"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", nargs="?", default=".", help="Project or delivery-bundle root")
    parser.add_argument("--format", choices=("json", "markdown"), default="json")
    parser.add_argument("--max-depth", type=int, default=10)
    parser.add_argument("--max-items", type=int, default=80)
    parser.add_argument(
        "--exclude-dir",
        action="append",
        default=[],
        help="Additional directory basename to exclude; repeat for multiple names",
    )
    parser.add_argument(
        "--include-absolute-root",
        action="store_true",
        help="Include the absolute project root in JSON output",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = Path(args.root).expanduser().resolve()
    if not root.is_dir():
        print(f"error: not a directory: {root}", file=sys.stderr)
        return 2
    if args.max_depth < 1 or args.max_items < 1:
        print("error: --max-depth and --max-items must be positive", file=sys.stderr)
        return 2

    report = build_inventory(
        root,
        args.max_depth,
        args.max_items,
        extra_excludes=args.exclude_dir,
        include_absolute_root=args.include_absolute_root,
    )
    if args.format == "markdown":
        sys.stdout.write(format_markdown(report))
    else:
        json.dump(report, sys.stdout, ensure_ascii=False, indent=2)
        sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
