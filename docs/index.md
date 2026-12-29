# 📚 Galaxy DevKit Documentation

Welcome to the complete documentation for Galaxy DevKit - the ultimate development framework for the Stellar ecosystem.

## 🚀 What is Galaxy DevKit?

Galaxy DevKit is a comprehensive development framework that provides both **APIs** and **CLI tools** to build Stellar applications with ease.

### Key Features

- **🌐 APIs** - REST and WebSocket endpoints
- **🛠️ CLI Tools** - Command-line interface for project creation
- **📦 SDKs** - TypeScript, Python, JavaScript SDKs
- **🔗 Smart Contracts** - Rust-based Soroban contracts
- **🗄️ Database** - Supabase integration

## 📋 Documentation Structure

### 📖 [User Guides](./guides/)

Complete guides for using Galaxy DevKit to build Stellar applications.

- **[Quickstart](./quickstart.md)** - 5-minute setup and playground launch
- **[Getting Started](./getting-started.md)** - End-to-end smart wallet creation to first transaction
- **[Legacy Getting Started](./guides/getting-started.md)** - Broader project setup guide
- **[User Guide](./guides/user-guide.md)** - Complete user documentation
- **[CLI Guide](./guides/cli-guide.md)** - Command line interface guide

### 🌐 [API Documentation](./api/)

Complete API documentation for Galaxy DevKit services.

- **[API Reference](./api/api-reference.md)** - Complete API documentation
- **[REST API](./api/rest-api.md)** - REST endpoints documentation
- **[WebSocket API](./api/websocket-api.md)** - Real-time WebSocket API
- **[SDK Examples](./api/sdk-examples.md)** - SDK usage examples

### 📚 [Examples](./examples/)

Real-world examples and use cases for Galaxy DevKit.

- **[Examples Overview](./examples/examples.md)** - Complete examples documentation
- **[Payment Apps](./examples/payment-apps.md)** - Payment processing examples
- **[DeFi Platforms](./examples/defi-platforms.md)** - DeFi application examples
- **[NFT Marketplaces](./examples/nft-marketplaces.md)** - NFT platform examples
- **[Gaming Applications](./examples/gaming-apps.md)** - Gaming integration examples

### 🏗️ [Architecture](./architecture/)

Comprehensive architecture documentation for Galaxy DevKit.

- **[System Architecture](./architecture/architecture.md)** - Complete system architecture
- **[Smart Wallet Auth Flow](./architecture/smart-wallet-auth-flow.md)** - WebAuthn to Soroban auth path
- **[Session Key Flow](./architecture/session-key-flow.md)** - Session key lifecycle and TTL behavior
- **[DeFi Aggregation Flow](./architecture/defi-aggregation-flow.md)** - Quote routing and signing flow
- **[API Architecture](./architecture/api-architecture.md)** - API design and structure
- **[CLI Architecture](./architecture/cli-architecture.md)** - CLI tool architecture
- **[Smart Contract Architecture](./architecture/smart-contract-architecture.md)** - Contract design
- **[Database Architecture](./architecture/database-architecture.md)** - Data layer design
- **[Security Architecture](./architecture/security-architecture.md)** - Security design
- **[Deployment Architecture](./architecture/deployment-architecture.md)** - Deployment strategies

## Soroban Smart Wallet Docs

- **[Smart Wallet Contract Guide](./contracts/smart-wallet-contract.md)** - Factory and wallet reference
- **[Contract Deployment Guide](./contracts/deployment.md)** - Build and deploy instructions for testnet

## 🎯 Choose Your Path

### For API Users

Perfect for developers who want to integrate Stellar functionality into existing applications.

**Start with:** [Getting Started Guide](./guides/getting-started.md)

**Best for:**

- Mobile apps
- Web applications
- Backend services
- Third-party integrations

### For CLI Users

Perfect for developers who want to create full-stack Stellar applications from scratch.

**Start with:** [User Guide](./guides/user-guide.md)

**Best for:**

- DeFi platforms
- NFT marketplaces
- Trading applications
- Custom Stellar solutions

## 🚀 Quick Start

### Install CLI

```bash
npm install -g @galaxy-kj/cli
```

### Create Project

```bash
galaxy create my-stellar-app
cd my-stellar-app
galaxy dev
```

### Use APIs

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

The REST SDK covers the DeFi endpoints (Blend, Soroswap and the aggregator). It does not create wallets or send payments: `galaxy.wallets.available` is `false`. Use `galaxy wallet create` and `galaxy wallet send` from the CLI for those. See the [SDK README](../packages/sdk/typescript/README.md) for every method.

## 🔗 External Resources

- **GitHub Repository**: [github.com/galaxy-devkit/galaxy-devkit](https://github.com/galaxy-devkit/galaxy-devkit)
- **Discord Community**: [discord.gg/galaxy-devkit](https://discord.gg/galaxy-devkit)
- **Stellar Documentation**: [developers.stellar.org](https://developers.stellar.org)
- **Supabase Documentation**: [supabase.com/docs](https://supabase.com/docs)

## 🤝 Contributing

Want to contribute to Galaxy DevKit? Check out our [Contributing Guide](../CONTRIBUTING.md) and [README](../README.md) for developers.

## 📄 License

Galaxy DevKit is licensed under the MIT License. See [LICENSE](../LICENSE) for details.

## Smart Wallet Docs

- [Smart Wallet API Reference](./smart-wallet/api-reference.md)
- [Smart Wallet Integration Guide](./smart-wallet/integration-guide.md)
- [Smart Wallet Flow](./architecture/smart-wallet-flow.md)

---

**Built with ❤️ for the Stellar ecosystem** 🌟
