#!/usr/bin/env node
// x402 Wallet Guard: Fingerprint (WalletDNA) -> Trace (Tracer) -> Watch (PingBox)
//
//   node examples/wallet-guard.mjs --demo            free: Tracer demo trace + live 402 quotes (default)
//   node examples/wallet-guard.mjs --live            paid: full 3-step run, needs EVM_PRIVATE_KEY
//
// Options:
//   --address 0x...        wallet to screen (default: vitalik.eth)
//   --chain base|ethereum  chain for WalletDNA + Tracer (default: base)
//   --tier 72h_15m|pack_3d|pack_7d   PingBox wallet_activity tier (default: 72h_15m, $0.03)
//   --watch-mode any|balance_change|new_tx|transfer_spike   (default: any)
//   --callback https://... public https URL that receives the alert (default: CALLBACK_URL or https://example.com/wallet-guard-hook)
//   --json                 print the final report as JSON

const SERVICES = {
  walletdna: "https://walletdna.cynapzstudios.workers.dev",
  tracer: "https://agent-tracer-plum.vercel.app",
  pingbox: "https://pingbox.cynapzstudios.workers.dev",
};

const DEFAULT_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"; // vitalik.eth (public)
const WATCH_TIERS = { "72h_15m": 0.03, pack_3d: 0.05, pack_7d: 0.10 };
const WATCH_MODES = ["any", "balance_change", "new_tx", "transfer_spike"];
const TIMEOUT_MS = 60_000;

function parseArgs(argv) {
  const opts = {
    mode: null,
    address: process.env.WALLET_ADDRESS || DEFAULT_ADDRESS,
    chain: process.env.CHAIN || "base",
    tier: "72h_15m",
    watchMode: "any",
    callback: process.env.CALLBACK_URL || "https://example.com/wallet-guard-hook",
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--demo") opts.mode = "demo";
    else if (a === "--live") opts.mode = "live";
    else if (a === "--address") opts.address = next();
    else if (a === "--chain") opts.chain = next();
    else if (a === "--tier") opts.tier = next();
    else if (a === "--watch-mode") opts.watchMode = next();
    else if (a === "--callback") opts.callback = next();
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.mode = "help";
    else throw new Error(`Unknown argument: ${a}`);
  }
  // Default: demo unless --live is passed.
  if (!opts.mode) opts.mode = "demo";
  return opts;
}

function validate(opts) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(opts.address)) throw new Error("--address must be 0x followed by 40 hex characters");
  if (!["base", "ethereum"].includes(opts.chain)) throw new Error("--chain must be base or ethereum");
  if (!(opts.tier in WATCH_TIERS)) throw new Error(`--tier must be one of ${Object.keys(WATCH_TIERS).join(", ")} (wallet_activity tiers)`);
  if (!WATCH_MODES.includes(opts.watchMode)) throw new Error(`--watch-mode must be one of ${WATCH_MODES.join(", ")}`);
  if (!/^https:\/\//.test(opts.callback)) throw new Error("--callback must be a public https URL");
}

// Exact request bodies from each service's live /openapi.json (and PingBox trigger rules).
function buildRequests(opts) {
  const address = opts.address;
  return {
    dna: { address, chain: opts.chain },
    trace: {
      chain: opts.chain,
      start: { type: "address", address },
      mode: "standard",
      include_summary: true,
    },
    // PingBox wallet_activity watches Base (or Solana) only, so the watch is always on Base.
    watch: {
      tier: opts.tier,
      trigger: { type: "wallet_activity", chain: "base", address, watch_mode: opts.watchMode },
      callback_url: opts.callback,
    },
  };
}

async function postJson(url, body, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
  return { status: res.status, headers: res.headers, data };
}

function decodePaymentRequired(headers, body) {
  const h = headers.get("payment-required");
  if (h) {
    try { return JSON.parse(Buffer.from(h, "base64").toString("utf8")); } catch { /* fall through */ }
  }
  return body && Array.isArray(body.accepts) ? body : null;
}

