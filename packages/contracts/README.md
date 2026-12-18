# Galaxy DevKit Contracts

Soroban smart contracts for Galaxy DevKit.

## Event convention

All contracts in this directory use the same event convention as `smart-swap`
and `vesting`, so indexers, the WebSocket API and the frontend can follow
on-chain activity without scraping storage.

### Topics

Every event publishes a two-topic tuple:

```
(event_name: Symbol, subject)
```

- `event_name` is a `snake_case` action in a `Symbol`, such as `deposit`,
  `vote_cast` or `admin_changed`. It is always the first topic. Name lengths
  above 9 characters use `Symbol::new(env, "name")` instead of
  `symbol_short!`.
- `subject` identifies the primary address or identifier affected by the
  action: the owner, beneficiary, receiver, voter, proposal id or transaction
  hash. Lifecycle events that have no single subject (`init`) use one topic:
  `(event_name,)`.

### Data

The event data is a typed tuple in a fixed order, for example
`(proposer, proposal_id, action, created_at, voting_ends_at)`. Structs that
are published as data derive `#[contracttype]`. The matching data layout is
documented next to each event helper and in the tables below.

### Emission rule

Each state-changing entrypoint emits exactly one event from the contract it
belongs to. Token transfers made inside an entrypoint also emit events from
the token contract; those are separate contract events. Views (`get_*`,
`is_*`, `hash_*`) emit no events.

The emitting contract address is always the event contract id, and the event
is published only after the state change is written. If the call panics, the
whole invocation and its event are rolled back.

## Event catalog

### `flash-loan`

Source: [`flash-loan/src/events.rs`](flash-loan/src/events.rs)

| Entrypoint | Topics | Data |
| --- | --- | --- |
| `initialize` | `(init,)` | `(admin, token)` |
| `flash_loan` | `(loan, receiver)` | `(receiver, amount, fee)` |
| `set_fee` | `(fee_set, admin)` | `fee_bps` |
| `deposit` | `(deposit, depositor)` | `(depositor, amount)` |
| `withdraw` | `(withdraw, admin)` | `(admin, amount)` |

### `governance`

Source: [`governance/src/events.rs`](governance/src/events.rs)

| Entrypoint | Topics | Data |
| --- | --- | --- |
| `initialize` | `(init,)` | `(admin, token, voting_period, quorum)` |
| `propose` | `(proposal_created, proposer)` | `(proposal_id, proposer, action, created_at, voting_ends_at)` |
| `vote` | `(vote_cast, voter)` | `(proposal_id, voter, weight, support)` |
| `finalize` | `(proposal_finalized, proposal_id)` | `(status, votes_for, votes_against)` |
| `execute` | `(proposal_executed, executor)` | `(proposal_id, executor, proposer, action)` |
| `lock_tokens` | `(tokens_locked, voter)` | `(voter, amount, new_total)` |
| `unlock_tokens` | `(tokens_unlocked, voter)` | `(voter, amount)` |

### `timelock`

Source: [`timelock/src/lib.rs`](timelock/src/lib.rs)

| Entrypoint | Topics | Data |
| --- | --- | --- |
| `initialize` | `(init,)` | `(admin, min_delay, grace_period)` |
| `queue_transaction` | `(queued, tx_hash)` | `(target, fn_name, args, eta)` |
| `execute_transaction` | `(executed, tx_hash)` | `(target, fn_name)` |
| `revoke_transaction` | `(cancelled, tx_hash)` | `(target, fn_name)` |
| `set_admin` | `(admin_changed, old_admin)` | `(old_admin, new_admin)` |

### `yield-vault`

Source: [`yield-vault/src/events.rs`](yield-vault/src/events.rs)

| Entrypoint | Topics | Data |
| --- | --- | --- |
| `initialize` | `(init,)` | `(admin, asset)` |
| `deposit` | `(deposit, depositor)` | `(depositor, amount, shares)` |
| `withdraw` | `(withdraw, owner)` | `(owner, shares, assets_returned)` |
| `harvest` | `(harvest, admin)` | `(admin, yield_amount, total_assets)` |
| `set_strategies` | `(strategies_set, admin)` | `strategies` |

## Testing

Each contract's tests assert events with `env.events().all()`. Run a contract's
tests from its directory:

```bash
cargo test
```
