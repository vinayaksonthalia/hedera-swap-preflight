import { defineChain, type Chain } from 'viem';

export const HEDERA_TESTNET_CHAIN_ID = 296;
export const HEDERA_TESTNET_RPC_URL = 'https://testnet.hashio.io/api';
export const HEDERA_TESTNET_MIRROR_URL = 'https://testnet.mirrornode.hedera.com/api/v1';

export const hederaTestnetChain: Chain = defineChain({
  id: HEDERA_TESTNET_CHAIN_ID,
  name: 'Hedera Testnet',
  nativeCurrency: {
    name: 'HBAR',
    symbol: 'HBAR',
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [HEDERA_TESTNET_RPC_URL],
    },
  },
});

export const SAUCERSWAP_V1_ROUTER = {
  name: 'SaucerSwap V1 Router',
  accountId: '0.0.19264',
  evmAddress: '0x0000000000000000000000000000000000004b40',
} as const;

export const WHBAR_TOKEN = {
  symbol: 'WHBAR',
  name: 'Wrapped Hbar',
  accountId: '0.0.15058',
  evmAddress: '0x0000000000000000000000000000000000003ad2',
  decimals: 8,
} as const;

export const SAUCE_TOKEN = {
  symbol: 'SAUCE',
  name: 'Sauce',
  accountId: '0.0.1183558',
  evmAddress: '0x0000000000000000000000000000000000120f46',
  decimals: 6,
} as const;

export const PINNED_SWAP_PATH = [
  WHBAR_TOKEN.evmAddress,
  SAUCE_TOKEN.evmAddress,
] as const;

export const FIXED_SMOKE_INPUT_HBAR = '0.1';
export const DEFAULT_SLIPPAGE_BPS = 100; // 1.00%
export const DEFAULT_DEADLINE_SECONDS = 300; // 5 minutes
export const DEFAULT_FEE_CEILING_HBAR = '0.5'; // Hard gas fee ceiling for 0.1 HBAR smoke swap

export const SAUCERSWAP_V1_ROUTER_ABI = [
  {
    type: 'function',
    name: 'factory',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'getAmountsOut',
    stateMutability: 'view',
    inputs: [
      { name: 'amountIn', type: 'uint256' },
      { name: 'path', type: 'address[]' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'swapExactETHForTokens',
    stateMutability: 'payable',
    inputs: [
      { name: 'amountOutMin', type: 'uint256' },
      { name: 'path', type: 'address[]' },
      { name: 'to', type: 'address' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [{ name: 'amounts', type: 'uint256[]' }],
  },
] as const;
