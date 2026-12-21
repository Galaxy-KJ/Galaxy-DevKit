# Flash Loan Contract

A Soroban flash-loan pool for the Galaxy DevKit.  
Anyone can provide liquidity; borrowers pay a fee that accrues to depositors.

---

## Liquidity model: LP shares (Option A)

The pool uses a share-based accounting model so that:

- Every depositor owns a provable fraction of the pool.
- Flash-loan fees stay in the pool and increase the value of every share automatically.
- The admin has **no** special access to other depositors' funds.

### How shares work

| Event | Effect |
|---|---|
| **First deposit** of `N` tokens | Mints `N` shares (1 : 1 bootstrap). |
| **Subsequent deposit** of `N` tokens | Mints `N × total_shares / pool_balance` shares (floor division). |
| **Withdraw** of `S` shares | Pays out `S × pool_balance / total_shares` tokens (floor division). |
| **Flash loan fee** repaid | Tokens enter the pool; total shares unchanged → each share is worth more. |

Floor division on both sides guarantees the pool is never drained below zero.

### Storage layout

| Key | Storage type | Description |
|---|---|---|
| `ADMIN` | Instance | Admin address (fee management only). |
| `TOKEN` | Instance | The token this pool lends. |
| `FEE_BPS` | Instance | Loan fee in basis points (default 9). |
| `TOTAL_SH` | Instance | Total outstanding shares across all depositors. |
| `Shares(Address)` | Persistent | Individual share balance per depositor. TTL extended on every deposit/withdrawal. |

---

## Events

| Topic tuple | Data tuple | Emitted by |
|---|---|---|
| `("deposit", depositor)` | `(amount, new_shares)` | `deposit` |
| `("withdraw", depositor)` | `(payout, shares_burned)` | `withdraw` |
| `("flash_loan", receiver, token)` | `(amount, fee)` | `flash_loan` |

---

## API

### `initialize(admin, token)`
One-time setup. Sets the admin, the lending token, and the default fee (9 bps).

### `deposit(depositor, amount)`
Requires auth from `depositor`. Transfers `amount` tokens into the pool and mints shares.

### `withdraw(depositor, shares)`
Requires auth from `depositor`. Burns `shares` and transfers the pro-rata token payout to `depositor`.  
Panics with `"insufficient shares"` if the caller requests more shares than they own.

### `flash_loan(receiver, token, amount, data)`
Lends `amount` tokens to `receiver`, calls `receiver.execute(token, amount, fee, data)`, then asserts full repayment.

### `set_fee(fee_bps)`
Admin only. Updates the loan fee (0–10 000 bps).

### `get_pool_info() → PoolInfo`
Returns `{ admin, token, fee_bps, total_shares }`.

### `get_shares(depositor) → i128`
Returns the share balance of `depositor` (0 if none).

### `get_fee(amount) → i128`
Returns `ceil(amount × fee_bps / 10_000)`.

---

## Security properties

- **Admin cannot drain depositors.** `withdraw` always uses the caller's own share balance; there is no admin-only withdrawal path.
- **Pool cannot be over-drawn.** Both share minting and token payouts use floor division; accumulated rounding errors stay in the pool, never overpay.
- **Re-initialization blocked.** `initialize` panics if `ADMIN` is already set.
- **Input validation.** All entry points reject zero/negative `amount` or `shares`.
- **TTL hygiene.** Instance storage is refreshed on every call. Per-depositor persistent entries are extended on every deposit/withdrawal (threshold: ~7 days, extend to: ~14 days).

---

## Building

```bash
cd packages/contracts/flash-loan
cargo build --target wasm32-unknown-unknown --release
```

## Testing

```bash
cd packages/contracts/flash-loan
cargo test
```

Key test scenarios:

| Test | What it verifies |
|---|---|
| `test_first_deposit_mints_shares_1_to_1` | Bootstrap share pricing |
| `test_second_deposit_mints_proportional_shares` | Subsequent deposit math |
| `test_two_depositors_share_fees_equally` | Pro-rata fee accrual |
| `test_unequal_depositors_get_pro_rata_fees` | Weighted fee split |
| `test_rounding_never_overdrafts_pool` | Floor-rounding safety |
| `test_admin_cannot_withdraw_other_depositors_funds` | Admin isolation |
| `test_withdraw_more_than_owned_panics` | Over-withdrawal guard |

---

## Flash-loan receiver interface

```rust
fn execute(env: Env, token: Address, amount: i128, fee: i128, data: Bytes);
```

The receiver must transfer `amount + fee` tokens back to the pool contract before `execute` returns, or the transaction reverts.
