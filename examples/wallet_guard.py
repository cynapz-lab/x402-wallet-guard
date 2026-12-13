#!/usr/bin/env python3
"""x402 Wallet Guard: Fingerprint (WalletDNA) -> Trace (Tracer) -> Watch (PingBox).

  python3 examples/wallet_guard.py --demo     free: Tracer demo trace + live 402 quotes (default)
  python3 examples/wallet_guard.py --live     paid: full 3-step run, needs EVM_PRIVATE_KEY

Demo mode uses only the Python standard library (urllib). Live mode needs:
  pip install "x402[httpx,evm]"

Options: --address 0x...  --chain base|ethereum  --tier 72h_15m|pack_3d|pack_7d
         --watch-mode any|balance_change|new_tx|transfer_spike  --callback https://...  --json
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request

SERVICES = {
    "walletdna": "https://walletdna.cynapzstudios.workers.dev",
    "tracer": "https://agent-tracer-plum.vercel.app",
    "pingbox": "https://pingbox.cynapzstudios.workers.dev",
}
DEFAULT_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"  # vitalik.eth (public)
WATCH_TIERS = {"72h_15m": 0.03, "pack_3d": 0.05, "pack_7d": 0.10}
WATCH_MODES = ["any", "balance_change", "new_tx", "transfer_spike"]
TIMEOUT = 60


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="x402 Wallet Guard")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--demo", action="store_true", help="free run (default)")
    mode.add_argument("--live", action="store_true", help="paid run, needs EVM_PRIVATE_KEY")
    p.add_argument("--address", default=os.environ.get("WALLET_ADDRESS", DEFAULT_ADDRESS))
    p.add_argument("--chain", default=os.environ.get("CHAIN", "base"), choices=["base", "ethereum"])
    p.add_argument("--tier", default="72h_15m", choices=sorted(WATCH_TIERS))
    p.add_argument("--watch-mode", default="any", choices=WATCH_MODES)
    p.add_argument("--callback", default=os.environ.get("CALLBACK_URL", "https://example.com/wallet-guard-hook"))
    p.add_argument("--json", action="store_true")
    o = p.parse_args(argv)
    if not re.fullmatch(r"0x[0-9a-fA-F]{40}", o.address):
        p.error("--address must be 0x followed by 40 hex characters")
    if not o.callback.startswith("https://"):
        p.error("--callback must be a public https URL")
    return o


def build_requests(o):
    """Exact request bodies from each service's live /openapi.json (and PingBox trigger rules)."""
    return {
        "dna": {"address": o.address, "chain": o.chain},
        "trace": {
            "chain": o.chain,
            "start": {"type": "address", "address": o.address},
            "mode": "standard",
            "include_summary": True,
        },
        # PingBox wallet_activity watches Base (or Solana) only, so the watch is always on Base.
        "watch": {
            "tier": o.tier,
            "trigger": {"type": "wallet_activity", "chain": "base", "address": o.address, "watch_mode": o.watch_mode},
            "callback_url": o.callback,
        },
    }


def post_json(url, body):
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        method="POST",
        headers={"content-type": "application/json", "accept": "application/json", "user-agent": "x402-wallet-guard/0.1"},
    )
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            status, headers, text = r.status, r.headers, r.read().decode()
    except urllib.error.HTTPError as e:  # 402 / 4xx land here
        status, headers, text = e.code, e.headers, e.read().decode()
    try:
        data = json.loads(text) if text else None
    except json.JSONDecodeError:
        data = {"raw": text[:500]}
    return status, headers, data


def quote_from_402(step, status, headers, data):
    if status != 402:
        raise RuntimeError(f"{step}: expected HTTP 402 quote, got {status}: {json.dumps(data)[:300]}")
    pr = None
    h = headers.get("payment-required")
    if h:
        pr = json.loads(base64.b64decode(h))
    elif isinstance(data, dict) and isinstance(data.get("accepts"), list):
        pr = data
    if not pr:
        raise RuntimeError(f"{step}: 402 without decodable payment requirements")
    accepts = [
        {"network": a.get("network"), "amount_usdc": int(a["amount"]) / 1e6, "asset": a.get("asset"), "payTo": a.get("payTo")}
        for a in pr.get("accepts", [])
    ]
    return {"step": step, "x402Version": pr.get("x402Version"), "description": (pr.get("resource") or {}).get("description"), "accepts": accepts}


def print_quote(q):
    print(f"  {q['step']}: HTTP 402 (x402 v{q['x402Version']}) - {q['description'] or ''}")
    for a in q["accepts"]:
        print(f"    - ${a['amount_usdc']:.3f} USDC on {a['network']}  payTo {a['payTo']}")


def base_amount(q):
    return next((a["amount_usdc"] for a in q["accepts"] if a["network"] == "eip155:8453"), float("nan"))


