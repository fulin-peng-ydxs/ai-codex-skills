import importlib.util
import json
import re
import subprocess
import sys
import unittest
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from pathlib import Path


def load_module(name, source):
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


path = Path(__file__).resolve().parents[1] / "scripts" / "verify.py"
verify = load_module("dividend_verify", path)
card_fields = load_module("card_fields", Path(__file__).with_name("card_fields.py"))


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


SECURITY = "示例:000000:A"
START = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(seconds=5)


def sample_evidence(price="10", historical=None):
    """仅供测试，使用虚构域名，真实分析必须从空记录逐项核查。"""
    ev = verify.evidence
    record = ev.template(SECURITY, START, historical)
    cutoff = ev.timestamp(record["分析截止"])
    period = (cutoff.date() - timedelta(days=30)).isoformat()
    for section in ("对象", "治理检索"):
        for key in record[section]:
            record[section][key] = f"测试检索 {key}"
    rows = record["核查"]
    for i, (key, row) in enumerate(rows.items()):
        row.update({"状态": "正常" if key in ev.CHANNELS else "已核实",
                    "检索时间": (START + timedelta(seconds=2 if key == ev.FINAL else 1)).isoformat(),
                    "范围及查询": f"模拟查询 {key}", "链接": f"https://source{i}.test/notice",
                    "结果及复核": "模拟核对一致", "资料时点": cutoff.isoformat()})
    rows["财报"].update({"最新已披露期": period, "采用报告期": period, "最新版本": "更正稿", "采用版本": "更正稿"})
    rows["分红"]["实派核对依据"] = "已实施"
    rows["行情"].update({"价格": price, "最近交易日": cutoff.date().isoformat(), "交易状态": "可交易"})
    return record


