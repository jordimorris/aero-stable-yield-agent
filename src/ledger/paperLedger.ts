import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, fallback, http, parseAbi, type Chain } from 'viem';
import { base } from 'viem/chains';
import type { AgentConfig } from '../config.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = join(__dirname, '../../data');
const LEDGER_PATH = join(DATA_DIR, 'paper_ledger.json');
const REPORT_MD_PATH = join(DATA_DIR, 'accuracy_report.md');
const REPORT_JSON_PATH = join(DATA_DIR, 'accuracy_report.json');

const SLOT0_ABI = parseAbi([
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, bool unlocked)',
]);

const arcChain: Chain = {
  id: 5042,
  name: 'Arc',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: {
      http: [
        'https://rpc.blockdaemon.mainnet.arc.io',
        'https://rpc.drpc.mainnet.arc.io',
        'https://rpc.quicknode.mainnet.arc.io',
        'https://rpc.mainnet.arc.io',
      ],
    },
  },
};

export interface MarkToMarketSample {
  ts_utc: string;
  live_tick: number;
  in_range: boolean;
  elapsed_hours: number;
  tick_drift_from_entry: number;
  est_realized_accrual_usdc: number;
}

export interface PaperLpPosition {
  position_id: string;
  status: 'OPEN' | 'CLOSED_REBALANCED';
  opened_at_utc: string;
  closed_at_utc: string | null;
  network: 'base' | 'arc';
  pool_address: string;
  symbol: string;
  pair_bucket: string;
  risk_tier: string;
  deposit_usdc: number;
  mode: 'STAKED_EMISSIONS' | 'UNSTAKED_FEES';
  tick_lower: number;
  tick_upper: number;
  entry_tick: number | null;
  predicted_net_apr_pct: number;
  predicted_profit_usdc: number;
  safe_unattended_horizon_hours: number;
  binding_clock: string;
  x402_tx_hash: string | null;
  attestation_sha256: string | null;
  attestation_verified: boolean;
  mark_to_market: MarkToMarketSample[];
  in_range_uptime_pct: number;
  realized_accrual_usdc: number;
}

export interface X402SpendRecord {
  ts_utc: string;
  endpoint: string;
  payment_mode: 'x402_settled' | 'dev_bypass';
  paid_usdc: number;
  tx_hash: string | null;
  attestation_verified: boolean;
  latency_ms: number;
}

export interface PaperLedger {
  schema_version: 'aerowin.agent.ledger.v1';
  created_at_utc: string;
  updated_at_utc: string;
  total_cycles: number;
  total_x402_spend_usdc: number;
  spend_log: X402SpendRecord[];
  positions: PaperLpPosition[];
}

export function loadPaperLedger(): PaperLedger {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(LEDGER_PATH)) {
    const now = new Date().toISOString();
    return {
      schema_version: 'aerowin.agent.ledger.v1',
      created_at_utc: now,
      updated_at_utc: now,
      total_cycles: 0,
      total_x402_spend_usdc: 0,
      spend_log: [],
      positions: [],
    };
  }
  return JSON.parse(readFileSync(LEDGER_PATH, 'utf8')) as PaperLedger;
}

export function savePaperLedger(ledger: PaperLedger): void {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
  ledger.updated_at_utc = new Date().toISOString();
  writeFileSync(LEDGER_PATH, JSON.stringify(ledger, null, 2), 'utf8');
}

function getChainClient(network: 'base' | 'arc', config: AgentConfig) {
  if (network === 'base') {
    const urls = [
      ...(config.baseRpcUrl ? [config.baseRpcUrl] : []),
      'https://mainnet.base.org',
      'https://base-rpc.publicnode.com',
      'https://base.drpc.org',
    ];
    return createPublicClient({
      chain: base,
      transport: fallback(urls.map((u) => http(u, { timeout: 10_000 }))),
    });
  }
  const urls = [
    ...(config.arcRpcUrl ? [config.arcRpcUrl] : []),
    'https://rpc.blockdaemon.mainnet.arc.io',
    'https://rpc.drpc.mainnet.arc.io',
    'https://rpc.mainnet.arc.io',
  ];
  return createPublicClient({
    chain: arcChain,
    transport: fallback(urls.map((u) => http(u, { timeout: 10_000 }))),
  });
}

export async function readLivePoolTick(
  network: 'base' | 'arc',
  poolAddress: string,
  config: AgentConfig
): Promise<number | null> {
  try {
    const client = getChainClient(network, config);
    const slot0 = await client.readContract({
      address: poolAddress as `0x${string}`,
      abi: SLOT0_ABI,
      functionName: 'slot0',
    });
    return Number(slot0[1]);
  } catch {
    return null;
  }
}

/**
 * Marks all OPEN paper positions against live on-chain Base/Arc Slipstream ticks.
 * Computes realized in-range uptime % and accrued yield only during in-range windows.
 */
