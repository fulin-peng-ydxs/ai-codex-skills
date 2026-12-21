"""生成和校验本次联网核查记录。只校验记录，不代替查询、查阅原文或判断真伪。"""

import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

GOVERNANCE = {"否决": "排除", "高风险": "暂停", "待核实": "暂停", "关注": "继续", "正常": "继续"}
CHANNELS = ("监管", "交易所", "法定披露", "公司官网", "司法", "新闻线索")
SUBJECTS = ("公司及曾用名", "控股股东及实控人", "董监高", "重要子公司及关联方")
SEARCHES = ("立案调查", "处罚与处分", "审计与内控", "占用与担保", "控制权与履职", "司法与退市")
BASE = ("经营", "财报", "现金", "偿债", "股本", "分红", "分配限制")
EXTRA = ("利率与假设", "有限期限", "税费", "行情")
FINAL = "交付复查"


def timestamp(value):
    if not isinstance(value, str):
        raise TypeError("缺少时间")
    stamp = datetime.fromisoformat(value.removesuffix("Z") + ("+00:00" if value.endswith("Z") else ""))
    if stamp.tzinfo is None:
        raise ValueError("时间缺少时区")
    return stamp


def valid_security(security):
    return isinstance(security, str) and len(security.split(":")) == 3 and all(
        filled(part) for part in security.split(":"))


def template(security, start, historical=None):
    if not valid_security(security):
        raise ValueError("标的格式为 市场:代码:股类")
    if historical is not None and timestamp(historical) >= start:
        raise ValueError("复盘时点须早于本次开始时间")
    rows = {}
    for key in (*CHANNELS, *BASE, *EXTRA, FINAL):
        rows[key] = {"状态": "未查", "检索时间": "", "范围及查询": "", "链接": "",
                     "结果及复核": "", "资料时点": "", "失效时点": ""}
    rows["财报"].update({"最新已披露期": "", "采用报告期": "", "最新版本": "", "采用版本": ""})
    rows["分红"]["实派核对依据"] = ""
    rows["行情"].update({"价格": "", "最近交易日": "", "交易状态": ""})
    return {"标的": security, "模式": "复盘" if historical else "当前", "本次开始": start.isoformat(),
            "分析截止": historical or start.isoformat(), "对象": dict.fromkeys(SUBJECTS, ""),
            "治理检索": dict.fromkeys(SEARCHES, ""), "核查": rows}


def unique_fields(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"重复字段 {key}")
        obj[key] = value
    return obj


def load(filename):
    raw = sys.stdin.read() if filename == "-" else Path(filename).read_text(encoding="utf-8")
    return json.loads(raw, object_pairs_hook=unique_fields)


def filled(value):
    return isinstance(value, str) and value.strip() not in ("", "-", "未查", "待填", "待核实", "未知")


def required(args):
    keys = list(CHANNELS)
    if args.grades or args.caps or args.flows or args.allocation:
        keys.extend(BASE)
    if args.caps or args.flows:
        keys.append("利率与假设")
    if args.flows:
        keys.append("有限期限")
    if args.deduction is not None:
        keys.append("税费")
    if args.price is not None:
        keys.append("行情")
    return keys + [FINAL]


