
/**
 * @fileoverview Function Signature Builder
 * @description Build and validate Soroban contract function signatures
 * @author Galaxy DevKit Team
 * @version 1.0.0
 * @since 2024-12-01
 */

import { xdr } from '@stellar/stellar-sdk';
import { ScValConverter } from './scval-converter.js';
import { ContractFunction, ScType } from '../types/contract-types.js';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const VALID_SC_TYPES: ReadonlySet<string> = new Set([
  'void',
  'bool',
  'u32',
  'i32',
  'u64',
  'i64',
  'u128',
  'i128',
  'u256',
  'i256',
  'bytes',
  'string',
  'symbol',
  'address',
  'option',
  'result',
  'vec',
  'map',
  'set',
  'tuple',
]);

function isScType(value: string): value is ScType {
  return VALID_SC_TYPES.has(value);
}

export class FunctionSignatureBuilder {
  /**
   * Build function signature SHA-256 hash (64-character lowercase hex digest)
   */
  static buildSignatureHash(funcName: string, inputTypes: ScType[]): string {
    const signature = this.buildSignatureString(funcName, inputTypes);
    return this.hashSignature(signature);
  }

  /**
   * Build function signature string
   */
  static buildSignatureString(funcName: string, inputTypes: ScType[]): string {
    const typesStr = inputTypes.join(', ');
    return `${funcName}(${typesStr})`;
  }

  /**
   * Build function selector (first 4 bytes of signature hash)
   */
  static buildFunctionSelector(funcName: string, inputTypes: ScType[]): Buffer {
    const hash = this.buildSignatureHash(funcName, inputTypes);
    // Return first 4 bytes (32 bits) of hash
    return Buffer.from(hash.slice(0, 8), 'hex');
  }

  /**
   * Create function invocation ScVal
   */
  static createInvocation(
    funcName: string,
    args: any[],
    inputTypes?: ScType[]
  ): xdr.ScVal {
    // Create function name as symbol
    const nameScVal = xdr.ScVal.scvSymbol(funcName);

    // Convert arguments to ScVal
    const argScVals = args.map((arg, index) => {
      const type = inputTypes ? inputTypes[index] : undefined;
      return ScValConverter.toScVal(arg, type);
    });

    // Create invocation tuple
    return xdr.ScVal.scvVec([nameScVal, ...argScVals]);
  }

  /**
   * Validate function arguments
   */
  static validateArguments(
    func: ContractFunction,
    args: any[]
  ): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Check argument count
    if (args.length !== func.inputs.length) {
      errors.push(
        `Expected ${func.inputs.length} arguments, got ${args.length}. ` +
          `Expected: [${func.inputs.map(i => i.name).join(', ')}]`
      );
      return { valid: false, errors };
    }

    // Validate each argument
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const input = func.inputs[i];
      const validationError = this.validateArgumentType(arg, input.type);