function quoteFrom402(step, res) {
  if (res.status !== 402) {
    throw new Error(`${step}: expected HTTP 402 quote, got ${res.status}: ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  const pr = decodePaymentRequired(res.headers, res.data);
  if (!pr) throw new Error(`${step}: 402 without decodable payment requirements`);
  const accepts = (pr.accepts || []).map((a) => ({
    network: a.network,
    amount_usdc: Number(a.amount) / 1e6,
    asset: a.asset,
    payTo: a.payTo,
  }));
  return { step, x402Version: pr.x402Version, description: pr.resource?.description, accepts };
}

function printQuote(q) {
  console.log(`  ${q.step}: HTTP 402 (x402 v${q.x402Version}) - ${q.description || ""}`);
  for (const a of q.accepts) {
    console.log(`    - $${a.amount_usdc.toFixed(3)} USDC on ${a.network}  payTo ${a.payTo}`);
  }
}

async function runDemo(opts) {
  const req = buildRequests(opts);
  console.log(`x402 Wallet Guard - DEMO (free, no wallet, no payment)\nWallet: ${opts.address}  chain: ${opts.chain}\n`);

  console.log("Step 1/3  WalletDNA POST /v1/dna/quick - live payment quote");
  console.log(`  request: ${JSON.stringify(req.dna)}`);
  const dnaQuote = quoteFrom402("WalletDNA", await postJson(`${SERVICES.walletdna}/v1/dna/quick`, req.dna));
  printQuote(dnaQuote);

  console.log("\nStep 2/3  Tracer POST /v1/demo/trace - free capped trace (1 hop, 5 addresses)");
  console.log(`  request: ${JSON.stringify(req.trace)}`);
  const demo = await postJson(`${SERVICES.tracer}/v1/demo/trace`, req.trace);
  if (demo.status !== 200) throw new Error(`Tracer demo: HTTP ${demo.status}: ${JSON.stringify(demo.data).slice(0, 300)}`);
  const t = demo.data;
  console.log(`  HTTP 200  hops_used=${t.hops_used}  stopped_reason=${t.stopped_reason}  nodes=${t.nodes?.length ?? 0}  edges=${t.edges?.length ?? 0}`);
  if (t.summary) console.log(`  summary: ${t.summary}`);
  const tracerQuote = quoteFrom402("Tracer", await postJson(`${SERVICES.tracer}/v1/trace`, req.trace));
  printQuote({ ...tracerQuote, step: "Tracer paid /v1/trace quote" });

  console.log("\nStep 3/3  PingBox POST /v1/tripwires (wallet_activity) - live payment quote");
  console.log(`  request: ${JSON.stringify(req.watch)}`);
  const watchQuote = quoteFrom402("PingBox", await postJson(`${SERVICES.pingbox}/v1/tripwires`, req.watch));
  printQuote(watchQuote);

  const base = (q) => q.accepts.find((a) => a.network === "eip155:8453")?.amount_usdc ?? NaN;
  const total = base(dnaQuote) + base(tracerQuote) + base(watchQuote);
  console.log(`\nLive run cost on Base USDC: $${base(dnaQuote).toFixed(3)} + $${base(tracerQuote).toFixed(3)} + $${base(watchQuote).toFixed(3)} = $${total.toFixed(3)}`);
  console.log("Nothing was paid and no watch was created. Run with --live and EVM_PRIVATE_KEY to execute.");

  if (opts.json) console.log(JSON.stringify({ mode: "demo", dnaQuote, tracer_demo: t, tracerQuote, watchQuote, total_usdc: total }, null, 2));
}

async function paidPost(fetchWithPayment, step, url, body, okStatuses) {
  const res = await postJson(url, body, fetchWithPayment);
  if (!okStatuses.includes(res.status)) {
    throw new Error(`${step}: HTTP ${res.status}: ${JSON.stringify(res.data).slice(0, 400)}`);
  }
  const receiptHeader = res.headers.get("payment-response");
  let receipt = null;
  if (receiptHeader) {
    try { receipt = JSON.parse(Buffer.from(receiptHeader, "base64").toString("utf8")); } catch { /* ignore */ }
  }
  return { data: res.data, receipt };
}

async function runLive(opts) {
  const key = process.env.EVM_PRIVATE_KEY;
  if (!key) throw new Error("--live needs EVM_PRIVATE_KEY (a Base wallet holding a little USDC). Use --demo for a free run.");
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("EVM_PRIVATE_KEY must be 0x + 64 hex characters");

  let wrapFetchWithPaymentFromConfig, ExactEvmScheme, privateKeyToAccount;
  try {
    ({ wrapFetchWithPaymentFromConfig } = await import("@x402/fetch"));
    ({ ExactEvmScheme } = await import("@x402/evm"));
    ({ privateKeyToAccount } = await import("viem/accounts"));
  } catch {
    throw new Error("Live mode needs dependencies: npm install");
  }

  const account = privateKeyToAccount(key);
  const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],
  });
  const req = buildRequests(opts);
  console.log(`x402 Wallet Guard - LIVE (pays Base USDC via x402)\nPayer: ${account.address}\nWallet: ${opts.address}  chain: ${opts.chain}\n`);

  console.log("Step 1/3  WalletDNA fingerprint...");
  const dna = await paidPost(fetchWithPayment, "WalletDNA", `${SERVICES.walletdna}/v1/dna/quick`, req.dna, [200]);
  const d = dna.data || {};
  console.log(`  tier=${d.tier}  primary_signal=${d.actor_signals?.primary_signal}  bot_likelihood=${d.actor_signals?.bot_likelihood}  txs=${d.sample_window?.tx_count}  is_contract=${d.is_contract}`);

  console.log("Step 2/3  Tracer forward trace...");
  const trace = await paidPost(fetchWithPayment, "Tracer", `${SERVICES.tracer}/v1/trace`, req.trace, [200]);
  const t = trace.data || {};
  console.log(`  hops_used=${t.hops_used}  stopped_reason=${t.stopped_reason}  nodes=${t.nodes?.length ?? 0}  edges=${t.edges?.length ?? 0}`);
  if (t.summary) console.log(`  summary: ${t.summary}`);

  console.log("Step 3/3  PingBox wallet_activity watch (Base)...");
  const watch = await paidPost(fetchWithPayment, "PingBox", `${SERVICES.pingbox}/v1/tripwires`, req.watch, [200, 201]);
  const w = watch.data || {};
  console.log(`  id=${w.id}  status=${w.status}  tier=${w.tier}  interval_seconds=${w.interval_seconds}  expires_at=${w.expires_at}`);
  console.log("  Save manage_token and webhook_secret from the JSON below: they are returned once.");

  const report = {
    wallet: opts.address,
    chain: opts.chain,
    fingerprint: d,
    trace: t,
    watch: w,
    payments: { walletdna: dna.receipt, tracer: trace.receipt, pingbox: watch.receipt },
  };
  console.log("\n" + JSON.stringify(report, null, 2));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === "help") {
    console.log("Usage: node examples/wallet-guard.mjs [--demo|--live] [--address 0x...] [--chain base|ethereum] [--tier 72h_15m|pack_3d|pack_7d] [--watch-mode any|balance_change|new_tx|transfer_spike] [--callback https://...] [--json]");
    return;
  }
  validate(opts);
  if (opts.mode === "live") await runLive(opts);
  else await runDemo(opts);
}

main().catch((err) => {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
});