class ReportTest(unittest.TestCase):
    def reviewed_cli(self, command):
        parts = command.split()
        price = parts[parts.index("--price") + 1] if "--price" in parts else "10"
        return self.cli(command, record=sample_evidence(price))

    def cli(self, command, valid=True, *, record=None):
        inputs = [] if record is None else ["--security", SECURITY, "--evidence", "-"]
        result = subprocess.run(
            [sys.executable, "-B", str(path), *inputs, *command.split()], capture_output=True,
            input=json.dumps(record) if record is not None else "",
            text=True, timeout=10, cwd=path.parents[1], check=False,
        )
        self.assertEqual(result.returncode, 0 if valid else 2, result.stderr)
        if not valid:
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)
        return result.stdout if valid else result.stderr

    def assert_bands(self, output, *expected):
        self.assertEqual(re.findall(r"条件结果 (.+)", output), list(expected))

    def test_help_examples(self):
        help_text = self.cli("--help")
        examples = re.findall(
            r"^[ \t]*# ([^\n]+)\n[ \t]*python3 -B scripts/verify\.py (.+)$",
            help_text, re.MULTILINE,
        )
        self.assertCountEqual([name for name, _ in examples], [
            "独立评分", "无行情边界", "基准与压力", "提高现金缓冲", "有限期限", "税后收入", "留存与增量回报", "连续低谷",
        ])
        results = {name: self.reviewed_cli(command) for name, command in examples}
        self.assertIn("累计留存 2", results["留存与增量回报"])
        self.assertIn("增量资本回报率 不适用", results["留存与增量回报"])
        self.assertIn("较维持少收 1.38", results["连续低谷"])
        self.assertIn("合计 88 评级 A", results["独立评分"])
        self.assertNotIn("边界", results["独立评分"])
        self.assertIn("无法判断当前档位", results["无行情边界"])
        self.assertIn("100% 对应 12", results["无行情边界"])
        self.assertNotIn("加仓候选", results["无行情边界"])
        self.assert_bands(results["基准与压力"], "加仓候选", "持有收息", "建仓候选", "减仓观察")
        self.assertIn("每股 0.385", results["提高现金缓冲"])
        self.assert_bands(results["提高现金缓冲"], "加仓候选", "减仓观察")
        for item in ("累计股息 6.4", "本金缺口 3.6", "5.17057"):
            self.assertIn(item, results["有限期限"])
        self.assertNotIn("加仓", results["有限期限"])
        self.assertIn("税后每股 0.48", results["税后收入"])
        self.assertIn("100% 对应 9.6", results["税后收入"])
        self.assert_bands(results["税后收入"], "持有收息")

    def test_all_options_reject_duplicates(self):
        # 覆盖零值被覆盖、重复同值以及 --选项=值 形式
        for command in (
            "--security X --security=Y",
            "--evidence X --evidence=Y",
            "--governance 否决 --governance=正常",
            "--caps .6 .6 .8 0 --caps .6 .6 .8 --target 5 --price 9.8",
            "--grades 000 021 222 222 --grades 222 222 222 222",
            "--caps 1 1 1 --stress 1 0 1 --stress 1 .5 1 --target 5",
            "--caps 1 1 1 --stress 1 0 2 --stress-reason A --stress-reason B --target 5",
            "--caps 1 1 1 --price 10 --price=10 --target 5",
            "--caps 1 1 1 --target 5 --target 6",
            "--caps 1 1 1 --target 5 --deduction 20 --deduction=0",
            "--allocation 1 2 3 4 5 6 7 --allocation 1 2 3 4 5 6 7",
            "--reverse 60 20 1 --reverse 60 20 1",
            "--driver 1 1 2 2 --driver 1 1 2 2",
            "--downturn 1 --downturn 2",
            "--flows 1 1 --flows 2 2",
            "--flows .8 .8 .8 .8 .8 .8 .8 .8 --price 10 --discount 5 --terminal 0 --terminal=10",
            "--flows 1 --discount=5 --discount 6",
        ):
            with self.subTest(command=command):
                self.assertIn("只能出现一次", self.cli(command, valid=False))
        self.assertEqual(self.reviewed_cli("--governance 正常 --caps 1 1 1 --target 5 6").count("条件结果"), 2)

    def test_governance_precedes_rating_and_both_models(self):
        grades = "--grades 222 222 222 222"
        income = "--caps 1 1 1 --stress 1 .9 .8 --target 5 --price 1 --deduction 20"
        finite = "--flows 1 1 --terminal 2 --price 1 --discount 5"
        for status in ("否决", "高风险", "待核实", None):
            prefix = f"--governance {status} " if status else ""
            for inputs in (grades, income, finite, grades + " " + income, grades + " " + finite):
                with self.subTest(status=status, inputs=inputs):
                    output = self.cli(prefix + inputs)
                    self.assertIn(status or "待核实", output)
                    self.assertIn("排除出长期收息候选" if status == "否决" else "暂停新增", output)
                    self.assertNotRegex(output, "四维|评级|合计|条件结果|边界|现值|名义回收|股息率")
                    for _, band in verify.BANDS:
                        self.assertNotIn(band, output)

    def test_governance_preserves_scores_and_other_restrictions(self):
        for status in ("正常", "关注"):
            prefix = f"--governance {status} "
            pricing = " --caps .6 .6 .8 --target 5 --price 9.8"
            result = self.reviewed_cli(prefix + "--grades 221 222 221 212" + pricing)
            self.assertIn("合计 88 评级 A", result)
            self.assert_bands(result, "加仓候选")
            self.assertIn("暂停新增", self.reviewed_cli(prefix + "--grades 000 222 222 222" + pricing))
            self.assertIn("暂停定价", self.reviewed_cli(prefix + "--grades 000 022 222 222" + pricing))

    def test_unverified_or_adverse_evidence_blocks_outputs(self):
        for params in ("--grades 222 222 222 222", "--caps 1 1 1 --target 5", "--flows 1 --discount 5"):
            command = "--governance 正常 " + params
            for state in (None, "高风险", "否决"):
                with self.subTest(params=params, state=state):
                    record = sample_evidence() if state else None
                    if record:
                        record["核查"]["监管"]["状态"] = state
                        del record["核查"]["交易所"]
                    output = self.cli(command, record=record)
                    self.assertIn(state or "待核实", output)
                    self.assertNotRegex(output, "评级|条件结果|边界|现值|名义回收")

    def test_evidence_scope_and_cutoff(self):
        record = sample_evidence()
        record["核查"]["行情"]["交易状态"] = "停牌"
        record["核查"]["税费"]["状态"] = "冲突"
        command = "--governance 正常 --caps 1 1 1 --target 5"
        self.assertIn("边界", self.cli(command, record=record))
        for option, key in (("--price 10", "行情"), ("--deduction 0", "税费")):
            result = self.cli(f"{command} {option}", record=record)
            self.assertIn(key, result)
            self.assertNotIn("边界", result)
        record = sample_evidence(historical="2020-06-30T16:00:00+08:00")
        self.assertIn("仅作历史复盘", self.cli(command, record=record))
        record["核查"]["财报"]["资料时点"] = "2020-06-30T08:00:01Z"
        self.assertNotIn("边界", self.cli(command, record=record))

    def test_governance_never_masks_invalid_inputs(self):
        self.cli("--governance 通过", valid=False)
        for args in ("--grades 333 222 222 222", "--caps 1 1 1 --target 0", "--flows -1"):
            self.cli("--governance 否决 " + args, valid=False)

    def test_direction_when_lowest_cap_masks_changes(self):
        base = "--governance 正常 --caps .6 .61 .8 .7 --target 5 --price 9.8 --stress "
        for caps in (".6 .75 .95 .8", ".6 .61 .8 .7", ".6 .75 .7 .7",
                     ".6 .60 .85 .7", ".6 .60 .8 .8", ".6 .75 .95 .8 --stress-reason X"):
            with self.subTest(caps=caps):
                self.cli(base + caps, valid=False)
        mixed = self.reviewed_cli(base + ".6 .55 .95 .7 --stress-reason 营运资金回收")
        self.assertIn("C 改善", mixed)
        self.assertIn("营运资金回收", mixed)
        self.assertIn("每股 0.55", mixed)
        self.assertIn("暂停定价", self.reviewed_cli("--governance 正常 --caps 1 1 1 --target 5 --stress 1 1 1 0"))
        self.cli("--caps 1 1 1 --target 5 --stress-reason X", valid=False)
        self.cli("--caps 1 1 1 --target 5 --stress 1 2 0 --stress-reason=", valid=False)

    def test_ratings_never_skip_validation(self):
        for group in ("022", "021"):
            prefix = f"--governance 正常 --grades 000 {group} 222 222 "
            for case in ("--flows -1 --discount 0 --price -2", "--flows -1",
                         "--flows 1 --terminal -1", "--flows 1 --discount 0",
                         "--caps 1 1 1 --target 5 --price 0", "--caps 1 1 1 --target 5 0",
                         "--caps 1 1 1 --stress 1 2 2 --target 5",
                         "--caps 1 1 1 --target 5 --deduction 101", "--caps 1 2 --target 5"):
                with self.subTest(group=group, case=case):
                    self.cli(prefix + case, valid=False)
            self.assertNotIn("现值", self.reviewed_cli(prefix + "--flows 1 --terminal 1 --discount 5"))

    def test_numeric_grammar(self):
        for raw in ("1__0", "_10", "10_", "1_0", "1e1_0", "1/0", "1//2", "1/-2",
                    "nan", "inf", "1e101", "1e-101", "0" * 101, " 1", "", "2%"):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                verify.number(raw)
        self.cli("--caps 1 1 1 --price 1__0 --target 5", valid=False)
        self.assertEqual(verify.number("60/7"), Fraction(60, 7))
        self.assertEqual(verify.number("6.0e-1"), Fraction(3, 5))
        self.assert_bands(self.reviewed_cli("--governance 正常 --caps .6 1 1 --price 60/7 --target 5"), "重点加仓候选")

    def test_negative_amounts_through_cli(self):
        cases = (
            "--caps .6 {} .8",
            "--caps .6 .6 {}",
            "--caps .6 .6 .8 --stress .6 {} .44",
            "--caps .6 .6 .8 --stress .6 .42 {}",
        )
        for case in cases:
            command = "--governance 正常 " + case + " --price 9.8 --target 5"
            expected = self.reviewed_cli(command.format("-0.28"))
            self.assertIn("无正股息，暂停定价", expected)
            for raw in ("-.28", "-7/25", "-2.8e-1", "-28E-2"):
                with self.subTest(case=case, raw=raw):
                    self.assertEqual(verify.number(raw), Fraction(-7, 25))
                    self.assertEqual(self.reviewed_cli(command.format(raw)), expected)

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
        args = "--governance 正常 --caps .6 .6 .8 --stress .6 .42 .44 --target 5 --price 9.8"
        self.assertIn("税前口径", self.reviewed_cli(args))
        net = self.reviewed_cli(args + " --deduction 20")
        self.assertIn("税后每股 0.336", net)
        self.assert_bands(net, "持有收息", "减仓观察")
        self.assertEqual(verify.calculate([1, 1, 1, ".6"], None, 5, deduction=20)[4][100],
                         Fraction("9.6"))
        self.assert_bands(self.reviewed_cli(args + " --deduction 0"), "加仓候选", "持有收息")
        zero_net = self.reviewed_cli(args + " --deduction 100")
        self.assertIn("扣减后实收为零", zero_net)
        self.assertNotIn("\n边界 ", zero_net)
        self.cli(args + " --deduction -1", valid=False)
        self.cli("--flows 1 1 --deduction 20", valid=False)

    def test_reverse_targets_tax_and_driver(self):
        scenario = "--governance 正常 --caps .6 .6 .8 --stress .6 .42 .44 --price 9.8 --target 5 6"
        output = self.reviewed_cli(scenario + " --reverse 60 20 10000 --driver 80 .7 100 1")
        for value in ("需税前股息 0.49/股", "需每股收益 略低于0.816666666667",
                      "普通股净利润 略低于8166.66666667", "缓冲前需现金 0.6125/股，合计 6125",
                      "经营指标 ≥略低于87.7777777778", "压力每股约束 E 差 0.07、C 差 0.05",
                      "需税前股息 0.588/股", "经营指标 ≥略低于98.6666666667"):
            self.assertIn(value, output)
        scenario = "--governance 正常 --caps .45 .5 .6 .4 --price 8 --target 5 --reverse 50 20 10"
        output = self.reviewed_cli(scenario + " --deduction 20 --driver 1 1.5 3 .5")
        for value in ("目标收入 0.4/股，需税前股息 0.5/股", "需每股收益 1，普通股净利润 10",
                      "经营指标 ≤2", "缓冲前需现金 0.625/股，合计 6.25", "H 差 0.05、L 差 0.1"):
            self.assertIn(value, output)
        self.assertIn("扣减后无实收", self.reviewed_cli(scenario + " --deduction 100"))
        for values, expected in (("1 1 3 2", "区间内盈利均满足"), ("1 .4 3 .5", "区间内盈利均不足")):
            self.assertIn(expected, self.reviewed_cli(scenario + " --driver " + values))
        zero = "--governance 正常 --caps .6 0 0 --target 5 --price 10 --reverse 0 100 1"
        self.assertEqual(self.reviewed_cli(zero).count("目标不可达"), 2)

    def test_retention_and_return(self):
        command = "--governance 正常 --allocation 50 30 5 10 13 60 80"
        output = self.reviewed_cli(command)
        self.assertIn("累计留存 15，新增投入资本 20，年税后经营利润变化 3，增量资本回报率 15%", output)
        self.assertNotIn("评级", output)
        for end in ("50", "60"):
            output = self.reviewed_cli("--governance 正常 --allocation 1 2 0 4 5 60 " + end)
            self.assertIn("累计留存 -1", output)
            self.assertIn("增量资本回报率 不适用", output)
        self.assertIn("增量资本回报率 不适用", self.reviewed_cli("--governance 正常 --allocation 1 0 0 1 2 -1 1"))
        record = sample_evidence()
        record["核查"]["现金"]["状态"] = "受限"
        self.assertNotIn("累计留存", self.cli(command, record=record))

    def test_downturn_deficit_survives_recovery(self):
        scenario = ("--governance 正常 --caps .6 .6 .8 .6 --stress .6 .42 .44 .4 --target 5 "
                    "--price 9 --downturn .1 .6 20 .55 .42 .4 -.3 .3 .3 .8 .6 0 .8 .6 .6 1 1 1")
        output = self.reviewed_cli(scenario)
        for line in ("第1年 模型股息 0.4，年末 停派 0.65，维持 0.05，按约束 0.25",
                     "第2年 模型股息 0，年末 停派 0.35，维持 -0.85，按约束 -0.05",
                     "第3年 模型股息 0，", "第5年 模型股息 0.6，", "按约束首次年末缺口在第2年",
                     "累计模型股息 1.6，较维持少收 1.4", "低于原派息 3 年，其中停派 2 年", "暂停新增"):
            self.assertIn(line, output)
        self.assertNotIn("候选", output)
        self.assertNotIn("停派首次年末缺口", output)

    def test_downturn_four_years_no_reset_or_false_recovery(self):
        command = ("--governance 正常 --caps 1 1 1 --stress 1 .5 0 --target 5 "
                   "--downturn 0 1 0 0 .5 1 1 -1 0 2 1")
        output = self.reviewed_cli(command)
        self.assertIn("最长连续少收 1 年", output)
        self.assertIn("含期初的年度最低余额 停派 0", output)
        self.assertNotIn("停派首次年末缺口", output)
        worse = self.reviewed_cli(command.replace("-1 0 2 1", "-2 0 3 1"))
        self.assertIn("停派首次年末缺口在第3年，缺 1", worse)
        self.assertIn("按约束首次年末缺口在第3年，缺 1", output)
        self.assertIn("第4年 模型股息 1，年末 停派 2，维持 -2，按约束 0", output)
        self.assertIn("暂停新增", output)

    def test_extensions_respect_restrictions(self):
        inputs = ("--caps .6 .6 .8 --stress .6 .42 .44 --price 10 --target 5 --reverse 60 20 1 "
                  "--downturn 1 .6 20 .55 .42 .5 .4 .3 .2 --allocation 5 3 0 1 2 4 5")
        for state in ("否决", "待核实", "高风险", "正常 --grades 000 000 000 000"):
            output = self.reviewed_cli("--governance " + state + " " + inputs)
            for result in ("目标收入", "模型股息", "条件结果"):
                self.assertNotIn(result, output)
            if "grades" not in state:
                self.assertNotIn("累计留存", output)
        record = sample_evidence()
        record["核查"]["经营"]["失效时点"] = START.isoformat()
        output = self.cli("--governance 正常 " + inputs, record=record)
        self.assertIn("本次复算暂停", output)
        self.assertNotIn("累计留存", output)
        self.assertNotIn("目标收入", output)

    def test_extension_invalid_inputs_fail_even_when_blocked(self):
        base = "--caps 1 1 1 --target 5 "
        pressure = base + "--stress 1 .6 .4 --downturn 1 1 20 "
        reverse = base + "--price 10 --reverse "
        for command in (
            "--flows 1 1 --reverse 60 20 1", "--allocation 1 0 -1 1 1 1 1",
            base + "--reverse 60 20 1", base + "--driver 1 2 3 4",
            reverse + "0 20 1", reverse + "60 100 1",
            reverse + "101 20 1", reverse + "60 -1 1", reverse + "60 20 0",
            reverse + "60 20 1 --driver 3 2 1 2", reverse + "60 20 1 --driver 1 1 2 1",
            base + "--downturn 1 1 20 .5 .6 .5 .6 .5 .6",
            pressure + ".5 .6 .5 .6", pressure + ".5 .6 " * 6, pressure + ".5 .6 .5 .6 .5 .6 .1",
            pressure + ".6 .6 .5 .6 .5 .6", pressure + ".5 .7 .5 .6 .5 .6",
            base + "--stress 1 .6 .4 1 --downturn 1 1 20 .5 .6 1 .5 .5 -1 .3 .4 1",
        ):
            with self.subTest(command=command):
                self.cli("--governance 否决 " + command, valid=False)

    def test_rating_and_weak_dimensions(self):
        pricing = "--governance 正常 --price 10 --target 5 --caps 1 1 1"
        for group, label in (("022", "观察，暂停定价"), ("021", "排除出收息候选")):
            output = self.reviewed_cli(f"--grades 000 {group} 222 222 {pricing}")
            self.assertIn(label, output)
            self.assertNotIn("边界", output)
        output = self.reviewed_cli(f"--grades 000 222 222 222 {pricing}")
        self.assertIn("暂停新增", output)
        self.assertNotIn("加仓候选", output)

    def test_precision_and_buffer(self):
        self.assertEqual(verify.calculate([0.6, 1, 1], 10, 5)[3], "加仓候选")
        output = self.reviewed_cli("--governance 正常 --caps .5999999 1 1 --price 10 --target 5")
        self.assertIn("119.99998%", output)
        self.assert_bands(output, "建仓候选")
        self.assertIn("略低于", verify.display(Fraction(120) - Fraction(1, 10**20)))
        self.assertIn("略高于", verify.display(Fraction(120) + Fraction(1, 10**20)))
        for cash, band in [(".392", "持有收息"), (".3919999", "减仓观察")]:
            self.assertEqual(verify.calculate([".6", ".42", cash], "9.8", 5)[3], band)

    def test_terminal_and_missing_values(self):
        args = "--governance 正常 --flows 0 1 --price 2 --discount 10"
        missing = self.reviewed_cli(args)
        self.assertIn("到期净分配未知", missing)
        self.assertIn("仅股息现值", missing)
        known = self.reviewed_cli(args + " --terminal 0.21")
        self.assertIn("名义回收 1.21", known)
        self.assertIn("现值减现价 -1", known)
        self.assertIn("仅核对名义回收", self.reviewed_cli("--governance 正常 --flows 0 1 --terminal 0"))
        self.assertIn("暂停定价", self.reviewed_cli("--governance 正常 --caps 1 1 1 0 --target 5"))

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


