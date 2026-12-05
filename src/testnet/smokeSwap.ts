import fs from 'node:fs';
import path from 'node:path';
import {
  encodeFunctionData,
  keccak256,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
  type AccountStatus,
} from '../adapters/hedera.js';
import {
  DEFAULT_DEADLINE_SECONDS,
  DEFAULT_SLIPPAGE_BPS,
  FIXED_SMOKE_INPUT_HBAR,
  HEDERA_TESTNET_CHAIN_ID,
  HEDERA_TESTNET_MIRROR_URL,
  PINNED_SWAP_PATH,
  SAUCERSWAP_V1_ROUTER,
  SAUCERSWAP_V1_ROUTER_ABI,
  SAUCE_TOKEN,
} from '../preflight/constants.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from '../preflight/units.js';
import { validatePinnedRoute } from '../preflight/validation.js';

export interface SmokeSwapResult {
  mode: 'LIVE_SMOKE_SWAP';
  executedAtIso: string;
  network: {
    name: string;
    chainId: number;
  };
  account: {
    accountId: string;
    evmAddress: Address;
  };
  preBroadcast: {
    txHash: Hex;
    nonce: number;
    inputHbar: string;
    weibarsTxValue: string;
    expectedSauceOutUnits: string;
    expectedSauceOutFormatted: string;
    minOutUnits: string;
    minOutFormatted: string;
    estimatedGas: string;
    gasPriceWei: string;
    estimatedFeeHbar: string;
    feeCeilingHbar: string;
    deadlineUnix: string;
  };
  beforeBalances: {
    hbarTinybars: string;
    hbarFormatted: string;
    sauceAssociated: boolean;
    sauceUnits: string;
    sauceFormatted: string;
  };
  receipt: {
    status: string;
    blockNumber: string;
    gasUsed: string;
    effectiveGasPriceWei: string;
    actualFeeWeibars: string;
    actualFeeHbar: string;
    hashscanUrl: string;
  };
  mirrorRecord: {
    contractResultStatus: string | null;
    transactionId: string | null;
    consensusTimestamp: string | null;
  };
  afterBalances: {
    hbarTinybars: string;
    hbarFormatted: string;
    sauceAssociated: boolean;
    sauceUnits: string;
    sauceFormatted: string;
    sauceDeltaUnits: string;
    sauceDeltaFormatted: string;
    meetsMinOut: boolean;
  };
}

function loadPrivateKeyFromEnv(): Hex {
  let pk = process.env.HEDERA_TESTNET_PRIVATE_KEY?.trim();
  if (!pk) {
    const dotEnvPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(dotEnvPath)) {
      const content = fs.readFileSync(dotEnvPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        if (line.slice(0, eqIdx).trim() === 'HEDERA_TESTNET_PRIVATE_KEY') {
          pk = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
          break;
        }
      }
    }
  }
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    throw new Error(
      'Missing or invalid HEDERA_TESTNET_PRIVATE_KEY in environment or .env'
    );
  }
  return pk as Hex;
}

async function waitForMirrorPostSwap(
  accountId: string,
  txHash: Hex,
  expectedMinSauceUnits: bigint
): Promise<{
  afterStatus: AccountStatus;
  contractResultStatus: string | null;
  transactionId: string | null;
  consensusTimestamp: string | null;
}> {
  const maxAttempts = 12;
  let lastStatus: AccountStatus | null = null;
  let contractResultStatus: string | null = null;
  let transactionId: string | null = null;
  let consensusTimestamp: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const [statusRes, crRes] = await Promise.all([
      fetchMirrorAccountStatus(accountId),
      fetch(`${HEDERA_TESTNET_MIRROR_URL}/contracts/results/${txHash}`).catch(
        () => null
      ),
    ]);

    lastStatus = statusRes;

    if (crRes && crRes.ok) {
      const crData = (await crRes.json()) as {
        result?: string;
        timestamp?: string;
      };
      contractResultStatus = crData.result ?? null;
      consensusTimestamp = crData.timestamp ?? null;

      if (consensusTimestamp && !transactionId) {
        const txRes = await fetch(
          `${HEDERA_TESTNET_MIRROR_URL}/transactions?timestamp=${encodeURIComponent(consensusTimestamp)}`
        ).catch(() => null);
        if (txRes && txRes.ok) {
          const txData = (await txRes.json()) as {
            transactions?: Array<{ transaction_id?: string }>;
          };
          transactionId = txData.transactions?.[0]?.transaction_id ?? null;
        }
      }
    }

    const sauceBal = BigInt(statusRes.sauceBalanceUnits ?? '0');
    if (
      statusRes.sauceAssociated === true &&
      sauceBal >= expectedMinSauceUnits &&
      contractResultStatus !== null
    ) {
      return {
        afterStatus: statusRes,
        contractResultStatus,
        transactionId,
        consensusTimestamp,
      };
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 2500));
    }
  }

  if (!lastStatus) {
    throw new Error('Failed to fetch after-swap Mirror Node account status');
  }

  return {
    afterStatus: lastStatus,
    contractResultStatus,
    transactionId,
    consensusTimestamp,
  };
}

