"""OCI public-list-price estimates verified 2026-09-30, not an invoice.

https://www.oracle.com/cloud/price-list/ (rendered USD prices).
This pilot supports only small-context requests (<16K input tokens). Missing
cache usage, inconsistent totals, or an unknown service tier produce no estimate.
"""
from decimal import Decimal

PRICE_CARD = "oci-grok46-grok47-usd-20260930"


def estimate(row):
    if row.get("provider_call") is False:
        return {"cost_usd": 0, "cost_basis": "no_provider_call"}
    if row.get("model") not in {"xai.grok-4.6", "xai.grok-4.7"}:
        return {"cost_usd": None, "cost_basis": "unsupported_model"}
    usage = row.get("usage") or {}
    inp, out, cached, total = (usage.get(k) for k in ("input_tokens", "output_tokens", "cached_input_tokens", "total_tokens"))
    if not all(type(n) is int and 0 <= n < 2**63 for n in (inp, out, cached, total)) or cached > inp or total != inp + out or inp >= 16000:
        return {"cost_usd": None, "cost_basis": "missing_or_unsupported_usage"}
    tier = row.get("service_tier", "unknown")
    if tier in {"default", "standard"}:
        rates = ("2", "0.5", "6")
    elif tier == "priority":
        rates = ("4", "1", "12")
    else:
        return {"cost_usd": None, "cost_basis": "unknown_service_tier"}
    a, b, c = map(Decimal, rates)
    value = (Decimal(inp - cached) * a + Decimal(cached) * b + Decimal(out) * c) / Decimal(1000000)
    return {"cost_usd": float(value), "cost_basis": "oci_public_list_price_estimate", "price_card": PRICE_CARD}
