"""判断卡的字段读取与断言。只解析约定的业务字段。"""

import re
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SYMBOLS = str.maketrans("％＝＜＞／＋－", "%=<>/+-")
SUPERSCRIPTS = str.maketrans("⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹", "-+0123456789")
RELATIONS = {
    "低于": "<", "小于": "<", "高于": ">", "大于": ">", "等于": "=", "相等": "=",
    "不低于": "≥", "不小于": "≥", "不高于": "≤", "不大于": "≤", "<=": "≤", ">=": "≥",
}


def comparison(text):
    """只识别完整比较条件。复合条件按关系组合判断，无法识别的限定语不能被忽略。"""
    text = "".join(text.translate(SYMBOLS).split())
    parts = re.split("[或、]", text)
    signs = [RELATIONS.get(p, p) for p in parts]
    if len(signs) == 2:
        if set(signs) == {"<", "="}:
            return "≤"
        if set(signs) == {">", "="}:
            return "≥"
    if len(signs) != 1:
        return None
    if text.startswith("严格"):
        sign = RELATIONS.get(text[2:], text[2:])
        return sign if sign in ("<", ">") else None
    return signs[0] if signs[0] in ("<", ">", "=", "≤", "≥") else None


class CardAssertions:
    def assert_condition(self, text, expected):
        """先验证数值前的完整条件，再交给数值和单位断言。单点取值不能代替区间。"""
        number = re.search(r"[0-9]", text)
        self.assertIsNotNone(number, text)
        prefix = text[:number.start()].strip()
        relation = "=" if prefix in ("取", "提至", "为") else comparison(prefix)
        self.assertEqual(relation, expected, text)
        return text[number.start():]

    def table(self, document, *columns, section=None):
        """按列名取表，允许移动章节、调整列顺序和对齐空格。"""
        text = self.card_section(section) if section else (ROOT / document).read_text(encoding="utf-8").translate(SYMBOLS)
        tables = re.findall(r"(?:^[ \t]*\|[^\n]+\|[ \t]*(?:\n|$)){2,}", text, re.MULTILINE)
        found = []
        for table in tables:
            header, _, *rows = [[c.strip() for c in line.strip().strip("|").split("|")]
                                for line in table.splitlines()]
            if not set(columns).issubset(header):
                continue
            self.assertEqual(len(set(header)), len(header))
            self.assertTrue(rows)
            self.assertTrue(all(len(row) == len(header) for row in rows))
            found.append([tuple(row[header.index(c)] for c in columns) for row in rows])
        self.assertEqual(len(found), 1, (document, columns))
        return found[0]

    def card_section(self, name):
        text = (ROOT / "templates/card.md").read_text(encoding="utf-8").translate(SYMBOLS)
        sections = re.split(r"^##\s+", text, flags=re.MULTILINE)
        matches = [section for section in sections if section.splitlines()[0].strip() == name]
        self.assertEqual(len(matches), 1, name)
        return matches[0]

    def assert_math(self, text, *expected, strict=False, per_share=False):
        """逐项核对操作数、符号和单位。纯数值表格单元不允许残留文字。"""
        clean = text.replace("**", "").translate(SYMBOLS).translate(str.maketrans("−×÷", "-*/"))
        clean = re.sub(r"[⁻⁺⁰¹²³⁴⁵⁶⁷⁸⁹]+", lambda m: "^" + m[0].translate(SUPERSCRIPTS), clean)
        if per_share:
            clean = clean.replace("元/股", "元")
        # 在每股字段中可省略“/股”，不得省略量级。
        pattern = r"[0-9]+(?:\.[0-9]+)?|(?<=[0-9])\s*[万亿千]?(?:元(?:/股)?|倍)|[+*/%^=≈→<>≤≥()\-]"
        matches = re.finditer(pattern, clean)
        if strict:
            self.assertFalse(re.sub(pattern, "", clean).strip(), text)
        fields = [Fraction(m[0]) if m[0][0].isdigit() else m[0].strip() for m in matches]
        # 并列金额可共用末尾单位，首项若标注也必须为元。
        if "元?" in expected:
            index = expected.index("元?")
            expected = (*expected[:index], *expected[index + 1:])
            if fields[index:index + 1] == ["元"]:
                fields.pop(index)
        self.assertEqual(fields, list(expected), text)

    @staticmethod
    def clauses(text):
        # 句号、逗号及换行都可分隔业务字段。小数点保留在数值中。
        text = text.replace("**", "").replace("％", "%")
        return [c.strip() for c in re.split(r"[，。；,;\n]", text) if c.strip()]

    def field_line(self, section, *markers):
        lines = [line for line in section.splitlines()
                 if not line.lstrip().startswith("|") and all(key in line for key in markers)]
        self.assertEqual(len(lines), 1, f"应有一行包含字段 {markers}，实际找到 {len(lines)} 行")
        return lines[0]

    def dimension(self, name):
        rows = self.table("templates/card.md", "维度与得分", "一句话判断", "关键数字〔证据编号〕",
                          "什么会改变判断", section="持续经营示例")
        matches = [row[1:] for row in rows if row[0].startswith(name)]
        self.assertEqual(len(matches), 1, name)
        decision, evidence, change = matches[0]
        return decision, evidence.split("〔")[0], change

    def assert_band(self, text, field, expected):
        # 只取情景或关系词引出的档位，后续行动说明不参与判断。
        relation = r"\s*(?:仍|已)?(?:为|属(?:于)?|转为|继续|进入)?\s*[:：]?\s*"
        values = []
        for clause in self.clauses(text):
            match = re.fullmatch(field + relation + r"(.+)", clause)
            if match:
                values.append(match[1].strip())
        aliases = {"持有": "持有收息", "建仓": "建仓候选"}
        self.assertEqual([aliases.get(v, v) for v in values], [expected], text)

    def assert_scenarios(self, text, base, stress):
        # 只读两项模型字段。两者之后的行动解释可再次提及情景。
        fields = {}
        for clause in self.clauses(text):
            for name in ("基准", "压力"):
                if clause.startswith(name):
                    self.assertNotIn(name, fields, text)
                    fields[name] = clause
            if len(fields) == 2:
                break
        self.assertCountEqual(fields, ["基准", "压力"], text)
        for name, expected in (("基准", base), ("压力", stress)):
            self.assert_band(fields[name], name + r"(?:情景)?(?:下)?", expected)

    def assumption(self, field):
        rows = self.table("templates/card.md", "单独改变的假设", "判断变化")
        matches = [row for row in rows if field in row[0]]
        self.assertEqual(len(matches), 1, field)
        return matches[0]
