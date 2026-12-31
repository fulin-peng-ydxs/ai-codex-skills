import importlib.util
import io
import json
import re
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch


def load_module(name, source):
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


path = Path(__file__).resolve().parents[1] / "scripts" / "verify.py"
verify = load_module("dividend_verify", path)
ROOT = path.parents[1]


class DividendTest(unittest.TestCase):
    def test_score_and_yield_scenarios(self):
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

    def test_buffer_boundary_and_payout_threshold(self):
        price = Fraction("9.80")
        minimum = price * Fraction(".05") * Fraction(".8")
        critical = 1 - minimum / Fraction(".55")
        for buffer, expected in ((critical, "持有收息"), (Fraction(".2873"), "减仓观察")):
            cash = Fraction(".55") * (1 - buffer)
            self.assertEqual(verify.calculate([".6", ".42", cash], price, 5)[3], expected)
        for eps, expected in ((".9799", "建仓候选"), (".98", "加仓候选"), (".9801", "加仓候选")):
            earnings = Fraction(eps) * Fraction(".6")
            self.assertEqual(verify.calculate([".6", earnings, ".8"], price, 5)[3], expected)

    def test_nominal_recovery_and_discounted_flows(self):
        rate = Fraction(".05")
        for annual, gap, expected in ((".80", "3.60", "5.17"), (".60", "5.20", "3.88")):
            flows = [Fraction(annual)] * 8
            self.assertEqual(10 - sum(flows), Fraction(gap))
            for terminal in (0, 2):
                pv = sum(flow / (1 + rate) ** year for year, flow in enumerate(flows, 1))
                pv += terminal / (1 + rate) ** len(flows)
                self.assertEqual(verify.present_value(flows, terminal, rate), pv)
                if terminal == 0:
                    self.assertEqual(round(pv, 2), Fraction(expected))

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
        if "首次确认时间" in row:
            row["首次确认时间"] = (START + timedelta(seconds=2)).isoformat()
        row.update({"状态": "正常" if key in ev.CHANNELS else "已核实",
                    "检索时间": (START + timedelta(seconds=2 if key == ev.FINAL else 1)).isoformat(),
                    "范围及查询": f"模拟查询 {key}", "链接": f"https://source{i}.test/notice",
                    "结果及复核": "模拟核对一致", "资料时点": cutoff.isoformat()})
    rows["财报"].update({"最新已披露期": period, "采用报告期": period, "最新版本": "更正稿", "采用版本": "更正稿"})
    rows["分红"]["实派核对依据"] = "已实施"
    # 普通用例使用明确有效期，避免测试恰逢午夜时行情意外失效。
    rows["行情"].update({"价格": price, "最近交易日": cutoff.date().isoformat(), "交易状态": "可交易",
                       "失效时点": (cutoff + timedelta(hours=1)).isoformat()})
    return record


