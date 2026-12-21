"""复算长期收息分析。金额默认同币种每股数，资本分析用总额，利率填百分数，5 表示 5%。"""

import argparse
import importlib.util
import re
from decimal import Decimal, localcontext
from fractions import Fraction
from functools import partial
from pathlib import Path

_spec = importlib.util.spec_from_file_location("dividend_evidence", Path(__file__).with_name("evidence.py"))
evidence = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(evidence)

NUMBER_FORMAT = re.compile(
    r"[+-]?(?:[0-9]+/(?P<denominator>[0-9]+)"
    r"|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE](?P<exponent>[+-]?[0-9]+))?)"
)
WEIGHTS = ((10, 10, 10), (10, 10, 5), (8, 6, 6), (10, 8, 7))
GOVERNANCE = evidence.GOVERNANCE
RATINGS = ((90, "S"), (80, "A"), (70, "B"), (60, "C"), (0, "D"))
BANDS = (
    (140, "重点加仓候选"),
    (120, "加仓候选"),
    (100, "建仓候选"),
    (80, "持有收息"),
    (60, "减仓观察"),
    (0, "评估换仓"),
)


def validate_grades(grades):
    if len(grades) != len(WEIGHTS):
        raise ValueError("需四组完整评分")
    for group, weights in zip(grades, WEIGHTS):
        if len(group) != len(weights) or not set(group) <= set("012"):
            raise ValueError("每组按表格顺序填三个数字，仅接受 2、1、0")


def score(grades):
    validate_grades(grades)
    parts = []
    for group, weights in zip(grades, WEIGHTS):
        parts.append(sum(int(g) * w for g, w in zip(group, weights)) / 2)
    total = sum(parts)
    return parts, total, next(label for line, label in RATINGS if total >= line)


class DividendParser(argparse.ArgumentParser):
    def _parse_optional(self, arg_string):
        # argparse 默认会把负分数和负科学计数法当成选项。这里只区分参数和值，
        # 分母、指数和各字段的正负限制仍由后续校验处理。
        if arg_string.startswith("-") and NUMBER_FORMAT.fullmatch(arg_string):
            return None
        return super()._parse_optional(arg_string)


class StoreOnce(argparse.Action):
    """即使两次参数的值相同也报错，避免停派上限等输入被静默覆盖。"""

    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest, None) is not None:
            raise argparse.ArgumentError(self, f"{option_string} 只能出现一次")
        setattr(namespace, self.dest, values)


def number(value):
    """浮点数取可读十进制，分数保留精确值。先检查语法，避免宽松解析下划线。"""
    if isinstance(value, Fraction):
        return value
    raw = str(value)
    match = NUMBER_FORMAT.fullmatch(raw) if len(raw) <= 100 else None
    if not match or abs(int(match["exponent"] or 0)) > 100:
        raise ValueError("请输入十进制数或整数分数，长度与指数绝对值不超过 100")
    if match["denominator"] is not None and int(match["denominator"]) == 0:
        raise ValueError("分母不能为零")
    return Fraction(raw)


def positive(value):
    parsed = number(value)
    if parsed <= 0:
        raise ValueError("现价及目标收益率、折现率须为正")
    return parsed


def display(value):
    """近似显示保留方向，略低于临界值时不会被显示成恰好达标。"""
    with localcontext() as context:
        context.prec = 12
        rounded = Decimal(value.numerator) / Decimal(value.denominator)
    if rounded == value:
        return str(rounded)
    return ("略低于" if value < rounded else "略高于") + str(rounded)


def parse_caps(caps):
    if len(caps) not in (3, 4):
        raise ValueError("依次提供 H、E、C 和可选的 L")
    values = tuple(number(value) for value in caps)
    if values[0] < 0 or (len(values) == 4 and values[3] < 0):
        raise ValueError("历史分红和分配上限不能为负")
    return values


def gross_dividend(values):
    return max(Fraction(0), min(values))


