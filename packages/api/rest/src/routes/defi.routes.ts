/**
 * @fileoverview DeFi operations routes
 * @description Routes for Soroswap and Blend operations
 * @author Galaxy DevKit Team
 */

import express, { Request, Response, NextFunction } from 'express';
import { authenticate } from '../middleware/auth';
import { ProtocolFactory, ProtocolConfig, Asset, DexAggregatorService, IDefiProtocol } from '@galaxy-kj/core-defi-protocols';
import { validate } from '../middleware/validate';
import {
    addLiquiditySchema, blendOperationSchema, blendPositionParamsSchema,
    defiAggregatorQuerySchema, defiQuoteQuerySchema, poolAnalyticsQuerySchema,
    removeLiquiditySchema, swapSchema,
} from '../validators/defi-validators';
import { AuditLogger } from '../services/audit-logger';
import { getNetworkConfig } from '../config/network-config';

const auditLogger = new AuditLogger();

/**
 * Records a DeFi protocol operation (supply/borrow/swap/liquidity) in the
 * audit trail. Fire-and-forget, mirroring the rest of the audit logging
 * system — a logging failure must never block the DeFi response.
 */
function logDefiOperation(
    req: Request,
    action: string,
    success: boolean,
    resourceId: string | null,
    metadata: Record<string, unknown>
): void {
    void auditLogger.log({
        user_id: req.user?.userId || null,
        action,
        resource: `${req.baseUrl}${req.path}`,
        resource_id: resourceId,
        ip_address: req.ip || null,
        success,
        severity: success ? 'info' : 'warning',
        correlation_id: (req.headers['x-request-id'] as string) || null,
        metadata,
    });
}

function buildDefaultNetworkConfig(): ProtocolConfig['network'] {
    const net = getNetworkConfig();
    return {
        network: net.network === 'mainnet' ? 'mainnet' : 'testnet',
        horizonUrl: net.horizonUrl,
        sorobanRpcUrl: net.rpcUrl,
        passphrase: net.networkPassphrase,
    };
}

// Default configuration for protocols (resolved dynamically from shared network config)
const defaultConfig: Omit<ProtocolConfig, 'protocolId'> = {
    name: 'DeFi REST API',
    metadata: {},
    get network() {
        return buildDefaultNetworkConfig();
    },
    contractAddresses: {
        pool: process.env.BLEND_POOL_ADDRESS || 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
        oracle: process.env.BLEND_ORACLE_ADDRESS || 'CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI',
        backstop: process.env.BLEND_BACKSTOP_ADDRESS || 'CBDVWXT433PRVTUNM56C3JREF3HIZHRBA64NB2C3B2UNCKIS65ZYCLZA',
        emitter: process.env.BLEND_EMITTER_ADDRESS || 'CC3WJVJINN4E3LPMNTWKK7LQZLYDQMZHZA7EZGXATPHHBPKNZRIO3KZ6',
        router: process.env.SOROSWAP_ROUTER_ADDRESS || 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD',
        factory: process.env.SOROSWAP_FACTORY_ADDRESS || 'CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY'
    }
};

/**
 * Helper to parse asset string into Asset object
 * Supports: "XLM", "Native", or "CODE:ISSUER"
 */
function parseAsset(assetStr: string): Asset {
    if (assetStr.toUpperCase() === 'XLM' || assetStr.toUpperCase() === 'NATIVE') {
        return { code: 'XLM', type: 'native' };
    }

    if (assetStr.includes(':')) {
        const [code, issuer] = assetStr.split(':');
        return {
            code,
            issuer,
            type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12'
        };
    }

    // Default to credit_alphanum4 for code only (might fail validation if issuer is required)
    return {
        code: assetStr,
        type: assetStr.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12'
    };
}

const initializedProtocols = new Map<string, Promise<IDefiProtocol>>();

function getInitializedProtocol(protocolId: string, config: ProtocolConfig = { ...defaultConfig, protocolId }): Promise<IDefiProtocol> {
    const key = `${protocolId}:${config.network.network}`;
    const cached = initializedProtocols.get(key);
    if (cached) return cached;

    const initialization = Promise.resolve().then(() => {
        const protocol = ProtocolFactory.getInstance().createProtocol({ ...config, protocolId });
        return protocol.initialize().then(() => protocol);
    }).catch((error) => {
        initializedProtocols.delete(key);
        throw error;
    });
    initializedProtocols.set(key, initialization);
    return initialization;
}

