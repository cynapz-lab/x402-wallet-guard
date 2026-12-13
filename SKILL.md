---
name: x402-wallet-guard
description: Screen an Ethereum or Base wallet, trace its outgoing funds, and arm a Base wallet-activity webhook using WalletDNA, Tracer, and PingBox. Zero API keys; paid per call in Base or Solana USDC via x402 ($0.05 per wallet at default tiers).
---

# x402 Wallet Guard: Fingerprint → Trace → Watch

## When to use

- The user or task asks to check, screen, profile, or monitor an Ethereum or Base wallet (`0x` + 40 hex).
- You need to know what kind of actor a wallet behaves like, where its funds went, and to be alerted if it moves again.
- Do **not** use for identity claims, AML certification, legal conclusions, or fund recovery. Results are behavioral heuristics and cited list matches.

## Before spending

Run the free demo first if available: `node examples/wallet-guard.mjs --demo` or `python3 examples/wallet_guard.py --demo`. It costs nothing and shows the live prices.

Payment: each paid call returns `HTTP 402` + base64 `PAYMENT-REQUIRED` (x402 v2). Pay with an x402 client (e.g. `@x402/fetch` + `@x402/evm`, or Python `x402[httpx,evm]`) and retry with `PAYMENT-SIGNATURE`. Never ask for or print private keys.

## The loop

### 1. Fingerprint — WalletDNA `$0.01`

`POST https://walletdna.cynapzstudios.workers.dev/v1/dna/quick`

```json
{ "address": "0x...", "chain": "base" }
```

- `chain`: `ethereum` | `base` (default `ethereum`).
- Read `actor_signals.primary_signal`, `actor_signals.bot_likelihood`, `sample_window.tx_count`, `activity_profile.wallet_age_days`, `top_contracts`, `is_contract`.
- Need funding origin, tokens, protocols, 30d/90d flows? Use `POST /v1/dna/deep` (`$0.03`) with the same body.

### 2. Trace — Tracer `$0.01` (standard)

`POST https://agent-tracer-plum.vercel.app/v1/trace`

```json
{ "chain": "base", "start": { "type": "address", "address": "0x..." }, "mode": "standard", "include_summary": true }
```

- `mode`: `standard` `$0.01` | `follow_the_money` `$0.02` | `deep` `$0.05`.
- Read `hops_used`, `stopped_reason`, `nodes` (with `flags`), `edges`, `summary`.
- Free preview: `POST /v1/demo/trace` (same body, 1 hop / 5 addresses).

### 3. Watch — PingBox `$0.03` (72h_15m)

`POST https://pingbox.cynapzstudios.workers.dev/v1/tripwires`

```json
{
  "tier": "72h_15m",
  "trigger": { "type": "wallet_activity", "chain": "base", "address": "0x...", "watch_mode": "any" },
  "callback_url": "https://your-public-https-endpoint/wallet-guard"
}
```

- `trigger.chain` for `wallet_activity`: `base` | `solana` only (not Ethereum). For an Ethereum wallet, fingerprint and trace on Ethereum, then watch the same `0x` address on Base, or skip this step.
- `wallet_activity` tiers: `72h_15m` `$0.03` | `pack_3d` `$0.05` | `pack_7d` `$0.10`.
- `watch_mode`: `any` | `balance_change` | `new_tx` | `transfer_spike` (`transfer_spike` needs `min_delta`).
- Provide exactly one of `callback_url`, `inbox_id`, or `inbox_hook_token`. No webhook endpoint? Create a PingBox inbox first (`POST /v1/inbox`, `$0.005`) and pass its `inbox_id`.
- Save `id`, `manage_token`, `webhook_secret` from the `201` response (returned once). Poll free: `GET /v1/tripwires/{id}` with `Authorization: Bearer <manage_token>`.

## Report back

Summarize: primary actor signal and key scores; where funds went and any cited flags; the watch id, tier, and expiry. Include payment receipts if available. State the total spent (default `$0.05` USDC).

## More tools

Fleet index: https://cynapz-fleet.cynapzstudios.workers.dev/llms.txt