def validate_stress(base, stress, reason):
    if stress[0] != base[0]:
        raise ValueError("压力测试不能改变历史股息 H")
    if len(stress) < len(base):
        raise ValueError("压力情景需明确复核基准中的分配上限 L")
    if gross_dividend(stress) > gross_dividend(base):
        raise ValueError("压力股息超过基准，请复查压力方向和分配上限")

    # 逐项比较，避免历史股息等最低项掩盖其他假设全部改善。
    higher = [key for key, old, new in zip("ECL", base[1:], stress[1:]) if new > old]
    lower = any(new < old for old, new in zip(base[1:], stress[1:]))
    new_limit_binds = len(stress) > len(base) and stress[3] < gross_dividend(stress[:3])
    if not lower and not new_limit_binds:
        raise ValueError("未见压力来源，E、C、L 均未收紧，请用独立情景复算")
    if higher and not reason:
        raise ValueError(f"{'、'.join(higher)} 改善，复合压力须用 --stress-reason 说明原因")
    return higher


def calculate(caps, price, target, *, deduction=0):
    """约束先按税前比较，综合扣减比例与目标都用百分数，缺行情时仅返回股息和边界。"""
    price = positive(price) if price is not None else None
    rate = positive(target) / 100
    gross = gross_dividend(parse_caps(caps))
    dividend = gross * (1 - deduction_rate(deduction))
    bounds = {limit: dividend * 100 / (rate * limit) for limit, _ in BANDS
              if limit and dividend}
    income = None if price is None else dividend / price
    ratio = None if income is None else income / rate
    if not dividend:
        band = "扣减后实收为零，暂停税后定价" if gross else "无正股息，暂停定价"
    elif ratio is None:
        band = "缺少现价，无法判断当前档位"
    else:
        band = next(label for limit, label in BANDS if ratio * 100 >= limit)
    return dividend, income, ratio, band, bounds


def deduction_rate(value):
    rate = number(value) / 100
    if not 0 <= rate <= 1:
        raise ValueError("综合扣减比例应在 0% 至 100% 之间")
    return rate


def finite_report(args, *, validate_only=False):
    """剩余期按年末收取，残值为最后一年另行收到的普通股净额。"""
    flows = [number(item) for item in args.flows]
    terminal = number(args.terminal) if args.terminal is not None else None
    price = positive(args.price) if args.price is not None else None
    rate = positive(args.discount) / 100 if args.discount is not None else None
    if min(flows) < 0 or (terminal is not None and terminal < 0):
        raise ValueError("每年股息和普通股到期净分配须非负")
    if validate_only:
        return []
    total = sum(flows)
    lines = [f"有限期限 {len(flows)} 年，累计股息 {display(total)}，不套用六档"]
    if price is not None:
        lines.append(f"仅靠股息的本金缺口 {display(max(price - total, 0))}")
    if terminal is None:
        lines.append("到期净分配未知，无法判断最终本金回收，暂停积极动作")
    else:
        total += terminal
        lines.append(f"含到期净分配的名义回收 {display(total)}")
        if price is not None:
            lines.append(f"名义回收减现价 {display(total - price)}")
    if rate is not None:
        present = terminal if terminal is not None else 0
        for flow in reversed(flows):
            present = (present + flow) / (1 + rate)
        label = "仅股息现值" if terminal is None else "含到期净分配的现值"
        lines.append(f"{label} {display(present)}")
        if price is not None:
            lines.append(f"上述现值减现价 {display(present - price)}")
    else:
        lines.append("缺少要求的年总回报率，仅核对名义回收")
    return lines


def allocation_report(values):
    """期间累计利润与分配、两端年度利润及资本均为同币种总额。"""
    profit, ordinary, special, before, after, start, end = map(number, values)
    if min(ordinary, special) < 0:
        raise ValueError("普通和特别分红不能为负")
    capital = end - start
    gain = after - before
    roic = display(gain / capital * 100) + "%" if capital > 0 and start > 0 else "不适用"
    return [f"累计留存 {display(profit - ordinary - special)}，新增投入资本 {display(capital)}，"
            f"年税后经营利润变化 {display(gain)}，增量资本回报率 {roic}"]


