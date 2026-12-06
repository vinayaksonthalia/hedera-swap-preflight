import {
  createPublicClient,
  http,
  type Address,
  type PublicClient,
} from 'viem';
import {
  HEDERA_TESTNET_MIRROR_URL,
  HEDERA_TESTNET_RPC_URL,
  PINNED_SWAP_PATH,
  SAUCERSWAP_V1_ROUTER,
  SAUCERSWAP_V1_ROUTER_ABI,
  SAUCE_TOKEN,
  hederaTestnetChain,
} from '../preflight/constants.js';
import { formatUnits } from '../preflight/units.js';
import { validateNetwork, validatePinnedRoute } from '../preflight/validation.js';

export interface AccountStatus {
  configured: boolean;
  queryInput: string | null;
  accountId: string | null;
  evmAddress: Address | null;
  hbarBalanceTinybars: string | null;
  hbarBalanceFormatted: string | null;
  sauceAssociated: boolean | null;
  sauceBalanceUnits: string | null;
  sauceBalanceFormatted: string | null;
  error: string | null;
}

export interface QuoteResult {
  chainId: number;
  routerAddress: Address;
  path: readonly [Address, Address];
  tinybarsIn: bigint;
  expectedSauceOut: bigint;
  quotedAtMs: number;
}

export interface SimulationResult {
  attempted: boolean;
  supported: boolean;
  succeeded: boolean;
  simulatedAmounts: string[] | null;
  estimatedGas: string | null;
  gasPriceWei: string | null;
  estimatedFeeWeibars: string | null;
  estimatedFeeHbar: string | null;
  reason: string;
}

export function createHederaTestnetClient(
  rpcUrl: string = HEDERA_TESTNET_RPC_URL,
  retryCount?: number
): PublicClient {
  return createPublicClient({
    chain: hederaTestnetChain,
    transport: http(rpcUrl, { retryCount }),
  });
}

export async function fetchVerifiedQuote(
  client: PublicClient,
  tinybarsIn: bigint,
  clock: () => number = Date.now
): Promise<QuoteResult> {
  const chainId = await client.getChainId();
  validateNetwork(chainId);

  const path = [...PINNED_SWAP_PATH] as [Address, Address];
  validatePinnedRoute({
    chainId,
    routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
    path,
  });

  const amounts = await client.readContract({
    address: SAUCERSWAP_V1_ROUTER.evmAddress,
    abi: SAUCERSWAP_V1_ROUTER_ABI,
    functionName: 'getAmountsOut',
    args: [tinybarsIn, path],
  });
  const quotedAtMs = clock();

  if (!Array.isArray(amounts) || amounts.length !== 2) {
    throw new Error(
      `Unexpected getAmountsOut response length: ${Array.isArray(amounts) ? amounts.length : typeof amounts}`
    );
  }

  const expectedSauceOut = amounts[1];
  if (expectedSauceOut <= 0n) {
    throw new Error(`Quote returned non-positive SAUCE output: ${expectedSauceOut}`);
  }

  return {
    chainId,
    routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
    path,
    tinybarsIn,
    expectedSauceOut,
    quotedAtMs,
  };
}

