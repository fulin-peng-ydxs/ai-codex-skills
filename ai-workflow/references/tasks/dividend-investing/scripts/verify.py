"""复算长期收息分析中的分数与条件价格，输入金额须已统一到每股同币种。"""

import argparse
from fractions import Fraction


WEIGHTS = ((10, 10, 10), (10, 10, 5), (8, 6, 6), (10, 8, 7))
BANDS = (
    (140, "重点加仓候选"),
    (120, "加仓候选"),
    (100, "建仓候选"),
    (80, "持有收息"),
    (60, "减仓观察"),
    (0, "评估换仓"),
)


def score(grades):
    if len(grades) != len(WEIGHTS):
        raise ValueError("需四组完整评分")
    parts = []
    for group, weights in zip(grades, WEIGHTS):
        if len(group) != len(weights) or not set(group) <= set("012"):
            raise ValueError("每组按表格顺序填三个数字，仅接受 2、1、0")
        parts.append(sum(int(g) * w for g, w in zip(group, weights)) / 2)
    total = sum(parts)
    rating = "SABCD"[sum(total < line for line in (90, 80, 70, 60))]
    return parts, total, rating


def calculate(caps, price, target):
    """target 输入百分数，例如 5 表示 5%。用有理数比较，避免舍入改变档位。"""
    if len(caps) not in (3, 4):
        raise ValueError("依次提供 H、E、C 和可选的 L")
    values = [Fraction(value) for value in caps]
    price = Fraction(price)
    rate = Fraction(target) / 100
    if price <= 0 or rate <= 0 or values[0] < 0 or (len(values) == 4 and values[3] < 0):
        raise ValueError("价格与目标收益率须为正，历史分红和分配上限不能为负")
    dividend = max(Fraction(0), min(values))
    ratio = dividend / (price * rate)
    if not dividend:
        return dividend, dividend / price, ratio, "无正股息，暂停定价", {}
    band = next(label for limit, label in BANDS if ratio * 100 >= limit)
    bounds = {limit: dividend * 100 / (rate * limit) for limit, _ in BANDS if limit}
    return dividend, dividend / price, ratio, band, bounds


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--grades", nargs=4, help="四组子项，2 满分、1 半分、0 零分")
    parser.add_argument("--caps", nargs="+", required=True, help="H E C [L]，均为每股金额")
    parser.add_argument("--stress", nargs="+", help="压力情景 H E C [L]")
    parser.add_argument("--price", required=True, help="现价")
    parser.add_argument("--target", nargs="+", required=True, help="目标股息率百分数，如 5 6")
    args = parser.parse_args()
    try:
        print("仅复算数学关系，未检查原始证据、行业适用性和否决项")
        if args.grades:
            parts, total, rating = score(args.grades)
            print(f"四维 {parts} 合计 {total:g} 评级 {rating}")
            if total < 70:
                print("低于 70 分，暂停定价")
                return
            if any(part < sum(row) * 0.6 for part, row in zip(parts, WEIGHTS)):
                print("存在薄弱维度，暂停积极动作")
        for target in args.target:
            for name, caps in (("基准", args.caps), ("压力", args.stress)):
                if caps is None:
                    continue
                d, y, ratio, band, bounds = calculate(caps, args.price, target)
                print(f"{name} 目标 {target}% 每股 {float(d):.6g} 股息率 {float(y):.3%} "
                      f"达成 {float(ratio):.3%} 条件档位 {band}")
                if bounds:
                    print("边界约为", "  ".join(f"{k}%={float(p):.6f}" for k, p in bounds.items()))
    except (ValueError, ZeroDivisionError, OverflowError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
