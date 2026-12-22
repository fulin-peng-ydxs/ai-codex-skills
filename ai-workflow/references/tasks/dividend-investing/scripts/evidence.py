"""生成和校验本次联网核查记录。只校验记录，不代替查询、查阅原文或判断真伪。
当前高风险或否决在原文渠道记录首次确认时间，刷新交付复查时保留该时间及原依据。
旧记录更新前，按原始核查记录补齐可证实的确认时间。新闻线索须回到原文渠道定性。
行情资料时点用交易地时区。跨日沿用收盘价时，在结果及复核中注明交易日历依据，并填失效时点。
"""

import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from pathlib import Path
from urllib.parse import urlsplit

GOVERNANCE = {"否决": "排除", "高风险": "暂停", "待核实": "暂停", "关注": "继续", "正常": "继续"}
ADVERSE = ("否决", "高风险")
SOURCES = ("监管", "交易所", "法定披露", "公司官网", "司法")
CHANNELS = (*SOURCES, "新闻线索")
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
        if key in SOURCES and historical is None:
            rows[key]["首次确认时间"] = ""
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


def reject_constant(value):
    raise ValueError(f"非法 JSON 常量 {value}")


def load(filename):
    if not filename:
        return None
    try:
        if filename == "-":
            stream = getattr(sys.stdin, "buffer", sys.stdin)
            if stream is None:
                raise OSError("标准输入不可用")
            raw = stream.read()
        else:
            raw = Path(filename).read_bytes()
        if raw is None:
            return {}
        text = raw.decode("utf-8-sig") if isinstance(raw, bytes) else raw.removeprefix("\ufeff")
        return json.loads(text, object_pairs_hook=unique_fields, parse_constant=reject_constant,
                          parse_float=Decimal) or {}
    except (OSError, TypeError, ValueError, InvalidOperation, RecursionError):
        return {}


def filled(value):
    return isinstance(value, str) and value.strip() not in ("", "-", "未查", "待填", "待核实", "未核实", "未复核", "未知")


def search_times(rows, start, cutoff, now):
    """交付复查覆盖整轮操作。未检索的空行不影响独立计算。"""
    times = {}
    complete = True
    for key, row in rows.items():
        if not isinstance(row, dict):
            continue
        raw = row.get("检索时间")
        if raw in (None, "") and row.get("状态") == "未查":
            continue
        try:
            checked = timestamp(raw)
        except (TypeError, ValueError, OverflowError):
            complete = False
            continue
        if start <= checked <= now:
            times[key] = checked
        else:
            complete = False
    final = times.get(FINAL)
    latest = max([start, cutoff] + [value for key, value in times.items() if key != FINAL])
    return times, complete and final is not None and latest < final and now - final <= timedelta(minutes=30)


def record_window(record, now):
    try:
        start = timestamp(record.get("本次开始"))
        cutoff = timestamp(record.get("分析截止"))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("记录时间无效") from exc
    if not (start <= cutoff <= now if record["模式"] == "当前" else cutoff < start):
        raise ValueError("分析截止或模式不符")
    return start, cutoff


def check_row(key, row, checked, cutoff, price_matches, as_of):
    """核对单项记录，返回来源主机及失效时点。有效期取决于分析模式。"""
    allowed = tuple(GOVERNANCE) if key in CHANNELS else ("已核实",)
    if not checked or row.get("状态") not in allowed or not all(
            filled(row.get(k)) for k in ("范围及查询", "结果及复核", "链接")):
        raise ValueError("记录不完整")
    url = urlsplit(row["链接"])
    host = (url.hostname or "").rstrip(".")
    if (url.scheme not in ("http", "https") or "." not in host or not all(host.split("."))
            or url.port == 0 or url.username is not None or any(c.isspace() for c in row["链接"])):
        raise ValueError("缺少来源")
    if key in BASE + EXTRA or row["状态"] in ADVERSE or row.get("资料时点"):
        published = timestamp(row.get("资料时点"))
        if published > min(cutoff, checked):
            raise ValueError("资料晚于截止或检索时间")
    if key == "财报":
        period = date.fromisoformat(row.get("最新已披露期", ""))
        if period > published.date() or period.isoformat() != row.get("采用报告期"):
            raise ValueError("报告期与最新披露不符")
        if not filled(row.get("最新版本")) or row.get("最新版本") != row.get("采用版本"):
            raise ValueError("未采用最新有效版")
    if key == "分红" and row.get("实派核对依据") not in ("已实施", "确认未派", "逐笔混合核对"):
        raise ValueError("分红实派依据不足")
    expiry = row.get("失效时点", "")
    if key == "行情":
        if (row.get("交易状态") != "可交易" or row.get("最近交易日") != published.date().isoformat()
                or not price_matches(row.get("价格"))):
            raise ValueError("行情与输入不一致")
        # 休市可沿用最近收盘价，但报价日期与底稿内的交易日相符不能单独证明跨日有效。
        if expiry == "" and published.date() != as_of.astimezone(published.tzinfo).date():
            raise ValueError("跨日行情缺少失效时点")
    return host.removeprefix("www."), timestamp(expiry) if expiry != "" else None


