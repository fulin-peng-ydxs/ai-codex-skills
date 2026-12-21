import importlib.util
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
