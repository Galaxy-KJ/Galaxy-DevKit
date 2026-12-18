## Unreleased - Retries for transient errors (#550)

- Retry GET requests on network errors, timeouts, 408, 429 and 5xx, with exponential backoff and full jitter (`retry.maxRetries` 2, `retry.baseDelayMs` 500, `retry.maxDelayMs` 10000 by default).
- Retry POST requests only when the caller passes `idempotencyKey`, sent as the `Idempotency-Key` header.
- Honor `Retry-After` (seconds or HTTP date), capped at `maxDelayMs`, and expose it as `GalaxyApiError.retryAfterMs`.
- A caller's `AbortSignal` also cancels a pending backoff. `timeoutMs` now applies to each attempt.

## Unreleased - SDK-only REST facade (#487)

- Add GalaxyClient for mounted Blend, Soroswap and aggregator endpoints, API-key authentication, cancellation and typed errors.
- Build conditional ESM/CJS exports with declarations; retain separate Stellar helper subpaths.
- Mark the incomplete SDK private and remove unused server dependencies from the client package.
- Wallet/oracle/automation clients, mainnet, OpenAPI generation and pool analytics remain unavailable and documented. No backend or public npm release is included.

# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

# 5.0.0 (2026-02-04)

### Bug Fixes

- resolve build errors in stellar-sdk and CLI packages ([f99afe6](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/f99afe65e24eab43921d92c64f18af51e3c740d8))
- update all packages to support ES modules with .js extensions ([54337dc](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/54337dc56a1ba327226950edc2c4df16620ae789))

### Features

- initial project structure with all packages and tools ([46e16d5](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/46e16d5fc664759b4e26ba206d0c88c868e16111))

### BREAKING CHANGES

- All packages now use native ES modules.
  Consumers must ensure their environment supports ES modules.

Affected packages:

- @galaxy-kj/core-automation
- @galaxy-kj/core-defi-protocols
- @galaxy-kj/core-invisible-wallet
- @galaxy-kj/core-oracles
- @galaxy-kj/core-stellar-sdk

Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>

# 4.0.0 (2026-02-04)

### Bug Fixes

- update all packages to support ES modules with .js extensions ([54337dc](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/54337dc56a1ba327226950edc2c4df16620ae789))

### Features

- initial project structure with all packages and tools ([46e16d5](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/46e16d5fc664759b4e26ba206d0c88c868e16111))

### BREAKING CHANGES

- All packages now use native ES modules.
  Consumers must ensure their environment supports ES modules.

Affected packages:

- @galaxy-kj/core-automation
- @galaxy-kj/core-defi-protocols
- @galaxy-kj/core-invisible-wallet
- @galaxy-kj/core-oracles
- @galaxy-kj/core-stellar-sdk

Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>

# 3.0.0 (2026-02-04)

### Bug Fixes

- update all packages to support ES modules with .js extensions ([54337dc](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/54337dc56a1ba327226950edc2c4df16620ae789))

### Features

- initial project structure with all packages and tools ([46e16d5](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/46e16d5fc664759b4e26ba206d0c88c868e16111))

### BREAKING CHANGES

- All packages now use native ES modules.
  Consumers must ensure their environment supports ES modules.

Affected packages:

- @galaxy-kj/core-automation
- @galaxy-kj/core-defi-protocols
- @galaxy-kj/core-invisible-wallet
- @galaxy-kj/core-oracles
- @galaxy-kj/core-stellar-sdk

Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>

# 2.1.0 (2026-02-04)

### Bug Fixes

- update all packages to support ES modules with .js extensions ([54337dc](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/54337dc56a1ba327226950edc2c4df16620ae789))

### Features

- initial project structure with all packages and tools ([46e16d5](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/46e16d5fc664759b4e26ba206d0c88c868e16111))

### BREAKING CHANGES

- All packages now use native ES modules.
  Consumers must ensure their environment supports ES modules.

Affected packages:

- @galaxy-kj/core-automation
- @galaxy-kj/core-defi-protocols
- @galaxy-kj/core-invisible-wallet
- @galaxy-kj/core-oracles
- @galaxy-kj/core-stellar-sdk

Co-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>

# 2.0.0 (2026-01-30)

### Features

- initial project structure with all packages and tools ([46e16d5](https://github.com/Galaxy-KJ/Galaxy-DevKit/commit/46e16d5fc664759b4e26ba206d0c88c868e16111))