class RuleConsistencyTest(card_fields.CardAssertions, unittest.TestCase):
    def test_evidence_tables(self):
        ev = verify.evidence
        for doc, column, names in (("governance", "必查线索", ev.SEARCHES),
                                   ("evidence", "A 股必查入口与内容", ev.CHANNELS),
                                   ("evidence", "关键证据不足时", ev.BASE + ev.EXTRA)):
            rows = self.table(f"topics/{doc}.md", "记录项", column)
            self.assertCountEqual([name for name, _ in rows], names)

    def test_governance_policy_and_card(self):
        states = self.table("topics/governance.md", "治理状态", "处理")
        self.assertEqual(states, list(verify.GOVERNANCE.items()))
        self.assertEqual(verify.GOVERNANCE, {
            "正常": "继续", "关注": "继续", "高风险": "暂停", "待核实": "暂停", "否决": "排除",
        })
        template = self.card_section("报告模板")
        self.assertIn("治理审查", template.partition("收息与行动")[0])
        for name in ("持续经营示例", "有限期限示例"):
            line = self.field_line(self.card_section(name), "治理审查").replace("**", "")
            status = re.search(r"治理审查\s*[·:：]?\s*(\w+)", line)
            self.assertIsNotNone(status, line)
            self.assertEqual(verify.GOVERNANCE.get(status[1]), "继续", line)
        restricted = self.card_section("治理受限示例")
        for status in ("否决", "高风险"):
            self.assertIn(status, restricted)
        for _, band in verify.BANDS:
            self.assertNotIn(band, restricted)

    def test_delivery_order_and_review_fields(self):
        for section in ("报告模板", "持续经营示例"):
            body = self.card_section(section)
            labels = ["### ", "治理审查", "**收息与行动**", "**首要减派风险**", "| 维度与得分",
                      "**价格展示**", "**复查**", "| 关键假设或指标", "**复算依据**"]
            positions = [body.index(label) for label in labels]
            self.assertEqual(positions, sorted(positions))
            rows = self.table("templates/card.md", "维度与得分", "一句话判断", "关键数字〔证据编号〕",
                              "证据等级", "什么会改变判断", section=section)
            self.assertEqual([r[0].split()[0] for r in rows], ["生意质量", "现金质量", "财务安全", "股东回报", "买卖价格"])
            review = self.table("templates/card.md", "关键假设或指标", "上次 → 本次", "变化原因与证据编号",
                                "反证阈值或失效事件、观察期", "行动变化与恢复依据", section=section)
            self.assertTrue(all(all(row) for row in rows + review))
        rule = (path.parents[1] / "rules.md").read_text(encoding="utf-8")
        self.assertIn("默认在对话中完整交付", rule)
        self.assertIn("只有用户明确要求时才另制", rule)

    def test_card_downturn_and_reverse(self):
        rows = self.table("templates/card.md", "低谷年份", "新增现金", "盈利上限", "模型股息",
                          "停派年末余额", "维持年末余额", "按约束年末余额")
        self.assertEqual(len(rows), 3)
        none = fixed = cut = Fraction("1.2")
        paid = 0
        for year, row in enumerate(rows, 1):
            cash = Fraction(".55" if year == 1 else "-.35")
            earnings = Fraction(".42" if year == 1 else ".30")
            dividend = max(0, min(cash * Fraction(".8"), earnings, Fraction(".6")))
            paid += dividend
            none += cash
            fixed += cash - Fraction(".6")
            cut += cash - dividend
            self.assertEqual([Fraction(v.replace("−", "-")) for v in row],
                             [year, cash, earnings, dividend, none, fixed, cut])
        card = self.card_section("持续经营示例")
        self.assertIn(f"累计少收 {float(Fraction('1.8') - paid):.2f}", card)
        target = Fraction("9.8") / 20
        eps = target / Fraction(".6")
        cash = target / Fraction(".8")
        for text in (f"每股收益至少 0.49 ÷ 60% ≈ {float(eps):.4f}", f"{float(eps * 10000):.2f} 万元",
                     f"{float(cash):.4f} 元", f"合计 {cash * 10000} 万元",
                     f"需年销约 {float(80 + (eps - Fraction('.7')) * 20 / Fraction('.3')):.2f} 万件"):
            self.assertIn(text, card)

    def test_weight_and_grade_tables(self):
        rows = self.table("topics/quality.md", "维度与子项", "满分值")
        self.assertEqual([int(weight) for _, weight in rows],
                         [weight for group in verify.WEIGHTS for weight in group])
        self.assertEqual([sum(row) for row in verify.WEIGHTS], [30, 25, 20, 25])
        grades = self.table("topics/quality.md", "总分", "评级")
        self.assertCountEqual(grades, self.intervals(verify.RATINGS, ""))

    def test_comparison_boundaries(self):
        for sign, forms in {
            "<": ("低于", "严格低于", "小于", "<", "＜"),
            "≤": ("低于或等于", "等于或低于", "等于、低于", "不高于", "<=", "≤"),
            ">": ("大于", "高于", "严格大于", ">"),
            "≥": ("等于或高于", "高于或相等", "不低于", ">=", "≥"),
            "=": ("等于", "相等", "＝"),
            None: ("不应低于", "低于或高于", "并非低于", "等于且低于"),
        }.items():
            for form in forms:
                with self.subTest(form=form):
                    self.assertEqual(card_fields.comparison(form), sign)

        for profit, band in ((".9799", "建仓候选"), (".98", "加仓候选"), (".9801", "加仓候选")):
            dividend = Fraction(profit) * Fraction(".6")
            result = verify.calculate([".6", dividend, ".8"], "9.8", 5)
            self.assertEqual(result[3], band)
            self.assertEqual(result[2] == Fraction("1.2"), profit == ".98")

    def test_math_field_boundaries(self):
        self.assert_math("1 元/股", 1, "元", per_share=True)
        for text in ("1 万元", "1 万元/股"):
            with self.subTest(text=text), self.assertRaises(AssertionError):
                self.assert_math(text, 1, "元", per_share=True)
        ratio = (2, "/", 4, "=", 50, "%")
        self.assert_math("2 ÷ 4 = 50%", *ratio, strict=True)
        for text in ("2 × 4 = 50%", "4 ÷ 8 = 50%", "2 ÷ 4 = 50"):
            with self.subTest(text=text), self.assertRaises(AssertionError):
                self.assert_math(text, *ratio, strict=True)
        for text in ("2 → 1 元", "2 元 → 1 元"):
            self.assert_math(text, 2, "元?", "→", 1, "元")

    def test_scenario_fields(self):
        for separator in ("，", "。", "；", "\n"):
            self.assert_scenarios(f"压力：持有收息{separator}基准为加仓候选", "加仓候选", "持有收息")
        for text in ("基准为重点加仓候选，压力下持有", "基准为加仓候选。压力下不宜持有"):
            with self.subTest(text=text), self.assertRaises(AssertionError):
                self.assert_scenarios(text, "加仓候选", "持有收息")

    def test_card_scores_and_price_ticks(self):
        card = "templates/card.md"
        rows = self.table(card, "编号", "第一项", "第二项", "第三项", "合计")
        # 与独立评分算例核对，避免分项互相抵消后总分仍然正确。
        grades = ("221", "222", "221", "212")
        parts, total, rating = verify.score(grades)
        details = {label: cells for label, *cells in rows}
        dimensions = ("生意质量", "现金质量", "财务安全", "股东回报")
        self.assertEqual(len(rows), len(dimensions))
        screen = self.card_section("持续经营示例")
        for i, (label, name) in enumerate(zip(("1 生意", "2 现金", "3 安全", "4 回报"), dimensions)):
            weights = verify.WEIGHTS[i]
            *cells, subtotal = details[label]
            values = [Fraction(re.search(r"（([\d.]+)\s*分）", cell)[1]) for cell in cells]
            self.assertEqual(values, [w * int(g) / 2 for w, g in zip(weights, grades[i])])
            self.assertEqual(sum(values), Fraction(subtotal))
            self.assertEqual(parts[i], Fraction(subtotal))
            self.assertRegex(screen, rf"\|\s*{name}\s+{parts[i]:g}\s*/\s*{sum(weights)}\s*\|")
        self.assertRegex(screen, rf"(?m)^### [^\n]*\b{total:g}\s*/\s*100[^\n]*\b{rating}\s*级")

        ticks = screen.partition("### 六档价格")[2].partition("|")[0]
        self.assert_math(ticks, Fraction(".6"), "元", Fraction(".01"), "元")
        columns = [label for _, label in verify.BANDS]
        scenarios = self.table(card, "情景", *columns)
        self.assertEqual([row[0] for row in scenarios], ["基准", "压力"])
        for (_, *prices), caps in zip(scenarios, ([".6", ".6", ".8"], [".6", ".42", ".44"])):
            bounds = verify.calculate(caps, "9.8", 5)[4]
            cents = [int(bounds[k] * 100) for k, _ in verify.BANDS if k]
            expected = [f"≤{cents[0] / 100:.2f}"]
            for i, upper in enumerate(cents[1:], start=1):
                lower = cents[i - 1] + 1
                expected.append(f"{lower / 100:.2f}～{upper / 100:.2f}")
            expected.append(f"≥{(cents[-1] + 1) / 100:.2f}")
            self.assertEqual([price.strip("*") for price in prices], expected)

    def test_card_score_evidence(self):
        rows = self.table("templates/card.md", "编号", "第一项", "第二项", "第三项")
        evidence = {label: [cell.split("（")[0] for cell in cells] for label, *cells in rows}
        # 对照样例中的原始数据核验各比率，分数由评分测试单独检查。
        f = Fraction
        capital_return = 100 * f("1.12") / 7
        dividend, profit = f(".6"), 1
        cash_flow, capex = f("1.5"), f(".4")
        coverage = round((cash_flow - capex) / dividend, 2)
        self.assert_math(evidence["1 生意"][0], f("1.12"), "/", 7, "=", capital_return, "%")
        self.assert_math(evidence["1 生意"][1], profit)
        self.assert_math(evidence["2 现金"][0], f("7.5"), "/", 5, "=", f("1.5"))
        self.assert_math(evidence["2 现金"][1], 5 * (cash_flow - capex), "/", 5 * dividend, "≈", coverage, "倍")
        self.assert_math(evidence["3 安全"][0], "(", f("2.4"), "-", f("1.2"), ")", "/", f("1.6"), "=", f(".75"), "倍")
        self.assert_math(evidence["3 安全"][1], f("1.32"), "/", f(".12"), "=", 11, "倍")
        self.assert_math(evidence["3 安全"][2], f("1.2"), "/", 1, "=", f("1.2"), "倍")
        self.assert_math(evidence["4 回报"][0], dividend)
        self.assert_math(evidence["4 回报"][2], 5 * dividend, "/", 5 * profit, "=", 60, "%")
        self.assert_math(self.dimension("生意质量")[1], capital_return, "%")
        self.assert_math(self.dimension("现金质量")[1], coverage, "倍", coverage, "倍")
        self.assert_math(self.dimension("股东回报")[1], dividend, "元", 0, "%", per_share=True)

    def test_card_dividend_inputs(self):
        section = self.card_section("持续经营示例")
        # 按变量名取推导式，H、E、C 的展示顺序和分句标点不影响核对。
        derivation = self.field_line(section, "H")
        parts = re.split(r"([HEC])\s*=", derivation)
        self.assertCountEqual(parts[1::2], ["H", "E", "C"])
        constraints = dict(zip(parts[1::2], parts[2::2]))
        history = Fraction(".6")
        payout_rate = Fraction(".6")
        earnings = 1 * payout_rate
        cash = (Fraction("1.5") - Fraction(".4") - Fraction(".1")) * Fraction(".8")
        formulas = {}
        for key, value in constraints.items():
            clauses = self.clauses(value)
            self.assertTrue(clauses, key)
            formulas[key] = clauses[0]
        self.assert_math(formulas["H"], history, strict=True)
        self.assert_math(formulas["E"], 1, "*", 60, "%", "=", earnings, strict=True)
        self.assert_math(formulas["C"], "(", Fraction("1.5"), "-", Fraction(".4"), "-", Fraction(".1"), ")",
                         "*", 80, "%", "=", cash, strict=True)
        self.assert_math(self.clauses(derivation)[-1], min(history, earnings, cash), "元")
        sensitivity = section.partition("### 敏感性与购买力")[2].partition("|")[0]
        self.assertRegex(sensitivity, r"E\s*=")
        self.assert_math(sensitivity.partition("E")[2], "=", Fraction(".7"), "*", 60, "%", "=",
                         Fraction(".7") * payout_rate, "元")

    def test_card_income_and_action(self):
        screen = self.card_section("持续经营示例")
        price = Fraction("9.80")
        base = verify.calculate([".6", ".6", ".8"], price, 5)
        stress = verify.calculate([".6", ".42", ".44"], price, 5)
        yields = [round(case[1] * 100, 2) for case in (base, stress)]
        intro = re.split(r"(?m)^\s*\|", screen, maxsplit=1)[0]
        intro = re.sub(r"(?<!\n)\n(?!\n)", " ", intro)
        summary = self.field_line(intro, "基准", "压力", "税")
        self.assertEqual(re.findall("税[前后]", summary), ["税前"])
        # 按情景名绑定收入，允许交换两项的展示顺序。
        amounts = re.split(r"(基准|压力)", summary)
        self.assertCountEqual(amounts[1::2], ["基准", "压力"])
        self.assert_math(amounts[0], 100, "元")
        income = dict(zip(amounts[1::2], amounts[2::2]))
        for name, amount in zip(("基准", "压力"), yields):
            self.assert_math(income[name], amount, "元")

        quote = self.field_line(intro, "目标")
        decision, evidence, _ = self.dimension("买卖价格")
        inputs = re.split("基准|压力", quote, maxsplit=1)[0]
        self.assert_math(inputs, price, "元", 5, "%", per_share=True)
        self.assert_math(evidence, base[0], "元?", "→", stress[0], "元",
                         yields[0], "%", "→", yields[1], "%", per_share=True)
        self.assert_scenarios(quote, base[3], stress[3])
        self.assert_scenarios(decision, base[3], stress[3])
        risk = self.field_line(intro, "支付率")
        cutoff = price * Fraction(".05") * Fraction("1.2") / Fraction(".6")
        # 完整读取指标到数值之间的关系，不从复合条件中截取最后一个词。
        before, label, trigger = risk.partition("每股利润")
        self.assertTrue(label, risk)
        values = self.assert_condition(trigger, "<")
        self.assert_math(before, 60, "%")
        self.assert_math(values, cutoff, "元", 30, "%", base[0] - stress[0], "元", per_share=True)

    def test_card_target_change(self):
        terms, result = self.assumption("税前")
        self.assert_math(terms, 5, "%", 6, "%")
        price = Fraction("9.80")
        base = verify.calculate([".6", ".6", ".8"], price, 5)
        raised = verify.calculate([".6", ".6", ".8"], price, 6)
        stress = verify.calculate([".6", ".42", ".44"], price, 6)
        multiple = Fraction("1.2")
        threshold = price * Fraction(5, 100) * multiple
        self.assertEqual(re.findall("重点加仓|加仓", result.split("=")[0]), ["加仓"])
        self.assert_math(result, 5, "%", price, "*", 5, "%", "*", multiple, "=", threshold, "元",
                         base[0] - threshold, "元", 6, "%", base[4][100], "元?", raised[4][100], "元")
        self.assert_scenarios(result, raised[3], stress[3])

    def test_card_after_tax(self):
        terms, result = self.assumption("扣减")
        self.assertEqual(re.findall("税[前后]", terms), ["税后"])
        self.assert_math(terms, 20, "%", 5, "%")
        d, y, _, band, bounds = verify.calculate([".6", ".6", ".8"], "9.8", 5, deduction=20)
        # 只核对现价档位之前的测算字段，后续说明可重述扣减假设。
        self.assert_math(result.partition("对应")[0], Fraction(".6"), "*", 80, "%", "=", d, "元",
                         round(y * 100, 2), "%", bounds[100], "元", per_share=True)
        self.assert_band(result, r"[^不未]*?对应", band)

    def test_card_purchasing_power(self):
        terms, result = self.assumption("通胀")
        inflation, dividend, years = Fraction(".02"), Fraction(".60"), 10
        factor = 1 + inflation
        real_growth = round(100 * (1 / factor - 1), 2)
        real_dividend = round(dividend / factor**years, 2)
        self.assert_math(terms, 100 * inflation, "%")
        self.assert_math(result, "-", -real_growth, "%", dividend, "/", factor, "^", years, "≈",
                         real_dividend, "元", 100 * inflation, "%", per_share=True)
        self.assert_math(self.dimension("股东回报")[2], 100 * inflation, "%", real_dividend, "元", per_share=True)

    def test_card_cash_timing(self):
        rows = self.table("templates/card.md", "每股金额（元）", "基准", "利润及经营现金各降 30%", "同时续贷失败")
        ledger = {key: cells for key, *cells in rows}
        section = self.card_section("持续经营示例").partition("### 现金与偿债")[2].split("###")[0]
        terms, _, calculation = section.partition("|")
        self.assert_math(terms, Fraction(".1"), "元", 1, "元", Fraction(".9"), "元")
        _, _, cash_change = self.dimension("现金质量")
        _, safety, failed_rollover = self.dimension("财务安全")
        for i, (operating, rollover) in enumerate((("1.5", ".9"), ("1.05", ".9"), ("1.05", "0"))):
            opening = Fraction("1.20")
            operating, rollover = Fraction(operating), Fraction(rollover)
            capex = Fraction(".10")
            balance = low = opening
            for quarter in range(1, 5):
                balance += operating / 4 - capex
                if quarter == 2:
                    balance += rollover - 1
                low = min(low, balance)
            self.assert_math(ledger["经营净现金 − 资本开支 − 未续贷本金"][i],
                             operating, "-", 4 * capex, "-", 1 - rollover, strict=True)
            after = balance - Fraction(".60")
            expected = {
                "期初可用现金": opening,
                "偿债后全年新增现金": balance - opening,
                "不分红时年内最低余额（含期初）": low,
                "到期偿债资金缺口": max(0, -low),
                "若仍派 0.60，需动用期初资金": max(0, opening - after),
                "若仍派 0.60，支付后年末余额": after,
                "若仍派 0.60，含分红的年内最低余额": min(low, after),
                "若仍派 0.60，实际支付缺口": max(0, -after),
            }
            for label, value in expected.items():
                with self.subTest(field=label, scenario=i):
                    signed = ("-", -value) if value < 0 else (value,)
                    self.assert_math(ledger[label][i].split("（")[0], *signed, strict=True)
            if i == 1:
                self.assert_math(cash_change, 30, "%", expected["若仍派 0.60，需动用期初资金"], "元/股")
                self.assert_math(safety, low, "元")
            elif i == 2:
                self.assert_math(failed_rollover, low, "元")
                # 用现金与偿债小节中的等式定位，独立按上半年的收支核对整条推导。
                equation = self.field_line(calculation, "=").partition("=")[2]
                formula = self.clauses(equation)
                self.assertTrue(formula)
                self.assert_math(formula[0], opening, "+", operating, "/", 2, "-", 2 * capex,
                                 "-", 1, "=", low, "元", strict=True)
            payout = min(Fraction(".60" if i == 0 else ".42"), max(0, balance - opening) * Fraction(".8"))
            self.assert_math(ledger["按 20% 缓冲估算的股息 / 较原股息减少"][i],
                             payout, "/", Fraction(".6") - payout, strict=True)

    def test_card_finite_recovery(self):
        card = "templates/card.md"
        section = self.card_section("有限期限示例")
        terms = self.field_line(section, "年总回报率")
        self.assert_math(terms, 10, "元", 5, "%")
        self.assertEqual(re.findall("税[前后]", terms), ["税前"])
        rows = self.table(card, "情景", "年股息", "八年累计", "到期另收", "名义本金缺口", "折现价值")
        self.assertCountEqual([row[0] for row in rows], ["基准", "压力"])
        rate, years = Fraction(".05"), 8
        formula = self.field_line(section, "现值", "=").partition("=")[2].partition("。")[0].strip()
        self.assertTrue(formula.startswith("年股息"), formula)
        self.assert_math(formula.removeprefix("年股息"), "*", "(", 1, "-", 1 + rate, "^", "-", years,
                         ")", "/", 100 * rate, "%", strict=True)
        for name, amount, total, terminal, gap, present in rows:
            annual = Fraction(amount)
            self.assertEqual(annual, Fraction(".80" if name == "基准" else ".60"))
            self.assertEqual(Fraction(total), annual * 8)
            self.assertEqual(Fraction(terminal), 0)
            shortfall = 10 - annual * 8 - Fraction(terminal)
            self.assertEqual(Fraction(gap), shortfall)
            factor = 1 / (1 + rate)
            value = sum(annual * factor**year for year in range(1, years + 1)) + Fraction(terminal) * factor**years
            self.assertEqual(value, annual * (1 - (1 + rate)**-years) / rate)
            self.assertEqual(Fraction(present.removeprefix("约 ")), round(value, 2))
            if shortfall > 0:
                self.assertRegex(section, r"(?m)^### [^\n]*(?:无法|不能|未能)(?:回本|收回本金)")
            if value < 10:
                self.assertRegex(section, r"(?:均|都)(?:未达(?:到)?|不满足)要求")

    def assert_buffer_point(self, text, reserve, band):
        value, unit, decision = text.strip().removeprefix("缓冲").partition("%")
        self.assertTrue(unit, text)
        self.assert_math(self.assert_condition(value, "="), reserve, strict=True)
        self.assert_band(decision, r"(?:时)?", band)

    def test_buffer_point_and_boundary(self):
        for prefix in ("低于", "低于或等于", "等于或低于", "≤", "高于", "不低于", "缓冲低于", "未知"):
            with self.subTest(prefix=prefix), self.assertRaises(AssertionError):
                self.assert_buffer_point(prefix + " 28.73% 已进入减仓观察", Fraction("28.73"), "减仓观察")
        self.assert_buffer_point("取 28.730% 已进入减仓观察", Fraction("28.73"), "减仓观察")
        for reserve, expected in ((28, "持有收息"), (Fraction("28.72"), "持有收息"),
                                  (Fraction(316, 11), "持有收息"), (Fraction("28.73"), "减仓观察")):
            with self.subTest(reserve=reserve):
                cash = Fraction(".55") * (1 - Fraction(reserve, 100))
                result = verify.calculate([".6", ".42", cash], "9.8", 5)
                self.assertEqual(result[3], expected)
                self.assertEqual(result[2] == Fraction(".8"), reserve == Fraction(316, 11))

    def test_card_buffer_sensitivity(self):
        card = "templates/card.md"
        rows = self.table(card, "按 5% 目标复算", "缓冲 20%", "缓冲 30%")
        scenarios = {name: (low, high) for name, low, high in rows}
        for i, reserve in enumerate((20, 30)):
            retained = Fraction(100 - reserve, 100)
            cash = Fraction(".55") * retained
            for case, available in (("基准", Fraction(1)), ("压力", Fraction(".55"))):
                self.assert_math(scenarios[case + "现金能力 C（元）"][i], available, "*", 100 - reserve,
                                 "%", "=", available * retained, strict=True)
            self.assert_math(scenarios["基准每股股息（元）"][i], min(Fraction(".6"), retained), strict=True)
            dividend, income, _, band, _ = verify.calculate([".6", ".42", cash], "9.8", 5)
            self.assert_math(scenarios["压力每股股息（元）"][i], dividend, strict=True)
            self.assert_math(scenarios["压力股息率"][i], round(income * 100, 2), "%", strict=True)
            self.assertEqual(band, scenarios["压力档位"][i])
        threshold = Fraction("9.8") * Fraction(".05") * Fraction(".8")
        critical = 100 * (1 - threshold / Fraction(".55"))
        section = self.card_section("持续经营示例")
        statement = self.field_line(section, "缓冲临界值")
        rounded = round(critical, 2)
        # 公式中的临界值只做展示舍入。相等时按精确值判档，另算两位小数的示例。
        parts = statement.split("%", 2)
        self.assertEqual(len(parts), 3, statement)
        formulas = "%".join(parts[:2]) + "%"
        decisions = self.clauses(parts[2])
        self.assertGreaterEqual(len(decisions), 2, statement)
        self.assert_math(formulas, Fraction("9.8"), "*", 5, "%", "*", Fraction(".8"), "=", threshold, "元",
                         1, "-", threshold, "/", Fraction(".55"), "≈", round(critical, 4), "%")
        cash = Fraction(".55") * (1 - rounded / 100)
        rounded_band = verify.calculate([".6", ".42", cash], "9.8", 5)[3]
        at_limit = verify.calculate([".6", ".42", threshold], "9.8", 5)[3]
        self.assert_band(decisions[0], r"(?:精确)?(?:相等|等于|=)(?:时)?", at_limit)
        self.assert_buffer_point("，".join(decisions[1:]), rounded, rounded_band)
        _, _, change = self.dimension("买卖价格")
        self.assert_buffer_point(change.removeprefix("压力下"), 30, scenarios["压力档位"][1])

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
        rows = self.table("topics/pricing.md", "达成比例", "对应股价", "模型档位")
        intervals = self.intervals(verify.BANDS, "%")
        self.assertCountEqual([(row[0], row[2].split("，")[0]) for row in rows], intervals)
        prices = {interval: price for interval, price, _ in rows}
        for i, (interval, _) in enumerate(intervals):
            lower = verify.BANDS[i][0]
            expected = "P" if i == 0 else f"B({verify.BANDS[i-1][0] / 100:g}) < P"
            if lower:
                expected += f" ≤ B({lower / 100:g})"
            # 末档的 P > B(k) 与 B(k) < P 为同一条件
            actual = re.sub(r"^P > (B\([^)]+\))$", r"\1 < P", prices[interval])
            self.assertEqual(actual, expected)


if __name__ == "__main__":
    unittest.main()