function parseSplits(value: Request['query']['splits']): number[] | null {
    if (!value) {
        return null;
    }

    const raw = Array.isArray(value) ? value.join(',') : String(value);
    const splits = raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => Number(item));

    if (splits.length !== 2 || splits.some((split) => !Number.isFinite(split) || split < 0)) {
        throw new Error('splits must contain exactly two non-negative numeric weights');
    }

    return splits;
}

export function setupDefiRoutes(): express.Router {
    const router = express.Router();

    // Route: Soroswap quote
    // GET /api/v1/defi/swap/quote?assetIn=...&assetOut=...&amountIn=...
    /**
     * @route GET /api/v1/defi/swap/quote
     * @description Get a swap quote from Soroswap
     */
    router.get('/swap/quote', validate(defiQuoteQuerySchema, 'query'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { assetIn, assetOut, amountIn } = req.query;

            if (!assetIn || !assetOut || !amountIn) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'assetIn, assetOut, and amountIn are required query parameters',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('soroswap') as any;

            const tokenIn = parseAsset(assetIn as string);
            const tokenOut = parseAsset(assetOut as string);

            if (!protocol.getSwapQuote) {
                throw new Error('getSwapQuote not implemented');
            }
            const quote = await protocol.getSwapQuote(tokenIn, tokenOut, amountIn as string);

            res.json(quote);
        } catch (error) {
            next(error);
        }
    });

    /**
     * @route GET /api/v1/defi/aggregator/quote
     * @description Get the best aggregated quote across Soroswap and SDEX
     */
    router.get('/aggregator/quote', validate(defiAggregatorQuerySchema, 'query'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { assetIn, assetOut, amountIn, splits } = req.query;

            if (!assetIn || !assetOut || !amountIn) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'assetIn, assetOut, and amountIn are required query parameters',
                        details: {},
                    },
                });
                return;
            }

            const tokenIn = parseAsset(assetIn as string);
            const tokenOut = parseAsset(assetOut as string);
            const aggregator = new DexAggregatorService({ ...defaultConfig, protocolId: 'soroswap' }, {
                getProtocol: (config: ProtocolConfig) => getInitializedProtocol(config.protocolId, config),
            });
            const parsedSplits = parseSplits(splits);
            const quote = parsedSplits
                ? await aggregator.getSplitQuote(tokenIn, tokenOut, amountIn as string, parsedSplits)
                : await aggregator.getBestQuote(tokenIn, tokenOut, amountIn as string);

            res.json(quote);
        } catch (error) {
            if (error instanceof Error && error.message.includes('splits')) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: error.message,
                        details: {},
                    },
                });
                return;
            }

            next(error);
        }
    });

    // Route: Soroswap swap
    // POST /api/v1/defi/swap
    /**
     * @route POST /api/v1/defi/swap
     * @description Create a swap transaction on Soroswap
     */
    router.post('/swap', authenticate(), validate(swapSchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { assetIn, assetOut, amountIn, minAmountOut, signerPublicKey } = req.body;

            if (!assetIn || !assetOut || !amountIn || !minAmountOut || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'assetIn, assetOut, amountIn, minAmountOut, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('soroswap') as any;

            const tokenIn = parseAsset(assetIn);
            const tokenOut = parseAsset(assetOut);

            if (!protocol.swap) {
                throw new Error('swap not implemented');
            }
            // Pass an empty string for privateKey so the transaction doesn't sign/submit
            const result = await protocol.swap(signerPublicKey, '', tokenIn, tokenOut, amountIn, minAmountOut);

            logDefiOperation(req, 'defi.soroswap.swap', true, signerPublicKey, {
                assetIn, assetOut, amountIn, minAmountOut,
            });
            res.json(result);
        } catch (error) {
            const { signerPublicKey, assetIn, assetOut, amountIn, minAmountOut } = req.body ?? {};
            logDefiOperation(req, 'defi.soroswap.swap', false, signerPublicKey ?? null, {
                assetIn, assetOut, amountIn, minAmountOut,
                error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Blend get position
    // GET /api/v1/defi/blend/position/:publicKey
    /**
     * @route GET /api/v1/defi/blend/position/:publicKey
     * @description Get a user's Blend position
     */
    router.get('/blend/position/:publicKey', validate(blendPositionParamsSchema, 'params'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { publicKey } = req.params;

            if (!publicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'publicKey is required in the path',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('blend');

            const position = await protocol.getPosition(publicKey);

            // APY is best-effort: it needs an extra RPC round-trip that can fail,
            // and a failure must never break the position payload.
            const blend = protocol as unknown as {
                getSupplyAPY?: (asset: Asset) => Promise<{ supplyAPY: string; borrowAPY: string }>;
            };
            let apy: { supplyAPY: string; borrowAPY: string } | undefined;
            try {
                if (blend.getSupplyAPY) {
                    apy = await blend.getSupplyAPY({ code: 'XLM', type: 'native' });
                }
            } catch {
                apy = undefined;
            }

            res.json(apy ? { ...position, supplyAPY: apy.supplyAPY, borrowAPY: apy.borrowAPY } : position);
        } catch (error) {
            next(error);
        }
    });

    // Route: Blend supply
    // POST /api/v1/defi/blend/supply
    /**
     * @route POST /api/v1/defi/blend/supply
     */
    router.post('/blend/supply', authenticate(), validate(blendOperationSchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { asset, amount, signerPublicKey } = req.body;

            if (!asset || !amount || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'asset, amount, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('blend');

            const tokenAsset = parseAsset(asset);

            // Empty string for privateKey means it will just return the unsigned XDR
            const result = await protocol.supply(signerPublicKey, '', tokenAsset, amount);

            logDefiOperation(req, 'defi.blend.supply', true, signerPublicKey, { asset, amount });
            res.json(result);
        } catch (error) {
            const { asset, amount, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.blend.supply', false, signerPublicKey ?? null, {
                asset, amount, error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Blend withdraw
    // POST /api/v1/defi/blend/withdraw
    /**
     * @route POST /api/v1/defi/blend/withdraw
     * @description Withdraw an asset from Blend
     */
    router.post('/blend/withdraw', authenticate(), validate(blendOperationSchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { asset, amount, signerPublicKey } = req.body;

            if (!asset || !amount || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'asset, amount, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('blend');

            const tokenAsset = parseAsset(asset);

            const result = await protocol.withdraw(signerPublicKey, '', tokenAsset, amount);

            logDefiOperation(req, 'defi.blend.withdraw', true, signerPublicKey, { asset, amount });
            res.json(result);
        } catch (error) {
            const { asset, amount, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.blend.withdraw', false, signerPublicKey ?? null, {
                asset, amount, error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Blend borrow
    // POST /api/v1/defi/blend/borrow
    /**
     * @route POST /api/v1/defi/blend/borrow
     * @description Borrow an asset from Blend
     */
    router.post('/blend/borrow', authenticate(), validate(blendOperationSchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { asset, amount, signerPublicKey } = req.body;

            if (!asset || !amount || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'asset, amount, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('blend');

            const tokenAsset = parseAsset(asset);

            const result = await protocol.borrow(signerPublicKey, '', tokenAsset, amount);

            logDefiOperation(req, 'defi.blend.borrow', true, signerPublicKey, { asset, amount });
            res.json(result);
        } catch (error) {
            const { asset, amount, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.blend.borrow', false, signerPublicKey ?? null, {
                asset, amount, error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Blend repay
    // POST /api/v1/defi/blend/repay
    /**
     * @route POST /api/v1/defi/blend/repay
     * @description Repay a borrowed asset to Blend
     */
    router.post('/blend/repay', authenticate(), validate(blendOperationSchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { asset, amount, signerPublicKey } = req.body;

            if (!asset || !amount || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'asset, amount, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('blend');

            const tokenAsset = parseAsset(asset);

            const result = await protocol.repay(signerPublicKey, '', tokenAsset, amount);

            logDefiOperation(req, 'defi.blend.repay', true, signerPublicKey, { asset, amount });
            res.json(result);
        } catch (error) {
            const { asset, amount, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.blend.repay', false, signerPublicKey ?? null, {
                asset, amount, error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Soroswap add liquidity
    // POST /api/v1/defi/liquidity/add
    /**
     * @route POST /api/v1/defi/liquidity/add
     * @description Add liquidity to a Soroswap pool and return unsigned XDR
     */
    router.post('/liquidity/add', authenticate(), validate(addLiquiditySchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { assetA, assetB, amountA, amountB, signerPublicKey } = req.body;

            if (!assetA || !assetB || !amountA || !amountB || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'assetA, assetB, amountA, amountB, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('soroswap') as any;

            const tokenA = parseAsset(assetA);
            const tokenB = parseAsset(assetB);

            if (!protocol.addLiquidity) {
                throw new Error('addLiquidity not implemented');
            }
            const result = await protocol.addLiquidity(signerPublicKey, '', tokenA, tokenB, amountA, amountB);

            logDefiOperation(req, 'defi.soroswap.liquidity.add', true, signerPublicKey, {
                assetA, assetB, amountA, amountB,
            });
            res.json(result);
        } catch (error) {
            const { assetA, assetB, amountA, amountB, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.soroswap.liquidity.add', false, signerPublicKey ?? null, {
                assetA, assetB, amountA, amountB,
                error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Soroswap remove liquidity
    // POST /api/v1/defi/liquidity/remove
    /**
     * @route POST /api/v1/defi/liquidity/remove
     * @description Remove liquidity from a Soroswap pool and return unsigned XDR
     */
    router.post('/liquidity/remove', authenticate(), validate(removeLiquiditySchema), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { assetA, assetB, poolAddress, lpAmount, minAmountA, minAmountB, signerPublicKey } = req.body;

            if (!assetA || !assetB || !poolAddress || !lpAmount || !signerPublicKey) {
                res.status(400).json({
                    error: {
                        code: 'VALIDATION_ERROR',
                        message: 'assetA, assetB, poolAddress, lpAmount, and signerPublicKey are required in the body',
                        details: {},
                    },
                });
                return;
            }

            const protocol = await getInitializedProtocol('soroswap') as any;

            const tokenA = parseAsset(assetA);
            const tokenB = parseAsset(assetB);

            if (!protocol.removeLiquidity) {
                throw new Error('removeLiquidity not implemented');
            }
            const result = await protocol.removeLiquidity(signerPublicKey, '', tokenA, tokenB, poolAddress, lpAmount, minAmountA, minAmountB);

            logDefiOperation(req, 'defi.soroswap.liquidity.remove', true, signerPublicKey, {
                assetA, assetB, poolAddress, lpAmount, minAmountA, minAmountB,
            });
            res.json(result);
        } catch (error) {
            const { assetA, assetB, poolAddress, lpAmount, minAmountA, minAmountB, signerPublicKey } = req.body ?? {};
            logDefiOperation(req, 'defi.soroswap.liquidity.remove', false, signerPublicKey ?? null, {
                assetA, assetB, poolAddress, lpAmount, minAmountA, minAmountB,
                error: error instanceof Error ? error.message : String(error),
            });
            next(error);
        }
    });

    // Route: Soroswap pool analytics
    // GET /api/v1/defi/pools/analytics?poolAddress=... (optional; omit for all pools)
    /**
     * @route GET /api/v1/defi/pools/analytics
     * @description Get liquidity pool analytics (TVL, spot prices, fee APR).
     *   Omit `poolAddress` to retrieve analytics for all registered pools.
     *   Supply `poolAddress` to query a single pool.
     */
    router.get('/pools/analytics', validate(poolAnalyticsQuerySchema, 'query'), async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const { poolAddress } = req.query;

            const protocol = await getInitializedProtocol('soroswap') as any;

            if (poolAddress) {
                if (typeof poolAddress !== 'string' || !poolAddress.trim()) {
                    res.status(400).json({
                        error: {
                            code: 'VALIDATION_ERROR',
                            message: 'poolAddress must be a non-empty string',
                            details: {},
                        },
                    });
                    return;
                }

                if (!protocol.getPoolAnalytics) {
                    throw new Error('getPoolAnalytics not implemented');
                }
                const analytics = await protocol.getPoolAnalytics(poolAddress);
                res.json(analytics);
            } else {
                if (!protocol.getAllPoolsAnalytics) {
                    throw new Error('getAllPoolsAnalytics not implemented');
                }
                const analytics = await protocol.getAllPoolsAnalytics();
                res.json(analytics);
            }
        } catch (error) {
            next(error);
        }
    });

    return router;
}