class ReportTest(unittest.TestCase):
    def reviewed_cli(self, command):
        parts = command.split()
        price = parts[parts.index("--price") + 1] if "--price" in parts else "10"
        return self.cli(command, record=sample_evidence(price))

    def cli(self, command, valid=True, *, record=None, security=SECURITY):
        inputs = [] if record is None else ["--evidence", "-"]
        if record is not None and security is not None:
            inputs.extend(["--security", security])
        raw = json.dumps(record).encode() if record is not None else b""
        return self.run_cli([*inputs, *command.split()], raw, valid)

    def run_cli(self, arguments, raw=b"", valid=True):
        # 组合用例复用同一解释器。文件、管道、编码及退出码另走真实入口。
        out, err = io.StringIO(), io.StringIO()
        with patch.object(sys, "stdin", io.BytesIO(raw)), redirect_stdout(out), redirect_stderr(err):
            if valid:
                verify.main(arguments)
            else:
                with self.assertRaises(SystemExit) as failure:
                    verify.main(arguments)
                self.assertEqual(failure.exception.code, 2)
                self.assertEqual(out.getvalue(), "")
        return out.getvalue() if valid else err.getvalue()

    def process(self, arguments, raw=b"", valid=True):
        result = subprocess.run(
            [sys.executable, "-B", str(path), *arguments], capture_output=True,
            input=raw, timeout=10, cwd=path.parents[1], check=False,
        )
        stdout, stderr = result.stdout.decode(), result.stderr.decode()
        self.assertEqual(result.returncode, 0 if valid else 2, stderr)
        if not valid:
            self.assertEqual(stdout, "")
            self.assertNotIn("Traceback", stderr)
        return stdout if valid else stderr

    def test_process_input_and_exit_codes(self):
        args = ["--governance", "正常", "--security", SECURITY, "--evidence", "-",
                "--caps", ".6", "-7/25", ".8", "--target", "5"]
        result = self.process(args, json.dumps(sample_evidence()).encode())
        self.assertIn("无正股息，暂停定价", result)
        self.assertIn("只能出现一次", self.process([*args, "--target=6"], valid=False))

    def assert_bands(self, output, *expected):
        self.assertEqual(re.findall(r"条件结果 (.+)", output), list(expected))

    def test_help_examples(self):
        help_text = self.process(["--help"])
        examples = re.findall(r"^\s*python3 -B scripts/verify\.py (.+)$", help_text, re.MULTILINE)
        self.assertTrue(examples)
        for command in examples:
            with self.subTest(command=command):
                output = self.reviewed_cli(command)
                self.assertIn("治理审查 正常｜继续", output)
                self.assertNotIn("复算暂停", output)

    def test_independent_calculations(self):
        score = self.reviewed_cli("--governance 正常 --grades 221 222 221 212")
        self.assertIn("合计 88 评级 A", score)
        self.assertNotIn("边界", score)
        bounds = self.reviewed_cli("--governance 正常 --caps .6 .6 .8 --target 5")
        self.assertIn("无法判断当前档位", bounds)
        self.assertIn("100% 对应 12", bounds)
        self.assertNotIn("加仓候选", bounds)
        both = "--governance 正常 --caps .6 .6 .8 --stress .6 .42 .44 --price 9.8 --target 5 6"
        self.assert_bands(self.reviewed_cli(both), "加仓候选", "持有收息", "建仓候选", "减仓观察")

    def test_pricing_in_isolation_discloses_omitted_rating(self):
        for model in ("--caps .6 .6 .8 --target 5", "--flows 6 6 --discount 5"):
            args = f"--governance 正常 {model} --price 10"
            standalone = self.reviewed_cli(args)
            self.assertIn("未合并质量评级", standalone)
            self.assertIn("加仓候选" if "--caps" in model else "仅股息现值", standalone)
            for grades in ("221 222 221 212", "000 000 000 000"):
                combined = self.reviewed_cli(f"{args} --grades {grades}")
                self.assertNotIn("未合并质量评级", combined)
                if grades.startswith("000"):
                    self.assertIn("排除出收息候选", combined)
                    self.assertNotRegex(combined, "条件结果|现值|边界")

    def test_old_quote_cannot_price_either_model(self):
        record = sample_evidence()
        record["核查"]["行情"].update({"资料时点": "2020-02-03T15:00:00+08:00", "最近交易日": "2020-02-03",
                                   "失效时点": ""})
        args = "--governance 正常 --grades 221 222 221 212 "
        recurring = "--caps .6 .6 .8 --target 5"
        for model in (recurring + " --reverse 60 20 100", "--flows 6 6 --discount 5"):
            output = self.cli(args + model + " --price 10", record=record)
            self.assertIn("评级 A", output)
            self.assertIn("行情", output)
            self.assertNotRegex(output, "条件结果|股息率|目标收入|现值减现价|本金缺口|已覆盖名义本金")
        self.assertIn("100% 对应 12", self.cli(args + recurring, record=record))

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
            "--flow-basis 税前 --flow-basis 税后",
            "--troughs 0 --troughs 0",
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
                    record = sample_evidence("1")
                    record["核查"]["监管"]["状态"] = status or "正常"
                    output = self.cli(prefix + inputs, record=record)
                    self.assertIn(f"治理审查 {status or '待核实'}", output)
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

    def test_pricing_gaps_preserve_independent_results_and_exclusions(self):
        regular = "--caps .6 .6 .8 --target 5"
        for key, options in (("行情", regular + " --price 10"), ("税费", regular + " --deduction 20"),
                             ("利率与假设", regular), ("有限期限", "--flows .6 .6 --discount 5")):
            record = sample_evidence()
            record["核查"][key].update({"交易状态": "停牌"} if key == "行情" else {"状态": "未核实"})
            args = f"--governance 正常 --allocation 5 3 0 1 2 4 5 {options} --grades"
            for grades, expected in (("221 222 221 212", "评级 A"), ("000 022 222 222", "观察，暂停定价"),
                                     ("000 000 000 000", "排除出收息候选")):
                with self.subTest(key=key, grades=grades):
                    output = self.cli(f"{args} {grades}", record=record)
                    self.assertIn(key, output)
                    self.assertIn(SECURITY, output)
                    self.assertIn(record["分析截止"], output)
                    self.assertIn(expected, output)
                    self.assertIn("累计留存", output)
                    self.assertNotRegex(output, "条件结果|现值|边界|名义回收")
            for missing in ("现金", "监管"):
                invalid = sample_evidence()
                invalid["核查"][key] = record["核查"][key]
                del invalid["核查"][missing]
                self.assertNotRegex(self.cli(f"{args} 222 222 222 222", record=invalid), "评级|累计留存|条件结果|现值")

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

    def test_historical_governance_uses_only_contemporaneous_evidence(self):
        command = "--governance 正常 --grades 222 222 222 222 --caps 1 1 1 --target 5"
        record = sample_evidence(historical="2020-06-30T16:00:00+08:00")
        rows = record["核查"]
        for state in ("否决", "高风险"):
            for stamp in ("2020-06-30T07:59:59Z", "2020-06-30T08:00:00Z"):
                rows["监管"].update({"状态": state, "资料时点": stamp})
                self.assertIn(f"治理审查 {state}", self.cli(command, record=record))
            for stamp in ("2020-06-30T08:00:01Z", "", "2020-06-30"):
                rows["监管"]["资料时点"] = stamp
                for supplied in ("正常", state):
                    output = self.cli(command.replace("正常", supplied), record=record)
                    self.assertIn("治理审查 待核实", output)
                    self.assertIn("仅作历史复盘", output)
                    self.assertNotRegex(output, "排除|退出|四维|条件结果|边界")
        rows["监管"].update({"状态": "否决", "资料时点": "2020-06-30T08:00:01Z"})
        rows["司法"]["状态"] = "高风险"
        self.assertIn("治理审查 高风险", self.cli(command, record=record))
        rows["司法"]["状态"] = "否决"
        self.assertIn("治理审查 否决", self.cli(command, record=record))

    def assert_unverified_risk(self, output, supplied):
        self.assertIn("治理审查 待核实｜暂停", output)
        self.assertIn(f"输入风险提示（未核实） {supplied}", output)
        self.assertIn("暂停新增", output)
        self.assertNotRegex(output, "退出|排除|评级|四维|现值|条件结果|边界|候选")

    def run_evidence(self, source, data, supplied):
        if source != "-":
            Path(source).write_bytes(data)
        return self.process(["--security", SECURITY, "--evidence", source, "--governance", supplied,
                             "--grades", *["222"] * 4, "--caps", "1", "1", "1", "--target", "5", "--price", "10"],
                            data if source == "-" else b"")

    def test_json_price_matches_exactly_at_band_boundary(self):
        args = ["--security", SECURITY, "--evidence", "-", "--governance", "正常",
                "--caps", ".6", ".6", ".8", "--target", "5", "--price"]
        exact = "10.0000000000000001"
        # 直接写入 JSON 数字，避免在生成测试数据时先丢失精度。
        raw = json.dumps(sample_evidence("PRICE")).replace('"PRICE"', exact).encode()
        conflict = self.run_cli([*args, "10"], raw)
        self.assertIn("行情", conflict)
        self.assertNotIn("条件结果", conflict)
        self.assert_bands(self.run_cli([*args, exact], raw), "建仓候选")
        self.assert_bands(self.run_cli([*args, "10"], json.dumps(sample_evidence(10)).encode()), "加仓候选")

    def test_evidence_stream_and_file(self):
        record = sample_evidence(historical="2020-06-30T16:00:00+08:00")
        raw = json.dumps(record, ensure_ascii=False).encode()
        duplicate = raw.replace(b'"10"', b'"10", "duplicate":1, "duplicate":2', 1)
        self.assertNotEqual(duplicate, raw)
        with TemporaryDirectory() as directory:
            filename = Path(directory) / "history data.json"
            for source in ("-", str(filename)):
                for supplied in ("正常", "否决"):
                    with self.subTest(source=source, supplied=supplied):
                        result = self.run_evidence(source, raw, supplied)
                        self.assertIn("仅作历史复盘", result)
                        self.assertEqual(self.run_evidence(source, b"\xef\xbb\xbf" + raw, supplied), result)
                        self.assertEqual("条件结果" in result, supplied == "正常")
                current = sample_evidence()
                current["核查"]["监管"]["状态"] = "否决"
                confirmed = self.run_evidence(source, json.dumps(current).encode("utf-8-sig"), "正常")
                self.assertIn("治理审查 否决｜排除", confirmed)
                for bad in (duplicate, raw[:-1], b"", b"[]", b"{}", raw[:-1] + b', "bad":"\xff"}',
                            raw[:-1] + b', "invalid":NaN}'):
                    with self.subTest(source=source, size=len(bad)):
                        self.assert_unverified_risk(self.run_evidence(source, bad, "否决"), "否决")

    def test_no_evidence_or_read_failure_cannot_confirm_a_risk(self):
        with TemporaryDirectory() as directory:
            for supplied in ("高风险", "否决"):
                for options in ([], ["--evidence", directory], ["--evidence", str(Path(directory) / "absent")]):
                    with self.subTest(supplied=supplied, options=options):
                        out = self.process(["--security", SECURITY, "--governance", supplied,
                                            "--flows", "1", "2", "--discount", "5", *options])
                        self.assert_unverified_risk(out, supplied)

    def test_current_input_is_a_hint_until_supported(self):
        for supplied in ("否决", "高风险"):
            command = f"--governance {supplied} --grades 222 222 222 222 --caps 1 1 1 --target 5"
            for data in ({"模式": "当前"}, sample_evidence(), dict(sample_evidence(), 标的="示例:000001:A")):
                with self.subTest(supplied=supplied, keys=list(data)):
                    self.assert_unverified_risk(self.cli(command, record=data), supplied)
            record = sample_evidence()
            record["核查"]["监管"]["状态"] = supplied
            output = self.cli(command, record=record)
            self.assertIn(f"治理审查 {supplied}", output)
            self.assertNotIn("输入风险提示", output)

    def test_invalid_channel_does_not_determine_current_action(self):
        command = "--governance 正常 --flows 1 1 --discount 5"
        record = sample_evidence()
        for defect in ({"资料时点": (START + timedelta(days=1)).isoformat()},
                       {"链接": "", "资料时点": "", "结果及复核": ""}):
            rows = record["核查"]
            rows["监管"].update({"状态": "否决", **defect})
            for supported, result in (("正常", "待核实"), ("高风险", "高风险"), ("否决", "否决")):
                with self.subTest(defect=defect, supported=supported):
                    rows["司法"]["状态"] = supported
                    output = self.cli(command, record=record)
                    self.assertIn(f"治理审查 {result}｜", output)
                    self.assertNotIn("现值", output)
                    if supported == "否决":
                        self.assertIn("排除出长期收息候选", output)
                    else:
                        self.assertIn("监管风险提示（未核实） 否决", output)
                        self.assertIn("暂停新增", output)
                        self.assertNotRegex(output, "退出|排除")

    def test_broken_historical_record_cannot_trigger_exit(self):
        record = sample_evidence(historical="2020-06-30T16:00:00+08:00")
        missing = record.copy()
        del missing["核查"]
        for data, security, reason in (
            (record, None, "--security"),
            (record, "示例:000001:A", "标的不匹配"),
            (missing, SECURITY, "核查"),
            (dict(record, 核查=[]), SECURITY, "核查"),
        ):
            for supplied in ("高风险", "否决"):
                with self.subTest(reason=reason, supplied=supplied):
                    command = f"--governance {supplied} --grades 222 222 222 222 --flows 1 1 --discount 5"
                    out = self.cli(command, record=data, security=security)
                    self.assertIn("治理审查 待核实", out)
                    self.assertIn("仅作历史复盘", out)
                    self.assertIn(reason, out.split("本次复算暂停：")[-1])
                    self.assertIn("暂停新增", out)
                    self.assertNotRegex(out, "退出|排除|评级|现值|名义回收|高风险|否决")

    def test_finite_flow_basis_and_final_review(self):
        base = "--governance 正常 --flows .48 .48 --terminal 1 --discount 5 --price 10"
        record = sample_evidence()
        tax = record["核查"]["税费"]
        tax["状态"] = "冲突"
        for flag in ("", " --flow-basis 税前"):
            self.assertIn("税前口径", self.cli(base + flag, record=record))
        net = base + " --flow-basis 税后"
        output = self.cli(net, record=record)
        self.assertIn("税费", output)
        self.assertNotRegex(output, "现值|本金缺口|名义回收")
        tax["状态"] = "已核实"
        output = self.cli(net, record=record)
        self.assertIn("税后口径", output)
        self.assertIn("名义回收 1.96", output)
        tax["检索时间"] = (START + timedelta(seconds=3)).isoformat()
        recurring = "--governance 正常 --caps 1 1 1 --target 5 --price 10"
        for command in (base, net, recurring):
            output = self.cli(command, record=record)
            self.assertIn("候选" if command == recurring else "名义回收 1.96", output)
        record["核查"]["交付复查"]["状态"] = "未查"
        for command in (base, net, recurring):
            output = self.cli(command, record=record)
            self.assertIn("交付复查", output)
            self.assertNotRegex(output, "现值|名义回收|候选")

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
        self.assertEqual(verify.allocation([50, 30, 5, 10, 13, 60, 80]), (15, 20, 3, 15))
        for start, end in ((60, 50), (60, 60), (-1, 1)):
            result = verify.allocation([1, 2, 0, 4, 5, start, end])
            self.assertEqual(result, (-1, end - start, 1, None))
        self.assertIn("累计留存 15", self.reviewed_cli(command))
        record = sample_evidence()
        record["核查"]["现金"]["状态"] = "受限"
        self.assertNotIn("累计留存", self.cli(command, record=record))

    def test_intra_year_shortfall_with_positive_closing_balances(self):
        base = ("--governance 正常 --caps .6 .6 .8 --stress .6 .42 .44 --target 5 --price 9.8 "
                "--downturn 1.2 .6 20 .55 .42 -.35 .3 -.35 .3")
        unknown = self.reviewed_cli(base)
        self.assertIn("年内偿债时点待核实", unknown)
        self.assertNotIn("候选", unknown)
        stress = self.reviewed_cli(base + " --troughs 0 -1.1 -1.1")
        self.assertIn("第3年 分红前年内最低余额 停派 0.3，维持 -0.9，按约束 -0.12", stress)
        self.assertIn("含年内低点的最低余额 停派 0.3，维持 -0.9，按约束 -0.12", stress)
        self.assertIn("按约束第3年分红前已出现模拟缺口 0.12", stress)
        self.assertIn("年内可能出现资金缺口，暂停新增", stress)
        self.assertNotIn("候选", stress)
        self.assertIn("加仓候选", self.reviewed_cli(base + " --troughs 0 -1.1 -.98"))
        for values in ("0 -1.1", "0 -1.1 -.3", ".1 -1.1 -1.1"):
            self.cli(base + " --troughs " + values, valid=False)

    def test_downturn_uses_last_completed_dividend_separately_from_history_and_stress(self):
        help_text = "".join(self.process(["--help"]).split())
        self.assertIn("最近一个分派结果已确定的完整财年普通每股股息", help_text)
        self.assertIn("按可比股本调整", help_text)
        stress = verify.parse_caps([".6", ".42", ".44"])
        for original, first, minimum, shortfall in ((".6", ".42", "-.12", "1.38"), (".3", ".3", "0", ".6")):
            with self.subTest(original=original):
                data = ["1.2", original, 20, ".55", ".42", "-.35", ".3", "-.35", ".3"]
                result = verify.downturn(data, stress, [0, "-1.1", "-1.1"])
                self.assertEqual(result.years[0][1], Fraction(first))
                self.assertEqual(result.minimum["按约束"], Fraction(minimum))
                self.assertEqual(result.shortfall, Fraction(shortfall))
                self.assertEqual(bool(result.restriction), Fraction(minimum) < 0)

    def test_downturn_deficit_survives_recovery(self):
        data = [".1", ".6", 20, ".55", ".42", ".4", "-.3", ".3", ".3",
                ".8", ".6", 0, ".8", ".6", ".6", 1, 1, 1]
        model = verify.downturn(data, verify.parse_caps([".6", ".42", ".44", ".4"]))
        self.assertEqual(model.first_gap, {"维持": (2, Fraction(".85")), "按约束": (2, Fraction(".05"))})
        self.assertEqual([row[1] for row in model.years], list(map(Fraction, [".4", 0, 0, ".6", ".6"])))
        self.assertEqual((model.total, model.shortfall), (Fraction("1.6"), Fraction("1.4")))
        self.assertEqual((model.reduced, model.suspended, model.longest), (3, 2, 3))
        self.assertTrue(model.restriction)

    def test_downturn_four_years_no_reset_or_false_recovery(self):
        caps = verify.parse_caps([1, ".5", 0])
        data = [0, 1, 0, 0, ".5", 1, 1, -1, 0, 2, 1]
        model = verify.downturn(data, caps)
        self.assertEqual(model.longest, 1)
        self.assertEqual(model.minimum["停派"], 0)
        self.assertNotIn("停派", model.first_gap)
        self.assertEqual(model.first_gap["按约束"], (3, 1))
        self.assertEqual(model.years[-1][2], {"停派": 2, "维持": -2, "按约束": 0})
        data[7] = -2
        self.assertEqual(verify.downturn(data, caps).first_gap["停派"], (3, 1))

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

    def test_dividend_coverage_with_unknown_terminal_amount(self):
        for flows, covered in (("4 5", False), ("5 5", True), ("6 6", True)):
            args = f"--governance 正常 --flows {flows} --price 10 --discount 5"
            output = self.reviewed_cli(args)
            self.assertEqual("已覆盖名义本金" in output, covered)
            self.assertIn("无法确定最终回收总额", output)
            self.assertIn("仅股息现值", output)
            self.assertNotIn("无法判断最终本金回收", output)
            self.assertNotIn("到期净分配未知", self.reviewed_cli(args + " --terminal 0"))
        self.assertNotIn("已覆盖名义本金", self.reviewed_cli("--governance 正常 --flows 6 6"))

    def test_reject_invalid_or_conflicting_inputs(self):
        regular = "--caps 1 1 1 --target 5"
        for command in (
            "--flow-basis 税后", regular + " --flow-basis 税前", regular + " --troughs 0",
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
    """对照业务规则中的权重、阈值、核查范围和限制。"""

    def policy(self, topic, *fields):
        text = (ROOT / "topics" / f"{topic}.md").read_text(encoding="utf-8")
        for table in re.findall(r"(?:^[ \t]*\|[^\n]+\|[ \t]*(?:\n|$)){2,}", text, re.MULTILINE):
            header, _, *rows = [[v.strip() for v in line.strip().strip("|").split("|")]
                                for line in table.splitlines()]
            if set(fields).issubset(header):
                return [tuple(row[header.index(field)] for field in fields) for row in rows]
        self.fail(f"{topic} 缺少规则 {fields}")

    def test_evidence_scope(self):
        ev = verify.evidence
        for topic, field, names in (("governance", "治理事项", ev.SEARCHES),
                                    ("evidence", "核查渠道", ev.CHANNELS),
                                    ("evidence", "业务资料", ev.BASE + ev.EXTRA)):
            self.assertCountEqual([name for name, in self.policy(topic, field)], names)

    def test_governance_priority_and_restrictions(self):
        states = self.policy("governance", "治理状态", "处理")
        self.assertCountEqual(states, verify.GOVERNANCE.items())
        self.assertEqual(list(verify.GOVERNANCE), ["否决", "高风险", "待核实", "关注", "正常"])
        self.assertEqual(verify.GOVERNANCE, {
            "正常": "继续", "关注": "继续", "高风险": "暂停", "待核实": "暂停", "否决": "排除",
        })

    def test_weight_and_grade_tables(self):
        # 命令行按子项位置读取评分，相同权重的子项也不能错位。
        rows = self.policy("quality", "子项", "满分值")
        self.assertEqual([name for name, _ in rows], [
            "资本效率", "盈利韧性", "竞争力", "利润兑现", "分红覆盖", "稳定性",
            "债务负担", "付息能力", "短期流动性", "连续性", "每股成长", "分配纪律",
        ])
        self.assertEqual([int(weight) for _, weight in rows],
                         [weight for group in verify.WEIGHTS for weight in group])
        self.assertEqual([sum(row) for row in verify.WEIGHTS], [30, 25, 20, 25])
        grades = self.policy("quality", "总分", "评级")
        self.assertCountEqual(grades, self.intervals(verify.RATINGS, ""))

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
        rows = self.policy("pricing", "达成比例", "对应股价", "模型档位")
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