def governance(states, supplied, gaps):
    """只汇总有记录支持的状态。命令行单独提示风险时暂停核实。"""
    if supplied in ADVERSE:
        if supplied not in states and "否决" not in states:
            gaps.append("治理结论缺少同期依据")
    else:
        states.append(supplied or "待核实")
    if any(key not in BASE + EXTRA for key in gaps):
        states.append("待核实")
    return min(states, key=tuple(GOVERNANCE).index)


def check(record, security, supplied, business, price_matches, now=None):
    """渠道与复查始终必查，复算入口指定依赖的业务资料。"""
    now = now or datetime.now(timezone.utc)
    mode = record.get("模式") if isinstance(record, dict) else None
    historical = mode == "复盘"
    history = "仅作历史复盘，不作为当前信号" if historical else ""
    hints, conflicts = [], []
    if supplied in ADVERSE:
        hints.append(("输入", supplied))

    def result(status, gaps):
        # 只有定价资料缺口时仍可输出评分，保留其标的和截止时点。
        if all(key in EXTRA for key in gaps):
            context = f"{security}｜{mode}｜信息截止 {record['分析截止']}"
            return status, gaps, context + (f"（{history}）" if historical else "")
        notices = [f"{key}风险提示（未核实） {risk}" for key, risk in hints
                   if risk != status and not (key == "输入" and status == "否决")]
        return status, gaps, history or "、".join(conflicts + notices)

    if mode not in ("当前", "复盘"):
        return result("待核实", ["缺少 --evidence" if record is None else "核查记录不可读或格式有误"])
    if not security:
        return result("待核实", ["缺少 --security"])
    if not valid_security(security) or record.get("标的") != security:
        return result("待核实", ["标的不匹配"])
    rows = record.get("核查")
    if not isinstance(rows, dict):
        return result("待核实", ["核查字段缺失或格式有误"])
    try:
        start, cutoff = record_window(record, now)
    except ValueError as exc:
        # 仅同标的的当前风险可作为提示，时间不明时不能确认为正式结论。
        if not historical:
            for key in CHANNELS:
                row = rows.get(key)
                if isinstance(row, dict) and row.get("状态") in ADVERSE:
                    hints.append((key, row["状态"]))
        return result("待核实", [str(exc)])

    gaps = []
    if not now - timedelta(hours=24) <= start <= now:
        gaps.append("本次开始时间失效")
    for field, keys, reason in (("对象", SUBJECTS, "治理对象未覆盖"), ("治理检索", SEARCHES, "治理检索不完整")):
        values = record.get(field)
        if not isinstance(values, dict) or not all(filled(values.get(k)) for k in keys):
            gaps.append(reason)

    times, final_valid = search_times(rows, start, cutoff, now)
    as_of = cutoff if historical else now
    states = []
    # 新底稿单项漏填不能触发旧格式推断。
    legacy = not any(isinstance(row, dict) and "首次确认时间" in row for row in rows.values())
    legacy_review = None
    official = set()
    for key in (FINAL, *CHANNELS, *business):
        row = rows.get(key)
        if not isinstance(row, dict):
            gaps.append(key)
            continue
        state = row.get("状态")
        checked = times.get(key)
        try:
            host, expires = check_row(key, row, checked, cutoff, price_matches, as_of)
            if key == "新闻线索" and state in ADVERSE:
                raise ValueError("新闻线索不能独立确认风险")
            if key == FINAL:
                if legacy and checked > cutoff and (expires is None or checked < expires):
                    legacy_review = checked
                if not final_valid:
                    raise ValueError("交付复查时间无效")
            expired = expires is not None and expires <= as_of
            if not historical and key in SOURCES and state in ADVERSE:
                # 重查会更新检索时间，首次确认的下界始终是原件公开时间。
                value = row.get("首次确认时间", "")
                first = timestamp(value) if value != "" else None
                if first and (not timestamp(row["资料时点"]) <= first <= now
                              or (expires is not None and first >= expires)):
                    conflicts.append(f"{key}首次确认时间冲突")
                    raise ValueError("首次确认时间无效")
                if expired:
                    if first or (legacy_review and checked < legacy_review < expires):
                        states.append(state)
                elif not first:
                    gaps.append(f"{key}首次确认时间")
            if expired:
                raise ValueError("本项依据已失效")
        except (ValueError, OverflowError, TypeError):
            gaps.append(key)
            if key in CHANNELS and state in ADVERSE:
                hints.append((key, state))
            continue
        if key in CHANNELS:
            states.append(state)
            if key in CHANNELS[:3]:
                official.add(host)
    if len(official) < 2:
        gaps.append("官方来源不足")
    return result(governance(states, supplied, gaps), gaps)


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
