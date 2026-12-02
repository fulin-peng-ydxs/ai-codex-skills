#!/usr/bin/env python3
"""Validate the current user-skill contract, without legacy or partial modes."""

import argparse
import importlib.util
from pathlib import Path
import re
import sys

import yaml

import validate_document_template as documents
import validate_skill_names as names


SKILL_ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = SKILL_ROOT / 'references/skill-template.md'
QUICK_SCRIPT = SKILL_ROOT.parent / '.system/skill-creator/scripts/quick_validate.py'
DESCRIPTION_LABELS = ('适用条件：', '不适用条件：', '允许自动调用：')


def validate_description(value):
    """Return the declared boolean and errors; never infer a missing declaration."""
    if not isinstance(value, str):
        return None, ['description 须为包含三项声明的字符串']
    value = value.strip()
    labels = list(re.finditer('|'.join(map(re.escape, DESCRIPTION_LABELS)), value))
    if ([match.group() for match in labels] != list(DESCRIPTION_LABELS)
            or labels[0].start() != 0):
        return None, ['description 须按顺序且仅一次填写适用条件、不适用条件、允许自动调用']
    conditions = [value[labels[i].end():labels[i + 1].start()].strip(' \t\r\n；;。')
                  for i in range(2)]
    if not all(conditions):
        return None, ['description 的适用条件和不适用条件均不能为空']
    if '{{@' in value:
        return None, ['description 含未填写的模板占位符']
    invocation = value[labels[-1].end():].strip()
    if invocation not in {'true', 'false'}:
        return None, ['description 的允许自动调用须为小写 true 或 false']
    return invocation == 'true', []


def read_invocation_policy(path):
    """Resolve the platform default only for absent keys; malformed values fail."""
    config_path = path / 'agents/openai.yaml'
    if not config_path.exists():
        return True, []
    try:
        config = yaml.safe_load(config_path.read_text(encoding='utf-8'))
    except (OSError, UnicodeError, yaml.YAMLError) as error:
        return None, [f'无法读取调用策略：{error}']
    if not isinstance(config, dict):
        return None, ['openai.yaml 须为映射']
    policy = config.get('policy', {})
    if not isinstance(policy, dict):
        return None, ['policy 须为映射']
    allowed = policy.get('allow_implicit_invocation', True)
    # YAML strings and numbers must not be coerced to invocation permissions.
    if type(allowed) is not bool:
        return None, ['policy.allow_implicit_invocation 须为布尔值，不能为字符串、数字或空值']
    return allowed, []


def validate_skill(path):
    """Compose existing checks with description, policy and step requirements."""
    path = Path(path)
    try:
        text = (path / 'SKILL.md').read_text(encoding='utf-8')
        match = re.match(r'\A---\r?\n(.*?)\r?\n---(?:\r?\n|$)', text, re.S)
        if not match:
            return ['SKILL.md 缺少有效 YAML frontmatter']
        metadata = yaml.safe_load(match[1])
        if not isinstance(metadata, dict):
            return ['技能元数据必须为映射']
        if not QUICK_SCRIPT.is_file():
            return [f'缺少基础检查器：{QUICK_SCRIPT}']
        # Reuse the provider's baseline checks instead of maintaining a second copy.
        spec = importlib.util.spec_from_file_location('skill_quick_validate', QUICK_SCRIPT)
        quick = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(quick)
        valid, message = quick.validate_skill(path)
        errors = [] if valid else [message]
        errors.extend(names.validate_skill(path))
        declared, description_errors = validate_description(metadata.get('description'))
        errors.extend(description_errors)
        actual, policy_errors = read_invocation_policy(path)
        errors.extend(policy_errors)
        if declared is not None and actual is not None and declared != actual:
            errors.append('description 的允许自动调用与实际 policy.allow_implicit_invocation 不一致（缺省为 true）')
        errors.extend(documents.validate(text, TEMPLATE.read_text(encoding='utf-8')))
        tree = documents.parse_tree(text)
        if len(tree.children) == 1:
            for section in tree.children[0].children:
                if section.title == '怎么做的' and not any(child.level == 3 for child in section.children):
                    errors.append('怎么做的须至少包含一个有具体内容的三级步骤标题')
        # Core testing/releasing tasks cannot be distinguished from generic closing
        # steps by title keywords. That boundary remains a semantic review criterion.
        return list(dict.fromkeys(errors))
    except (OSError, UnicodeError, yaml.YAMLError) as error:
        return [f'无法验证技能：{error}']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('skill', type=Path, help='按当前完整契约检查的自有技能目录')
    args = parser.parse_args()
    errors = validate_skill(args.skill)
    for error in errors:
        print(error, file=sys.stderr)
    if not errors:
        print('PASS: 技能元数据、命名、调用策略及正文结构；内容与核心操作边界仍需语义审查')
    return int(bool(errors))


if __name__ == '__main__':
    raise SystemExit(main())
