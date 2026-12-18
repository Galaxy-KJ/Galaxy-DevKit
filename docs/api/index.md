# 🌐 API Documentation

Complete API documentation for Galaxy DevKit services.

## 📋 Table of Contents

- [API Reference](./api-reference.md) - Complete API documentation
- [REST API](./rest-api.md) - REST endpoints documentation
- [WebSocket API](./websocket-api.md) - Real-time WebSocket API
- [SDK Examples](./sdk-examples.md) - SDK usage examples

## 🚀 Quick Start

### Authentication
```bash
Authorization: Bearer your-api-key
```

### Base URLs
- **Production**: `https://api.galaxy-devkit.com`
- **Testnet**: `https://testnet-api.galaxy-devkit.com`

### Core Endpoints
- **Wallets**: `/api/v1/wallets`
- **Payments**: `/api/v1/payments`
- **Transactions**: `/api/v1/transactions`
- **Contracts**: `/api/v1/contracts`

## 📚 Available APIs

### REST API
- **Wallets API** - Create, manage, and query wallets
- **Payments API** - Send and track payments
- **Transactions API** - Query transaction history
- **Smart Contracts API** - Deploy and interact with contracts
- **Automation API** - Create and manage automation rules

GraphQL is not shipped by this repository. Use the REST and WebSocket API
documentation for supported integrations.

### WebSocket API
- **Real-time Updates** - Live wallet and transaction updates
- **Event Streaming** - Contract events and notifications
- **Connection Management** - Persistent connections

## 🛠️ SDKs

### TypeScript SDK
```typescript
import { GalaxyClient } from '@galaxy-kj/sdk-typescript';

const galaxy = new GalaxyClient({
  baseUrl: 'http://127.0.0.1:3000', // Galaxy REST server root
  apiKey: 'your-api-key',
  network: 'testnet',
});

// Best route for a swap across Soroswap, SDEX and Aquarius
const quote = await galaxy.defi.aggregator.getQuote({
  assetIn: 'XLM',
  assetOut: 'USDC:<issuer-address>',
  amountIn: '10',
});
```

Build it from this repository with `npm run build --workspace @galaxy-kj/sdk-typescript`. It also works from plain JavaScript (ESM or CommonJS).

### Python SDK
```python
from galaxy_sdk import GalaxySDK

galaxy = GalaxySDK(
    api_key='your-api-key',
    network='testnet'
)
```

## 🔗 Related Documentation

- [User Guide](../guides/user-guide.md) - How to use Galaxy DevKit
- [CLI Guide](../guides/cli-guide.md) - Command line interface
- [Examples](../examples/) - Real-world examples
- [Architecture](../architecture/) - System architecture

---

**Galaxy DevKit APIs - Powering Stellar Applications** 🌟
