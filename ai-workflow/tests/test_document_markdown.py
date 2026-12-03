"""Exercise shared Markdown parsing used by skill naming and configuration sync."""
from pathlib import Path
import sys
import unittest

WORKFLOW = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKFLOW / 'scripts'))
import document_markdown as markdown


class DocumentMarkdownTest(unittest.TestCase):
    def test_field_aware_fences_keep_original_lines_and_code_boundaries(self):
        for indent in [2, 3, 4, 5]:
            for marker in ['```', '~~~~']:
                with self.subTest(indent=indent, marker=marker):
                    pad = ' ' * indent
                    opening = '- 步骤：\n\n' + pad + marker + 'bash\n'
                    content = pad + 'printf example\n'
                    closing = pad + marker + '\n'
                    text = opening + content + closing + '- 验证：未执行。\n'
                    classified = list(markdown.fenced_lines(text, field_continuations=True))
                    self.assertEqual(text.splitlines(), [line for line, _ in classified])
                    self.assertEqual(2, sum(kind == 'marker' for _, kind in classified))
                    unclosed = opening + content + pad + '``\n'
                    self.assertEqual('code', list(markdown.fenced_lines(unclosed, field_continuations=True))[-1][1])
        # Opt-in field parsing does not reinterpret every four-space literal as a fence.
        literal = '# 示例\n\n    ```bash\n    printf example\n'
        self.assertFalse(any(kind == 'marker' for _, kind in markdown.fenced_lines(literal, field_continuations=True)))
        self.assertEqual(list(markdown.fenced_lines(literal)), list(markdown.fenced_lines(literal, field_continuations=True)))
        raw = '``````text\n- 步骤：原文中的字段示例。\n    ```bash\n    未闭合的示例原文\n``````\n'
        classified = list(markdown.fenced_lines(raw, field_continuations=True))
        self.assertEqual(2, sum(kind == 'marker' for _, kind in classified))


if __name__ == '__main__':
    unittest.main()
