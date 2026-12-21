"""Regression tests for the installed workflow and isolated Markdown fixtures."""

import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
try:
    from check_document_links import ROOT, check_links, inspect_package, parse_document
finally:
    sys.path.pop(0)


class DocumentLinkTests(unittest.TestCase):
    def test_workflow_links(self):
        self.assertTrue((ROOT / "SKILL.md").is_file())
        report = inspect_package(ROOT)
        for warning in report.warnings:
            print("提示", warning, file=sys.stderr)
        self.assertFalse(report.errors, "\n" + "\n".join(report.errors))

    def test_cross_topic_links_and_renamed_heading(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            topic = root / "topics"
            topic.mkdir()
            (root / "rules.md").write_text(
                "# 标题\n[当前](#标题) [目录](topics/) [脚本](run.py)\n"
                "[跨文档](topics/a%20b.md#中文-api-1)\n",
                encoding="utf-8",
            )
            (root / "run.py").touch()
            doc = topic / "a b.md"
            doc.write_text(
                "# 中文， API！\n## 中文， API！\n[返回](../rules.md#标题)",
                encoding="utf-8",
            )
            self.assertEqual(check_links(root), [])
            doc.write_text("# 中文， API！\n## 改名", encoding="utf-8")
            self.assertEqual(
                check_links(root),
                ["rules.md:3 -> topics/a%20b.md#中文-api-1 (章节不存在)"],
            )

    def test_missing_files_and_anchors(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "rules.md").write_text(
                "[`文件`](gone.md) [目录](missing/)\n[锚点](#旧标题)\n"
                "![图](<图 片.png>)\n[ref]: gone.py\n",
                encoding="utf-8",
            )
            errors = check_links(root)
            self.assertEqual(len(errors), 5)
            for ref in (
                "1 -> gone.md",
                "1 -> missing/",
                "2 -> #旧标题",
                "3 -> 图 片.png",
                "4 -> gone.py",
            ):
                self.assertIn("rules.md:" + ref, "\n".join(errors))

    def test_examples_and_external_links(self):
        text = """````md
# 示例
```
[示例](missing.md)
````
~~~
[示例](missing.md)
~~~
`[示例](missing.md)` [外部](https://example.org) [邮件](mailto:test@example.org)
[站点](//example.org)
"""
        self.assertEqual(parse_document(text)[0], set())
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "rules.md").write_text(text, encoding="utf-8")
            self.assertEqual(check_links(root), [])


