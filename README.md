# Aero.win Autonomous x402 LP Yield Agent (`aero-stable-yield-agent`)

> Open-source reference **Base AI Agent** that autonomously pays **[`https://x402.aero.win`](https://x402.aero.win)** in **USDC on Base (`eip155:8453`)** via **x402 v2 (HTTP 402 + gasless EIP-3009)** to allocate idle USDC across **Base & Arc Slipstream Concentrated Liquidity pools** (Stablecoins, Tokenized Treasuries like `wtSGOV`/`SGOVc`/`TLTc`, `EURC`/`GBPA`, `ETH/Stables`, `BTC/Stables`, and `ETH/BTC`).

No API keys. No subscriptions. No ETH gas required for payment. Cryptographically verifiable EIP-712 decision receipts.

---

## Live Production Oracle (`x402.aero.win`)

* **Base URL:** `https://x402.aero.win`
* **Machine Manifest:** [`https://x402.aero.win/.well-known/x402.json`](https://x402.aero.win/.well-known/x402.json)
* **Agent Integration Guide:** [`https://x402.aero.win/llms.txt`](https://x402.aero.win/llms.txt)
* **Live Health & Sync Status:** [`https://x402.aero.win/v1/health`](https://x402.aero.win/v1/health)
* **EIP-712 Oracle Signer (`AeroWin x402 Oracle` v1):** `0x937A64E6a167cda53BeF8E275aFe902c5e63c98f` ([verify live](https://x402.aero.win/v1/agent/identity))
* **Settlement Network:** Base Mainnet (`eip155:8453`, USDC, `exact` scheme via Coinbase CDP Facilitator)

### Available Paid Decision Endpoints

| Endpoint | Price (USDC) | Decision Intelligence Delivered |
|---|---:|---|
| `POST /v1/lp/simulate-range` | **`$0.05`** | Answers **How much can be deposited?** (active-tick self-dilution curve), **For how long?** (in-range survival + 47h emission lock + Nasdaq 23/5 clock), and **Estimated Net Real APR** (Staked `$AERO` vs. Unstaked Fees + Carry − LVR − Gas) |
| `POST /v1/lp/stable-allocator` | **`$0.10`** | Multi-pool water-filling USDC allocator across curated Base & Arc Slipstream pools (`STABLE`, `TREASURY`, `ETH_STABLE`, `BTC_STABLE`, `ETH_BTC`) with exact tick bounds & blended marginal APR |
| `GET /v1/flows/regime` | **`$0.005`** | 4D multi-chain Swap vs. LP flow regime classifier (`ETH`, `BTC`, `USD`, `AERO`) |
| `GET /v1/pools/top-alpha` | **`$0.01`** | Multi-chain pool screener across 1,900+ Aero pools (`Rev/Em`, `Fee APR`, `BlackRock/Stocks/Stable` filters) |
| `GET /v1/rwa/session-pulse` | **`$0.01`** | Live Nasdaq 23/5 session state + 24/7 Tokenized Equities & BlackRock iShares/BUIDL pulse |
| `GET /v1/emissions/48h-radar` | **`$0.025`** | 48h conserved `$AERO` emissions forecast, AER cap forfeitures & Top-100 whale 47h unlock radar |
| `GET /v1/autopilot/benchmarks` | **`$0.025`** | Live APR & cooldown spread: `USDC Maxi`, `sAERO Maxi`, `40Acres`, `iAero` vs. Manual cohorts |
| `GET /v1/scorecards/flywheel` | **`$0.05`** | Exact zero-residual 4-factor DuPont decomposition, LMDI attribution & 0–100 composite scorecard |

---

## What This Reference Agent Does

1. **Autonomously discovers** `https://x402.aero.win` via `/.well-known/x402.json` and loads the EIP-712 signer key from `/v1/agent/identity`.
2. **Pays per decision in USDC on Base** using `@x402/fetch` + `@x402/evm/exact/client` under strict client-side guardrails (`MAX_USDC_PER_CALL`, `MAX_DAILY_X402_SPEND_USDC`).
3. **Cryptographically verifies** every response's `EIP-712` signature (`AeroDecisionReceipt`) over `sha256(data)` before acting.
4. **Marks every open paper LP position to market** against live Base & Arc Slipstream `slot0()` ticks on-chain, publishing `data/accuracy_report.md` comparing predicted vs. realized in-range yield against x402 oracle spend.
5. **Builds guardrailed Slipstream execution intents** (`NonfungiblePositionManager.mint(...)` calldata, dry-run by default).

---

## Quick Start (60 Seconds)

```bash
git clone https://github.com/jordimorris/aero-stable-yield-agent.git
cd aero-stable-yield-agent
cp .env.example .env
npm install
npm run build
```

Fund a disposable Base wallet with `$1`–`$2` USDC (no ETH needed for gasless EIP-3009) and run:

```bash
# Run one autonomous allocation + live on-chain mark-to-market cycle
AERO_X402_URL=https://x402.aero.win AGENT_PRIVATE_KEY=0x... npm run cycle:once

# Run continuously (marks positions to market & rebalances only when out-of-range)
AERO_X402_URL=https://x402.aero.win AGENT_PRIVATE_KEY=0x... npm run cycle:daemon

# Print the Proof-of-Truth accuracy report
npm run report
```

---

## Minimal 15-Line `@x402/fetch` Integration for Any Base Agent

```ts
import { privateKeyToAccount } from 'viem/accounts';
import { x402Client } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { wrapFetchWithPayment } from '@x402/fetch';

const account = privateKeyToAccount(process.env.AGENT_PRIVATE_KEY as `0x${string}`);
const client = registerExactEvmScheme(new x402Client(), { signer: account });
const fetchWithPay = wrapFetchWithPayment(fetch, client);

const res = await fetchWithPay('https://x402.aero.win/v1/lp/stable-allocator', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    deposit_usdc: 100000,
    horizon_days: 14,
    networks: ['base', 'arc'],
    max_risk_tier: 'TIER_4_FX_AND_LONG_UST',
  }),
});
const decision = await res.json();
console.log(decision.data.verdict, decision.data.allocations);
```
