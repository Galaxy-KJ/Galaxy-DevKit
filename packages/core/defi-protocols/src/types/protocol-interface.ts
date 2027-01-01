/**
 * @fileoverview Base interface for all DeFi protocol integrations
 * @description Defines the contract that all DeFi protocols must implement
 * @author Galaxy DevKit Team
 * @version 1.0.0
 * @since 2024-01-15
 */

import {
  Asset,
  TransactionResult,
  Position,
  HealthFactor,
  APYInfo,
  ProtocolStats,
  SwapQuote,
  LiquidityPool,
  ProtocolConfig,
  ProtocolType
} from './defi-types.js';

/**
 * Base interface for all DeFi protocol implementations
 * @interface IDefiProtocol
 * @description Each protocol (Blend, Soroswap, etc.) must implement this interface
 */
export interface IDefiProtocol {
  /**
   * Protocol identifier (e.g., 'blend', 'soroswap')
   */
  readonly protocolId: string;

  /**
   * Protocol display name (e.g., 'Blend Protocol', 'Soroswap')
   */
  readonly name: string;

  /**
   * Protocol type (lending, dex, liquidity, etc.)
   */
  readonly type: ProtocolType;

  /**
   * Protocol configuration
   */
  readonly config: ProtocolConfig;

  /**
   * Initialize the protocol connection
   * @returns {Promise<void>}
   */
  initialize(): Promise<void>;

  /**
   * Check if protocol is initialized and connected
   * @returns {boolean}
   */
  isInitialized(): boolean;

  /**
   * Get protocol statistics
   * @returns {Promise<ProtocolStats>}
   */
  getStats(): Promise<ProtocolStats>;

  // ========================================
  // LENDING & BORROWING OPERATIONS
  // ========================================

  /**
   * Supply assets to the protocol
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} asset - Asset to supply
   * @param {string} amount - Amount to supply
   * @returns {Promise<TransactionResult>}
   */
  supply(
    walletAddress: string,
    privateKey: string,
    asset: Asset,
    amount: string
  ): Promise<TransactionResult>;

  /**
   * Borrow assets from the protocol
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} asset - Asset to borrow
   * @param {string} amount - Amount to borrow
   * @returns {Promise<TransactionResult>}
   */
  borrow(
    walletAddress: string,
    privateKey: string,
    asset: Asset,
    amount: string
  ): Promise<TransactionResult>;

  /**
   * Repay borrowed assets
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} asset - Asset to repay
   * @param {string} amount - Amount to repay
   * @returns {Promise<TransactionResult>}
   */
  repay(
    walletAddress: string,
    privateKey: string,
    asset: Asset,
    amount: string
  ): Promise<TransactionResult>;

  /**
   * Withdraw supplied assets
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} asset - Asset to withdraw
   * @param {string} amount - Amount to withdraw
   * @returns {Promise<TransactionResult>}
   */
  withdraw(
    walletAddress: string,
    privateKey: string,
    asset: Asset,
    amount: string
  ): Promise<TransactionResult>;

  // ========================================
  // POSITION MANAGEMENT
  // ========================================

  /**
   * Get user's position in the protocol
   * @param {string} address - User address
   * @returns {Promise<Position>}
   */
  getPosition(address: string): Promise<Position>;

  /**
   * Get user's health factor
   * @param {string} address - User address
   * @returns {Promise<HealthFactor>}
   */
  getHealthFactor(address: string): Promise<HealthFactor>;

  // ========================================
  // PROTOCOL INFORMATION
  // ========================================

  /**
   * Get supply APY for an asset
   * @param {Asset} asset - Asset to query
   * @returns {Promise<APYInfo>}
   */
  getSupplyAPY(asset: Asset): Promise<APYInfo>;

  /**
   * Get borrow APY for an asset
   * @param {Asset} asset - Asset to query
   * @returns {Promise<APYInfo>}
   */
  getBorrowAPY(asset: Asset): Promise<APYInfo>;

  /**
   * Get total supply for an asset
   * @param {Asset} asset - Asset to query
   * @returns {Promise<string>}
   */
  getTotalSupply(asset: Asset): Promise<string>;

  /**
   * Get total borrow for an asset
   * @param {Asset} asset - Asset to query
   * @returns {Promise<string>}
   */
  getTotalBorrow(asset: Asset): Promise<string>;

  // ========================================
  // DEX OPERATIONS (Optional - for DEX protocols)
  // ========================================