def reverse_inputs(args, price, base):
    if price is None or not args.reverse:
        raise ValueError("经营反推需要 --price 和 --reverse")
    payout, buffer, shares = map(number, args.reverse)
    if not (0 <= payout <= 100 and 0 <= buffer <= 100 and shares > 0):
        raise ValueError("长期支付率与缓冲须在 0% 至 100% 之间，股数须为正")
    if (not payout and base[1]) or (buffer == 100 and base[2]):
        raise ValueError("零支付率对应 E 为零，全部缓冲对应 C 为零")
    driver = tuple(map(number, args.driver)) if args.driver else None
    if driver and (driver[0] >= driver[2] or driver[1] == driver[3]):
        raise ValueError("经营指标须递增，两点每股收益不能相等")
    return payout / 100, 1 - buffer / 100, shares, driver


def reverse_report(inputs, required, deduction, cases):
    payout, available, shares, driver = inputs
    line = f"目标收入 {display(required)}/股"
    if deduction == 100:
        return [line + "，扣减后无实收，目标不可达"]
    gross = required * 100 / (100 - deduction)
    lines = [line + f"，需税前股息 {display(gross)}/股"]
    if payout:
        eps = gross / payout
        lines.append(f"需每股收益 {display(eps)}，普通股净利润 {display(eps * shares)}")
        if driver:
            low, first, high, last = driver
            if min(first, last) <= eps <= max(first, last):
                threshold = low + (eps - first) * (high - low) / (last - first)
                sign = "≥" if last > first else "≤"
                lines.append(f"仅盈利约束要求经营指标 {sign}{display(threshold)}（区间内线性插值）")
            else:
                lines.append("区间内盈利均不足" if eps > max(first, last) else "区间内盈利均满足")
    else:
        lines.append("支付率为零，目标不可达")
    if available:
        cash = gross / available
        lines.append(f"缓冲前需现金 {display(cash)}/股，合计 {display(cash * shares)}")
    else:
        lines.append("缓冲为 100%，目标不可达")
    for name, caps in cases:
        gaps = [f"{key} 差 {display(gross - value)}" for key, value in zip("HECL", caps) if value < gross]
        lines.append(f"{name}每股约束 " + ("、".join(gaps) if gaps else "均满足"))
    return lines


def downturn_report(values, stress):
    """固定股本、年末分红。负余额是累计资金差额，后续盈余不能抹去先前断流。"""
    opening, original, buffer, *years = map(number, values)
    width = len(stress) - 1
    count, extra = divmod(len(years), width)
    if extra or not 3 <= count <= 5:
        raise ValueError("低谷须填连续 3 至 5 年的新增现金、E 及与压力情景一致的 L 列")
    if min(opening, original) < 0 or not 0 <= buffer <= 100:
        raise ValueError("期初可用现金和原股息须非负，缓冲须在 0% 至 100% 之间")

    balances = dict.fromkeys(("停派", "维持", "按约束"), opening)
    first_gap = {}
    minimum = balances.copy()
    reduced = suspended = streak = longest = 0
    cumulative = Fraction(0)
    lines = ["低谷逐年测算（每股税前，年末余额不代表年内最低余额）"]
    for year in range(1, count + 1):
        cash, earnings, *limit = years[(year - 1) * width:year * width]
        caps = parse_caps((stress[0], earnings, cash * (1 - buffer / 100), *limit))
        if year == 1 and caps != stress:
            raise ValueError("低谷首年须与 --stress 的盈利、缓冲后现金和分配上限一致")
        dividend = min(original, gross_dividend(caps))
        cumulative += dividend
        reduced += dividend < original
        suspended += dividend == 0 < original
        streak = streak + 1 if dividend < original else 0
        longest = max(longest, streak)
        for key, paid in (("停派", 0), ("维持", original), ("按约束", dividend)):
            balances[key] += cash - paid
            minimum[key] = min(minimum[key], balances[key])
            if balances[key] < 0:
                first_gap.setdefault(key, (year, -balances[key]))
        amounts = "，".join(f"{key} {display(amount)}" for key, amount in balances.items())
        lines.append(f"第{year}年 模型股息 {display(dividend)}，年末 {amounts}")
    lines.append(f"累计模型股息 {display(cumulative)}，较维持少收 {display(count * original - cumulative)}")
    lines.append(f"低于原派息 {reduced} 年，其中停派 {suspended} 年，最长连续少收 {longest} 年")
    lines.append("含期初的年度最低余额 " + "，".join(f"{k} {display(v)}" for k, v in minimum.items()))
    for key, (year, amount) in first_gap.items():
        lines.append(f"{key}首次年末缺口在第{year}年，缺 {display(amount)}，后续仅列假设差额")
    unsafe = "按约束" in first_gap
    if unsafe:
        lines.append("低谷资金缺口未解决，暂停新增，核实偿债及恢复条件")
    return lines, unsafe


