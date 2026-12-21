"""联网核查记录的缺失、时点、版本和来源反例。"""

import unittest
from datetime import timedelta
from types import SimpleNamespace

from test_verify import SECURITY, START, sample_evidence, verify

ev = verify.evidence


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.now = START + timedelta(seconds=5)
        self.args = SimpleNamespace(security=SECURITY, governance="正常", grades=None, allocation=None, caps=["1"] * 3,
                                    flows=None, deduction="0", price="10")

    def check(self, record):
        return ev.validate(record, self.args, self.now, verify.number)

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

    def test_evidence_identity_and_sources(self):
        record = sample_evidence()
        record["标的"] = "示例:000001:A"
        self.assertIn("标的不匹配", self.check(record)[1])
        record = sample_evidence()
        for key in ev.CHANNELS[:3]:
            record["核查"][key]["链接"] = "https://website.test/" + key
        self.assertIn("官方来源不足", self.check(record)[1])
        with self.assertRaises(ValueError):
            ev.unique_fields([("监管", "否决"), ("监管", "正常")])
        with self.assertRaises(ValueError):
            ev.template("单一代码", START)
        self.assertTrue(self.check(ev.template(SECURITY, START))[1])

    def test_times_and_last_check(self):
        record = sample_evidence()
        record["本次开始"] = record["分析截止"] = (START - timedelta(days=1)).isoformat()
        self.assertIn("本次开始时间失效", self.check(record)[1])
        for checked in (START - timedelta(seconds=1), self.now + timedelta(seconds=1),
                        START.replace(tzinfo=None), self.now):
            with self.subTest(checked=checked):
                record = sample_evidence()
                record["核查"]["监管"]["检索时间"] = checked.isoformat()
                self.assertTrue(self.check(record)[1])
        self.now = START + timedelta(minutes=30, seconds=2)
        self.assertEqual(self.check(sample_evidence())[1], [])
        self.now += timedelta(seconds=1)
        self.assertEqual(self.check(sample_evidence())[1], [ev.FINAL])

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

    def test_common_cutoff_requires_final_recheck(self):
        record = sample_evidence()
        rows = record["核查"]
        record["分析截止"] = (START + timedelta(seconds=3)).isoformat()
        self.assertEqual(self.check(record)[1], [ev.FINAL])
        rows[ev.FINAL]["检索时间"] = self.now.isoformat()
        self.assertEqual(self.check(record)[1], [])
        rows["分红"]["资料时点"] = record["分析截止"]
        self.assertEqual(self.check(record)[1], ["分红"])