def validate(record, args, now, number):
    """返回最严治理状态和未满足的项目。资料时点约束事实，检索时间约束本次操作。"""
    if not isinstance(record, dict) or not isinstance(record.get("核查"), dict):
        raise TypeError("缺少核查记录")
    rows = record["核查"]
    status = getattr(args, "governance", None) or "待核实"
    if not valid_security(args.security) or record.get("标的") != args.security:
        return status, ["标的不匹配"]
    gaps = []
    # 即使记录存在其他缺口，也保留已登记的不利结论。
    for name in CHANNELS:
        row = rows.get(name)
        if isinstance(row, dict):
            state = row.get("状态")
            if state in tuple(GOVERNANCE):
                status = min((status, state), key=tuple(GOVERNANCE).index)
    try:
        start = timestamp(record.get("本次开始"))
        cutoff = timestamp(record.get("分析截止"))
        mode = record.get("模式")
        if not now - timedelta(hours=24) <= start <= now:
            gaps.append("本次开始时间失效")
        if not ((mode == "当前" and start <= cutoff <= now) or (mode == "复盘" and cutoff < start)):
            gaps.append("分析截止或模式不符")
    except (TypeError, ValueError, OverflowError):
        return status, ["记录时间无效"]
    subjects = record.get("对象")
    if not isinstance(subjects, dict) or not all(filled(subjects.get(k)) for k in SUBJECTS):
        gaps.append("治理对象未覆盖")
    searches = record.get("治理检索")
    if not isinstance(searches, dict) or not all(filled(searches.get(k)) for k in SEARCHES):
        gaps.append("治理检索不完整")
    latest = max(start, cutoff)
    official = set()
    for key in required(args):
        row = rows.get(key)
        if not isinstance(row, dict):
            gaps.append(key)
            continue
        allowed = tuple(GOVERNANCE) if key in CHANNELS else ("已核实",)
        if row.get("状态") not in allowed or not all(filled(row.get(k)) for k in ("范围及查询", "结果及复核", "链接")):
            gaps.append(key)
            continue
        try:
            url = urlsplit(row["链接"])
            if (url.scheme not in ("http", "https") or not url.hostname or "." not in url.hostname
                    or url.username is not None or any(c.isspace() for c in row["链接"])):
                raise ValueError("缺少来源")
            checked = timestamp(row.get("检索时间"))
            if not start <= checked <= now or (key == FINAL and checked <= latest):
                raise ValueError("不属于本轮或未在最后复查")
            if key == FINAL and now - checked > timedelta(minutes=30):
                raise ValueError("请刷新交付复查")
            latest = max(latest, checked)
            if key in CHANNELS[:3]:
                official.add(url.hostname.rstrip(".").removeprefix("www."))
            if key in BASE + EXTRA or row["状态"] in ("高风险", "否决") or row.get("资料时点"):
                published = timestamp(row.get("资料时点"))
                if published > min(cutoff, checked):
                    raise ValueError("资料晚于截止或检索时间")
            expiry = row.get("失效时点", "")
            if expiry != "" and timestamp(expiry) <= (cutoff if mode == "复盘" else now):
                raise ValueError("本项依据已失效")
            if key == "财报":
                period = date.fromisoformat(row.get("最新已披露期", ""))
                if period > published.date() or period.isoformat() != row.get("采用报告期"):
                    raise ValueError("报告期与最新披露不符")
                if not filled(row.get("最新版本")) or row.get("最新版本") != row.get("采用版本"):
                    raise ValueError("未采用最新有效版")
            if key == "分红" and row.get("实派核对依据") not in ("已实施", "确认未派", "逐笔混合核对"):
                raise ValueError("分红实派依据不足")
            if key == "行情" and (row.get("交易状态") != "可交易"
                              or row.get("最近交易日") != published.date().isoformat()
                              or number(row.get("价格")) != number(args.price)):
                raise ValueError("行情与输入不一致")
        except (ValueError, OverflowError, TypeError):
            gaps.append(key)
    if len(official) < 2:
        gaps.append("官方来源不足")
    return status, gaps


def check(args, number):
    filename = getattr(args, "evidence", None)
    status = getattr(args, "governance", None) or "待核实"
    if not filename or not getattr(args, "security", None):
        return status, ["缺少 --security 或 --evidence"], ""
    try:
        record = load(filename)
        status, gaps = validate(record, args, datetime.now(timezone.utc), number)
        if gaps:
            return status, gaps, ""
        context = f"{args.security}｜{record['模式']}｜信息截止 {record['分析截止']}"
        if record["模式"] == "复盘":
            context += "（仅作历史复盘，不作为当前信号）"
        return status, gaps, context
    except (OSError, TypeError, ValueError, RecursionError):
        return status, ["核查记录不可读或格式有误"], ""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("security", help="市场:代码:股类")
    parser.add_argument("file", help="本轮新建的 JSON 路径，不覆盖旧记录")
    parser.add_argument("--historical", help="历史复盘截止时点，含时区")
    opts = parser.parse_args()
    try:
        data = template(opts.security, datetime.now().astimezone().replace(microsecond=0), opts.historical)
        with Path(opts.file).open("x", encoding="utf-8") as output:
            json.dump(data, output, ensure_ascii=False, indent=2)
            output.write("\n")
    except (ValueError, OSError, OverflowError) as error:
        parser.error(str(error))
