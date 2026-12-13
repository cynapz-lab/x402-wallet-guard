# x402 Wallet Guard

**Autonomous Wallet Guard: Fingerprint → Trace → Watch**

Screen any Ethereum or Base wallet, trace where its funds went, and arm a 72h–7d live activity webhook on Base — in one agent workflow with **zero API keys**, paid per call in Base or Solana USDC via [x402](https://www.x402.org).

Three small pay-per-call tools from the [Cynapz Agent Tool Fleet](https://cynapz-fleet.cynapzstudios.workers.dev/llms.txt):

| Step | Tool | Endpoint | What you get | Price (USDC) |
|---|---|---|---|---|
| 1. Fingerprint | [WalletDNA](https://walletdna.cynapzstudios.workers.dev/llms.txt) | `POST /v1/dna/quick` | Behavioral fingerprint: actor signals, UTC activity heatmap, wallet age, cadence, gas behavior, top contracts (last 200 txs / 30 days) | `$0.01` |
| 2. Trace | [Tracer](https://agent-tracer-plum.vercel.app/llms.txt) | `POST /v1/trace` (`mode: "standard"`) | Hop-capped forward fund-flow graph with cited OFAC SDN / bridge / CEX / mixer list matches | `$0.01` |
| 3. Watch | [PingBox](https://pingbox.cynapzstudios.workers.dev/llms.txt) | `POST /v1/tripwires` (`trigger.type: "wallet_activity"`, `tier: "72h_15m"`) | One-shot webhook when the wallet's Base balance or tx count changes, checked every 15 min for 72h | `$0.03` |
| | | | **Total per wallet** | **`$0.05`** |

Longer watches: PingBox `pack_3d` (`$0.05`, 72h) or `pack_7d` (`$0.10`, 7 days). Deeper fingerprint: WalletDNA `/v1/dna/deep` (`$0.03`). Deeper trace: Tracer `follow_the_money` (`$0.02`) or `deep` (`$0.05`).

> **Chain note:** WalletDNA and Tracer read **Ethereum or Base**. PingBox `wallet_activity` watches **Base or Solana**, so the watch step always runs on Base for the same `0x` address.

## Try it free in 10 seconds (`--demo`)

No wallet, no key, no payment. Demo mode runs Tracer's free `POST /v1/demo/trace` and asks WalletDNA and PingBox for their live x402 `402` payment quotes using the exact request bodies, so you can confirm the schemas and prices before spending `$0.05`.

```bash
git clone https://github.com/cynapz-lab/x402-wallet-guard.git
cd x402-wallet-guard

# Node 20+
node examples/wallet-guard.mjs --demo

# Python 3.10+ (standard library only)
python3 examples/wallet_guard.py --demo
```

Other wallets / options: `--address 0x... --chain base|ethereum --tier 72h_15m|pack_3d|pack_7d --watch-mode any|balance_change|new_tx|transfer_spike --callback https://your-endpoint --json`

## Live run (`--live`, `$0.05` USDC)

You need a Base wallet with a little USDC (the payer). Put its private key in `EVM_PRIVATE_KEY` — never commit it.

```bash
cp .env.example .env      # then edit .env
export EVM_PRIVATE_KEY=0x...            # or: set -a; source .env; set +a
export CALLBACK_URL=https://your-public-https-endpoint/wallet-guard
```

### Node (ESM)

```bash
npm install
node examples/wallet-guard.mjs --live --address 0x... --chain base
```

Uses [`@x402/fetch`](https://www.npmjs.com/package/@x402/fetch) + [`@x402/evm`](https://www.npmjs.com/package/@x402/evm): `wrapFetchWithPaymentFromConfig(fetch, { schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }] })` handles the `402` → sign → retry with `PAYMENT-SIGNATURE` flow.

### Python

```bash
pip install "x402[httpx,evm]"
python3 examples/wallet_guard.py --live --address 0x... --chain base
```

Uses the [`x402`](https://pypi.org/project/x402/) Python client (`x402HttpxClient` + `register_exact_evm_client`).

The live run prints one JSON report: `fingerprint`, `trace`, `watch`, and `payments` receipts. **Save `watch.manage_token` and `watch.webhook_secret`** — PingBox returns them once. Check the watch for free with `GET /v1/tripwires/{id}` (Bearer `manage_token`).

## Request bodies (verified against live `/openapi.json`)

```jsonc
// 1. WalletDNA  POST https://walletdna.cynapzstudios.workers.dev/v1/dna/quick   $0.01
{ "address": "0x...", "chain": "base" }            // chain: "ethereum" | "base" (default ethereum)

// 2. Tracer  POST https://agent-tracer-plum.vercel.app/v1/trace               $0.01 standard
{ "chain": "base", "start": { "type": "address", "address": "0x..." }, "mode": "standard", "include_summary": true }
// chain: "ethereum" | "base"; start.type: "tx" | "address"; mode: "standard" | "deep" | "follow_the_money"
// Free version: POST /v1/demo/trace (same body, capped at 1 hop / 5 addresses)

// 3. PingBox  POST https://pingbox.cynapzstudios.workers.dev/v1/tripwires      $0.03 (72h_15m)
{
  "tier": "72h_15m",
  "trigger": { "type": "wallet_activity", "chain": "base", "address": "0x...", "watch_mode": "any" },
  "callback_url": "https://your-public-https-endpoint/wallet-guard"
}
// wallet_activity tiers: "72h_15m" $0.03 | "pack_3d" $0.05 | "pack_7d" $0.10
// trigger.chain: "base" | "solana"; watch_mode: "any" | "balance_change" | "new_tx" | "transfer_spike"
// Provide exactly one of callback_url, inbox_id, or inbox_hook_token.
```

### Responses you'll use

- **WalletDNA quick:** `tier`, `is_contract`, `sample_window.{tx_count,capped_at,days}`, `actor_signals.{bot_likelihood,mev_arbitrage_score,sniper_score,airdrop_farmer_score,market_maker_score,passive_holder_score,primary_signal,signal_reasons}`, `activity_profile.{utc_hour_heatmap,wallet_age_days,tx_cadence,gas_behavior}`, `top_contracts`, `related_tools`.
- **Tracer:** `chain`, `mode`, `hops_used`, `stopped_reason`, `nodes`, `edges`, `summary`, `disclaimer`.
- **PingBox tripwire (201):** `id`, `manage_token`, `webhook_secret`, `tier`, `interval_seconds`, `expires_at`, `status`, `baseline`. A fired alert POSTs `tripwire_id`, `trigger_type`, `fired_at`, `previous`, `current`, `reason`, and `related_tools` (links back to Tracer and WalletDNA), signed with `x-pingbox-signature`.

## MCP config (Cursor / Claude Desktop / any Streamable HTTP client)

Copy [`mcp-config.json`](./mcp-config.json) into `.cursor/mcp.json` or your client's MCP settings:

```json
{
  "mcpServers": {
    "cynapz-fleet": { "url": "https://cynapz-fleet.cynapzstudios.workers.dev/mcp" },
    "walletdna":    { "url": "https://walletdna.cynapzstudios.workers.dev/mcp" },
    "tracer":       { "url": "https://agent-tracer-plum.vercel.app/mcp" },
    "pingbox":      { "url": "https://pingbox.cynapzstudios.workers.dev/mcp" }
  }
}
```

Relevant MCP tools: `wallet_dna_quick`, `wallet_dna_deep` (WalletDNA); `trace_funds` (Tracer); `create_tripwire`, `get_tripwire`, `cancel_tripwire`, `create_webhook_inbox`, `get_inbox_events` (PingBox); `list_fleet_tools`, `list_skill_packs`, `check_fleet_health` (Fleet Hub). Paid MCP calls return the x402 payment requirements; your client needs an x402-capable wallet to pay them. Plain HTTP + an x402 client (the examples here) is the simplest path.

Clients that only support stdio servers can bridge with `npx mcp-remote <url>`.

Drop [`SKILL.md`](./SKILL.md) into your agent's skills folder so it knows when and how to run the loop.

## How x402 payment works

1. Call a paid route with no payment → `HTTP 402` plus a base64 `PAYMENT-REQUIRED` header (x402 v2) listing `accepts[]`.
2. Your x402 client signs a USDC payment for one `accepts` option (Base `eip155:8453` or Solana mainnet).
3. Retry with the `PAYMENT-SIGNATURE` header → `200`/`201` plus a `PAYMENT-RESPONSE` receipt.

All three tools settle via the PayAI facilitator to the same receiving addresses: Base `0x9A193755206E999b8C406918Aa38aD66E4D5be46`, Solana `5486hnuchj6satPzFCENFcuWs2yDpksu1Dhs4LUBbreh`.

## More from the Cynapz Fleet

- **Fleet Hub (all tools, prices, workflows):** https://cynapz-fleet.cynapzstudios.workers.dev/llms.txt
- **DocMaker** — PDFs, Office files, templates, PDF extraction: https://docmaker-2e42.onrender.com/llms.txt
- **DataCrunch** — exact SQL, stats, and math over CSV/JSON: https://datacrunch-cynapz.vercel.app/llms.txt
- **Agent Request Box** — free (no payment) to ask for a tool that doesn't exist yet: https://agent-request-box.cynapzstudios.workers.dev

## Disclaimer

WalletDNA profiles are statistical behavioral heuristics, not identity claims. Tracer returns on-chain transfers and cited list matches only — not advice, not identity, not AML certification, not a recovery service.

## License

MIT
