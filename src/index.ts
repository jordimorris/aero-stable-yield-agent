import { randomUUID } from 'node:crypto';
import { loadAgentConfig } from './config.js';
import { AeroX402BuyerClient } from './x402Client.js';
import {
  loadPaperLedger,
  markOpenPositionsToMarket,
  readLivePoolTick,
  savePaperLedger,
  writeAccuracyReport,
  type PaperLpPosition,
} from './ledger/paperLedger.js';
import { buildExecutionIntent } from './executor/slipstreamExecutor.js';

const IS_DAEMON = process.argv.includes('--daemon');

async function runAgentCycle() {
  const config = loadAgentConfig();
  const buyer = new AeroX402BuyerClient(config);
  const ledger = loadPaperLedger();

  console.log('\n======================================================================');
  console.log(`  Aero.win Autonomous x402 LP Yield Agent — Cycle #${ledger.total_cycles + 1}`);
  console.log('======================================================================');
  console.log(`  Oracle Gateway: ${config.aeroX402Url}`);
  console.log(`  Agent Wallet:   ${buyer.getWalletAddress() || 'dev-bypass-local'}`);
  console.log(`  Mode:           ${config.executionMode.toUpperCase()} | Capital: $${config.portfolioCapitalUsdc.toLocaleString()} USDC`);
  console.log(`  Scope:          networks=[${config.targetNetworks.join(',')}] | max_risk_tier=${config.maxRiskTier}`);

  // 1. Free discovery & EIP-712 signer lookup
  const { manifest, identity } = await buyer.discoverProvider();
  console.log(
    `  ✓ Discovered ${manifest.paid_endpoints?.length ?? 0} paid endpoints | EIP-712 signer: ${identity?.eip712_attestation?.signer_address || 'none'}`
  );

  // 2. Mark existing open paper positions to market against LIVE on-chain Base/Arc ticks
  const mtm = await markOpenPositionsToMarket(ledger, config);
  if (mtm.checked > 0) {
    console.log(
      `  ✓ Marked ${mtm.checked} open positions to live on-chain ticks (${mtm.outOfRangeCount} out-of-range)`
    );
  }

  // Decide whether to deploy/rebalance: if no open positions OR any position fell out of range
  const openPositions = ledger.positions.filter((p) => p.status === 'OPEN');
  const needsAllocation = openPositions.length === 0 || mtm.outOfRangeCount > 0;

  if (needsAllocation) {
    // Close any stale/out-of-range positions cleanly before opening new allocation
    for (const oldPos of openPositions) {
      oldPos.status = 'CLOSED_REBALANCED';
      oldPos.closed_at_utc = new Date().toISOString();
    }

    // 3. Pay POST /v1/lp/stable-allocator ($0.10 USDC via x402)
    const allocRes = await buyer.callPaidEndpoint<any>({
      method: 'POST',
      path: '/v1/lp/stable-allocator',
      expectedPriceUsdc: 0.1,
      body: {
        deposit_usdc: config.portfolioCapitalUsdc,
        horizon_days: config.horizonDays,
        networks: config.targetNetworks,
        max_risk_tier: config.maxRiskTier,
        max_pools: config.maxPools,
        allow_aero_emissions: config.allowAeroEmissions,
        risk_free_hurdle_apr_pct: config.riskFreeHurdleAprPct,
      },
    });

    ledger.total_x402_spend_usdc = Number((ledger.total_x402_spend_usdc + allocRes.paidUsdc).toFixed(6));
    ledger.spend_log.push({
      ts_utc: new Date().toISOString(),
      endpoint: allocRes.endpoint,
      payment_mode: allocRes.paymentMode,
      paid_usdc: allocRes.paidUsdc,
      tx_hash: allocRes.settledTxHash,
      attestation_verified: allocRes.attestationVerified,
      latency_ms: allocRes.latencyMs,
    });

    const data = allocRes.payload;
    console.log(
      `  ✓ POST /v1/lp/stable-allocator (${allocRes.latencyMs}ms | ${allocRes.paymentMode} | EIP-712=${allocRes.attestationVerified})`
    );
    console.log(
      `    Verdict: ${data.verdict.action} | Deployed: $${data.verdict.deployed_usdc} | Blended Net APR: ${data.verdict.blended_net_apr_pct}%`
    );

    const allocations: any[] = Array.isArray(data.allocations) ? data.allocations : [];

    // 4. Deep-inspect #1 pool via POST /v1/lp/simulate-range ($0.05 USDC via x402)
    if (allocations.length > 0) {
      const top = allocations[0];
      const simRes = await buyer.callPaidEndpoint<any>({
        method: 'POST',
        path: '/v1/lp/simulate-range',
        expectedPriceUsdc: 0.05,
        body: {
          pool_address: top.pool_address,
          network: top.network,
          deposit_usdc: top.deposit_usdc,
          horizon_days: config.horizonDays,
          allow_aero_emissions: config.allowAeroEmissions,
          risk_free_hurdle_apr_pct: config.riskFreeHurdleAprPct,
        },
      });
      ledger.total_x402_spend_usdc = Number((ledger.total_x402_spend_usdc + simRes.paidUsdc).toFixed(6));
      ledger.spend_log.push({
        ts_utc: new Date().toISOString(),
        endpoint: simRes.endpoint,
        payment_mode: simRes.paymentMode,
        paid_usdc: simRes.paidUsdc,
        tx_hash: simRes.settledTxHash,
        attestation_verified: simRes.attestationVerified,
        latency_ms: simRes.latencyMs,
      });

      const q1 = simRes.payload.q1_how_much_can_be_deposited;
      const q2 = simRes.payload.q2_for_how_long;
      const q3 = simRes.payload.q3_estimated_yield.recommended_strategy;
      console.log(
        `  ✓ POST /v1/lp/simulate-range [${top.network}:${top.symbol}] (${simRes.latencyMs}ms | EIP-712=${simRes.attestationVerified})`
      );
      console.log(
        `    Q1 Max Capacity: $${q1.recommended_max_deposit_usdc.toLocaleString()} (dilution ${q1.self_dilution_at_requested_pct}%) | Q2 Safe Horizon: ${q2.safe_unattended_horizon_hours}h (${q2.binding_clock}) | Q3 Net APR: ${q3.net_risk_adjusted_apr_pct}%`
      );
    }

    // 5. Open paper positions & log guardrailed execution intents
    const recipient = (buyer.getWalletAddress() || '0x000000000000000000000000000000000000dEaD') as `0x${string}`;
    for (const a of allocations) {
      const liveTick = await readLivePoolTick(a.network, a.pool_address, config);
      const intent = buildExecutionIntent(a, recipient, config);
      const pos: PaperLpPosition = {
        position_id: randomUUID().slice(0, 8),
        status: 'OPEN',
        opened_at_utc: new Date().toISOString(),
        closed_at_utc: null,
        network: a.network,
        pool_address: a.pool_address,
        symbol: a.symbol,
        pair_bucket: a.pair_bucket,
        risk_tier: a.risk_tier,
        deposit_usdc: a.deposit_usdc,
        mode: a.recommended_mode,
        tick_lower: a.tick_lower,
        tick_upper: a.tick_upper,
        entry_tick: liveTick,
        predicted_net_apr_pct: a.net_risk_adjusted_apr_pct,
        predicted_profit_usdc: a.expected_profit_usdc,
        safe_unattended_horizon_hours: a.safe_unattended_horizon_hours,
        binding_clock: a.binding_clock,
        x402_tx_hash: allocRes.settledTxHash,
        attestation_sha256: allocRes.envelope?.attestation?.payload_sha256 || null,
        attestation_verified: allocRes.attestationVerified,
        mark_to_market:
          liveTick !== null
            ? [
                {
                  ts_utc: new Date().toISOString(),
                  live_tick: liveTick,
                  in_range: liveTick >= a.tick_lower && liveTick <= a.tick_upper,
                  elapsed_hours: 0,
                  tick_drift_from_entry: 0,
                  est_realized_accrual_usdc: 0,
                },
              ]
            : [],
        in_range_uptime_pct: 100,
        realized_accrual_usdc: 0,
      };
      ledger.positions.push(pos);
      console.log(
        `    → Opened [${pos.position_id}] ${a.network}:${a.symbol} | $${a.deposit_usdc.toLocaleString()} | ${intent.action} | ticks=[${a.tick_lower}, ${a.tick_upper}] | live_tick=${liveTick ?? 'n/a'}`
      );
    }
  } else {
    console.log('  ✓ All open positions remain IN-RANGE; holding steady (zero rebalance drag).');
  }

  ledger.total_cycles += 1;
  savePaperLedger(ledger);
  const report = writeAccuracyReport(ledger);
  console.log(`  ✓ Updated Proof-of-Truth report -> ${report.mdPath}`);
}

async function main() {
  const config = loadAgentConfig();
  await runAgentCycle();
  if (!IS_DAEMON) return;

  const intervalMs = config.cycleIntervalMinutes * 60_000;
  console.log(`\n[Agent Daemon] Sleeping ${config.cycleIntervalMinutes}m until next mark-to-market cycle...\n`);
  setInterval(() => {
    runAgentCycle().catch((err) => console.error('[Agent Daemon] Cycle error:', err?.message || err));
  }, intervalMs);
}

main().catch((err) => {
  console.error('[aero-stable-yield-agent] Fatal:', err);
  process.exit(1);
});
