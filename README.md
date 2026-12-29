# Aero.win Autonomous x402 LP Yield Agent (`aero-stable-yield-agent`)

Open-source autonomous Base & Arc LP yield agent powered by **`x402.aero.win`** via **x402 v2 (HTTP 402 + gasless EIP-3009 USDC)**.

## What This Agent Does
1. **Autonomously discovers** `x402.aero.win` via `/.well-known/x402.json` and loads its EIP-712 signing identity from `/v1/agent/identity`.
2. **Pays per decision in USDC** (`POST /v1/lp/stable-allocator` at `$0.10` + `POST /v1/lp/simulate-range` at `$0.05`) under strict `MAX_USDC_PER_CALL` and `MAX_DAILY_X402_SPEND_USDC` caps.
3. **Cryptographically verifies** the gateway's EIP-712 payload digest signature before acting on any recommendation.
4. **Marks every open paper position to market** against live Base & Arc Slipstream `slot0()` ticks on-chain, publishing a verifiable `data/accuracy_report.md` comparing **predicted vs. realized in-range yield** against x402 oracle spend.
5. **Triggers x402 Bazaar & `x402scan` auto-indexing** in one command (`npm run seed:bazaar`).

## Quick Start

```bash
cp .env.example .env
npm install
npm run build

# Run a single autonomous allocation + live on-chain mark-to-market cycle
npm run cycle:once

# Run continuously (default every 4 hours)
npm run cycle:daemon

# Print the Proof-of-Truth accuracy report
npm run report

# Trigger live Base Mainnet Bazaar & x402scan auto-indexing across all 8 endpoints ($0.275 USDC total)
AERO_X402_URL=https://x402.aero.win AGENT_PRIVATE_KEY=0x... npm run seed:bazaar
```
