import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { AbiParser } from '../soroban/utils/abi-parser.js';
import { AbiType } from '../soroban/types/contract-types.js';

const VALID_G_ADDRESS = Keypair.random().publicKey();
const VALID_C_ADDRESS = StrKey.encodeContract(Buffer.alloc(32, 7));

const UDT_TYPES: AbiType[] = [
  {
    name: 'TransferRequest',
    kind: 'struct',
    fields: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'i128' },
    ],
  },
  {
    name: 'OrderStatus',
    kind: 'enum',
    fields: [
      { name: 'Pending', type: '' },
      { name: 'Filled', type: 'u64' },
    ],
  },
];

describe('AbiParser.validateArguments & validateArgumentsDetailed', () => {
  const cases: Array<{
    label: string;
    type: string;
    valid: unknown;
    invalid: unknown;
  }> = [
    { label: 'u32', type: 'u32', valid: 42, invalid: -1 },
    { label: 'u32 overflow', type: 'u32', valid: 4294967295, invalid: 4294967296 },
    { label: 'i32', type: 'i32', valid: -100, invalid: 1.5 },
    { label: 'u64', type: 'u64', valid: 18446744073709551615n, invalid: -5n },
    { label: 'i64', type: 'i64', valid: '-9223372036854775808', invalid: 'not-a-number' },
    { label: 'u128', type: 'u128', valid: (1n << 128n) - 1n, invalid: 1n << 128n },
    { label: 'i128', type: 'i128', valid: '-100000000000000000000', invalid: 'abc' },
    { label: 'u256', type: 'u256', valid: (1n << 255n), invalid: -1n },
    { label: 'i256', type: 'i256', valid: -(1n << 255n), invalid: true },
    { label: 'bool', type: 'bool', valid: true, invalid: 'true' },
    { label: 'Address (G)', type: 'Address', valid: VALID_G_ADDRESS, invalid: 'G_INVALID_ADDR' },
    { label: 'Address (C)', type: 'Address', valid: VALID_C_ADDRESS, invalid: 12345 },
    { label: 'Symbol', type: 'Symbol', valid: 'transfer_v2', invalid: 'a'.repeat(33) },
    { label: 'Symbol charset', type: 'Symbol', valid: 'OK_1', invalid: 'bad-symbol!' },
    { label: 'String', type: 'String', valid: 'hello world', invalid: 99 },
    { label: 'Bytes', type: 'Bytes', valid: Buffer.from([1, 2, 3]), invalid: 'not-hex-zzz' },
    { label: 'BytesN<32>', type: 'BytesN<32>', valid: new Uint8Array(32), invalid: VALID_G_ADDRESS },
    { label: 'Vec<u32>', type: 'Vec<u32>', valid: [1, 2, 3], invalid: [1, -2, 3] },
    { label: 'Map<Symbol, i128>', type: 'Map<Symbol, i128>', valid: new Map([['usd', 500n]]), invalid: new Map([['usd', 'bad']]) },
    { label: 'Option<Address> some', type: 'Option<Address>', valid: VALID_G_ADDRESS, invalid: 'not-an-address' },
    { label: 'Option<Address> none', type: 'Option<Address>', valid: null, invalid: 42 },
    { label: 'tuple (u32, bool)', type: '(u32, bool)', valid: [7, false], invalid: [7, 'false'] },
    { label: 'UDT struct', type: 'TransferRequest', valid: { to: VALID_G_ADDRESS, amount: 100n }, invalid: { to: VALID_G_ADDRESS, amount: 'bad' } },
    { label: 'UDT enum unit', type: 'OrderStatus', valid: 'Pending', invalid: 'UnknownVariant' },
    { label: 'UDT enum payload', type: 'OrderStatus', valid: { Filled: 42n }, invalid: { Filled: -1n } },
  ];

  test.each(cases)('accepts valid $label and rejects invalid $label', ({ type, valid, invalid }) => {
    const fn = {
      name: 'test_fn',
      inputs: [{ name: 'arg0', type }],
      outputs: ['void' as const],
    };

    const ok = AbiParser.validateArgumentsDetailed(fn, [valid], UDT_TYPES);
    expect(ok.valid).toBe(true);
    expect(ok.errors).toHaveLength(0);
    expect(AbiParser.validateArguments(fn, [valid], UDT_TYPES)).toBe(true);

    const bad = AbiParser.validateArgumentsDetailed(fn, [invalid], UDT_TYPES);
    expect(bad.valid).toBe(false);
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0].index).toBe(0);
    expect(bad.errors[0].expected).toBe(type);
    expect(bad.errors[0].message).toContain('Argument 0');
    expect(bad.errors[0].message).toContain(type);
    expect(AbiParser.validateArguments(fn, [invalid], UDT_TYPES)).toBe(false);
  });

  it('reports argument count mismatch and per-index errors for multi-argument calls', () => {
    const fn = {
      name: 'transfer',
      inputs: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'amount', type: 'i128' },
      ],
      outputs: ['void' as const],
    };

    const countMismatch = AbiParser.validateArgumentsDetailed(fn, [VALID_G_ADDRESS]);
    expect(countMismatch.valid).toBe(false);
    expect(countMismatch.errors[0].index).toBe(-1);

    const badMulti = AbiParser.validateArgumentsDetailed(fn, [VALID_G_ADDRESS, 'INVALID', 'nope']);
    expect(badMulti.valid).toBe(false);
    expect(badMulti.errors).toHaveLength(2);
    expect(badMulti.errors[0].index).toBe(1);
    expect(badMulti.errors[0].expected).toBe('address');
    expect(badMulti.errors[1].index).toBe(2);
    expect(badMulti.errors[1].expected).toBe('i128');
  });
});
