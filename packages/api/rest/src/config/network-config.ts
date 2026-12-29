/**
 * @fileoverview Centralized Stellar network configuration for the REST API
 * @description Resolves and validates Horizon URL, Soroban RPC URL, and network
 *              passphrase from environment variables, reusing @galaxy-kj/core-stellar-sdk
 *              network definitions and failing fast on mainnet/testnet mismatches.
 */

import { Networks } from '@stellar/stellar-sdk';
import type { NetworkDefinition, NetworkName } from '@galaxy-kj/core-stellar-sdk';

export type ApiNetworkName = NetworkName;

interface CoreNetworkUtilsModule {
  NETWORKS?: Record<NetworkName, NetworkDefinition>;
  resolveNetwork?: (name?: NetworkName) => NetworkDefinition;
}

function loadCoreNetworkUtils(): CoreNetworkUtilsModule {
  try {
    // Reuse @galaxy-kj/core-stellar-sdk network-utils when loadable in current CJS/ESM runtime
    return require('@galaxy-kj/core-stellar-sdk/utils/network-utils') as CoreNetworkUtilsModule;
  } catch {
    return {};
  }
}

const { NETWORKS, resolveNetwork } = loadCoreNetworkUtils();

export interface ApiNetworkConfig {
  network: ApiNetworkName;
  horizonUrl: string;
  rpcUrl: string;
  networkPassphrase: string;
}

const TESTNET_PASSPHRASE = Networks?.TESTNET || 'Test SDF Network ; September 2015';
const MAINNET_PASSPHRASE = Networks?.PUBLIC || 'Public Global Stellar Network ; September 2015';
const FUTURENET_PASSPHRASE = Networks?.FUTURENET || 'Test SDF Future Network ; October 2022';

const FALLBACK_DEFAULTS: Record<ApiNetworkName, ApiNetworkConfig> = {
  testnet: {
    network: 'testnet',
    horizonUrl: NETWORKS?.testnet?.horizonUrl || 'https://horizon-testnet.stellar.org',
    rpcUrl: NETWORKS?.testnet?.rpcUrl || 'https://soroban-testnet.stellar.org',
    networkPassphrase: NETWORKS?.testnet?.networkPassphrase || TESTNET_PASSPHRASE,
  },
  mainnet: {
    network: 'mainnet',
    horizonUrl: NETWORKS?.mainnet?.horizonUrl || 'https://horizon.stellar.org',
    rpcUrl: NETWORKS?.mainnet?.rpcUrl || 'https://soroban.stellar.org',
    networkPassphrase: NETWORKS?.mainnet?.networkPassphrase || MAINNET_PASSPHRASE,
  },
  futurenet: {
    network: 'futurenet',
    horizonUrl: NETWORKS?.futurenet?.horizonUrl || 'https://horizon-futurenet.stellar.org',
    rpcUrl: NETWORKS?.futurenet?.rpcUrl || 'https://rpc-futurenet.stellar.org',
    networkPassphrase: NETWORKS?.futurenet?.networkPassphrase || FUTURENET_PASSPHRASE,
  },
};

function parseNetworkName(raw: string | undefined): ApiNetworkName {
  const normalized = (raw || 'testnet').trim().toLowerCase();
  if (normalized === 'testnet') return 'testnet';
  if (normalized === 'mainnet' || normalized === 'public') return 'mainnet';
  if (normalized === 'futurenet') return 'futurenet';
  throw new Error(
    `Invalid STELLAR_NETWORK="${raw}". Expected "testnet", "mainnet", or "futurenet".`
  );
}

function validateHttpUrl(label: string, value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL, received "${value}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use http or https protocol, received "${value}"`);
  }
}

function pointsToNonMainnetEndpoint(urlValue: string): boolean {
  const lower = urlValue.toLowerCase();
  return lower.includes('testnet') || lower.includes('futurenet');
}

function isNonMainnetPassphrase(passphrase: string): boolean {
  return (
    passphrase === TESTNET_PASSPHRASE ||
    passphrase === FUTURENET_PASSPHRASE ||
    /test sdf/i.test(passphrase)
  );
}