  /**
   * Execute a token swap
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} tokenIn - Input token
   * @param {Asset} tokenOut - Output token
   * @param {string} amountIn - Amount of input token
   * @param {string} minAmountOut - Minimum amount of output token
   * @returns {Promise<TransactionResult>}
   */
  swap?(
    walletAddress: string,
    privateKey: string,
    tokenIn: Asset,
    tokenOut: Asset,
    amountIn: string,
    minAmountOut: string
  ): Promise<TransactionResult>;

  /**
   * Get swap quote
   * @param {Asset} tokenIn - Input token
   * @param {Asset} tokenOut - Output token
   * @param {string} amountIn - Amount of input token
   * @param {number} slippageTolerance - Optional adapter-specific slippage fraction (SDEX: 0 to 0.5)
   * @returns {Promise<SwapQuote>}
   */
  getSwapQuote?(
    tokenIn: Asset,
    tokenOut: Asset,
    amountIn: string,
    slippageTolerance?: number
  ): Promise<SwapQuote>;

  /**
   * Add liquidity to a pool
   * @param {string} walletAddress - User wallet address
   * @param {string} privateKey - User private key for signing
   * @param {Asset} tokenA - First token
   * @param {Asset} tokenB - Second token
   * @param {string} amountA - Amount of first token
   * @param {string} amountB - Amount of second token
   * @returns {Promise<TransactionResult>}
   */
  addLiquidity?(
    walletAddress: string,
    privateKey: string,
    tokenA: Asset,
    tokenB: Asset,
    amountA: string,
    amountB: string
  ): Promise<TransactionResult>;

  removeLiquidity?(
    walletAddress: string,
    privateKey: string,
    tokenA: Asset,
    tokenB: Asset,
    poolAddress: string,
    liquidity: string,
    amountAMin?: string,
    amountBMin?: string
  ): Promise<TransactionResult>;

  /**
   * Get liquidity pool information
   * @param {Asset} tokenA - First token
   * @param {Asset} tokenB - Second token
   * @returns {Promise<LiquidityPool>}
   */
  getLiquidityPool?(tokenA: Asset, tokenB: Asset): Promise<LiquidityPool>;

  /**
   * Read the two tokens held by a pair contract, given the pair address.
   * Used to resolve the tokens of a pool when the caller only knows the
   * contract address (no assumption about which tokens the pool holds).
   * @param {string} pairAddress - Pair contract address
   * @returns {Promise<{ token0: Asset; token1: Asset }>} The pair's tokens
   */
  getPairTokens?(pairAddress: string): Promise<{ token0: Asset; token1: Asset }>;

  /**
   * Get analytics for a specific liquidity pool
   * @param {string} poolAddress - Pair/pool contract address
   * @returns {Promise<PoolAnalytics>}
   */
  getPoolAnalytics?(poolAddress: string): Promise<PoolAnalytics>;

  /**
   * Get analytics for all registered liquidity pools
   * @returns {Promise<PoolAnalytics[]>}
   */
  getAllPoolsAnalytics?(): Promise<PoolAnalytics[]>;
}

/**
 * Liquidity pool analytics including TVL, volume, APR, and spot prices
 * @interface PoolAnalytics
 */
export interface PoolAnalytics {
  /** Pair/pool contract address */
  poolAddress: string;
  /** First token in the pair */
  token0: Asset;
  /** Second token in the pair */
  token1: Asset;
  /** Raw reserve of token0 in stroops (i128) */
  reserve0: bigint;
  /** Raw reserve of token1 in stroops (i128) */
  reserve1: bigint;
  /** Total value locked in USD (requires oracle; 0 if unavailable) */
  tvlUsd: number;
  /** 24-hour trading volume in USD (requires event data; 0 if unavailable) */
  volume24hUsd: number;
  /** Annualised fee APR: (volume24h * 0.003 * 365) / TVL; 0 if TVL is zero */
  feeApr: number;
  /** Spot price of token0 denominated in token1 (reserve1 / reserve0) */
  priceToken0InToken1: number;
  /** Spot price of token1 denominated in token0 (reserve0 / reserve1) */
  priceToken1InToken0: number;
  /** Unix timestamp (ms) when analytics were last computed */
  lastUpdated: number;
}

/**
 * Factory interface for creating protocol instances
 * @interface IProtocolFactory
 */
export interface IProtocolFactory {
  /**
   * Create a protocol instance
   * @param {ProtocolConfig} config - Protocol configuration
   * @returns {IDefiProtocol}
   */
  createProtocol(config: ProtocolConfig): IDefiProtocol;

  /**
   * Get supported protocol IDs
   * @returns {string[]}
   */
  getSupportedProtocols(): string[];
}
