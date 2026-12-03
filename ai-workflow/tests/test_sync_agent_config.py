"""Run maintained AGENTS.md synchronization against isolated tool directories."""

from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import sync_codex_config as sync


WORKFLOW = Path(__file__).resolve().parents[1]


class AgentEntrySyncTests(unittest.TestCase):
    def setUp(self):
        self.workspace = tempfile.TemporaryDirectory(prefix='workflow-entry-sync-')
        self.addCleanup(self.workspace.cleanup)
        self.root = Path(self.workspace.name)
        self.package = self.root / 'installed/ai-workflow'
        scripts = self.package / 'scripts'
        scripts.mkdir(parents=True)
        for name in ['sync_agent_config.py', 'sync_codex_config.py', 'document_markdown.py']:
            shutil.copy2(WORKFLOW / 'scripts' / name, scripts / name)
        self.source = self.package / 'AGENTS.md'
        self.source.parent.mkdir(parents=True, exist_ok=True)
        self.content = '# Entry\n\n[workflow](~/.codex/skills/ai-workflow/SKILL.md)\nCodex: ~/.codex/skills/\n'
        self.source.write_text(self.content)
        self.codex = self.root / 'codex'
        self.claude = self.root / 'claude'

    def run_sync(self, *options):
        return subprocess.run([sys.executable, '-B', str(self.package / 'scripts/sync_agent_config.py'),
                               '--codex-root', str(self.codex), '--claude-root', str(self.claude),
                               *options], cwd=self.root, capture_output=True, text=True)

    def expected_entry(self, target):
        link = str(target.resolve() / 'skills/ai-workflow/SKILL.md')
        rendered = f'<{link}>' if ' ' in link else link
        return self.content.replace('~/.codex/skills/ai-workflow/SKILL.md', rendered)

    def test_relocated_default_source_and_both_targets_are_idempotent(self):
        result = self.run_sync('--target', 'all')
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertEqual(self.expected_entry(self.codex), (self.codex / 'AGENTS.md').read_text())
        expected = self.expected_entry(self.claude)
        self.assertEqual(expected, (self.claude / 'CLAUDE.md').read_text())
        before = (self.claude / 'CLAUDE.md').stat().st_mtime_ns
        result = self.run_sync('--target', 'all')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(before, (self.claude / 'CLAUDE.md').stat().st_mtime_ns)
        self.assertIn('未变化', result.stdout)

    def test_preview_and_explicit_target_do_not_write_unselected_tools(self):
        result = self.run_sync('--target', 'all', '--dry-run')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.claude.exists())
        result = self.run_sync('--target', 'codex')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertTrue((self.codex / 'AGENTS.md').is_file())
        self.assertFalse(self.claude.exists())

    def test_default_install_only_generates_codex_entry(self):
        result = self.run_sync()
        self.assertEqual(0, result.returncode, result.stderr)
        entry = self.codex / 'AGENTS.md'
        self.assertFalse(entry.is_symlink())
        self.assertEqual(self.expected_entry(self.codex), entry.read_text())
        self.assertFalse(self.claude.exists())
        before = entry.stat().st_mtime_ns
        self.assertEqual(0, self.run_sync().returncode)
        self.assertEqual(before, entry.stat().st_mtime_ns)

    def test_existing_link_is_migrated_without_changing_its_source(self):
        self.codex.mkdir()
        destination = self.codex / 'AGENTS.md'
        destination.symlink_to(self.source)
        original = self.source.read_bytes()
        result = self.run_sync('--dry-run')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertTrue(destination.is_symlink())
        result = self.run_sync()
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertFalse(destination.is_symlink())
        self.assertEqual(self.expected_entry(self.codex), destination.read_text())
        self.assertEqual(original, self.source.read_bytes())
        # Workflow edits are read through the entry's link, without regenerating it.
        skill = self.codex / 'skills/ai-workflow/SKILL.md'
        skill.parent.mkdir(parents=True)
        skill.write_text('first rule version')
        entry_bytes = destination.read_bytes()
        skill.write_text('updated rule version')
        self.assertEqual(entry_bytes, destination.read_bytes())
        reference = re.search(r'\[workflow\]\(([^)]+)\)', destination.read_text())[1].strip('<>')
        self.assertEqual(skill.resolve(), Path(reference))
        self.assertEqual('updated rule version', Path(reference).read_text())
        self.assertFalse(self.claude.exists())

    def test_failed_atomic_replace_preserves_original_link_and_source(self):
        self.codex.mkdir()
        destination = self.codex / 'AGENTS.md'
        destination.symlink_to(self.source)
        original = self.source.read_bytes()
        with patch.object(sync.os, 'replace', side_effect=OSError('fixture interrupted')):
            with self.assertRaises(OSError):
                sync.sync_document(self.source, destination, False)
        self.assertTrue(destination.is_symlink())
        self.assertEqual(original, self.source.read_bytes())
        self.assertEqual([destination], list(self.codex.iterdir()))

    def test_invalid_source_or_destination_prevents_partial_install(self):
        original = self.source.read_bytes()
        self.source.unlink()
        result = self.run_sync()
        self.assertNotEqual(0, result.returncode)
        self.assertFalse(self.codex.exists())
        self.source.write_bytes(original)
        (self.claude / 'CLAUDE.md').mkdir(parents=True)
        result = self.run_sync('--target', 'all')
        self.assertNotEqual(0, result.returncode)
        self.assertFalse(self.codex.exists())

    def test_existing_entry_permissions_survive_content_updates(self):
        self.codex.mkdir()
        destination = self.codex / 'AGENTS.md'
        destination.write_text('old entry\n')
        destination.chmod(0o600)
        result = self.run_sync('--target', 'codex')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(self.expected_entry(self.codex), destination.read_text())
        self.assertEqual(0o600, destination.stat().st_mode & 0o777)
        self.assertFalse(self.claude.exists())

    def test_custom_target_link_reaches_installed_skill_without_rewriting_examples(self):
        self.claude = self.root / 'custom claude root'
        skill = self.claude / 'skills/ai-workflow/SKILL.md'
        skill.parent.mkdir(parents=True)
        skill.write_text('isolated installed skill')
        literal = '\n`[example](~/.codex/skills/ai-workflow/SKILL.md)`\n'
        self.content += literal
        self.source.write_text(self.content)
        result = self.run_sync('--target', 'claude')
        self.assertEqual(0, result.returncode, result.stderr)
        output = (self.claude / 'CLAUDE.md').read_text()
        self.assertIn(f'[workflow](<{skill.resolve()}>)', output)
        self.assertIn(literal, output)
        self.assertIn('Codex: ~/.codex/skills/', output)
        self.assertFalse(self.codex.exists())

    def test_document_line_endings_and_external_system_reference_are_preserved(self):
        content = b'# Entry\r\n\r\n[system](~/.codex/skills/.system/skill-creator/SKILL.md)\r\n'
        self.source.write_bytes(content)
        result = self.run_sync('--target', 'claude')
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(content, (self.claude / 'CLAUDE.md').read_bytes())

    def test_both_entries_read_one_live_workflow_without_claude_package_copy(self):
        skill = self.package / 'SKILL.md'
        skill.write_text('original workflow')
        self.source.write_text('# 工作入口\n\n[workflow](SKILL.md)\n')
        original = self.source.read_bytes()
        result = self.run_sync('--target', 'all')
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        entries = [self.codex / 'AGENTS.md', self.claude / 'CLAUDE.md']
        self.assertEqual(entries[0].read_bytes(), entries[1].read_bytes())
        self.assertFalse((self.claude / 'skills').exists())
        snapshots = [entry.read_bytes() for entry in entries]
        skill.write_text('changed workflow rule')
        for entry, snapshot in zip(entries, snapshots):
            link = re.search(r'\[workflow\]\(([^)]+)\)', entry.read_text())[1].strip('<>')
            self.assertEqual(skill.resolve(), Path(link))
            self.assertEqual('changed workflow rule', Path(link).read_text())
            self.assertEqual(snapshot, entry.read_bytes())
        self.assertEqual(original, self.source.read_bytes())

    def test_missing_canonical_workflow_link_fails_before_either_write(self):
        self.source.write_text('[workflow](missing/SKILL.md)\n')
        result = self.run_sync('--target', 'all')
        self.assertNotEqual(0, result.returncode)
        self.assertFalse(self.codex.exists())
        self.assertFalse(self.claude.exists())


if __name__ == '__main__':
    unittest.main()
