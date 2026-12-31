"""联网核查记录的缺失、时点、版本和来源反例。"""

import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from test_verify import SECURITY, START, sample_evidence, verify

ev = verify.evidence


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.now = START + timedelta(seconds=5)
        self.args = SimpleNamespace(security=SECURITY, governance="正常", grades=None, allocation=None, caps=["1"] * 3,
                                    flows=None, flow_basis=None, deduction="0", price="10")

    def check(self, record):
        args = self.args
        return ev.check(record, args.security, args.governance, verify.business_items(args),
                        lambda price: verify.number(price) == verify.number(args.price), self.now)[:2]

    def test_required_fields(self):
        self.assertEqual(self.check(sample_evidence()), ("正常", []))
        for section, keys in (("对象", ev.SUBJECTS), ("治理检索", ev.SEARCHES),
                              ("核查", (*ev.CHANNELS, *ev.BASE, "利率与假设", "税费", "行情", ev.FINAL))):
            for key in keys:
                with self.subTest(section=section, key=key):
                    record = sample_evidence()
                    del record[section][key]
                    self.assertTrue(self.check(record)[1])
        self.args.flows, self.args.caps, self.args.deduction = ["1"], None, None
        record = sample_evidence()
        del record["核查"]["有限期限"]
        self.assertEqual(self.check(record)[1], ["有限期限"])

    def test_unavailable_stdin_preserves_only_the_risk_warning(self):
        self.args.evidence = "-"
        self.args.governance = "否决"
        with patch.object(ev.sys, "stdin", None):
            status, gaps, notice = verify.check_evidence(self.args)
        self.assertEqual(status, "待核实")
        self.assertTrue(gaps)
        self.assertIn("否决", notice)

    def test_evidence_identity_and_sources(self):
        record = sample_evidence()
        record["标的"] = "示例:000001:A"
        self.assertIn("标的不匹配", self.check(record)[1])
        record = sample_evidence()
        for key in ev.CHANNELS[:3]:
            record["核查"][key]["链接"] = "https://website.test/" + key
        self.assertEqual(self.check(record), ("正常", []))
        for key in ev.CHANNELS[:3]:
            with self.subTest(channel=key):
                row = record["核查"][key]
                with patch.dict(row, {"结果及复核": "未核实"}):
                    self.assertEqual(self.check(record), ("待核实", [key]))
        with self.assertRaises(ValueError):
            ev.unique_fields([("监管", "否决"), ("监管", "正常")])
        with self.assertRaises(ValueError):
            ev.template("单一代码", START)
        self.assertTrue(self.check(ev.template(SECURITY, START))[1])

    def test_validity_depends_on_expiry_instead_of_elapsed_time(self):
        record = sample_evidence()
        record["本次开始"] = (START - timedelta(days=2)).isoformat()
        self.now = START + timedelta(minutes=45)
        self.assertEqual(self.check(record), ("正常", []))
        self.now = START + timedelta(hours=1)
        self.assertEqual(self.check(record), ("正常", ["行情"]))
        self.args.price = None
        record["核查"][ev.FINAL]["失效时点"] = self.now.isoformat()
        self.assertEqual(self.check(record), ("待核实", [ev.FINAL]))

    def test_required_searches_stay_in_current_round(self):
        for key in ("监管", ev.FINAL, "税费"):
            for checked in (START - timedelta(seconds=1), self.now + timedelta(seconds=1),
                            START.replace(tzinfo=None)):
                with self.subTest(key=key, checked=checked):
                    record = sample_evidence()
                    record["核查"][key]["检索时间"] = checked.isoformat()
                    self.assertEqual(self.check(record), ("正常" if key == "税费" else "待核实", [key]))

    def test_expiry_applies_to_required_evidence_at_the_relevant_time(self):
        record = sample_evidence()
        for bad in (None, "过期", self.now.replace(tzinfo=None).isoformat(), self.now.isoformat()):
            record["核查"]["行情"]["失效时点"] = bad
            self.assertEqual(self.check(record), ("正常", ["行情"]))
        self.args.price = None
        self.assertEqual(self.check(record), ("正常", []))
        record["核查"]["监管"].update({"状态": "否决", "失效时点": self.now.isoformat()})
        self.assertEqual(self.check(record), ("否决", ["监管"]))
        cutoff = START - timedelta(days=90)
        record = sample_evidence(historical=cutoff.isoformat())
        record["核查"]["经营"]["失效时点"] = (cutoff + timedelta(seconds=1)).isoformat()
        self.assertEqual(self.check(record), ("正常", []))
        record["核查"]["经营"]["失效时点"] = cutoff.isoformat()
        self.assertEqual(self.check(record), ("正常", ["经营"]))

    def test_conflicts_and_stale_inputs(self):
        for key, field, value in (
            ("监管", "链接", "只有摘要"), ("公司官网", "结果及复核", ""),
            ("交易所", "资料时点", self.now.isoformat()), ("司法", "状态", "受限"),
            ("财报", "采用报告期", "2000-01-01"), ("财报", "采用版本", "更正前"),
            ("分红", "实派核对依据", "预案"), ("分红", "资料时点", ""),
            ("偿债", "状态", "冲突"), ("现金", "范围及查询", "未查"),
            ("行情", "最近交易日", "2000-01-01"), ("行情", "价格", "10.01"),
            ("行情", "交易状态", "停牌"), (ev.FINAL, "状态", "未查"),
        ):
            with self.subTest(key=key, field=field):
                record = sample_evidence()
                record["核查"][key][field] = value
                self.assertIn(key, self.check(record)[1])

    def test_quote_uses_market_date_and_expiry_at_the_applicable_instant(self):
        start = datetime.fromisoformat("2026-12-22T00:30:00+00:00")
        self.now = start + timedelta(seconds=5)
        for historical in (None, "2020-02-04T00:30:00+00:00"):
            with self.subTest(historical=historical), patch("test_verify.START", start):
                record = sample_evidence(historical=historical)
                quote = record["核查"]["行情"]
                at = ev.timestamp(historical) if historical else self.now
                # 在报价地仍是前一日；同一时刻按东八区则已跨日。
                west = "2020-02-03" if historical else "2026-12-21"
                quote.update({"资料时点": west + "T16:00:00-05:00", "最近交易日": west, "失效时点": ""})
                self.assertEqual(self.check(record), ("正常", []))
                quote["资料时点"] = west + "T15:00:00+08:00"
                self.assertEqual(self.check(record), ("正常", ["行情"]))
                quote["失效时点"] = (at + timedelta(hours=1)).isoformat()
                self.assertEqual(self.check(record), ("正常", []))
                quote["失效时点"] = at.isoformat()
                self.assertEqual(self.check(record), ("正常", ["行情"]))

    def test_governance_when_record_identity_or_structure_is_invalid(self):
        for historical in (None, "2020-06-30T16:00:00+08:00"):
            for supplied in ("否决", "高风险"):
                self.args.governance = supplied
                record = sample_evidence(historical=historical)
                record["核查"]["监管"]["状态"] = "否决"
                for defect in ("标的", "缺失", None, [], False, "无效"):
                    with self.subTest(historical=historical, supplied=supplied, defect=defect):
                        bad = record.copy()
                        if defect == "标的":
                            bad["标的"] = "示例:000001:A"
                        elif defect == "缺失":
                            del bad["核查"]
                        else:
                            bad["核查"] = defect
                        state, gaps = self.check(bad)
                        self.assertEqual(state, "待核实")
                        self.assertTrue(gaps)

    def test_historical_risk_survives_unrelated_damage(self):
        record = sample_evidence(historical="2020-06-30T16:00:00+08:00")
        record["核查"]["监管"] = []
        for supported, supplied in (("高风险", "否决"), ("否决", "高风险")):
            self.args.governance = supplied
            record["核查"]["司法"]["状态"] = supported
            state, gaps = self.check(record)
            self.assertEqual(state, supported)
            self.assertIn("监管", gaps)

    def test_risk_requires_a_valid_cutoff(self):
        for historical in (None, "2020-06-30T16:00:00+08:00"):
            record = sample_evidence(historical=historical)
            record["核查"]["监管"]["状态"] = "否决"
            record["分析截止"] = "无效"
            self.args.governance = "否决"
            self.assertEqual(self.check(record), ("待核实", ["记录时间无效"]))

    def test_current_risk_requires_independent_support(self):
        invalid = (("链接", ""), ("链接", "https://./"), ("资料时点", ""),
                   ("资料时点", (START + timedelta(seconds=1)).isoformat()),
                   ("检索时间", ""), ("范围及查询", "未查"), ("结果及复核", "未核实"),
                   ("失效时点", "无效"), ("失效时点", START.isoformat()))
        for key in ev.CHANNELS:
            for field, value in invalid:
                record = sample_evidence()
                record["核查"][key].update({"状态": "否决", field: value})
                other = "司法" if key != "司法" else "监管"
                for supported in ("正常", "高风险", "否决"):
                    record["核查"][other]["状态"] = supported
                    for supplied in ("正常", "高风险", "否决"):
                        with self.subTest(channel=key, field=field, state=supported, supplied=supplied):
                            self.args.governance = supplied
                            state, gaps = self.check(record)
                            self.assertEqual(state, "待核实" if supported == "正常" else supported)
                            self.assertIn(key, gaps)

    def test_refresh_keeps_confirmed_risk_but_does_not_revive_evidence(self):
        for state in ev.ADVERSE:
            record = sample_evidence()
            rows = record["核查"]
            rows["监管"].update({"状态": state, "首次确认时间": rows[ev.FINAL]["检索时间"],
                               "失效时点": (START + timedelta(seconds=3)).isoformat()})
            for second in (2, 3, 4, 5):
                with self.subTest(state=state, second=second):
                    self.now = START + timedelta(seconds=second)
                    if second >= 4:
                        rows[ev.FINAL]["检索时间"] = self.now.isoformat()
                    self.assertEqual(self.check(record), (state, [] if second == 2 else ["监管"]))
            for bad in ("", None, "无效", (START - timedelta(seconds=1)).isoformat(),
                        rows["监管"]["失效时点"], self.now.isoformat()):
                rows["监管"]["首次确认时间"] = bad
                self.assertEqual(self.check(record), ("待核实", ["监管"]))

    def test_rereading_original_does_not_move_first_confirmation(self):
        for state in ev.ADVERSE:
            record = sample_evidence()
            rows = record["核查"]
            row = rows["监管"]
            row.update({"状态": state, "失效时点": (START + timedelta(seconds=3)).isoformat()})
            rows[ev.FINAL]["检索时间"] = self.now.isoformat()
            for first in (row["资料时点"], (START + timedelta(seconds=2)).isoformat()):
                row["首次确认时间"] = first
                for second in (2.5, 3, 4):
                    with self.subTest(state=state, first=first, second=second):
                        row["检索时间"] = (START + timedelta(seconds=second)).isoformat()
                        self.assertEqual(self.check(record), (state, ["监管"]))

    def test_early_review_cannot_override_invalid_confirmation(self):
        record = sample_evidence()
        rows = record["核查"]
        row = rows["监管"]
        row.update({"状态": "否决", "失效时点": (START + timedelta(seconds=3)).isoformat()})
        del row["首次确认时间"]
        self.assertEqual(self.check(record), ("待核实", ["监管"]))
        for bad in ("", None, "无效", (START - timedelta(seconds=1)).isoformat(),
                    row["失效时点"], self.now.isoformat(), (self.now + timedelta(seconds=1)).isoformat()):
            with self.subTest(first=bad):
                row["首次确认时间"] = bad
                self.assertEqual(self.check(record), ("待核实", ["监管"]))
        rows["司法"]["状态"] = "高风险"
        self.assertEqual(self.check(record), ("高风险", ["监管"]))
        rows["司法"]["状态"] = "否决"
        self.assertEqual(self.check(record), ("否决", ["监管"]))

    def test_conflicting_confirmation_is_reported_even_before_expiry(self):
        record = sample_evidence()
        row = record["核查"]["监管"]
        row.update({"状态": "否决", "首次确认时间": (self.now + timedelta(seconds=1)).isoformat()})
        for expiry in ("", self.now.isoformat()):
            row["失效时点"] = expiry
            state, gaps, notice = ev.check(record, SECURITY, "正常", (), lambda _: True, self.now)
            self.assertEqual((state, gaps), ("待核实", ["监管"]))
            self.assertIn("监管首次确认时间冲突", notice)

    def test_previous_confirmation_needs_the_original_source(self):
        record = sample_evidence()
        row = record["核查"]["司法"]
        row.update({"状态": "否决", "首次确认时间": ""})
        self.assertEqual(self.check(record), ("否决", ["司法首次确认时间"]))
        row.update({"资料时点": (START - timedelta(days=3)).isoformat(),
                    "首次确认时间": (START - timedelta(days=2)).isoformat(),
                    "失效时点": (START - timedelta(days=1)).isoformat()})
        self.assertEqual(self.check(record), ("否决", ["司法"]))
        row["资料时点"] = START.isoformat()
        self.assertEqual(self.check(record), ("待核实", ["司法"]))

    def test_news_requires_independent_evidence(self):
        for historical in (None, "2020-06-30T16:00:00+08:00"):
            record = sample_evidence(historical=historical)
            rows = record["核查"]
            for state in ev.ADVERSE:
                rows["新闻线索"].update({"状态": state, "结果及复核": "仅有媒体报道，未找到原文"})
                for support in ("正常", "高风险", "否决"):
                    rows["监管"]["状态"] = support
                    self.assertEqual(self.check(record)[0], "待核实" if support == "正常" else support)

    def test_legacy_expired_risk_requires_earlier_valid_review(self):
        record = sample_evidence()
        rows = record["核查"]
        for key in ev.SOURCES:
            rows[key].pop("首次确认时间")
        rows["监管"].update({"状态": "否决", "失效时点": self.now.isoformat()})
        self.assertEqual(self.check(record), ("否决", ["监管"]))
        rows["司法"]["检索时间"] = ""
        state, gaps = self.check(record)
        self.assertEqual(state, "否决")
        self.assertEqual(gaps, ["监管", "司法"])
        rows["司法"]["检索时间"] = rows["监管"]["检索时间"]
        rows["监管"]["失效时点"] = rows[ev.FINAL]["检索时间"]
        self.assertEqual(self.check(record)[0], "待核实")
        rows["监管"]["失效时点"] = self.now.isoformat()
        rows[ev.FINAL]["状态"] = "未查"
        self.assertEqual(self.check(record)[0], "待核实")
        rows["司法"]["状态"] = "高风险"
        self.assertEqual(self.check(record)[0], "高风险")

    def test_later_searches_do_not_invalidate_review_without_material_changes(self):
        self.args.deduction = None
        record = sample_evidence()
        tax = record["核查"]["税费"]
        tax.update({"状态": "未查", "检索时间": ""})
        self.assertEqual(self.check(record)[1], [])
        tax["状态"] = "冲突"
        for value in ("", "无时区", (START + timedelta(seconds=2)).isoformat(), self.now.isoformat()):
            tax["检索时间"] = value
            self.assertEqual(self.check(record), ("正常", []))
        self.args.deduction = "0"
        self.assertEqual(self.check(record)[1], ["税费"])
        tax["状态"] = "已核实"
        self.assertEqual(self.check(record), ("正常", []))
        record["核查"]["监管"].update({"检索时间": self.now.isoformat(), "状态": "高风险"})
        self.assertEqual(self.check(record), ("高风险", []))

    def test_common_cutoff_requires_final_recheck(self):
        record = sample_evidence()
        rows = record["核查"]
        record["分析截止"] = (START + timedelta(seconds=3)).isoformat()
        self.assertEqual(self.check(record)[1], [ev.FINAL])
        rows[ev.FINAL]["检索时间"] = self.now.isoformat()
        self.assertEqual(self.check(record)[1], [])
        rows["分红"]["资料时点"] = record["分析截止"]
        self.assertEqual(self.check(record)[1], ["分红"])