export function validateNetworkConfig(
  configOrEnv: ApiNetworkConfig | NodeJS.ProcessEnv = process.env
): ApiNetworkConfig {
  const resolved = isApiNetworkConfig(configOrEnv)
    ? configOrEnv
    : resolveFromEnv(configOrEnv);

  validateHttpUrl('STELLAR_HORIZON_URL', resolved.horizonUrl);
  validateHttpUrl('STELLAR_RPC_URL', resolved.rpcUrl);

  if (!resolved.networkPassphrase || !resolved.networkPassphrase.trim()) {
    throw new Error('STELLAR_NETWORK_PASSPHRASE must not be empty');
  }

  if (resolved.network === 'mainnet') {
    if (isNonMainnetPassphrase(resolved.networkPassphrase)) {
      throw new Error(
        `Invalid network configuration: STELLAR_NETWORK=mainnet cannot use testnet/futurenet passphrase "${resolved.networkPassphrase}"`
      );
    }
    if (pointsToNonMainnetEndpoint(resolved.horizonUrl)) {
      throw new Error(
        `Invalid network configuration: STELLAR_NETWORK=mainnet cannot use testnet/futurenet Horizon URL "${resolved.horizonUrl}"`
      );
    }
    if (pointsToNonMainnetEndpoint(resolved.rpcUrl)) {
      throw new Error(
        `Invalid network configuration: STELLAR_NETWORK=mainnet cannot use testnet/futurenet RPC URL "${resolved.rpcUrl}"`
      );
    }
  }

  return resolved;
}

function isApiNetworkConfig(val: unknown): val is ApiNetworkConfig {
  return (
    typeof val === 'object' &&
    val !== null &&
    'network' in val &&
    'horizonUrl' in val &&
    'rpcUrl' in val &&
    'networkPassphrase' in val
  );
}

function resolveFromEnv(env: NodeJS.ProcessEnv): ApiNetworkConfig {
  const network = parseNetworkName(env.STELLAR_NETWORK);
  const base = FALLBACK_DEFAULTS[network];
  const sdkResolved =
    env === process.env && typeof resolveNetwork === 'function'
      ? resolveNetwork(network)
      : undefined;

  return {
    network,
    horizonUrl: env.STELLAR_HORIZON_URL || sdkResolved?.horizonUrl || base.horizonUrl,
    rpcUrl: env.STELLAR_RPC_URL || sdkResolved?.rpcUrl || base.rpcUrl,
    networkPassphrase:
      env.STELLAR_NETWORK_PASSPHRASE || sdkResolved?.networkPassphrase || base.networkPassphrase,
  };
}

export function getNetworkConfig(env: NodeJS.ProcessEnv = process.env): ApiNetworkConfig {
  return validateNetworkConfig(resolveFromEnv(env));
}

export function getNetworkFor(
  target: 'testnet' | 'mainnet',
  env: NodeJS.ProcessEnv = process.env
): ApiNetworkConfig {
  const active = parseNetworkName(env.STELLAR_NETWORK);
  if (target === active) {
    return getNetworkConfig(env);
  }
  const base = FALLBACK_DEFAULTS[target];
  const config: ApiNetworkConfig =
    target === 'mainnet'
      ? {
          network: 'mainnet',
          horizonUrl: env.STELLAR_HORIZON_URL_MAINNET || base.horizonUrl,
          rpcUrl: env.STELLAR_RPC_URL_MAINNET || base.rpcUrl,
          networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE_MAINNET || base.networkPassphrase,
        }
      : { ...base };
  return validateNetworkConfig(config);
}

export const networkConfig: ApiNetworkConfig = {
  get network(): ApiNetworkName {
    return getNetworkConfig().network;
  },
  get horizonUrl(): string {
    return getNetworkConfig().horizonUrl;
  },
  get rpcUrl(): string {
    return getNetworkConfig().rpcUrl;
  },
  get networkPassphrase(): string {
    return getNetworkConfig().networkPassphrase;
  },
};