def recurring_report(args, blocked, *, validate_only=False):
    base = parse_caps(args.caps)
    cases = [("基准", base)]
    reason = (args.stress_reason or "").strip()
    lines = []
    if args.stress_reason is not None and (not reason or not args.stress):
        raise ValueError("--stress-reason 须与 --stress 一起使用，且说明不能为空")
    if args.stress:
        stress = parse_caps(args.stress)
        higher = validate_stress(base, stress, reason)
        if higher:
            lines.append(f"压力下 {'、'.join(higher)} 改善，请核实抵消因素")
        if reason:
            lines.append(f"压力说明 {reason}")
        cases.append(("压力", stress))

    price = positive(args.price) if args.price is not None else None
    targets = [positive(target) for target in args.target]
    deduction = deduction_rate(args.deduction) * 100 if args.deduction is not None else 0
    reverse = reverse_inputs(args, price, base) if args.reverse or args.driver else None
    unsafe = False
    if args.downturn:
        if not args.stress or len(args.downturn) < 3:
            raise ValueError("低谷需要 --stress 和期初现金、原股息、缓冲及逐年数据")
        timeline, unsafe = downturn_report(args.downturn, stress)
        lines.extend(timeline)
    if validate_only:
        return []
    net = args.deduction is not None
    if net:
        lines.append(f"税后口径，税前股息统一扣减 {display(deduction)}%，目标和边界均按税后")
    else:
        lines.append("税前口径，目标和边界均按税前")
    for target in targets:
        if reverse:
            lines.extend(reverse_report(reverse, price * target / 100, deduction, cases))
        for name, caps in cases:
            dividend, income, ratio, band, bounds = calculate(caps, price, target, deduction=deduction)
            line = f"{name} 目标 {display(target)}% "
            if net:
                line += f"税前每股 {display(gross_dividend(caps))} 税后"
            line += f"每股 {display(dividend)}"
            if income is not None:
                line += f" 股息率 {display(income * 100)}% 达成 {display(ratio * 100)}%"
            if (blocked or unsafe) and ratio is not None and ratio >= 1:
                cause = "低谷资金缺口未解决" if unsafe else "薄弱维度未解除"
                band = f"达到收益门槛，{cause}，暂停新增"
            lines.append(f"{line} 条件结果 {band}")
            if bounds:
                lines.append("边界 " + "  ".join(f"{k}% 对应 {display(p)}" for k, p in bounds.items()))
    return lines


