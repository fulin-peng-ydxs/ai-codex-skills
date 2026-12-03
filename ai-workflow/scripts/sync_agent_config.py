#!/usr/bin/env python3
"""Generate agent entry files from the package source; default to Codex only."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys

from sync_codex_config import SyncError, sync_document


DEFAULT_SOURCE = Path(__file__).resolve().parents[1] / 'AGENTS.md'


def expanded(value: str) -> Path:
    return Path(os.path.expandvars(value)).expanduser().resolve()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target', choices=('all', 'codex', 'claude'), default='codex',
                        help='generate the selected tool entries; defaults to Codex only')
    parser.add_argument('--codex-root', type=expanded,
                        default=expanded(os.environ.get('CODEX_HOME') or '~/.codex'))
    parser.add_argument('--claude-root', type=expanded,
                        default=expanded(os.environ.get('CLAUDE_CONFIG_DIR') or os.environ.get('CLAUDE_HOME') or '~/.claude'))
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    candidates = [('codex', args.codex_root / 'AGENTS.md'), ('claude', args.claude_root / 'CLAUDE.md')]
    targets = [item for item in candidates if args.target in ('all', item[0])]
    try:
        if not DEFAULT_SOURCE.is_file() or DEFAULT_SOURCE.is_symlink():
            raise FileNotFoundError(f'canonical AGENTS.md source is unavailable: {DEFAULT_SOURCE}')
        # Preflight every destination before the first write.
        for label, destination in targets:
            sync_document(DEFAULT_SOURCE, destination, True)
        for label, destination in targets:
            status = sync_document(DEFAULT_SOURCE, destination, args.dry_run)
            print(f'{label}: {status} -> {destination}')
    except (OSError, SyncError) as error:
        print(f'error: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
