import { createHash } from 'node:crypto';
import { verifyTypedData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { x402Client } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch';
import type { AgentConfig } from './config.js';

export interface X402CallResult<T = any> {
  endpoint: string;
  payload: T;
  envelope: any;
  paymentMode: 'x402_settled' | 'dev_bypass';
  settledTxHash: string | null;
  paidUsdc: number;
  attestationVerified: boolean;
  latencyMs: number;
}

export class AeroX402BuyerClient {
  private readonly config: AgentConfig;
  private readonly fetcher: typeof fetch;
  private readonly walletAddress: string | null;
  private expectedSignerAddress: `0x${string}` | null = null;
  private dailySpendUsdc = 0;
  private spendDayUtc = new Date().toISOString().slice(0, 10);

  constructor(config: AgentConfig) {
    this.config = config;
    if (config.agentPrivateKey) {
      const account = privateKeyToAccount(config.agentPrivateKey);
      this.walletAddress = account.address;
      const client = new x402Client();
      registerExactEvmScheme(client, {
        signer: account,
        policies: [
          (_version, requirements) =>
            requirements.filter((req) => {
              const amountUsdc = Number(req.amount) / 1e6;
              return (
                Number.isFinite(amountUsdc) &&
                amountUsdc <= this.config.maxUsdcPerCall &&
                this.dailySpendUsdc + amountUsdc <= this.config.maxDailyX402SpendUsdc
              );
            }),
        ],
      });
      this.fetcher = wrapFetchWithPayment(fetch, client);
    } else {
      this.walletAddress = null;
      this.fetcher = fetch;
    }
  }

  getWalletAddress(): string | null {
    return this.walletAddress;
  }

  private resetDailyCounterIfNeeded(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.spendDayUtc) {
      this.spendDayUtc = today;
      this.dailySpendUsdc = 0;
    }
  }

  async discoverProvider(): Promise<{
    manifest: any;
    identity: any;
  }> {
    const [manifestRes, identityRes] = await Promise.all([
      fetch(`${this.config.aeroX402Url}/.well-known/x402.json`),
      fetch(`${this.config.aeroX402Url}/v1/agent/identity`),
    ]);

    if (!manifestRes.ok) {
      throw new Error(`Provider discovery failed: HTTP ${manifestRes.status}`);
    }
    const manifest = (await manifestRes.json()) as any;
    const identity = identityRes.ok ? ((await identityRes.json()) as any) : null;

    const signer = identity?.eip712_attestation?.signer_address;
    if (signer && /^0x[a-fA-F0-9]{40}$/.test(signer)) {
      this.expectedSignerAddress = signer as `0x${string}`;
    }

    return { manifest, identity };
  }

  private async verifyAttestation(envelope: any): Promise<boolean> {
    const att = envelope?.attestation;
    if (!att || !att.enabled || !att.signature || !att.signer) {
      return false;
    }
    if (
      this.expectedSignerAddress &&
      att.signer.toLowerCase() !== this.expectedSignerAddress.toLowerCase()
    ) {
      return false;
    }

    const recomputedDigest = `0x${createHash('sha256')
      .update(JSON.stringify(envelope.data))
      .digest('hex')}` as `0x${string}`;

    if (recomputedDigest.toLowerCase() !== String(att.payload_sha256 || '').toLowerCase()) {
      return false;
    }

    return verifyTypedData({
      address: att.signer as `0x${string}`,
      domain: {
        name: String(att.domain_name || 'AeroWin x402 Oracle'),
        version: '1',
        chainId: Number(att.chain_id || 8453),
      },
      types: {
        AeroDecisionReceipt: [
          { name: 'endpoint', type: 'string' },
          { name: 'payloadSha256', type: 'bytes32' },
          { name: 'issuedAt', type: 'uint256' },
        ],
      },
      primaryType: 'AeroDecisionReceipt',
      message: {
        endpoint: String(envelope.endpoint),
        payloadSha256: recomputedDigest,
        issuedAt: BigInt(att.issued_at_unix),
      },
      signature: att.signature as `0x${string}`,
    });
  }

  async callPaidEndpoint<T = any>(opts: {
    method: 'GET' | 'POST';
    path: string;
    expectedPriceUsdc: number;
    body?: Record<string, unknown>;
  }): Promise<X402CallResult<T>> {
    this.resetDailyCounterIfNeeded();

    const useDevBypass =
      !this.config.agentPrivateKey &&
      Boolean(this.config.devBypassSecret) &&
      (this.config.aeroX402Url.includes('localhost') ||
        this.config.aeroX402Url.includes('127.0.0.1'));

    if (!useDevBypass && !this.config.agentPrivateKey) {
      throw new Error(
        'Cannot call paid x402 endpoint without AGENT_PRIVATE_KEY (or local DEV_BYPASS_SECRET).'
      );
    }

    if (!useDevBypass && this.dailySpendUsdc + opts.expectedPriceUsdc > this.config.maxDailyX402SpendUsdc) {
      throw new Error(
        `Daily x402 spend cap ($${this.config.maxDailyX402SpendUsdc} USDC) would be exceeded.`
      );
    }

    const url = `${this.config.aeroX402Url}${opts.path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...(opts.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      ...(useDevBypass && this.config.devBypassSecret
        ? { 'X-AERO-DEV-BYPASS': this.config.devBypassSecret }
        : {}),
    };

    const t0 = Date.now();
    const res = await this.fetcher(url, {
      method: opts.method,
      headers,
      ...(opts.method === 'POST' && opts.body ? { body: JSON.stringify(opts.body) } : {}),
    });
    const latencyMs = Date.now() - t0;

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Paid call ${opts.method} ${opts.path} failed (HTTP ${res.status}): ${txt.slice(0, 300)}`);
    }

    let settledTxHash: string | null = null;
    const payRespHeader =
      res.headers.get('payment-response') || res.headers.get('x-payment-response');
    if (payRespHeader) {
      try {
        const decoded = decodePaymentResponseHeader(payRespHeader);
        settledTxHash = decoded.transaction || null;
      } catch {
        settledTxHash = null;
      }
    }

    const envelope = (await res.json()) as any;
    const attestationVerified = await this.verifyAttestation(envelope);

    const paidUsdc = useDevBypass ? 0 : opts.expectedPriceUsdc;
    this.dailySpendUsdc += paidUsdc;

    return {
      endpoint: opts.path,
      payload: envelope.data as T,
      envelope,
      paymentMode: useDevBypass ? 'dev_bypass' : 'x402_settled',
      settledTxHash,
      paidUsdc,
      attestationVerified,
      latencyMs,
    };
  }
}