class PackageFixtures(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "skill"
        self.root.mkdir()

    def write(self, path, text=""):
        p = self.root / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        return p

    def errors(self):
        return check_links(self.root)

    def test_source_moved_up_one_directory(self):
        self.write("AGENTS.md")
        source = self.write("a/b/c/rules.md", "[入口](../../../AGENTS.md)")
        self.assertEqual([], self.errors())
        source.rename(self.root / "a/b/rules.md")
        self.assertIn("越出", self.errors()[0])
        self.write("../AGENTS.md")
        self.assertIn("越出", self.errors()[0])

    def test_moved_target(self):
        self.write("rules.md", "[目标](topics/test.md)")
        path = self.write("topics/test.md")
        self.assertEqual([], self.errors())
        path.rename(self.root / "test.md")
        self.assertIn("目标不存在", self.errors()[0])

    def test_only_exact_entry_exclusions(self):
        absolute = Path.home() / ".codex/skills/prompt-category"
        links = f"[甲](../prompt-category) [乙](<{absolute}>)"
        self.write("AGENTS.md", links)
        self.assertEqual([], self.errors())
        self.write("other.md", links)
        self.assertEqual(2, len(self.errors()))
        self.write("AGENTS.md", "[丙](../prompt-category/file.md)")
        self.assertEqual(3, len(self.errors()))

    def test_encoded_traversal_and_absolute_paths(self):
        self.write(
            "a.md", "[a](%2e%2e/out.md) [b](%2Ftmp/file.md) [c](/outside) [d](../x)"
        )
        self.assertEqual(4, len(self.errors()))

    def test_symlinks_cannot_escape_or_loop(self):
        self.write("../external.md", "[不扫描](missing)")
        self.write("ok.md", "# Title")
        for name, dest in (
            ("external", "../external.md"),
            ("dangling", "../gone.md"),
            ("loop", "loop"),
            ("local", "ok.md"),
        ):
            (self.root / name).symlink_to(dest)
        self.write("a.md", "[a](external) [b](dangling) [c](loop) [d](local#title)")
        errors = self.errors()
        self.assertEqual(3, len(errors))
        self.assertIn("循环", errors[-1])

    def test_case_sensitive_files_directories_and_extensions(self):
        self.write("Topic/Read.MD", "# Title\n[x](missing.md)")
        self.write(
            "a.md", "[a](topic/Read.MD) [b](Topic/read.MD#x) [c](Topic/Read.MD#x)"
        )
        errors = self.errors()
        self.assertEqual(4, len(errors))
        self.assertEqual(2, sum("大小写" in error for error in errors))
        self.assertTrue(any("章节不存在" in error for error in errors))
        self.assertTrue(any("Read.MD:2" in error for error in errors))

    def test_resource_types(self):
        self.write("file")
        paths = ("a.py", "a.java", "a.sh", "a.json", "a.yaml", "a.png", "a.md")
        for path in paths + ("v1.2",):
            (self.root / path).mkdir()
        self.write(
            "rules.md",
            " ".join(f"[x]({p})" for p in paths)
            + " [dir](file/) [valid](v1.2/) [valid](v1.2)",
        )
        self.assertEqual(len(paths) + 1, len(self.errors()))

    def test_multiline_and_reference_definitions(self):
        self.write(
            "a.md",
            "[a](\n missing.md\n)\n![b](\n <img 1.png>\n)\n"
            "[Guide][MY  ref]\n[my ref]:\n  missing.py\n[guide][]\n[guide]: a.md",
        )
        report = inspect_package(self.root)
        self.assertEqual([], report.warnings)
        self.assertEqual(
            ["a.md:1", "a.md:4", "a.md:8"], [e.split(" ->")[0] for e in report.errors]
        )

    def test_ambiguous_references_only_warn(self):
        self.write(
            "a.md", "[管理员] [正常文本]\n[x][lost]\n[missing][]\n`[x][example]`"
        )
        report = inspect_package(self.root)
        self.assertEqual([], report.errors)
        self.assertEqual(2, len(report.warnings))

    def test_ignore_examples_and_comments(self):
        self.write(
            "a.md",
            """<!-- [x](missing) -->
<!--
# 隐藏
[x](missing)
-->

    [x](missing)

> ```md
> [x](missing)
> ```

`line
[x](missing)
line`

[真链接](#隐藏)
""",
        )
        errors = self.errors()
        self.assertEqual(1, len(errors))
        self.assertIn("章节不存在", errors[0])

    def test_formatted_and_duplicate_headings(self):
        self.write(
            "rules.md",
            """操作说明
========
## **中文** [API](rules.md) `run.py`
## 操作说明
## 操作说明
## _其他_ ##

[a](#操作说明) [b](#中文-api-runpy) [c](#操作说明-1) [d](#操作说明-2) [e](#其他)
""",
        )
        self.assertEqual([], self.errors())

    def test_collect_errors_without_leaking_queries(self):
        self.write(
            "a.md",
            "[a](%00.md)\n[b](https://[bad)\n[c](%FF.md)\n"
            "[d](missing.md?token=secret)\n[e](another.md)",
        )
        (self.root / "broken.md").write_bytes(b"\xff")
        self.write("z.md", "[f](elsewhere.md)")
        errors = self.errors()
        self.assertEqual(7, len(errors))
        self.assertNotIn("secret", str(errors))
        self.assertTrue(any("z.md:1" in error for error in errors))
        self.assertTrue(any("broken.md" in error for error in errors))

    def test_fences_in_comments_do_not_hide_real_links(self):
        self.write("rules.md", "<!--\n```\n-->\n[real](missing.md)\n")
        self.assertIn("rules.md:4", self.errors()[0])

    def test_indented_link_continuation_and_quoted_fence(self):
        self.write(
            "rules.md",
            "> ~~~\n> [example](skip.md)\n> ~~~\n"
            "[link](\n    absent.md\n)\n\n    [sample](ignore.md)",
        )
        self.assertEqual(["rules.md:4 -> absent.md (目标不存在)"], self.errors())

    def test_local_file_urls_and_windows_paths(self):
        self.write("rules.md", "[a](file:///tmp/outside) [b](C:/temp/test.md)")
        self.assertEqual(2, len(self.errors()))

    def test_incomplete_document_or_directory_never_passes(self):
        self.assertTrue(self.errors())
        (self.root / "broken.md").write_bytes(b"\xff")
        self.write("rules.md", "[bad](broken.md#section)")
        self.assertEqual(2, len(self.errors()))

    def test_nested_list_links(self):
        for text in (
            "1. 操作步骤\n    - [操作说明](missing.md)",
            "* parent\n    1. [child](missing.md)",
            "1. parent\n\t- [child](missing.md)",
            "10) parent\n    [child](missing.md)",
            "> - first\n>     - [child](missing.md)",
        ):
            with self.subTest(text=text):
                self.assertEqual([(2, "missing.md")], parse_document(text)[1])
        self.assertEqual(
            [(3, "nested.md")],
            parse_document("1. parent\n    + child\n        2. [link](nested.md)")[1],
        )

    def test_list_fence_then_real_link(self):
        self.write(
            "rules.md", "- ```md\n  [示例](example.md)\n  ```\n\n[真实链接](missing.md)"
        )
        self.assertEqual(["rules.md:5 -> missing.md (目标不存在)"], self.errors())

    def test_nested_fences_and_siblings(self):
        for text in (
            "> 1. ~~~md\n>    [code](skip)\n>    ~~~\n> 2. [ok](real)",
            "- > ```md\n  > [code](skip)\n  > ```\n  [ok](real)",
            "1. step\n    - ```\n      [code](skip)\n      ```\n    - [ok](real)",
            "- ```\n  [code](skip)\n- [ok](real)",
            "> ~~~\n> [code](skip)\n[ok](real)",
            "- ````\n  ```\n  [code](skip)\n  ````\n[ok](real)",
        ):
            with self.subTest(text=text):
                self.assertEqual(
                    [(len(text.splitlines()), "real")], parse_document(text)[1]
                )

    def test_indented_code_relative_to_list_content(self):
        text = (
            "1. step\n\n       [code](skip)\n\n    [body](body.md)\n\n[after](after.md)"
        )
        self.assertEqual([(5, "body.md"), (7, "after.md")], parse_document(text)[1])

    def test_inline_code_in_reference_labels(self):
        self.write("example.md")
        self.write("rules.md", "[正文][`ref`]\n\n[`ref`]: example.md")
        report = inspect_package(self.root)
        self.assertEqual([], report.errors)
        self.assertEqual([], report.warnings)
        self.assertEqual([1], parse_document("[x][`other`]\n[`ref`]: example.md")[2])

    def test_multiline_setext_heading(self):
        text = "正文\n\n第一行\n第二行\n=======\n\n[定位](#第一行-第二行)"
        self.write("rules.md", text)
        self.assertEqual([], self.errors())
        self.assertEqual({"第一行-第二行"}, parse_document(text)[0])
        self.assertEqual(
            {"start", "first-second"},
            parse_document("# Start\nFirst\n**Second**\n---")[0],
        )

    def test_code_and_plain_reference_labels_stay_distinct(self):
        self.assertEqual([1], parse_document("[正文][`ref`]\n\n[ref]: example.md")[2])

    def test_heading_paragraph_stops_at_container_changes(self):
        self.assertEqual(
            {"第一行-第二行", "第三行"},
            parse_document("- parent\n  - 第一行\n    第二行\n    ====\n第三行\n----")[
                0
            ],
        )
        self.assertEqual({"正文"}, parse_document("> 引用\n正文\n====")[0])

    def test_unpaired_backticks_do_not_hide_other_items(self):
        for text in (
            "- 示例 `\n- [真实链接](missing.md)\n- 示例 `",
            "1. 示例 `\n2. [真实链接](missing.md)\n3. 示例 `",
            "- 示例 `\n  - [真实链接](missing.md)\n- 示例 `",
            "> - 示例 `\n> - [真实链接](missing.md)\n> - 示例 `",
        ):
            with self.subTest(text=text):
                self.assertEqual([(2, "missing.md")], parse_document(text)[1])

    def test_multiline_code_and_comments_inside_lists(self):
        text = (
            "- `start\n  [code](skip)\n  end`\n"
            "- <!--\n- [comment](skip)\n-->\n- [正文](real.md)"
        )
        self.assertEqual([(7, "real.md")], parse_document(text)[1])

    def test_unindented_list_continuation_keeps_code_span(self):
        for prefix in ("- ", "1. ", "- - ", "> - "):
            quote = "> " if prefix.startswith(">") else ""
            text = (
                f"{prefix}示例 `start\n{quote}[代码](skip.md)\n"
                f"{quote}end`\n- [真实](missing.md)"
            )
            with self.subTest(prefix=prefix):
                self.assertEqual([(4, "missing.md")], parse_document(text)[1])

    def test_blank_lines_end_code_spans_within_list_item(self):
        for blank in ("", "  ", "\t"):
            text = f"- 示例 `\n{blank}\n  [真实链接](missing.md)\n{blank}\n  示例 `"
            with self.subTest(blank=blank):
                self.assertEqual([(3, "missing.md")], parse_document(text)[1])

    def test_lazy_continuation_then_sibling_and_fence(self):
        text = "- 示例 `\n续行\n- [真实](missing.md)\n- 示例 `"
        self.assertEqual([(3, "missing.md")], parse_document(text)[1])
        text = "- 示例 `\n续行\n```md\n[示例](skip)\n```\n[真实](missing.md)\nend`"
        self.assertEqual([(6, "missing.md")], parse_document(text)[1])

    def test_blank_line_inside_html_comment_stays_hidden(self):
        text = "- <!--\n\n  [example](skip)\n  -->\n- [正文](real.md)"
        self.assertEqual([(5, "real.md")], parse_document(text)[1])
