"""Offline checks for the Markdown conventions used by ai-workflow."""

import os
import re
import sys
from dataclasses import dataclass, field
from html import unescape
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[4]
ENTRY_EXCLUSIONS = {
    "../prompt-category",
    str(Path.home() / ".codex/skills/prompt-category"),
}
FILE_SUFFIXES = {
    ".md",
    ".markdown",
    ".py",
    ".java",
    ".sh",
    ".js",
    ".ts",
    ".json",
    ".yaml",
    ".yml",
    ".toml",
    ".xml",
    ".sql",
    ".html",
    ".css",
    ".txt",
    ".csv",
    ".pdf",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".svg",
    ".webp",
    ".ico",
    ".zip",
    ".jar",
    ".properties",
    ".ini",
    ".conf",
}
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
HEADING = re.compile(r"^ {0,3}#{1,6}[ \t]+(.+)")
UNDERLINE = re.compile(r"^ {0,3}(?:=+|-+)[ \t]*$")
INLINE = re.compile(
    r"<!--.*?(?:-->|\Z)|(?<![\\`])(`+)(?!`)(.+?)(?<!`)\1(?!`)", re.DOTALL
)
SPACE = r"[ \t]*(?:\n[ \t]*)?"
DEST = r"(<[^<>\n]*>|(?:[^()\s<>]|\([^()\n]*\))+)"
LABEL = r"(?<!\\)\[([^\]\n]*)\]"
LINK = re.compile(
    LABEL
    + r"\("
    + SPACE
    + DEST
    + r"""(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?"""
    + SPACE
    + r"\)"
)
DEFINITION = re.compile(r"^ {0,3}\[([^\]\n]+)\]:" + SPACE + DEST, re.MULTILINE)
REFERENCE = re.compile(LABEL + r"\[([^\]\n]*)\]")


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    documents: int = 0
    links: int = 0
    anchors: int = 0


QUOTE = re.compile(r"^ {0,3}> ?")
ITEM = re.compile(r"^ {0,3}(?:[-+*]|[0-9]{1,9}[.)])( +|$)")


def paragraph_text(line):
    """Only prose can continue a list paragraph without its usual indentation."""
    return bool(line.strip()) and not (
        ITEM.match(line)
        or QUOTE.match(line)
        or FENCE.match(line)
        or HEADING.match(line)
        or UNDERLINE.fullmatch(line)
        or line.lstrip().startswith("<!--")
        or re.fullmatch(r" {0,3}(?:\* *|_ *|- *){3,}", line)
    )


def block_lines(text):
    """Track quote markers (None) and list content offsets in their nesting order."""
    parents = []
    fence = None
    comment = continuation = in_paragraph = False
    for raw in text.splitlines():
        line = raw.expandtabs(4)
        boundary = False
        for depth, width in enumerate(parents):
            if width is None:
                marker = QUOTE.match(line)
                if marker:
                    line = line[marker.end() :]
                    continue
            elif not line.strip() or line.startswith(" " * width):
                line = line[width:]
                continue
            elif in_paragraph and paragraph_text(line):
                # Lazy list continuation keeps the current item and its descendants.
                break
            # Dedenting ends any fence owned by the departed list or quote.
            del parents[depth:]
            fence = None
            boundary = True
            break

        in_paragraph = False
        if fence:
            if re.fullmatch(r" {0,3}" + fence[0] + f"{{{len(fence)},}}" + r"\s*", line):
                fence = None
            yield "", True
            continue
        if comment:
            comment = "-->" not in line
            # A comment may span several lines of list-like example text.
            yield line, False
            continue

        # Only consume new container markers outside fenced examples.
        while line:
            marker = QUOTE.match(line)
            if marker:
                parents.append(None)
                line = line[marker.end() :]
            elif (item := ITEM.match(line)) and not UNDERLINE.fullmatch(line):
                padding = len(item[1])
                width = item.start(1) + (padding if 1 <= padding <= 4 else 1)
                parents.append(width)
                line = line[width:]
            else:
                break
            boundary = True

        opening = FENCE.match(line)
        if opening:
            fence = opening[1]
        elif continuation or not line.startswith("    "):
            if "<!--" in line:
                comment = any(
                    not m[1] and not m[0].endswith("-->") for m in INLINE.finditer(line)
                )
            continuation = bool(re.search(r"\]\(\s*$|^ {0,3}\[[^\]]+\]:\s*$", line))
            in_paragraph = not comment and paragraph_text(line)
            yield line, boundary or not line.strip()
            continue
        continuation = False
        yield "", True