def report(args):
    supplied = getattr(args, "governance", None)
    status = "待核实" if supplied is None else supplied
    if status not in GOVERNANCE:
        raise ValueError("无效的治理审查状态")
    recurring = any((args.caps, args.stress, args.target, args.deduction is not None,
                     args.stress_reason is not None, args.reverse, args.driver, args.downturn))
    finite = any((args.flows, args.terminal is not None, args.discount is not None))
    if recurring and finite:
        raise ValueError("有限期限与持续收息参数不可混用")
    if recurring and not (args.caps and args.target):
        raise ValueError("持续收息需要 --caps 和 --target")
    if finite and not args.flows:
        raise ValueError("有限期限需要 --flows 逐年股息")
    if not recurring and not finite and (args.price is not None or not (args.grades or args.allocation or supplied)):
        raise ValueError("请单独提供 --grades 或提供完整情景参数")
    status, gaps, context = evidence.check(args, number)
    allocation = allocation_report(args.allocation) if args.allocation else []
    if GOVERNANCE[status] == "继续" and any(key not in evidence.BASE + evidence.EXTRA for key in gaps):
        status = "待核实"
    action = GOVERNANCE[status]
    label = "业务资料待核实" if gaps and action == "继续" else action
    lines = [f"治理审查 {status}｜{label}（独立、不计分）",
             "脚本校验检索记录和数学关系，不证明已访问原文或事实无误"]
    if context:
        lines.append(context)
    if gaps:
        lines.append("核查未通过，本次复算暂停：" + "、".join(gaps))
    if supplied is None:
        lines.append("未提供 --governance，请先按 topics/governance.md 核查")
    if action != "继续" or gaps:
        # 前置审查未通过仍校验输入，不形成评分或任何模型的定价结果。
        if args.grades:
            validate_grades(args.grades)
        if finite:
            finite_report(args, validate_only=True)
        elif recurring:
            recurring_report(args, False, validate_only=True)
        if action == "排除":
            lines.append("排除出长期收息候选，已有持仓优先评估退出")
        else:
            lines.append("暂停新增，列明核实要求与复查条件")
        return lines
    if status == "关注":
        lines.append("列明剩余风险、恶化信号及复查日")
    lines.extend(allocation)
    blocked = False
    rating = None
    if args.grades:
        parts, total, rating = score(args.grades)
        lines.append(f"四维 {parts} 合计 {total:g} 评级 {rating}")
        blocked = any(part * 100 < sum(row) * 60 for part, row in zip(parts, WEIGHTS))

    # 低评级只限制定价，仍须验证同批传入的全部数值与情景约束。
    restricted = rating in ("C", "D")
    if blocked and not restricted:
        lines.append("存在薄弱维度，暂停积极动作")
    if finite:
        lines.extend(finite_report(args, validate_only=restricted))
    elif recurring:
        lines.extend(recurring_report(args, blocked, validate_only=restricted))
    if restricted:
        lines.append("排除出收息候选" if rating == "D" else "观察，暂停定价")
    return lines


