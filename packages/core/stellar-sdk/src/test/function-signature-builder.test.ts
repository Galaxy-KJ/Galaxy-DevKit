import { createHash } from 'crypto';
import { FunctionSignatureBuilder } from '../soroban/utils/function-signature-builder.js';

describe('FunctionSignatureBuilder.hashSignature', () => {
  it('returns the exact 64-char SHA-256 hex digest for transfer(Address,Address,i128)', () => {
    const input = 'transfer(Address,Address,i128)';
    const expected = createHash('sha256').update(input, 'utf8').digest('hex');
    const actual = FunctionSignatureBuilder.hashSignature(input);

    expect(actual).toBe(expected);
    expect(actual).toMatch(/^[0-9a-f]{64}$/);
  });

  it('matches Node crypto SHA-256 across empty, short, boundary, multi-block, and UTF-8 inputs', () => {
    const vectors = [
      '',
      'abc',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(64),
      'a'.repeat(128),
      'swap(address, address, i128, i128, u64)',
      'event_topic(symbol, address, i128):🚀',
    ];

    for (const v of vectors) {
      const expected = createHash('sha256').update(v, 'utf8').digest('hex');
      expect(FunctionSignatureBuilder.hashSignature(v)).toBe(expected);
    }
  });

  it('uses SHA-256 for buildSignatureHash and createEventSignature without 8-char repetition', () => {
    const fnHash = FunctionSignatureBuilder.buildSignatureHash('transfer', [
      'address',
      'address',
      'i128',
    ]);
    const expectedFn = createHash('sha256')
      .update('transfer(address, address, i128)', 'utf8')
      .digest('hex');
    expect(fnHash).toBe(expectedFn);
    expect(fnHash).toHaveLength(64);
    expect(fnHash.slice(0, 8).repeat(8)).not.toBe(fnHash);

    const evt = FunctionSignatureBuilder.createEventSignature(
      'topics',
      ['symbol', 'address'],
      ['i128']
    );
    expect(evt.topicHash).toBe(
      createHash('sha256').update('topics(symbol, address)', 'utf8').digest('hex')
    );
    expect(evt.dataHash).toBe(
      createHash('sha256').update('topics_data(i128)', 'utf8').digest('hex')
    );
  });
});