def parse_document(text):
    """Collect heading IDs, link destinations and unresolved explicit references."""
    code = {}

    def mask(match):
        token = ""
        if match[1]:
            token = f"\ue000{len(code)}\ue001"
            # Reference labels compare their literal delimiters, unlike heading IDs.
            code[token] = " ".join(match[0].splitlines())
        return token + "\n" * match[0].count("\n")

    def restore(value):
        return re.sub("\ue000[0-9]+\ue001", lambda m: code[m[0]], value)

    blocks = list(block_lines(text.replace("\ue000", " ")))
    # Backticks may pair across soft line breaks, but not across paragraphs or list items.
    chunks = []
    current = []
    for line, boundary in blocks:
        if boundary and current:
            chunks.append(INLINE.sub(mask, "\n".join(current)))
            current.clear()
        current.append(line)
    chunks.append(INLINE.sub(mask, "\n".join(current)))
    visible = "\n".join(chunks)
    anchors = set()
    paragraph = []
    for number, line in enumerate(visible.splitlines()):
        if blocks[number][1]:
            paragraph.clear()
        heading = HEADING.match(line)
        if heading:
            title = re.sub(r"\s+#+\s*$", "", heading[1])
        elif paragraph and UNDERLINE.fullmatch(line):
            title = " ".join(paragraph)
        elif not line.strip() or UNDERLINE.fullmatch(line) or DEFINITION.match(line):
            paragraph.clear()
            continue
        else:
            paragraph.append(line.strip())
            continue
        paragraph.clear()
        title = LINK.sub(r"\1", title)
        title = REFERENCE.sub(r"\1", title)
        title = re.sub(r"<[^>]+>", "", title)
        title = re.sub(r"(?<!\w)(_+)(.+?)\1(?!\w)", r"\2", title)
        title = restore(title)
        base = re.sub(r"[^\w -]", "", unescape(title.strip()).lower()).replace(" ", "-")
        anchor = base
        suffix = 0
        while anchor in anchors:
            suffix += 1
            anchor = f"{base}-{suffix}"
        anchors.add(anchor)

    def normalize(label):
        return " ".join(restore(label).split()).casefold()

    definitions = set()
    links = []
    for pattern in (DEFINITION, LINK):
        for match in pattern.finditer(visible):
            if pattern is DEFINITION:
                definitions.add(normalize(match[1]))
            links.append(
                (visible.count("\n", 0, match.start()) + 1, match[2].strip("<>"))
            )
    unresolved = [
        visible.count("\n", 0, m.start()) + 1
        for m in REFERENCE.finditer(visible)
        if normalize(m[2] or m[1]) not in definitions
    ]
    return anchors, sorted(links), unresolved


def inventory(root, report):
    """Keep exact on-disk spelling even on case-insensitive filesystems."""
    files = set()
    folders = {root}
    aliases = set()

    pending = [root]
    while pending:
        parent = pending.pop()
        try:
            with os.scandir(parent) as entries:
                for entry in entries:
                    path = parent / entry.name
                    if entry.is_symlink():
                        aliases.add(path)
                    elif entry.is_dir(follow_symlinks=False):
                        pending.append(path)
                        folders.add(path)
                    elif entry.is_file(follow_symlinks=False):
                        files.add(path)
        except OSError as exc:
            report.errors.append(
                f"{parent.relative_to(root)} (目录读取失败，{type(exc).__name__})"
            )
    return files, folders, aliases


