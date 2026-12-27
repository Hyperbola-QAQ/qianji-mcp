"""Run with python3 -B test/compare_test.py (standard library only)."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "skills/qianji/scripts/compare.py"


def period(income, spend, balance, count, currency="CNY"):
    return dict(currency=currency, summary=dict(totalIncome=income, totalSpend=spend,
                balance=balance), counts=dict(spendItemCount=count))


def run(*data):
    return subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True,
                          text=True, input=json.dumps(data), timeout=5)


class Comparison(unittest.TestCase):
    def test_decimal_comparison(self):
        response = run(period(100, 39.99, 60.01, 2), period(90, 94.5, -4.5, 3))
        result = json.loads(response.stdout)
        self.assertEqual(result["spend"]["delta"], "54.51")
        self.assertEqual(result["spendItems"]["changePct"], "50.00")
        self.assertEqual(result["spendPerItem"]["previous"], "20.00")
        self.assertEqual(result["spendPerItem"]["delta"], "11.51")
        self.assertEqual(result["balanceRatePct"]["deltaPoints"], "-65.01")

    def test_zero_denominators(self):
        result = json.loads(run(period(0, 0, 0, 0), period(1, 1, 0, 1)).stdout)
        self.assertIsNone(result["spend"]["changePct"])
        self.assertIsNone(result["spendPerItem"]["delta"])
        self.assertIsNone(result["balanceRatePct"]["deltaPoints"])

    def test_malformed_or_different_currency(self):
        for bad in [period(1, 1, 0, 1, "USD"), period(0, 1, 0, 1), period(1, 1, 0, 0),
                    period(1, 1, 0, True), period("NaN", 0, 0, 1), {"private": "sensitive data"}]:
            response = run(period(0, 0, 0, 0), bad)
            self.assertNotEqual(response.returncode, 0)
            self.assertEqual(response.stdout, "")
            self.assertNotIn("sensitive data", response.stderr)


if __name__ == "__main__":
    unittest.main()