export async function simulateSwapReadOnly(
  client: PublicClient,
  params: {
    account?: Address | null;
    recipient?: Address | null;
    weibarsTxValue: bigint;
    minOut: bigint;
    deadlineUnix: bigint;
  }
): Promise<SimulationResult> {
  if (!params.account || !params.recipient) {
    return {
      attempted: false,
      supported: true,
      succeeded: false,
      simulatedAmounts: null,
      estimatedGas: null,
      gasPriceWei: null,
      estimatedFeeWeibars: null,
      estimatedFeeHbar: null,
      reason:
        'Skipped read-only swap simulation: public signer/recipient address is not configured yet (requires funded signer and SAUCE-associated recipient on Hedera Testnet).',
    };
  }

  const path = [...PINNED_SWAP_PATH] as [Address, Address];

  try {
    const { result } = await client.simulateContract({
      address: SAUCERSWAP_V1_ROUTER.evmAddress,
      abi: SAUCERSWAP_V1_ROUTER_ABI,
      functionName: 'swapExactETHForTokens',
      args: [params.minOut, path, params.recipient, params.deadlineUnix],
      value: params.weibarsTxValue,
      account: params.account,
    });

    const [estimatedGas, gasPriceWei] = await Promise.all([
      client.estimateContractGas({
        address: SAUCERSWAP_V1_ROUTER.evmAddress,
        abi: SAUCERSWAP_V1_ROUTER_ABI,
        functionName: 'swapExactETHForTokens',
        args: [params.minOut, path, params.recipient, params.deadlineUnix],
        value: params.weibarsTxValue,
        account: params.account,
      }),
      client.getGasPrice(),
    ]);

    const estimatedFeeWeibars = estimatedGas * gasPriceWei;
    const estimatedFeeHbar = formatUnits(estimatedFeeWeibars, 18);

    return {
      attempted: true,
      supported: true,
      succeeded: true,
      simulatedAmounts: result.map((v) => v.toString()),
      estimatedGas: estimatedGas.toString(),
      gasPriceWei: gasPriceWei.toString(),
      estimatedFeeWeibars: estimatedFeeWeibars.toString(),
      estimatedFeeHbar,
      reason: 'eth_call / simulateContract succeeded without revert.',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const shortReason = message.split('\n').slice(0, 4).join(' | ');
    return {
      attempted: true,
      supported: !message.toLowerCase().includes('unsupported'),
      succeeded: false,
      simulatedAmounts: null,
      estimatedGas: null,
      gasPriceWei: null,
      estimatedFeeWeibars: null,
      estimatedFeeHbar: null,
      reason: `Read-only simulation reverted/failed on relay: ${shortReason}`,
    };
  }
}

interface MirrorAccountResponse {
  account?: string;
  evm_address?: string;
  balance?: {
    balance?: number;
  };
}

interface MirrorTokenBalanceResponse {
  tokens?: Array<{
    token_id: string;
    balance: number;
  }>;
}

export async function fetchMirrorAccountStatus(
  accountOrEvmAddress: string | undefined | null,
  mirrorUrl: string = HEDERA_TESTNET_MIRROR_URL
): Promise<AccountStatus> {
  if (!accountOrEvmAddress || !accountOrEvmAddress.trim()) {
    return {
      configured: false,
      queryInput: null,
      accountId: null,
      evmAddress: null,
      hbarBalanceTinybars: null,
      hbarBalanceFormatted: null,
      sauceAssociated: null,
      sauceBalanceUnits: null,
      sauceBalanceFormatted: null,
      error: null,
    };
  }

  const queryInput = accountOrEvmAddress.trim();
  try {
    const acctRes = await fetch(
      `${mirrorUrl}/accounts/${encodeURIComponent(queryInput)}`
    );
    if (!acctRes.ok) {
      const isEvm = /^0x[0-9a-fA-F]{40}$/.test(queryInput);
      return {
        configured: true,
        queryInput,
        accountId: null,
        evmAddress: isEvm ? (queryInput as Address) : null,
        hbarBalanceTinybars: acctRes.status === 404 ? '0' : null,
        hbarBalanceFormatted: acctRes.status === 404 ? '0.00000000' : null,
        sauceAssociated: acctRes.status === 404 ? false : null,
        sauceBalanceUnits: acctRes.status === 404 ? '0' : null,
        sauceBalanceFormatted: acctRes.status === 404 ? '0.000000' : null,
        error:
          acctRes.status === 404
            ? 'Account not yet created/funded on Hedera Testnet Mirror Node (404).'
            : `Mirror Node account lookup failed (${acctRes.status} ${acctRes.statusText})`,
      };
    }

    const acctData = (await acctRes.json()) as MirrorAccountResponse;
    const accountId = acctData.account ?? null;
    const evmAddress = (acctData.evm_address as Address | undefined) ?? null;
    const tinybars =
      typeof acctData.balance?.balance === 'number'
        ? BigInt(acctData.balance.balance)
        : null;

    let sauceAssociated: boolean | null = null;
    let sauceBalanceUnits: string | null = null;
    let sauceBalanceFormatted: string | null = null;

    if (accountId) {
      const tokRes = await fetch(
        `${mirrorUrl}/accounts/${encodeURIComponent(accountId)}/tokens?token.id=${SAUCE_TOKEN.accountId}`
      );
      if (tokRes.ok) {
        const tokData = (await tokRes.json()) as MirrorTokenBalanceResponse;
        const entry = tokData.tokens?.find(
          (t) => t.token_id === SAUCE_TOKEN.accountId
        );
        if (entry) {
          sauceAssociated = true;
          const bal = BigInt(entry.balance);
          sauceBalanceUnits = bal.toString();
          sauceBalanceFormatted = formatUnits(bal, SAUCE_TOKEN.decimals);
        } else {
          sauceAssociated = false;
          sauceBalanceUnits = '0';
          sauceBalanceFormatted = '0.000000';
        }
      }
    }

    return {
      configured: true,
      queryInput,
      accountId,
      evmAddress,
      hbarBalanceTinybars: tinybars !== null ? tinybars.toString() : null,
      hbarBalanceFormatted:
        tinybars !== null ? formatUnits(tinybars, 8) : null,
      sauceAssociated,
      sauceBalanceUnits,
      sauceBalanceFormatted,
      error: null,
    };
  } catch (err) {
    return {
      configured: true,
      queryInput,
      accountId: null,
      evmAddress: null,
      hbarBalanceTinybars: null,
      hbarBalanceFormatted: null,
      sauceAssociated: null,
      sauceBalanceUnits: null,
      sauceBalanceFormatted: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