def resolve_target(root, parent, path, index):
    """Walk indexed components. Never follow a link outside the package."""
    files, folders, aliases = index
    parts = list(reversed(Path(path).parts))
    current = parent
    hops = 0
    while parts:
        part = parts.pop()
        if part == "..":
            if current == root:
                raise ValueError("引用越出工作流目录")
            current = current.parent
            continue
        current /= part
        if current in aliases:
            hops += 1
            if hops > 40:
                raise ValueError("软链接循环或层级过深")
            dest = current.readlink()
            current = current.parent
            if dest.is_absolute():
                if not dest.is_relative_to(root):
                    raise ValueError("软链接越出工作流目录")
                current, dest = root, dest.relative_to(root)
            parts.extend(reversed(dest.parts))
        elif current not in folders and current not in files:
            for item in files | folders | aliases:
                if (
                    item.parent == current.parent
                    and item.name.casefold() == part.casefold()
                ):
                    raise ValueError(f"大小写不符，应为 {item.name}")
            raise ValueError("目标不存在")
        elif parts and current not in folders:
            raise ValueError("路径中间项不是目录")
    return current


def validate(root, source, raw, index, documents, report):
    if source == root / "AGENTS.md" and raw in ENTRY_EXCLUSIONS:
        return
    if re.match(r"^[A-Za-z]:[\\/]", raw) or raw.startswith("\\"):
        raise ValueError("请使用包内相对路径")
    try:
        url = urlsplit(raw)
    except ValueError:
        raise ValueError("地址格式错误") from None
    if url.scheme == "file":
        raise ValueError("请使用包内相对路径")
    if url.scheme or url.netloc:
        return
    report.links += 1
    path = unquote(url.path, errors="strict")
    fragment = unquote(url.fragment, errors="strict")
    if any(ord(c) < 32 for c in raw + path + fragment):
        raise ValueError("非法控制字符")
    if path.startswith("/") or "\\" in path:
        raise ValueError("请使用包内相对路径")
    files, folders, _ = index
    target = resolve_target(root, source.parent, path, index) if path else source
    if path.endswith("/") and target not in folders:
        raise ValueError("目标不是目录")
    if (
        not path.endswith("/")
        and Path(path).suffix.lower() in FILE_SUFFIXES
        and target not in files
    ):
        raise ValueError("目标不是普通文件")
    if fragment and (
        target in documents or target.suffix.lower() in {".md", ".markdown"}
    ):
        report.anchors += 1
        if target not in documents:
            raise ValueError("无法核实目标文档")
        if fragment not in documents[target][0]:
            raise ValueError("章节不存在")


def inspect_package(root):
    root = root.resolve(strict=True)
    report = Report()
    index = inventory(root, report)
    documents = {}
    for source in sorted(index[0]):
        if source.suffix.lower() not in {".md", ".markdown"}:
            continue
        try:
            documents[source] = parse_document(source.read_text(encoding="utf-8-sig"))
        except (OSError, UnicodeError) as exc:
            report.errors.append(
                f"{source.relative_to(root)} (文档读取失败，{type(exc).__name__})"
            )
    report.documents = len(documents)
    if not documents:
        report.errors.append("没有可检查的 Markdown 文档")
    for source, (_, links, unresolved) in documents.items():
        name = source.relative_to(root)
        for line in unresolved:
            report.warnings.append(f"{name}:{line} 疑似缺少引用定义")
        for line, raw in links:
            try:
                validate(root, source, raw, index, documents, report)
            except (OSError, ValueError) as exc:
                # Never repeat credentials, query values or raw decoder diagnostics.
                safe = raw.split("?", 1)[0]
                if (
                    "@" in safe
                    or "://" in safe
                    or "=" in safe
                    or not safe.isprintable()
                ):
                    safe = "<已隐藏>"
                reason = str(exc) if type(exc) is ValueError else type(exc).__name__
                report.errors.append(f"{name}:{line} -> {safe} ({reason})")
    return report


def check_links(root):
    return inspect_package(root).errors


if __name__ == "__main__":
    result = inspect_package(ROOT)
    print(
        f"文档 {result.documents}，包内引用 {result.links}，章节引用 {result.anchors}"
    )
    for message in result.warnings:
        print("提示", message, file=sys.stderr)
    for message in result.errors:
        print("错误", message, file=sys.stderr)
    sys.exit(int(bool(result.errors)))
