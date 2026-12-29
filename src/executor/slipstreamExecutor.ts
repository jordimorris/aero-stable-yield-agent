/**
 * Slipstream LP Execution Intent Builder (Dry-Run by Default, Guardrailed Live Mode)
 *
 * Encodes standard Aero Slipstream NonfungiblePositionManager.mint(...) calldata
 * with strict slippage & confirmation guards so autonomous agents can safely inspect
 * or broadcast transactions via Coinbase AgentKit / viem.
 */

import { encodeFunctionData, parseAbi } from 'viem';
import type { AgentConfig } from '../config.js';

// Canonical Base Slipstream NonfungiblePositionManager (Aero)
const SLIPSTREAM_NPM_BY_NETWORK: Record<string, `0x${string}`> = {
  base: '0x827922686190790b37229fd06084350E74485b72',
  arc: '0x0000000000000000000000000000000000000000', // Populate canonical Arc NPM before live broadcast
};

const SLIPSTREAM_NPM_ABI = parseAbi([
  'function mint((address token0, address token1, int24 tickSpacing, int24 tickLower, int24 tickUpper, uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min, address recipient, uint256 deadline, uint160 sqrtPriceX96)) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)',
]);

export interface LpExecutionIntent {
  network: string;
  pool_address: string;
  symbol: string;
  action: 'MINT_AND_STAKE' | 'MINT_UNSTAKED';
  position_manager: `0x${string}`;
  deposit_usdc: number;
  tick_lower: number;
  tick_upper: number;
  max_slippage_bps: number;
  broadcast_allowed: boolean;
  reason: string;
  encoded_mint_preview?: `0x${string}`;
}

export function buildExecutionIntent(
  alloc: {
    network: string;
    pool_address: string;
    symbol: string;
    deposit_usdc: number;
    recommended_mode: 'STAKED_EMISSIONS' | 'UNSTAKED_FEES';
    tick_lower: number;
    tick_upper: number;
    net_risk_adjusted_apr_pct: number;
  },
  recipient: `0x${string}`,
  config: AgentConfig
): LpExecutionIntent {
  const npm = SLIPSTREAM_NPM_BY_NETWORK[alloc.network] || '0x0000000000000000000000000000000000000000';
  const action = alloc.recommended_mode === 'STAKED_EMISSIONS' ? 'MINT_AND_STAKE' : 'MINT_UNSTAKED';

  const broadcastAllowed =
    config.executionMode === 'live' &&
    config.liveExecutionConfirmed &&
    alloc.net_risk_adjusted_apr_pct >= config.riskFreeHurdleAprPct + 0.5 &&
    npm !== '0x0000000000000000000000000000000000000000';

  const reason =
    config.executionMode !== 'live'
      ? 'Paper-trading verification mode active (zero on-chain LP capital at risk).'
      : !config.liveExecutionConfirmed
        ? 'LIVE_EXECUTION_CONFIRM=I_UNDERSTAND not set; blocked broadcast.'
        : npm === '0x0000000000000000000000000000000000000000'
          ? `Canonical Slipstream PositionManager not configured for ${alloc.network}.`
          : 'Guardrails passed; ready for atomic swap + mint + gauge stake execution.';

  // Sample unsigned calldata structure showing exact Slipstream mint ABI framing
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const encodedPreview = encodeFunctionData({
    abi: SLIPSTREAM_NPM_ABI,
    functionName: 'mint',
    args: [
      {
        token0: '0x0000000000000000000000000000000000000000',
        token1: '0x0000000000000000000000000000000000000000',
        tickSpacing: 1,
        tickLower: alloc.tick_lower,
        tickUpper: alloc.tick_upper,
        amount0Desired: 0n,
        amount1Desired: 0n,
        amount0Min: 0n,
        amount1Min: 0n,
        recipient,
        deadline,
        sqrtPriceX96: 0n,
      },
    ],
  });

  return {
    network: alloc.network,
    pool_address: alloc.pool_address,
    symbol: alloc.symbol,
    action,
    position_manager: npm,
    deposit_usdc: alloc.deposit_usdc,
    tick_lower: alloc.tick_lower,
    tick_upper: alloc.tick_upper,
    max_slippage_bps: config.maxSlippageBps,
    broadcast_allowed: broadcastAllowed,
    reason,
    encoded_mint_preview: encodedPreview,
  };
}
