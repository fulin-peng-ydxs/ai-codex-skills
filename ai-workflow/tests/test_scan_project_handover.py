from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "scan_project_handover.py"


def load_scanner() -> ModuleType:
    spec = importlib.util.spec_from_file_location("scan_project_handover", SCRIPT_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load scanner: {SCRIPT_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


SCANNER = load_scanner()


class ProjectHandoverScannerTests(unittest.TestCase):
    def test_detects_nested_repositories_and_declared_gaps(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / ".git").mkdir()
            (root / "nested" / ".git").mkdir(parents=True)
            (root / "core").mkdir()
            (root / "core" / "pom.xml").write_text(
                "<project><artifactId>core</artifactId></project>", encoding="utf-8"
            )
            (root / "pom.xml").write_text(
                """
                <project>
                  <artifactId>root</artifactId>
                  <modules><module>core</module><module>missing-service</module></modules>
                </project>
                """,
                encoding="utf-8",
            )
            (root / "package.json").write_text(
                json.dumps(
                    {
                        "name": "fixture",
                        "dependencies": {"missing-ui": "file:packages/missing-ui"},
                    }
                ),
                encoding="utf-8",
            )

            report = SCANNER.build_inventory(root, 10, 80)

            self.assertEqual(report["git_roots"], [".", "nested"])
            references = {item["reference"] for item in report["declared_local_reference_gaps"]}
            self.assertEqual(references, {"missing-service", "missing-ui"})

    def test_inventory_reports_roots_without_inferring_build_units(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "app" / ".git").mkdir(parents=True)
            (root / "worktree").mkdir()
            (root / "worktree/.git").write_text("gitdir: ../app/.git/worktrees/example")
            (root / "app/package.json").write_text("{}")
            (root / "app/package-lock.json").write_text("{}")
            (root / "app/server.test.mjs").touch()
            command = [sys.executable, "-B", str(SCRIPT_PATH), directory]
            report = json.loads(subprocess.check_output(command))
            self.assertEqual(report["git_roots"], ["app", "worktree"])
            self.assertEqual(len(report["build_manifests"]["items"]), 2)
            for field in (
                "candidate_delivery_shape",
                "languages_by_file_count",
                "test_artifacts",
                "entrypoint_candidates",
                "summary",
            ):
                self.assertNotIn(field, report)
            markdown = subprocess.check_output(command + ["--format", "markdown"], text=True)
            self.assertIn("app/package.json", markdown)
            self.assertIn("worktree", markdown)
            self.assertNotIn("未发现。", markdown)
            self.assertNotIn(directory, markdown)

    def test_workspace_and_local_targets_are_relative_to_each_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            app = root / "packages/app"
            app.mkdir(parents=True)
            (root / "packages/lib").mkdir()
            (root / "packages/lib/package.json").write_text("{}")
            (root / "empty").mkdir()
            (root / "package.json").write_text(
                json.dumps(
                    {
                        "workspaces": {
                            "packages": ["packages/*", "packages/**/lib", "empty", "missing/*"]
                        },
                    }
                )
            )
            (app / "package.json").write_text(
                json.dumps(
                    {
                        "dependencies": {"lib": "link:../lib", "remote": "1.0.0"},
                        "devDependencies": {"absent": "file:../absent"},
                    }
                )
            )
            report = SCANNER.build_inventory(root, 10, 1)
            self.assertEqual(report["build_manifests"]["omitted"], 2)
            gaps = {
                (g["manifest"], g["reference"]) for g in report["declared_local_reference_gaps"]
            }
            self.assertEqual(
                gaps,
                {
                    ("package.json", "empty"),
                    ("package.json", "missing/*"),
                    ("packages/app/package.json", "absent"),
                },
            )
            markdown = SCANNER.format_markdown(report)
            self.assertIn("packages/app/package.json", markdown)
            self.assertIn("另有 2 项", markdown)

    def test_invalid_fields_do_not_hide_other_local_references(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for workspaces, expected in [
                (None, "workspaces"),
                ({"packages": "invalid"}, "workspaces.packages"),
                ([None, "missing/*"], "workspaces[0]"),
            ]:
                with self.subTest(workspaces=workspaces):
                    (root / "package.json").write_text(
                        json.dumps(
                            {
                                "workspaces": workspaces,
                                "dependencies": None,
                                "devDependencies": {"bad": ["SECRET"], "good": "file:absent"},
                                "optionalDependencies": {"optional": "link:missing"},
                            }
                        )
                    )
                    report = SCANNER.build_inventory(root, 10, 80)
                    gaps = {g["reference"] for g in report["declared_local_reference_gaps"]}
                    self.assertEqual(
                        gaps,
                        {"good", "optional"}
                        | ({"missing/*"} if isinstance(workspaces, list) else set()),
                    )
                    errors = report["manifest_parse_errors"]
                    self.assertEqual(len(errors), 3)
                    for field in (expected, "dependencies", "devDependencies"):
                        self.assertTrue(any(field in e["error"] for e in errors))
                    self.assertNotIn("SECRET", json.dumps(report))

    def test_workspace_globs_apply_only_to_declaration_not_parent_directories(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            owner = root / "client[1]"
            (owner / "packages/a").mkdir(parents=True)
            (owner / "packages/a/package.json").write_text("{}")
            (owner / "packages/[a]").mkdir()
            (owner / "excluded").mkdir()
            (root / "client1/packages/b").mkdir(parents=True)
            (root / "client1/packages/b/package.json").write_text("{}")
            (owner / "package.json").write_text(
                json.dumps({"workspaces": ["packages/[a]", "packages/b*", "*/nested/*"]})
            )
            report = SCANNER.build_inventory(root, 10, 80, extra_excludes=["excluded", "[a]"])
            self.assertEqual(
                [g["reference"] for g in report["declared_local_reference_gaps"]], ["packages/b*"]
            )
            self.assertEqual(len(report["unchecked_references"]), 1)
            self.assertIn("workspaces[2]", report["unchecked_references"][0])

    def test_unchecked_references_locate_declarations_without_values(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "package.json").write_text(
                json.dumps(
                    {
                        "workspaces": {"packages": ["!private/*", "${SECRET}"]},
                        "dependencies": {"lib-a": "file:${SECRET}", "lib-b": "link:/SECRET"},
                    }
                )
            )
            (root / "pom.xml").write_text(
                "<project><modules><module>${SECRET}</module><module>${SECRET}</module></modules></project>"
            )
            report = SCANNER.build_inventory(root, 10, 80)
            self.assertEqual(len(set(report["unchecked_references"])), 6)
            for output in (SCANNER.format_markdown(report), json.dumps(report)):
                for field in (
                    "workspaces.packages[0]",
                    "workspaces.packages[1]",
                    "dependencies.lib-a",
                    "dependencies.lib-b",
                    "modules.module[0]",
                    "modules.module[1]",
                ):
                    self.assertIn(field, output)
                self.assertNotIn("SECRET", output)
                self.assertNotIn("private/*", output)

    def test_exclusions_and_unresolved_references_are_not_missing_dependencies(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "external").mkdir()
            (root / "deep/module").mkdir(parents=True)
            (root / "package.json").write_text(
                json.dumps(
                    {
                        "workspaces": ["external/*", "deep/*/nested"],
                        "dependencies": {"external": "link:external", "outside": "file:../other"},
                    }
                )
            )
            (root / "pom.xml").write_text(
                '<project xmlns="urn:sample"><modules><module>deep/module</module>'
                "<module>${profile}</module><module>missing</module></modules></project>"
            )
            report = SCANNER.build_inventory(root, 1, 80, extra_excludes=["external"])
            self.assertEqual(
                [gap["reference"] for gap in report["declared_local_reference_gaps"]], ["missing"]
            )
            self.assertEqual(len(report["unchecked_references"]), 6)
            self.assertIn("deep/module", report["skipped_directories"]["items"])

    def test_skips_symlinked_manifests_and_continues_after_invalid_structure(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "linked").mkdir()
            (root / "linked/package.json").symlink_to("../.env")
            (root / ".env").write_text('{"dependencies":{"private":"file:SECRET_VALUE"}}')
            (root / "package.json").write_text("[]")
            (root / "pom.xml").write_text(
                "<project><modules><module>missing</module></modules></project>"
            )
            report = SCANNER.build_inventory(root, 10, 80)
            self.assertEqual(len(report["manifest_parse_errors"]), 1)
            self.assertIn("linked/package.json", report["skipped_directories"]["items"])
            self.assertNotIn("SECRET_VALUE", json.dumps(report))
            self.assertIn("missing", SCANNER.format_markdown(report))

    def test_unreadable_local_target_is_not_reported_missing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            target = root / "lib.tgz"
            target.touch()
            (root / "package.json").write_text('{"dependencies":{"lib":"file:lib.tgz"}}')
            is_file = Path.is_file

            def check(path):
                if path == target:
                    raise PermissionError(13, "Permission denied", str(path))
                return is_file(path)

            with patch.object(Path, "is_file", check):
                report = SCANNER.build_inventory(root, 10, 80)
            self.assertEqual(report["declared_local_reference_gaps"], [])
            self.assertEqual(len(report["unchecked_references"]), 1)
            self.assertEqual(report["walk_errors"], ["lib.tgz: Permission denied"])

    def test_reports_manifest_parse_errors_without_absolute_root(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            (root / "package.json").write_text("{invalid", encoding="utf-8")
            (root / "pom.xml").write_text("<project>", encoding="utf-8")

            report = SCANNER.build_inventory(root, 10, 80)

            self.assertEqual(report["root"], ".")
            self.assertNotIn("absolute_root", report)
            self.assertEqual(len(report["manifest_parse_errors"]), 2)
            self.assertEqual(
                {item["manifest"] for item in report["manifest_parse_errors"]},
                {"package.json", "pom.xml"},
            )

    def test_scans_external_directory_unless_explicitly_excluded(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            external = root / "external"
            external.mkdir()
            (external / "package.json").write_text(
                json.dumps({"name": "external-adapter"}), encoding="utf-8"
            )

            included = SCANNER.build_inventory(root, 10, 80)
            excluded = SCANNER.build_inventory(root, 10, 80, extra_excludes=["external"])

            self.assertIn("external/package.json", included["build_manifests"]["items"])
            self.assertNotIn("external/package.json", excluded["build_manifests"]["items"])

    def test_output_lists_sensitive_path_without_reading_value(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            secret_value = "SYNTHETIC_SECRET_VALUE"
            (root / ".env").write_text(f"TOKEN={secret_value}\n", encoding="utf-8")

            report = SCANNER.build_inventory(root, 10, 80)
            markdown = SCANNER.format_markdown(report)
            json_output = json.dumps(report)

            self.assertIn(".env", markdown)
            self.assertNotIn(secret_value, markdown)
            self.assertNotIn(secret_value, json_output)


if __name__ == "__main__":
    unittest.main()
