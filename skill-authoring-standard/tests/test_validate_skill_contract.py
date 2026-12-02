"""Exercise the unified skill gate with accepted and rejected real file inputs."""

from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import yaml

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'
sys.path.insert(0, str(SCRIPTS))
import validate_skill_contract as check


DESCRIPTION = '适用条件：分析指定样本；不适用条件：修改样本；允许自动调用：true'
BODY = '''# 样本分析

## 干嘛用的

分析用户提供的样本并解释发现。

## 怎么做的

### 读取并分析样本

读取指定样本；缺失时说明缺口并停止依赖分析，不编造结论。

## 通过标准

结论能追溯到样本证据，已说明未验证内容并返回结果。
'''


class SkillContractTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix='ai-agent-skill-contract-')
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'code-sample-analysis'
        self.path.mkdir()

    def write_skill(self, description=DESCRIPTION, body=BODY, config=None):
        metadata = {'name': self.path.name, 'description': description}
        (self.path / 'SKILL.md').write_text('---\n' + yaml.safe_dump(metadata, allow_unicode=True)
                                          + '---\n\n' + body, encoding='utf-8')
        config_path = self.path / 'agents/openai.yaml'
        if config is None:
            config_path.unlink(missing_ok=True)
        else:
            config_path.parent.mkdir(exist_ok=True)
            config_path.write_text(yaml.safe_dump(config, allow_unicode=True), encoding='utf-8')

    def test_valid_invocation_defaults_and_explicit_values(self):
        for config in [None, {}, {'policy': {}}, {'policy': {'allow_implicit_invocation': True}}]:
            with self.subTest(config=config):
                self.write_skill(config=config)
                self.assertEqual([], check.validate_skill(self.path))
        # A policy-only file is a valid explicit-only skill, without UI metadata.
        self.write_skill(DESCRIPTION.replace('true', 'false'), config={'policy': {'allow_implicit_invocation': False}})
        self.assertEqual([], check.validate_skill(self.path))

    def test_description_requires_order_unique_labels_and_nonempty_conditions(self):
        for description in [None, {}, '', '旧版自由描述',
                            '不适用条件：修改；适用条件：分析；允许自动调用：true',
                            '适用条件：分析；适用条件：检查；不适用条件：修改；允许自动调用：true',
                            '适用条件：；不适用条件：修改；允许自动调用：true',
                            '适用条件：分析；不适用条件： ；允许自动调用：true',
                            '前缀；' + DESCRIPTION, DESCRIPTION + '；允许自动调用：true',
                            DESCRIPTION.replace('分析指定样本', '{{@适用范围}}')]:
            with self.subTest(description=description):
                self.write_skill(description)
                self.assertTrue(check.validate_skill(self.path))

    def test_description_boolean_requires_exact_lowercase_value(self):
        for value in ['maybe', 'True', 'FALSE', 'true/false', '1', '', 'true 后续说明']:
            with self.subTest(value=value):
                self.write_skill(DESCRIPTION.removesuffix('true') + value)
                self.assertTrue(any('true 或 false' in error for error in check.validate_skill(self.path)))

    def test_description_accepts_multiline_content_and_no_extra_exclusions(self):
        self.write_skill('适用条件：分析样本。\n不适用条件：无额外排除条件。\n允许自动调用：true')
        self.assertEqual([], check.validate_skill(self.path))

    def test_policy_must_match_description_in_both_directions(self):
        for declared, config in [('false', None), ('false', {}),
                                 ('false', {'policy': {'allow_implicit_invocation': True}}),
                                 ('true', {'policy': {'allow_implicit_invocation': False}})]:
            with self.subTest(declared=declared, config=config):
                self.write_skill(DESCRIPTION.replace('true', declared), config=config)
                self.assertTrue(any('不一致' in error for error in check.validate_skill(self.path)))

    def test_policy_rejects_wrong_types_instead_of_using_default(self):
        for value in ['false', 'true', 0, 1, None, [], {}]:
            with self.subTest(value=value):
                self.write_skill(config={'policy': {'allow_implicit_invocation': value}})
                self.assertTrue(any('须为布尔值' in error for error in check.validate_skill(self.path)))
        for config in [[], 'text', {'policy': None}, {'policy': []}, {'interface': []}]:
            with self.subTest(config=config):
                self.write_skill(config=config)
                self.assertTrue(check.validate_skill(self.path))

    def test_malformed_or_unreadable_inputs_fail_with_diagnostics(self):
        self.assertTrue(check.validate_skill(self.path))
        for text in ['# 没有元数据', '---\nname: [\n---\n', '---\n- item\n---\n']:
            (self.path / 'SKILL.md').write_text(text)
            self.assertTrue(check.validate_skill(self.path))
        self.write_skill(config={})
        config_path = self.path / 'agents/openai.yaml'
        for text in ['policy: [', '', 'null']:
            config_path.write_text(text)
            self.assertTrue(check.validate_skill(self.path))
        config_path.write_bytes(b'\xff')
        self.assertTrue(check.validate_skill(self.path))

    def test_new_body_contract_rejects_legacy_missing_reordered_and_empty_steps(self):
        for body in [BODY.replace('## 通过标准', '## 验证结果'),
                     BODY.replace('## 怎么做的', '## TEMP').replace('## 通过标准', '## 怎么做的').replace('## TEMP', '## 通过标准'),
                     BODY.replace('### 读取并分析样本\n\n', ''),
                     BODY.replace('### 读取并分析样本', '#### 读取并分析样本'),
                     BODY.replace('### 读取并分析样本', '```text\n### 读取并分析样本\n```'),
                     BODY.replace('读取指定样本；缺失时说明缺口并停止依赖分析，不编造结论。', ''),
                     BODY + '\n## 额外章节\n未声明内容。\n']:
            with self.subTest(body=body):
                self.write_skill(body=body)
                self.assertTrue(check.validate_skill(self.path))

    def test_core_testing_and_delivery_are_not_rejected_by_keywords(self):
        for title, content in [('验证备份能否恢复', '在隔离环境恢复备份，记录成功与失败证据。'),
                               ('交付发布包', '把获准发布的包上传到指定仓库，记录版本和地址。')]:
            with self.subTest(title=title):
                body = BODY.replace('读取并分析样本', title).replace(
                    '读取指定样本；缺失时说明缺口并停止依赖分析，不编造结论。', content)
                self.write_skill(body=body)
                self.assertEqual([], check.validate_skill(self.path))

    def test_unified_gate_reuses_baseline_and_naming_checks(self):
        self.write_skill()
        path = self.path / 'SKILL.md'
        original = path.read_text()
        for text in [original.replace('name: code-sample-analysis', 'name: invalid'),
                     original.replace('name: code-sample-analysis', 'name: code-sample-analysis\nunsupported: true'),
                     original + '\n[TODO: Finish scaffold]\n']:
            path.write_text(text)
            self.assertTrue(check.validate_skill(self.path))
        self.write_skill(config={'interface': {'display_name': '错误名称'}})
        self.assertTrue(check.validate_skill(self.path))

    def test_cli_rejects_invalid_contract_without_rewriting_files_or_legacy_flags(self):
        self.write_skill(config={'policy': {'allow_implicit_invocation': True}})
        for description, expected in [(DESCRIPTION, 0), ('旧描述', 1)]:
            self.write_skill(description, config={'policy': {'allow_implicit_invocation': True}})
            before = {file: file.read_bytes() for file in self.path.rglob('*') if file.is_file()}
            result = subprocess.run([sys.executable, str(SCRIPTS / 'validate_skill_contract.py'), str(self.path)],
                                    capture_output=True, text=True)
            self.assertEqual(expected, result.returncode, result.stdout + result.stderr)
            self.assertEqual(before, {file: file.read_bytes() for file in self.path.rglob('*') if file.is_file()})
        result = subprocess.run([sys.executable, str(SCRIPTS / 'validate_skill_contract.py'), str(self.path),
                                 '--existing-structure'], capture_output=True, text=True)
        self.assertNotEqual(0, result.returncode)


if __name__ == '__main__':
    unittest.main()
