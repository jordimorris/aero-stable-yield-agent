import 'dotenv/config';

export type ExecutionMode = 'paper' | 'live';

export interface AgentConfig {
  aeroX402Url: string;
  agentPrivateKey?: `0x${string}`;
  devBypassSecret?: string;
  maxUsdcPerCall: number;
  maxDailyX402SpendUsdc: number;
  portfolioCapitalUsdc: number;
  horizonDays: number;
  targetNetworks: string[];
  maxRiskTier: string;
  maxPools: number;
  allowAeroEmissions: boolean;
  riskFreeHurdleAprPct: number;
  executionMode: ExecutionMode;
  liveExecutionConfirmed: boolean;
  maxSlippageBps: number;
  cycleIntervalMinutes: number;
  baseRpcUrl?: string;
  arcRpcUrl?: string;
}

function normalizePk(raw: string | undefined): `0x${string}` | undefined {
  const s = (raw || '').trim();
  if (!s) return undefined;
  const prefixed = s.startsWith('0x') ? s : `0x${s}`;
  if (!/^0x[a-fA-F0-9]{64}$/.test(prefixed)) {
    throw new Error('AGENT_PRIVATE_KEY must be a valid 32-byte hex private key');
  }
  return prefixed as `0x${string}`;
}

export function loadAgentConfig(): AgentConfig {
  const modeRaw = (process.env.EXECUTION_MODE || 'paper').toLowerCase().trim();
  const executionMode: ExecutionMode = modeRaw === 'live' ? 'live' : 'paper';

  const targetNetworks = (process.env.TARGET_NETWORKS || 'base,arc')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return {
    aeroX402Url: (process.env.AERO_X402_URL || 'http://localhost:4020').replace(/\/+$/, ''),
    agentPrivateKey: normalizePk(process.env.AGENT_PRIVATE_KEY),
    devBypassSecret: process.env.DEV_BYPASS_SECRET?.trim() || undefined,
    maxUsdcPerCall: Number(process.env.MAX_USDC_PER_CALL || '0.12'),
    maxDailyX402SpendUsdc: Number(process.env.MAX_DAILY_X402_SPEND_USDC || '2.0'),
    portfolioCapitalUsdc: Number(process.env.PORTFOLIO_CAPITAL_USDC || '100000'),
    horizonDays: Number(process.env.HORIZON_DAYS || '14'),
    targetNetworks: targetNetworks.length > 0 ? targetNetworks : ['base', 'arc'],
    maxRiskTier: (process.env.MAX_RISK_TIER || 'TIER_4_FX_AND_LONG_UST').trim().toUpperCase(),
    maxPools: Number(process.env.MAX_POOLS || '4'),
    allowAeroEmissions: process.env.ALLOW_AERO_EMISSIONS !== 'false',
    riskFreeHurdleAprPct: Number(process.env.RISK_FREE_HURDLE_APR_PCT || '4.5'),
    executionMode,
    liveExecutionConfirmed: process.env.LIVE_EXECUTION_CONFIRM === 'I_UNDERSTAND',
    maxSlippageBps: Number(process.env.MAX_SLIPPAGE_BPS || '30'),
    cycleIntervalMinutes: Math.max(5, Number(process.env.CYCLE_INTERVAL_MINUTES || '240')),
    baseRpcUrl: process.env.BASE_RPC_URL?.trim() || undefined,
    arcRpcUrl: process.env.ARC_RPC_URL?.trim() || undefined,
  };
}
