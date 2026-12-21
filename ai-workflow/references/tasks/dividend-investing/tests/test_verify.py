import importlib.util
import re
import subprocess
import sys
import unittest
from fractions import Fraction
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "scripts" / "verify.py"
spec = importlib.util.spec_from_file_location("dividend_verify", path)
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class DividendTest(unittest.TestCase):
    def test_card(self):
        self.assertEqual(verify.score(["221", "222", "221", "212"]),
                         ([25, 25, 17, 21], 88, "A"))
        for target, expected in [(5, "加仓候选"), (6, "建仓候选")]:
            result = verify.calculate(["0.60", "0.60", "0.80"], "9.80", target)
            self.assertEqual(result[1], Fraction(3, 49))
            self.assertEqual(result[3], expected)
        for target, expected in [(5, "持有收息"), (6, "减仓观察")]:
            result = verify.calculate(["0.60", "0.42", "0.44"], "9.80", target)
            self.assertEqual(result[0], Fraction(42, 100))
            self.assertEqual(result[3], expected)

    def test_grade_boundaries(self):
        for first, expected in [("222", "S"), ("220", "S"), ("200", "A"), ("000", "B")]:
            self.assertEqual(verify.score([first, "222", "222", "222"])[2], expected)
        self.assertEqual(verify.score(["000", "022", "222", "222"])[2], "C")
        self.assertEqual(verify.score(["000", "021", "222", "222"])[2], "D")
        self.assertEqual(verify.score(["222", "222", "222", "221"])[1], 96.5)

    def test_no_guessing(self):
        for invalid in [[], ["222"] * 3, ["22?"] * 4, [""] * 4, ["333"] * 4]:
            with self.assertRaises(ValueError):
                verify.score(invalid)
        for caps, price, rate in [([1, 2], 1, 5), ([1, 1, 1], 0, 5),
                                  ([1, 1, 1], 1, -5), (["NaN", 1, 1], 1, 5),
                                  ([1, 1, 1, -1], 1, 5)]:
            with self.assertRaises(ValueError):
                verify.calculate(caps, price, rate)

    def test_zero_or_loss(self):
        for caps in [[1, -1, 1], [1, 1, -1], [0, 1, 1], [1, 1, 1, 0]]:
            result = verify.calculate(caps, 10, 5)
            self.assertEqual(result[0], 0)
            self.assertEqual(result[4], {})
        self.assertEqual(verify.calculate([3, 2, 1, "0.5"], 10, 5)[0], Fraction(1, 2))

    def test_exact_and_adjacent_prices(self):
        caps = ["0.6", "0.6", "0.8"]
        bounds = verify.calculate(caps, 10, 5)[4]
        self.assertEqual(bounds, {140: Fraction(60, 7), 120: 10, 100: 12, 80: 15, 60: 20})
        bands = ["重点加仓候选", "加仓候选", "建仓候选", "持有收息", "减仓观察", "评估换仓"]
        for i, price in enumerate(bounds.values()):
            with self.subTest(price=price):
                self.assertEqual(verify.calculate(caps, price, 5)[3], bands[i])
                self.assertEqual(verify.calculate(caps, price + Fraction(1, 100), 5)[3],
                                 bands[i + 1])
        self.assertEqual(verify.calculate(caps, "8.57", 5)[3], bands[0])
        self.assertEqual(verify.calculate(caps, "8.58", 5)[3], bands[1])