      if (validationError) {
        errors.push(`Argument ${i} (${input.name}): ${validationError}`);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate single argument type
   */
  static validateArgumentType(arg: any, expectedType: ScType): string | null {
    try {
      // Try to convert to expected type
      ScValConverter.toScVal(arg, expectedType);
      return null;
    } catch (error) {
      return `Type validation failed: ${error.message}`;
    }
  }

  /**
   * Parse function signature from string
   */
  static parseSignature(signature: string): {
    name: string;
    inputTypes: ScType[];
  } {
    const match = signature.match(/^(\w+)\((.*)\)$/);
    if (!match) {
      throw new Error(`Invalid function signature format: ${signature}`);
    }

    const name = match[1];
    const inputTypesStr = match[2];

    let inputTypes: ScType[] = [];
    if (inputTypesStr.trim()) {
      inputTypes = inputTypesStr.split(',').map(type => {
        const trimmed = type.trim();
        if (!isScType(trimmed)) {
          throw new Error(`Unsupported ScType in signature: ${trimmed}`);
        }
        return trimmed;
      });
    }

    return { name, inputTypes };
  }

  /**
   * Build method name with namespace
   */
  static buildMethodSignature(
    namespace: string,
    method: string,
    inputTypes: ScType[]
  ): string {
    const fullName = `${namespace}_${method}`;
    return this.buildSignatureString(fullName, inputTypes);
  }

  /**
   * Create error signature
   */
  static createErrorSignature(errorName: string, inputTypes: ScType[]): string {
    return this.buildSignatureString(`error_${errorName}`, inputTypes);
  }

  /**
   * Create event signature
   */
  static createEventSignature(
    eventName: string,
    topicTypes: ScType[],
    dataTypes: ScType[]
  ): {
    signature: string;
    topicHash: string;
    dataHash: string;
  } {
    const topicSignature = this.buildSignatureString(eventName, topicTypes);
    const dataSignature = this.buildSignatureString(
      `${eventName}_data`,
      dataTypes
    );

    return {
      signature: `${topicSignature} -> ${dataSignature}`,
      topicHash: this.hashSignature(topicSignature),
      dataHash: this.hashSignature(dataSignature),
    };
  }

  /**
   * Compare two signatures
   */
  static compareSignatures(sig1: string, sig2: string): boolean {
    return sig1 === sig2;
  }

  /**
   * Check if function matches signature
   */
  static matchesSignature(
    func: ContractFunction,
    funcName: string,
    inputTypes: ScType[]
  ): boolean {
    if (func.name !== funcName) {
      return false;
    }

    if (func.inputs.length !== inputTypes.length) {
      return false;
    }

    for (let i = 0; i < func.inputs.length; i++) {
      if (func.inputs[i].type !== inputTypes[i]) {
        return false;
      }
    }

    return true;
  }

  /**
   * Get function signature length
   */
  static getSignatureLength(funcName: string, inputTypes: ScType[]): number {
    const signature = this.buildSignatureString(funcName, inputTypes);
    return signature.length;
  }

  /**
   * Optimize signature for gas
   */
  static optimizeSignature(
    funcName: string,
    inputTypes: ScType[]
  ): {
    original: string;
    optimized: string;
    savings: number;
  } {
    const original = this.buildSignatureString(funcName, inputTypes);

    // Apply simple optimizations
    let optimized = original;

    // Remove whitespace
    optimized = optimized.replace(/\s+/g, '');

    // Use shorter type aliases if possible
    optimized = optimized.replace(/uint64/g, 'u64');
    optimized = optimized.replace(/uint32/g, 'u32');
    optimized = optimized.replace(/int64/g, 'i64');
    optimized = optimized.replace(/int32/g, 'i32');

    const savings = original.length - optimized.length;

    return { original, optimized, savings };
  }

  /**
   * Hash a function or event signature with SHA-256.
   *
   * Returns the full 64-character lowercase hexadecimal SHA-256 digest of the
   * UTF-8 encoded signature string. Uses a pure TypeScript FIPS 180-4 SHA-256
   * implementation so it executes synchronously in both Node.js and browser
   * environments without Node-only crypto or Buffer polyfills.
   */
  static hashSignature(signature: string): string {
    const bytes = new TextEncoder().encode(signature);
    const bitLen = bytes.length * 8;

    // Pad message: 0x80, then 0x00 bytes until length ≡ 56 (mod 64), then 64-bit big-endian bit length
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const k = SHA256_K;
    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 =
          ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
          ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
          (w[i - 15] >>> 3);
        const s1 =
          ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
          ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
          (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i++) {
        const S1 =
          ((e >>> 6) | (e << 26)) ^
          ((e >>> 11) | (e << 21)) ^
          ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
        const S0 =
          ((a >>> 2) | (a << 30)) ^
          ((a >>> 13) | (a << 19)) ^
          ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map(v => v.toString(16).padStart(8, '0'))
      .join('');
  }

  /**
   * Create signature from ScVal arguments
   */
  static createSignatureFromScVals(
    funcName: string,
    args: xdr.ScVal[]
  ): string {
    const inputTypes = args.map(arg => this.inferTypeFromScVal(arg));
    return this.buildSignatureString(funcName, inputTypes);
  }

  /**
   * Infer ScType from ScVal
   */
  private static inferTypeFromScVal(scVal: xdr.ScVal): ScType {
    switch (scVal.switch()) {
      case xdr.ScValType.scvVoid():
        return 'void';
      case xdr.ScValType.scvBool():
        return 'bool';
      case xdr.ScValType.scvU32():
        return 'u32';
      case xdr.ScValType.scvI32():
        return 'i32';
      case xdr.ScValType.scvU64():
        return 'u64';
      case xdr.ScValType.scvI64():
        return 'i64';
      case xdr.ScValType.scvU128():
        return 'u128';
      case xdr.ScValType.scvI128():
        return 'i128';
      case xdr.ScValType.scvU256():
        return 'u256';
      case xdr.ScValType.scvI256():
        return 'i256';
      case xdr.ScValType.scvBytes():
        return 'bytes';
      case xdr.ScValType.scvString():
        return 'string';
      case xdr.ScValType.scvSymbol():
        return 'symbol';
      case xdr.ScValType.scvAddress():
        return 'address';
      case xdr.ScValType.scvVec():
        return 'vec';
      case xdr.ScValType.scvMap():
        return 'map';
      default:
        return 'void';
    }
  }

  /**
   * Generate signature documentation
   */
  static generateSignatureDocs(func: ContractFunction): string {
    const signature = this.buildSignatureString(
      func.name,
      func.inputs.map(i => i.type)
    );
    const returnTypeStr =
      func.outputs.length === 1
        ? func.outputs[0]
        : `(${func.outputs.join(', ')})`;

    let docs = `**${signature} -> ${returnTypeStr}**\n\n`;

    if (func.inputs.length > 0) {
      docs += '**Arguments:**\n';
      for (const input of func.inputs) {
        docs += `- \`${input.name}\` (${input.type})\n`;
      }
      docs += '\n';
    }

    if (func.outputs.length > 0) {
      docs += '**Returns:**\n';
      if (func.outputs.length === 1) {
        docs += `- ${func.outputs[0]}\n`;
      } else {
        for (let i = 0; i < func.outputs.length; i++) {
          docs += `- Output ${i}: ${func.outputs[i]}\n`;
        }
      }
    }

    return docs;
  }
}
