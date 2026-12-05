import {
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from './constants.js';

export type ValidationErrorCode =
  | 'WRONG_CHAIN_ID'
  | 'WRONG_ROUTER_ADDRESS'
  | 'INVALID_ROUTE_LENGTH'
  | 'WRONG_INPUT_TOKEN'
  | 'WRONG_OUTPUT_TOKEN';

export class PreflightValidationError extends Error {
  readonly code: ValidationErrorCode;

  constructor(code: ValidationErrorCode, message: string) {
    super(message);
    this.name = 'PreflightValidationError';
    this.code = code;
  }
}

function normalizeEvmAddress(address: string): string {
  return address.trim().toLowerCase();
}

export function validateNetwork(chainId: number): void {
  if (chainId !== HEDERA_TESTNET_CHAIN_ID) {
    throw new PreflightValidationError(
      'WRONG_CHAIN_ID',
      `Expected Hedera Testnet chainId ${HEDERA_TESTNET_CHAIN_ID}, got ${chainId}`
    );
  }
}

export interface RouteValidationInput {
  chainId: number;
  routerAddress: string;
  path: readonly string[];
}

export function validatePinnedRoute(input: RouteValidationInput): void {
  validateNetwork(input.chainId);

  if (
    normalizeEvmAddress(input.routerAddress) !==
    normalizeEvmAddress(SAUCERSWAP_V1_ROUTER.evmAddress)
  ) {
    throw new PreflightValidationError(
      'WRONG_ROUTER_ADDRESS',
      `Expected SaucerSwap V1 router ${SAUCERSWAP_V1_ROUTER.evmAddress} (${SAUCERSWAP_V1_ROUTER.accountId}), got ${input.routerAddress}`
    );
  }

  if (input.path.length !== 2) {
    throw new PreflightValidationError(
      'INVALID_ROUTE_LENGTH',
      `Expected 2-hop pinned path [WHBAR, SAUCE], got length ${input.path.length}`
    );
  }

  if (
    normalizeEvmAddress(input.path[0]) !==
    normalizeEvmAddress(WHBAR_TOKEN.evmAddress)
  ) {
    throw new PreflightValidationError(
      'WRONG_INPUT_TOKEN',
      `Expected input token WHBAR ${WHBAR_TOKEN.evmAddress} (${WHBAR_TOKEN.accountId}), got ${input.path[0]}`
    );
  }

  if (
    normalizeEvmAddress(input.path[1]) !==
    normalizeEvmAddress(SAUCE_TOKEN.evmAddress)
  ) {
    throw new PreflightValidationError(
      'WRONG_OUTPUT_TOKEN',
      `Expected output token SAUCE ${SAUCE_TOKEN.evmAddress} (${SAUCE_TOKEN.accountId}), got ${input.path[1]}`
    );
  }
}