def run_demo(o):
    req = build_requests(o)
    print(f"x402 Wallet Guard - DEMO (free, no wallet, no payment)\nWallet: {o.address}  chain: {o.chain}\n")

    print("Step 1/3  WalletDNA POST /v1/dna/quick - live payment quote")
    print(f"  request: {json.dumps(req['dna'], separators=(',', ':'))}")
    dna_q = quote_from_402("WalletDNA", *post_json(f"{SERVICES['walletdna']}/v1/dna/quick", req["dna"]))
    print_quote(dna_q)

    print("\nStep 2/3  Tracer POST /v1/demo/trace - free capped trace (1 hop, 5 addresses)")
    print(f"  request: {json.dumps(req['trace'], separators=(',', ':'))}")
    status, _, t = post_json(f"{SERVICES['tracer']}/v1/demo/trace", req["trace"])
    if status != 200:
        raise RuntimeError(f"Tracer demo: HTTP {status}: {json.dumps(t)[:300]}")
    print(f"  HTTP 200  hops_used={t.get('hops_used')}  stopped_reason={t.get('stopped_reason')}  nodes={len(t.get('nodes') or [])}  edges={len(t.get('edges') or [])}")
    if t.get("summary"):
        print(f"  summary: {t['summary']}")
    tr_q = quote_from_402("Tracer", *post_json(f"{SERVICES['tracer']}/v1/trace", req["trace"]))
    print_quote({**tr_q, "step": "Tracer paid /v1/trace quote"})

    print("\nStep 3/3  PingBox POST /v1/tripwires (wallet_activity) - live payment quote")
    print(f"  request: {json.dumps(req['watch'], separators=(',', ':'))}")
    w_q = quote_from_402("PingBox", *post_json(f"{SERVICES['pingbox']}/v1/tripwires", req["watch"]))
    print_quote(w_q)

    total = base_amount(dna_q) + base_amount(tr_q) + base_amount(w_q)
    print(f"\nLive run cost on Base USDC: ${base_amount(dna_q):.3f} + ${base_amount(tr_q):.3f} + ${base_amount(w_q):.3f} = ${total:.3f}")
    print("Nothing was paid and no watch was created. Run with --live and EVM_PRIVATE_KEY to execute.")
    if o.json:
        print(json.dumps({"mode": "demo", "dnaQuote": dna_q, "tracer_demo": t, "tracerQuote": tr_q, "watchQuote": w_q, "total_usdc": total}, indent=2))


async def run_live(o):
    key = os.environ.get("EVM_PRIVATE_KEY")
    if not key:
        raise RuntimeError("--live needs EVM_PRIVATE_KEY (a Base wallet holding a little USDC). Use --demo for a free run.")
    try:
        from eth_account import Account
        from x402 import x402Client
        from x402.http.clients import x402HttpxClient
        from x402.mechanisms.evm.exact import register_exact_evm_client
        from x402.mechanisms.evm.signers import EthAccountSigner
    except ImportError as e:
        raise RuntimeError('Live mode needs: pip install "x402[httpx,evm]"') from e

    account = Account.from_key(key)
    client = x402Client()
    register_exact_evm_client(client, EthAccountSigner(account))
    req = build_requests(o)
    print(f"x402 Wallet Guard - LIVE (pays Base USDC via x402)\nPayer: {account.address}\nWallet: {o.address}  chain: {o.chain}\n")

    async def paid(step, url, body, ok):
        r = await http.post(url, json=body, headers={"accept": "application/json"})
        if r.status_code not in ok:
            raise RuntimeError(f"{step}: HTTP {r.status_code}: {r.text[:400]}")
        receipt = None
        if r.headers.get("payment-response"):
            try:
                receipt = json.loads(base64.b64decode(r.headers["payment-response"]))
            except Exception:
                pass
        return r.json(), receipt

    async with x402HttpxClient(client, timeout=TIMEOUT) as http:
        print("Step 1/3  WalletDNA fingerprint...")
        d, dna_receipt = await paid("WalletDNA", f"{SERVICES['walletdna']}/v1/dna/quick", req["dna"], (200,))
        sig = d.get("actor_signals") or {}
        print(f"  tier={d.get('tier')}  primary_signal={sig.get('primary_signal')}  bot_likelihood={sig.get('bot_likelihood')}  txs={(d.get('sample_window') or {}).get('tx_count')}  is_contract={d.get('is_contract')}")

        print("Step 2/3  Tracer forward trace...")
        t, tr_receipt = await paid("Tracer", f"{SERVICES['tracer']}/v1/trace", req["trace"], (200,))
        print(f"  hops_used={t.get('hops_used')}  stopped_reason={t.get('stopped_reason')}  nodes={len(t.get('nodes') or [])}  edges={len(t.get('edges') or [])}")
        if t.get("summary"):
            print(f"  summary: {t['summary']}")

        print("Step 3/3  PingBox wallet_activity watch (Base)...")
        w, w_receipt = await paid("PingBox", f"{SERVICES['pingbox']}/v1/tripwires", req["watch"], (200, 201))
        print(f"  id={w.get('id')}  status={w.get('status')}  tier={w.get('tier')}  interval_seconds={w.get('interval_seconds')}  expires_at={w.get('expires_at')}")
        print("  Save manage_token and webhook_secret from the JSON below: they are returned once.")

    print("\n" + json.dumps({
        "wallet": o.address, "chain": o.chain, "fingerprint": d, "trace": t, "watch": w,
        "payments": {"walletdna": dna_receipt, "tracer": tr_receipt, "pingbox": w_receipt},
    }, indent=2))


def main():
    o = parse_args()
    try:
        if o.live:
            asyncio.run(run_live(o))
        else:
            run_demo(o)
    except Exception as e:  # noqa: BLE001
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
