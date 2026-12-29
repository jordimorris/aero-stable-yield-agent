/**
 * One-Command Live x402 Bazaar & x402scan Auto-Indexing Seeder
 *
 * Settles every single paid endpoint on https://x402.aero.win using Base Mainnet USDC
 * ($0.275 total across all 8 endpoints) via gasless EIP-3009 so x402 Bazaar,
 * x402scan, and x402.new immediately index and verify Aero.win's entire catalog.
 *
 * Usage:
 *   AERO_X402_URL=https://x402.aero.win AGENT_PRIVATE_KEY=0x... npm run seed:bazaar
 */

import { loadAgentConfig } from './config.js';
import { AeroX402BuyerClient } from './x402Client.js';

const ALL_ENDPOINTS: Array<{
  method: 'GET' | 'POST';
  path: string;
  price: number;
  body?: Record<string, unknown>;
}> = [
  { method: 'GET', path: '/v1/flows/regime?network=base', price: 0.005 },
  { method: 'GET', path: '/v1/pools/top-alpha?network=base&sort_by=rev_24h&limit=5', price: 0.01 },
  { method: 'GET', path: '/v1/rwa/session-pulse?network=all&limit=5', price: 0.01 },
  { method: 'GET', path: '/v1/emissions/48h-radar?dimension=topPools&limit=5', price: 0.025 },
  { method: 'GET', path: '/v1/autopilot/benchmarks?window=7d', price: 0.025 },
  { method: 'GET', path: '/v1/scorecards/flywheel?network=base&profile=flywheel', price: 0.05 },
  {
    method: 'POST',
    path: '/v1/lp/simulate-range',
    price: 0.05,
    body: {
      pool_address: '0x4a7af46bc8abc00048c6c7920a1488daf568366c',
      network: 'base',
      deposit_usdc: 50000,
      horizon_days: 14,
    },
  },
  {
    method: 'POST',
    path: '/v1/lp/stable-allocator',
    price: 0.1,
    body: {
      deposit_usdc: 100000,
      horizon_days: 14,
      networks: ['base', 'arc'],
      max_risk_tier: 'TIER_4_FX_AND_LONG_UST',
      max_pools: 4,
    },
  },
];

async function main() {
  const config = loadAgentConfig();
  const buyer = new AeroX402BuyerClient(config);

  console.log(`\n[Bazaar Seeder] Target: ${config.aeroX402Url}`);
  console.log(`[Bazaar Seeder] Wallet: ${buyer.getWalletAddress() || 'dev-bypass'}\n`);

  await buyer.discoverProvider();
  let totalSpent = 0;

  for (const ep of ALL_ENDPOINTS) {
    try {
      const res = await buyer.callPaidEndpoint({
        method: ep.method,
        path: ep.path,
        expectedPriceUsdc: ep.price,
        body: ep.body,
      });
      totalSpent += res.paidUsdc;
      console.log(
        `✓ ${ep.method} ${ep.path} | mode=${res.paymentMode} | $${res.paidUsdc} USDC | tx=${res.settledTxHash || 'n/a'} | EIP-712=${res.attestationVerified} | ${res.latencyMs}ms`
      );
    } catch (err: any) {
      console.error(`✗ ${ep.method} ${ep.path} FAILED: ${err?.message || err}`);
    }
  }

  console.log(`\n[Bazaar Seeder] Finished! Total spent: $${totalSpent.toFixed(4)} USDC.`);
}

main().catch((err) => {
  console.error('[Bazaar Seeder] Fatal:', err);
  process.exit(1);
});