CLI_GUIDE = """输入约定
  在本专项目录运行。每个选项只写一次，多个目标同列在 --target 后
  先按 topics/governance.md 核查，--governance 只传审查结论，不能用示例代替核查
  未传按待核实处理。否决、高风险或待核实均停止评分和定价，仍校验传入参数
  每次先按 topics/evidence.md 联网，填写本轮记录。缺项时只复算证据齐全的独立项目
  --security 须与记录的市场、代码、股类一致，--evidence - 从标准输入读取 JSON
  支持十进制数、科学计数法和整数分数（如 60/7、-7/25）
  数字最多 100 个字符，指数绝对值不超过 100，不含下划线或百分号
  非法输入、重复选项或无效压力情景以退出码 2 结束，不输出部分结果

评分与定价
  --grades 按 topics/quality.md 评分表顺序填四组，缺项时省略整组参数
  C、D 评级仍校验随附输入，保留质量分析，停止定价
  --caps 和 --stress 按税前历史意愿 H、盈利能力 E、现金能力 C、可选上限 L 输入
  压力情景保持 H 不变，保留已有 L。部分约束改善须给 --stress-reason
  抵消因素需另附证据。税后目标用 --deduction 输入统一扣减比例，不能预先扣税
  --allocation 用累计普通股利润、普通分红、特别分红、两端年税后经营利润、两端投入资本
  --reverse 需现价，股数单位决定总额单位。--driver 仅在给定区间反推盈利门槛
  --downturn 首年与 --stress 对齐，逐年填偿债后分红前新增现金、E，有 L 时每年加填 L
  --flows 与持续收息参数不能混用。有限期限的税费逐笔预先处理，折现率保持同口径

算例（使用虚拟参数。以下命令需另传 --security 市场:代码:股类 --evidence 本轮记录.json）
  # 独立评分
  python3 -B scripts/verify.py --governance 正常 --grades 221 222 221 212
  # 无行情边界
  python3 -B scripts/verify.py --governance 正常 --caps 0.60 0.60 0.80 --target 5
  # 基准与压力
  python3 -B scripts/verify.py --governance 正常 --grades 221 222 221 212 --caps 0.60 0.60 0.80 --stress 0.60 0.42 0.44 --price 9.8 --target 5 6 --reverse 60 20 10000 --driver 80 .7 100 1
  # 留存与增量回报
  python3 -B scripts/verify.py --governance 正常 --allocation 5 3 0 1.12 1.12 7 7
  # 连续低谷
  python3 -B scripts/verify.py --governance 正常 --caps .6 .6 .8 --stress .6 .42 .44 --target 5 --downturn 1.2 .6 20 .55 .42 -.35 .3 -.35 .3
  # 提高现金缓冲
  python3 -B scripts/verify.py --governance 正常 --caps 0.60 0.60 0.70 --stress 0.60 0.42 0.385 --price 9.8 --target 5
  # 有限期限
  python3 -B scripts/verify.py --governance 正常 --flows 0.8 0.8 0.8 0.8 0.8 0.8 0.8 0.8 --terminal 0 --discount 5 --price 10
  # 税后收入
  python3 -B scripts/verify.py --governance 正常 --caps 0.60 0.60 0.80 --price 9.8 --target 5 --deduction 20
"""


def main():
    parser = DividendParser(
        description=__doc__, allow_abbrev=False, epilog=CLI_GUIDE,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    add = partial(parser.add_argument, action=StoreOnce)
    add("--security", help="市场:代码:股类")
    add("--evidence", help="本轮联网核查记录的 JSON 文件路径")
    add("--governance", choices=tuple(GOVERNANCE), help="已核查的治理状态，未提供按待核实处理")
    add("--grades", nargs=4, help="四组子项，2 满分、1 半分、0 零分")
    add("--price", help="现价，缺少时省略")
    add("--caps", nargs="+", help="持续收息税前 H E C [L]")
    add("--stress", nargs="+", help="压力情景税前 H E C [L]")
    add("--stress-reason", help="部分约束逆势改善时，说明抵消压力的原因")
    add("--target", nargs="+", help="一次列出目标股息率百分数，如 5 6，默认税前")
    add("--deduction", help="按税后目标计算时填统一扣减百分数，仅用于持续收息")
    add("--allocation", nargs=7, metavar="总额", help="累计利润及两类分红、两端利润和资本")
    add("--reverse", nargs=3, metavar=("支付率%", "缓冲%", "股数"), help="反推现价所需盈利与现金")
    add("--driver", nargs=4, metavar=("低值", "对应EPS", "高值", "对应EPS"), help="仅与 --reverse 同用")
    add("--downturn", nargs="+", metavar="数值", help="期初现金 原股息 缓冲百分数 随后连续三至五年")
    add("--flows", nargs="+", help="有限期限逐年年末股息，零股息年份也需填入")
    add("--terminal", help="末年另付的到期净分配，未知则省略")
    add("--discount", help="有限期限要求的年总回报率百分数")
    try:
        print("\n".join(report(parser.parse_args())))
    except ValueError as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
