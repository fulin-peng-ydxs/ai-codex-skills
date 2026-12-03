"""Markdown fence parsing for configuration and entry synchronization."""

from __future__ import annotations

import re

FIELD_LINE = re.compile(r'^(?:- )?([^\n：:]+[：:])(.*)$')


def fenced_lines(text: str, *, field_continuations: bool = False):
    """Classify original lines, optionally relative to a field's continuation.

    List fields may own a two-space continuation container. Remove that
    container only for fence recognition; returned lines and offsets stay
    unchanged so source records, ownership checks and diagnostics agree.
    Normal Markdown callers keep the original document-relative behavior.
    """
    fence = ""
    in_field = False
    for line in text.splitlines():
        if not fence and line.strip() and len(line) - len(line.lstrip(' ')) < 2:
            in_field = field_continuations and bool(FIELD_LINE.match(line))
        relative = line[2:] if in_field and line.startswith('  ') else line
        if fence:
            within_container = not in_field or line.startswith('  ')
            if within_container and re.fullmatch(r" {0,3}" + re.escape(fence[0]) + "{" + str(len(fence)) + r",}[ \t]*", relative):
                fence = ""
                yield line, "marker"
            else:
                yield line, "code"
            continue
        opening = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", relative)
        if opening and not (opening[1][0] == "`" and "`" in opening[2]):
            fence = opening[1]
            yield line, "marker"
        else:
            yield line, "prose"
