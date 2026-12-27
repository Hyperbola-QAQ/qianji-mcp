"""Compare two reduced get_bill_statistics responses from stdin. No I/O to MCP."""
import json
import sys
from decimal import Decimal, DecimalException, ROUND_HALF_UP


def number(value):
    if isinstance(value, bool) or not isinstance(value, (Decimal, int, str)):
        raise ValueError
    n = Decimal(value)
    if not n.is_finite() or n.adjusted() > 18 or n.as_tuple().exponent < -20:
        raise ValueError
    return n


def display(n):
    if n is None:
        return None
    n = n.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return str(n if n else abs(n))


def metrics(record):
    summary = record["summary"]
    income = number(summary["totalIncome"])
    spend = number(summary["totalSpend"])
    balance = number(summary["balance"])
    count = record["counts"]["spendItemCount"]
    if min(income, spend) < 0 or type(count) is not int or not 0 <= count <= 2**53:
        raise ValueError
    if display(income - spend) != display(balance) or (count == 0 and spend > 0):
        raise ValueError
    return {
        "income": income,
        "spend": spend,
        "balance": balance,
        "spendItems": count,
        "spendPerItem": spend / count if count else None,
        "balanceRatePct": 100 * balance / income if income else None,
    }


def compare(records):
    previous, current = records
    currency = previous["currency"]
    if not isinstance(currency, str) or not currency.strip() or currency != current["currency"]:
        raise ValueError
    a, b = metrics(previous), metrics(current)
    output = {"currency": currency}
    for key, old in a.items():
        new = b[key]
        delta = new - old if old is not None and new is not None else None
        fmt = int if key == "spendItems" else display
        row = {"previous": fmt(old), "current": fmt(new)}
        if key == "balanceRatePct":
            row["deltaPoints"] = display(delta)
        else:
            row["delta"] = fmt(delta) if delta is not None else None
            if key != "balance":
                row["changePct"] = display(Decimal(100) * delta / old if delta is not None and old else None)
        output[key] = row
    return output


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin, parse_float=Decimal)
        print(json.dumps(compare(data), ensure_ascii=False, indent=2))
    except (ValueError, TypeError, KeyError, DecimalException, RecursionError):
        sys.exit("需要两期同币种、收支结余相符的精简汇总及非负整数 spendItemCount。")