export async function executeApprovedSmokeSwap(params: {
  feeCeilingHbar: string;
  slippageBps?: number;
  expectedAccountId?: string;
}): Promise<SmokeSwapResult> {
  const slippageBps = params.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  const feeCeilingWeibars = parseDecimalToUnits(params.feeCeilingHbar, 18);
  const feeCeilingTinybars = parseDecimalToUnits(params.feeCeilingHbar, 8);
  if (feeCeilingWeibars <= 0n) {
    throw new Error(`Invalid fee ceiling: ${params.feeCeilingHbar}`);
  }

  const account = privateKeyToAccount(loadPrivateKeyFromEnv());
  const client = createHederaTestnetClient();

  // 1. Record before-swap balances from Mirror Node
  const beforeStatus = await fetchMirrorAccountStatus(account.address);
  if (!beforeStatus.accountId || !beforeStatus.evmAddress) {
    throw new Error(
      `Signer account ${account.address} not found on Mirror Node: ${beforeStatus.error ?? 'unknown error'}`
    );
  }
  if (
    params.expectedAccountId &&
    beforeStatus.accountId !== params.expectedAccountId
  ) {
    throw new Error(
      `Expected account ${params.expectedAccountId}, got ${beforeStatus.accountId}`
    );
  }

  const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
  const beforeHbarTinybars = BigInt(beforeStatus.hbarBalanceTinybars ?? '0');
  const requiredTinybars = conversion.tinybarsQuoteUnits + feeCeilingTinybars;
  if (beforeHbarTinybars < requiredTinybars) {
    throw new Error(
      `Insufficient HBAR balance: have ${beforeStatus.hbarBalanceFormatted}, need >= ${formatUnits(requiredTinybars, 8)}`
    );
  }

  // 2. Refresh live quote + simulation + gas/fee estimate
  const quote = await fetchVerifiedQuote(client, conversion.tinybarsQuoteUnits);
  validatePinnedRoute({
    chainId: quote.chainId,
    routerAddress: quote.routerAddress,
    path: quote.path,
  });

  const nowMs = Date.now();
  const deadlineUnix = BigInt(
    Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS
  );
  const minOut = calculateMinOut(quote.expectedSauceOut, slippageBps);

  const simulation = await simulateSwapReadOnly(client, {
    account: account.address,
    recipient: account.address,
    weibarsTxValue: conversion.weibarsTxValue,
    minOut,
    deadlineUnix,
  });

  // 3. Enforce all pre-sign safety checks
  if (!simulation.succeeded) {
    throw new Error(`Aborting before sign: simulation failed (${simulation.reason})`);
  }
  if (!simulation.estimatedGas || !simulation.gasPriceWei || !simulation.estimatedFeeWeibars) {
    throw new Error('Aborting before sign: gas/fee estimation unavailable');
  }
  const estimatedFeeWeibars = BigInt(simulation.estimatedFeeWeibars);
  if (estimatedFeeWeibars > feeCeilingWeibars) {
    throw new Error(
      `Aborting before sign: estimated fee ${simulation.estimatedFeeHbar} HBAR exceeds ceiling ${params.feeCeilingHbar} HBAR`
    );
  }

  // 4. Prepare, sign locally, and persist/record txHash + nonce BEFORE broadcast
  const calldata = encodeFunctionData({
    abi: SAUCERSWAP_V1_ROUTER_ABI,
    functionName: 'swapExactETHForTokens',
    args: [minOut, [...PINNED_SWAP_PATH], account.address, deadlineUnix],
  });

  const gasLimit = (BigInt(simulation.estimatedGas) * 110n) / 100n; // +10% buffer, still check max fee
  const gasPrice = BigInt(simulation.gasPriceWei);
  if (gasLimit * gasPrice > feeCeilingWeibars) {
    throw new Error(
      `Aborting before sign: buffered gas limit fee (${formatUnits(gasLimit * gasPrice, 18)} HBAR) exceeds ceiling ${params.feeCeilingHbar} HBAR`
    );
  }

  const preparedRequest = await client.prepareTransactionRequest({
    account,
    to: SAUCERSWAP_V1_ROUTER.evmAddress,
    data: calldata,
    value: conversion.weibarsTxValue,
    gas: gasLimit,
    gasPrice,
    chain: client.chain,
    type: 'legacy',
  });

  const signedSerializedTx = await account.signTransaction(preparedRequest);
  const txHash = keccak256(signedSerializedTx);
  const nonce = Number(preparedRequest.nonce);

  console.error(
    `[pre-broadcast] Recorded txHash=${txHash} nonce=${nonce} chainId=${HEDERA_TESTNET_CHAIN_ID} from=${beforeStatus.accountId}`
  );

  // 5. Broadcast exactly one transaction; reconcile by txHash if sendRawTransaction is uncertain
  let broadcastErr: unknown = null;
  try {
    const sentHash = await client.sendRawTransaction({
      serializedTransaction: signedSerializedTx,
    });
    if (sentHash.toLowerCase() !== txHash.toLowerCase()) {
      throw new Error(
        `Relay returned unexpected hash ${sentHash} != precomputed ${txHash}`
      );
    }
  } catch (err) {
    broadcastErr = err;
    console.error(
      `[reconcile] sendRawTransaction threw (${err instanceof Error ? err.message : String(err)}); reconciling by txHash=${txHash} without retrying.`
    );
  }

  // 6. Verify relay receipt & Mirror Node record + after-swap balances
  const receipt = await client
    .waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    })
    .catch((receiptErr) => {
      if (broadcastErr) {
        throw new Error(
          `Broadcast failed (${broadcastErr instanceof Error ? broadcastErr.message : String(broadcastErr)}) and receipt reconciliation failed (${receiptErr instanceof Error ? receiptErr.message : String(receiptErr)}) for txHash=${txHash}`
        );
      }
      throw receiptErr;
    });

  if (receipt.status !== 'success') {
    throw new Error(
      `Transaction ${txHash} failed on-chain with status=${receipt.status}`
    );
  }

  const effectiveGasPrice = receipt.effectiveGasPrice ?? gasPrice;
  const actualFeeWeibars = receipt.gasUsed * effectiveGasPrice;

  const beforeSauceUnits = BigInt(beforeStatus.sauceBalanceUnits ?? '0');
  const mirrorPost = await waitForMirrorPostSwap(
    beforeStatus.accountId,
    txHash,
    beforeSauceUnits + minOut
  );

  const afterSauceUnits = BigInt(mirrorPost.afterStatus.sauceBalanceUnits ?? '0');
  const sauceDeltaUnits = afterSauceUnits - beforeSauceUnits;

  return {
    mode: 'LIVE_SMOKE_SWAP',
    executedAtIso: new Date().toISOString(),
    network: {
      name: 'Hedera Testnet',
      chainId: HEDERA_TESTNET_CHAIN_ID,
    },
    account: {
      accountId: beforeStatus.accountId,
      evmAddress: account.address,
    },
    preBroadcast: {
      txHash,
      nonce,
      inputHbar: conversion.hbar,
      weibarsTxValue: conversion.weibarsTxValue.toString(),
      expectedSauceOutUnits: quote.expectedSauceOut.toString(),
      expectedSauceOutFormatted: `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
      minOutUnits: minOut.toString(),
      minOutFormatted: `${formatUnits(minOut, SAUCE_TOKEN.decimals)} SAUCE`,
      estimatedGas: simulation.estimatedGas,
      gasPriceWei: simulation.gasPriceWei,
      estimatedFeeHbar: `${simulation.estimatedFeeHbar} HBAR`,
      feeCeilingHbar: `${params.feeCeilingHbar} HBAR`,
      deadlineUnix: deadlineUnix.toString(),
    },
    beforeBalances: {
      hbarTinybars: beforeHbarTinybars.toString(),
      hbarFormatted: `${beforeStatus.hbarBalanceFormatted ?? '0'} HBAR`,
      sauceAssociated: Boolean(beforeStatus.sauceAssociated),
      sauceUnits: beforeSauceUnits.toString(),
      sauceFormatted: `${formatUnits(beforeSauceUnits, SAUCE_TOKEN.decimals)} SAUCE`,
    },
    receipt: {
      status: receipt.status,
      blockNumber: receipt.blockNumber.toString(),
      gasUsed: receipt.gasUsed.toString(),
      effectiveGasPriceWei: effectiveGasPrice.toString(),
      actualFeeWeibars: actualFeeWeibars.toString(),
      actualFeeHbar: `${formatUnits(actualFeeWeibars, 18)} HBAR`,
      hashscanUrl: `https://hashscan.io/testnet/transaction/${txHash}`,
    },
    mirrorRecord: {
      contractResultStatus: mirrorPost.contractResultStatus,
      transactionId: mirrorPost.transactionId,
      consensusTimestamp: mirrorPost.consensusTimestamp,
    },
    afterBalances: {
      hbarTinybars: mirrorPost.afterStatus.hbarBalanceTinybars ?? '0',
      hbarFormatted: `${mirrorPost.afterStatus.hbarBalanceFormatted ?? '0'} HBAR`,
      sauceAssociated: Boolean(mirrorPost.afterStatus.sauceAssociated),
      sauceUnits: afterSauceUnits.toString(),
      sauceFormatted: `${formatUnits(afterSauceUnits, SAUCE_TOKEN.decimals)} SAUCE`,
      sauceDeltaUnits: sauceDeltaUnits.toString(),
      sauceDeltaFormatted: `${formatUnits(sauceDeltaUnits, SAUCE_TOKEN.decimals)} SAUCE`,
      meetsMinOut: sauceDeltaUnits >= minOut,
    },
  };
}