class ReportTest(unittest.TestCase):
    def cli(self, command, valid=True):
        result = subprocess.run(
            [sys.executable, "-B", str(path), *command.split()], capture_output=True,
            text=True, timeout=10, cwd=path.parents[1], check=False,
        )
        self.assertEqual(result.returncode, 0 if valid else 2, result.stderr)
        if not valid:
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)
        return result.stdout if valid else result.stderr

    def test_card_commands(self):
        card = (path.parents[1] / "templates/card.md").read_text(encoding="utf-8")
        commands = re.findall(r"^python3 -B scripts/verify\.py (.+)$", card, re.MULTILINE)
        grading, missing, scenarios, buffer, limited, net = [self.cli(c) for c in commands]
        self.assertIn("合计 88 评级 A", grading)
        self.assertNotIn("边界", grading)
        self.assertIn("无法判断当前档位", missing)
        self.assertIn("100% 对应 12", missing)
        self.assertNotIn("加仓候选", missing)
        self.assertEqual(re.findall(r"条件结果 (.+)", scenarios),
                         ["加仓候选", "持有收息", "建仓候选", "减仓观察"])
        self.assertIn("每股 0.385", buffer)
        self.assertIn("减仓观察", buffer)
        for item in ("累计股息 6.4", "本金缺口 3.6", "5.17057"):
            self.assertIn(item, limited)
        self.assertNotIn("加仓", limited)
        self.assertIn("税后每股 0.48", net)
        self.assertIn("100% 对应 9.6", net)
        self.assertIn("持有收息", net)

    def test_all_options_reject_duplicates(self):
        # 覆盖零值被覆盖、重复同值以及 --选项=值 形式
        for command in (
            "--caps .6 .6 .8 0 --caps .6 .6 .8 --target 5 --price 9.8",
            "--grades 000 021 222 222 --grades 222 222 222 222",
            "--caps 1 1 1 --stress 1 0 1 --stress 1 .5 1 --target 5",
            "--caps 1 1 1 --stress 1 0 2 --stress-reason A --stress-reason B --target 5",
            "--caps 1 1 1 --price 10 --price=10 --target 5",
            "--caps 1 1 1 --target 5 --target 6",
            "--caps 1 1 1 --target 5 --deduction 20 --deduction=0",
            "--flows 1 1 --flows 2 2",
            "--flows .8 .8 .8 .8 .8 .8 .8 .8 --price 10 --discount 5 --terminal 0 --terminal=10",
            "--flows 1 --discount=5 --discount 6",
        ):
            with self.subTest(command=command):
                self.assertIn("只能出现一次", self.cli(command, valid=False))
        self.assertEqual(self.cli("--caps 1 1 1 --target 5 6").count("条件结果"), 2)

    def test_direction_when_lowest_cap_masks_changes(self):
        base = "--caps .6 .61 .8 .7 --target 5 --price 9.8 --stress "
        for caps in (".6 .75 .95 .8", ".6 .61 .8 .7", ".6 .75 .7 .7",
                     ".6 .60 .85 .7", ".6 .60 .8 .8", ".6 .75 .95 .8 --stress-reason X"):
            with self.subTest(caps=caps):
                self.cli(base + caps, valid=False)
        mixed = self.cli(base + ".6 .55 .95 .7 --stress-reason 营运资金回收")
        self.assertIn("C 改善", mixed)
        self.assertIn("营运资金回收", mixed)
        self.assertIn("每股 0.55", mixed)
        self.assertIn("暂停定价", self.cli("--caps 1 1 1 --target 5 --stress 1 1 1 0"))
        self.cli("--caps 1 1 1 --target 5 --stress-reason X", valid=False)
        self.cli("--caps 1 1 1 --target 5 --stress 1 2 0 --stress-reason=", valid=False)

    def test_ratings_never_skip_validation(self):
        for group in ("022", "021"):
            prefix = f"--grades 000 {group} 222 222 "
            for case in ("--flows -1 --discount 0 --price -2", "--flows -1",
                         "--flows 1 --terminal -1", "--flows 1 --discount 0",
                         "--caps 1 1 1 --target 5 --price 0", "--caps 1 1 1 --target 5 0",
                         "--caps 1 1 1 --stress 1 2 2 --target 5",
                         "--caps 1 1 1 --target 5 --deduction 101", "--caps 1 2 --target 5"):
                with self.subTest(group=group, case=case):
                    self.cli(prefix + case, valid=False)
            self.assertNotIn("现值", self.cli(prefix + "--flows 1 --terminal 1 --discount 5"))

    def test_numeric_grammar(self):
        for raw in ("1__0", "_10", "10_", "1_0", "1e1_0", "1/0", "1//2", "1/-2",
                    "nan", "inf", "1e101", "1e-101", "0" * 101, " 1", "", "2%"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                verify.number(raw)
        self.cli("--caps 1 1 1 --price 1__0 --target 5", valid=False)
        self.assertEqual(verify.number("60/7"), Fraction(60, 7))
        self.assertEqual(verify.number("6.0e-1"), Fraction(3, 5))
        self.assertIn("重点加仓候选", self.cli("--caps .6 1 1 --price 60/7 --target 5"))

    def test_negative_amounts_through_cli(self):
        cases = (
            "--caps .6 {} .8",
            "--caps .6 .6 {}",
            "--caps .6 .6 .8 --stress .6 {} .44",
            "--caps .6 .6 .8 --stress .6 .42 {}",
        )
        for case in cases:
            command = case + " --price 9.8 --target 5"
            expected = self.cli(command.format("-0.28"))
            self.assertIn("无正股息，暂停定价", expected)
            for raw in ("-.28", "-7/25", "-2.8e-1", "-28E-2"):
                with self.subTest(case=case, raw=raw):
                    self.assertEqual(verify.number(raw), Fraction(-7, 25))
                    self.assertEqual(self.cli(command.format(raw)), expected)

    def test_negative_formats_keep_input_guards(self):
        for raw in ("-7/25", "-2.8e-1"):
            for case in ("--caps {} .6 .8 --target 5", "--caps .6 .6 .8 {} --target 5",
                         "--caps .6 .6 .8 --target {}", "--caps .6 .6 .8 --target 5 --price {}",
                         "--flows .8 {}", "--caps .6 {} .8 --caps .6 .6 .8 --target 5"):
                with self.subTest(case=case, raw=raw):
                    self.cli(case.format(raw), valid=False)
        for raw in ("-7/0", "-7/-25", "-2.8e-101", "-2_8e-2", "--unknown"):
            with self.subTest(raw=raw):
                self.cli(f"--caps .6 .6 {raw} --target 5", valid=False)

    def test_deduction_after_constraints(self):
        args = "--caps .6 .6 .8 --stress .6 .42 .44 --target 5 --price 9.8"
        self.assertIn("税前口径", self.cli(args))
        net = self.cli(args + " --deduction 20")
        self.assertIn("税后每股 0.336", net)
        self.assertIn("减仓观察", net)
        self.assertEqual(verify.calculate([1, 1, 1, ".6"], None, 5, deduction=20)[4][100],
                         Fraction("9.6"))
        self.assertIn("加仓候选", self.cli(args + " --deduction 0"))
        zero_net = self.cli(args + " --deduction 100")
        self.assertIn("扣减后实收为零", zero_net)
        self.assertNotIn("\n边界 ", zero_net)
        self.cli(args + " --deduction -1", valid=False)
        self.cli("--flows 1 1 --deduction 20", valid=False)

    def test_rating_and_weak_dimensions(self):
        pricing = "--price 10 --target 5 --caps 1 1 1"
        for group, label in (("022", "观察，暂停定价"), ("021", "排除出收息候选")):
            output = self.cli(f"--grades 000 {group} 222 222 {pricing}")
            self.assertIn(label, output)
            self.assertNotIn("边界", output)
        output = self.cli(f"--grades 000 222 222 222 {pricing}")
        self.assertIn("暂停新增", output)
        self.assertNotIn("加仓候选", output)

    def test_precision_and_buffer(self):
        self.assertEqual(verify.calculate([0.6, 1, 1], 10, 5)[3], "加仓候选")
        output = self.cli("--caps .5999999 1 1 --price 10 --target 5")
        self.assertIn("119.99998%", output)
        self.assertIn("建仓候选", output)
        self.assertIn("略低于", verify.display(Fraction(120) - Fraction(1, 10**20)))
        self.assertIn("略高于", verify.display(Fraction(120) + Fraction(1, 10**20)))
        for cash, band in [(".392", "持有收息"), (".3919999", "减仓观察")]:
            self.assertEqual(verify.calculate([".6", ".42", cash], "9.8", 5)[3], band)

    def test_terminal_and_missing_values(self):
        args = "--flows 0 1 --price 2 --discount 10"
        missing = self.cli(args)
        self.assertIn("到期净分配未知", missing)
        self.assertIn("仅股息现值", missing)
        known = self.cli(args + " --terminal 0.21")
        self.assertIn("名义回收 1.21", known)
        self.assertIn("现值减现价 -1", known)
        self.assertIn("仅核对名义回收", self.cli("--flows 0 1 --terminal 0"))
        self.assertIn("暂停定价", self.cli("--caps 1 1 1 0 --target 5"))

    def test_reject_invalid_or_conflicting_inputs(self):
        regular = "--caps 1 1 1 --target 5"
        for command in (
            "", "--price 1", "--caps 1 1 1", "--target 5", "--flows 1 --terminal -1",
            "--flows 1 --discount 0", "--terminal 0", "--flows 1 -1", "--flows 1 --price 0",
            regular + " --flows 1", regular + " --price NaN", regular + " --price 1e999999",
            regular + " --stress 0 1 1", regular + " 0",
            "--caps 1 1 1 0 --stress 1 1 1 --target 5",
            "--caps 1 0 1 --stress 1 1 1 --target 5",
        ):
            with self.subTest(command=command):
                self.cli(command, valid=False)


class RuleConsistencyTest(unittest.TestCase):
    @staticmethod
    def table(document, header):
        text = (path.parents[1] / "topics" / document).read_text(encoding="utf-8")
        table = text.split("| " + header + " |", 1)[1].split("\n\n", 1)[0]
        return [[cell.strip() for cell in row.strip("|").split("|")]
                for row in table.splitlines()[2:]]

    def test_weight_and_grade_tables(self):
        rows = self.table("quality.md", "维度与子项")
        self.assertEqual([int(row[1]) for row in rows],
                         [weight for group in verify.WEIGHTS for weight in group])
        self.assertEqual([sum(row) for row in verify.WEIGHTS], [30, 25, 20, 25])
        grades = self.table("quality.md", "总分")
        self.assertEqual([(row[0], row[1]) for row in grades],
                         self.intervals(verify.RATINGS, ""))

    @staticmethod
    def intervals(levels, suffix):
        result = []
        for i, (lower, label) in enumerate(levels):
            if i == 0:
                interval = f"≥{lower}{suffix}"
            elif lower == 0:
                interval = f"<{levels[i-1][0]}{suffix}"
            else:
                interval = f"[{lower}{suffix}, {levels[i-1][0]}{suffix})"
            result.append((interval, label))
        return result

    def test_price_table(self):
        rows = self.table("pricing.md", "达成比例")
        self.assertEqual([(row[0], row[2].split("，")[0]) for row in rows],
                         self.intervals(verify.BANDS, "%"))
        for i, row in enumerate(rows):
            lower = verify.BANDS[i][0]
            expected = "P" if i == 0 else f"B({verify.BANDS[i-1][0] / 100:g}) < P"
            if lower:
                expected += f" ≤ B({lower / 100:g})"
            # 末档的 P > B(k) 与 B(k) < P 为同一条件
            actual = re.sub(r"^P > (B\([^)]+\))$", r"\1 < P", row[1])
            self.assertEqual(actual, expected)


if __name__ == "__main__":
    unittest.main()