export async function markOpenPositionsToMarket(
  ledger: PaperLedger,
  config: AgentConfig
): Promise<{ checked: number; outOfRangeCount: number }> {
  const openPositions = ledger.positions.filter((p) => p.status === 'OPEN');
  let checked = 0;
  let outOfRangeCount = 0;

  for (const pos of openPositions) {
    const liveTick = await readLivePoolTick(pos.network, pos.pool_address, config);
    if (liveTick === null) continue;

    if (pos.entry_tick === null) {
      pos.entry_tick = liveTick;
    }

    const nowMs = Date.now();
    const openedMs = Date.parse(pos.opened_at_utc);
    const elapsedHours = Math.max(0, (nowMs - openedMs) / 3_600_000);
    const inRange = liveTick >= pos.tick_lower && liveTick <= pos.tick_upper;
    if (!inRange) outOfRangeCount += 1;

    const prevSample = pos.mark_to_market[pos.mark_to_market.length - 1];
    const deltaHours = prevSample
      ? Math.max(0, (nowMs - Date.parse(prevSample.ts_utc)) / 3_600_000)
      : elapsedHours;

    // Position accrues predicted net yield strictly while in-range
    const incrementalUsdc = inRange
      ? pos.deposit_usdc * (pos.predicted_net_apr_pct / 100) * (deltaHours / 8760)
      : 0;

    pos.realized_accrual_usdc = Number((pos.realized_accrual_usdc + incrementalUsdc).toFixed(4));
    pos.mark_to_market.push({
      ts_utc: new Date(nowMs).toISOString(),
      live_tick: liveTick,
      in_range: inRange,
      elapsed_hours: Number(elapsedHours.toFixed(2)),
      tick_drift_from_entry: liveTick - pos.entry_tick,
      est_realized_accrual_usdc: pos.realized_accrual_usdc,
    });

    const inRangeHits = pos.mark_to_market.filter((s) => s.in_range).length;
    pos.in_range_uptime_pct = Number(
      ((inRangeHits / Math.max(1, pos.mark_to_market.length)) * 100).toFixed(2)
    );
    checked += 1;
  }

  return { checked, outOfRangeCount };
}

export function writeAccuracyReport(ledger: PaperLedger): {
  mdPath: string;
  jsonPath: string;
  summary: Record<string, unknown>;
} {
  const openPos = ledger.positions.filter((p) => p.status === 'OPEN');
  const totalCapital = openPos.reduce((s, p) => s + p.deposit_usdc, 0);
  const totalRealizedUsdc = ledger.positions.reduce((s, p) => s + p.realized_accrual_usdc, 0);
  const weightedPredApr =
    totalCapital > 0
      ? openPos.reduce((s, p) => s + p.deposit_usdc * p.predicted_net_apr_pct, 0) / totalCapital
      : 0;
  const avgInRangePct =
    ledger.positions.length > 0
      ? ledger.positions.reduce((s, p) => s + p.in_range_uptime_pct, 0) / ledger.positions.length
      : 100;

  const summary = {
    generated_at_utc: new Date().toISOString(),
    total_cycles: ledger.total_cycles,
    open_positions_count: openPos.length,
    active_deployed_usdc: Number(totalCapital.toFixed(2)),
    blended_predicted_net_apr_pct: Number(weightedPredApr.toFixed(2)),
    cumulative_in_range_uptime_pct: Number(avgInRangePct.toFixed(2)),
    cumulative_estimated_realized_yield_usdc: Number(totalRealizedUsdc.toFixed(4)),
    cumulative_x402_data_spend_usdc: Number(ledger.total_x402_spend_usdc.toFixed(6)),
    attestations_verified_count: ledger.spend_log.filter((s) => s.attestation_verified).length,
    total_x402_calls: ledger.spend_log.length,
  };

  const lines = [
    '# Aero.win x402 Agent — Live Proof-of-Truth Accuracy Report',
    '',
    `- **Generated (UTC):** \`${summary.generated_at_utc}\``,
    `- **Agent Cycles Run:** \`${summary.total_cycles}\``,
    `- **Active Paper Capital Deployed:** \`$${summary.active_deployed_usdc.toLocaleString()} USDC\` across \`${summary.open_positions_count}\` Slipstream positions`,
    `- **Blended Predicted Net Risk-Adjusted APR:** \`${summary.blended_predicted_net_apr_pct}%\``,
    `- **Observed On-Chain In-Range Uptime:** \`${summary.cumulative_in_range_uptime_pct}%\``,
    `- **Estimated Realized Accrual (In-Range Only):** \`$${summary.cumulative_estimated_realized_yield_usdc}\``,
    `- **Cumulative x402 Oracle Spend:** \`$${summary.cumulative_x402_data_spend_usdc} USDC\` (\`${summary.attestations_verified_count}/${summary.total_x402_calls}\` EIP-712 verified)`,
    '',
    '## Active Slipstream Positions',
    '',
    '| Network | Pool | Mode | Deposit (USDC) | Tick Range | Live Tick | In-Range % | Pred Net APR | Safe Horizon |',
    '|---|---|---|---:|---|---|---:|---:|---:|',
    ...openPos.map((p) => {
      const latest = p.mark_to_market[p.mark_to_market.length - 1];
      return `| ${p.network} | ${p.symbol} | ${p.mode} | $${p.deposit_usdc.toLocaleString()} | [${p.tick_lower}, ${p.tick_upper}] | ${latest ? latest.live_tick : 'pending'} | ${p.in_range_uptime_pct}% | ${p.predicted_net_apr_pct}% | ${p.safe_unattended_horizon_hours}h |`;
    }),
    '',
  ];

  writeFileSync(REPORT_MD_PATH, lines.join('\n'), 'utf8');
  writeFileSync(REPORT_JSON_PATH, JSON.stringify({ summary, positions: openPos }, null, 2), 'utf8');
  return { mdPath: REPORT_MD_PATH, jsonPath: REPORT_JSON_PATH, summary };
}
