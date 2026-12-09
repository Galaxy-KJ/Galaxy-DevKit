/**
 * @fileoverview ABI Parser
 * @description Parse and work with Soroban contract ABIs
 * @author Galaxy DevKit Team
 * @version 1.0.0
 * @since 2024-12-01
 */

import { StrKey } from '@stellar/stellar-sdk';
import {
  AbiType,
  ContractAbi,
  ContractFunction,
  ContractEvent,
  ScType,
} from '../types/contract-types.js';

export interface ArgumentValidationError {
  index: number;
  expected: string;
  received: string;
  message: string;
}

export interface ArgumentValidationResult {
  valid: boolean;
  errors: ArgumentValidationError[];
}

export type ValidatableContractFunction = Omit<ContractFunction, 'inputs'> & {
  inputs: Array<{ name: string; type: ScType | string }>;
};

const INT_RANGES: Record<string, { min: bigint; max: bigint }> = {
  u32: { min: 0n, max: (1n << 32n) - 1n },
  i32: { min: -(1n << 31n), max: (1n << 31n) - 1n },
  u64: { min: 0n, max: (1n << 64n) - 1n },
  i64: { min: -(1n << 63n), max: (1n << 63n) - 1n },
  u128: { min: 0n, max: (1n << 128n) - 1n },
  i128: { min: -(1n << 127n), max: (1n << 127n) - 1n },
  u256: { min: 0n, max: (1n << 256n) - 1n },
  i256: { min: -(1n << 255n), max: (1n << 255n) - 1n },
};

const SYMBOL_REGEX = /^[A-Za-z0-9_]*$/;
const HEX_REGEX = /^(?:0x)?[0-9a-fA-F]*$/;

export class AbiParser {
  /**
   * Parse ABI from contract specification
   */
  static parseFromSpec(spec: any): ContractAbi {
    return {
      name: spec.name || '',
      version: spec.version || '1.0.0',
      functions: this.parseFunctions(spec.functions || []),
      types: this.parseTypes(spec.types || []),
    };
  }

  /**
   * Parse types from ABI
   */
  static parseTypes(types: any[]): AbiType[] {
    return types.map(type => ({
      name: type.name || '',
      kind: type.kind || 'struct',
      fields: Array.isArray(type.fields)
        ? type.fields.map((field: any) => ({
            name: field.name || '',
            type: field.type || '',
            ...(field.doc ? { doc: field.doc } : {}),
          }))
        : undefined,
      generics: Array.isArray(type.generics) ? type.generics : undefined,
    }));
  }

  /**
   * Parse functions from ABI
   */
  static parseFunctions(functions: any[]): ContractFunction[] {
    return functions.map(func => ({
      name: func.name || '',
      inputs: this.parseArguments(func.inputs || []),
      outputs: this.parseReturnTypes(func.outputs || []),
    }));
  }

  /**
   * Parse events from ABI
   */
  static parseEvents(events: any[]): ContractEvent[] {
    return events.map(event => ({
      name: event.name || '',
      topics: this.parseEventTopics(event.topics || []),
      data: this.parseEventData(event.data || []),
    }));
  }

  /**
   * Parse function arguments
   */
  static parseArguments(args: any[]): Array<{ name: string; type: ScType }> {
    return args.map(arg => ({
      name: arg.name || '',
      type: this.parseScType(arg.type),
    }));
  }

  /**
   * Parse return types
   */
  static parseReturnTypes(types: any[]): ScType[] {
    return types.map(type => this.parseScType(type));
  }

  /**
   * Parse event topics
   */
  static parseEventTopics(topics: any[]): ScType[] {
    return topics.map(topic => this.parseScType(topic));
  }

  /**
   * Parse event data
   */
  static parseEventData(data: any[]): ScType[] {
    return data.map(item => this.parseScType(item));
  }

  /**
   * Parse ScType from string
   */
  static parseScType(typeStr: string): ScType {
    const normalizedType = typeStr.toLowerCase();

    switch (normalizedType) {
      case 'void':
        return 'void';
      case 'bool':
        return 'bool';
      case 'u32':
        return 'u32';
      case 'i32':
        return 'i32';
      case 'u64':
        return 'u64';
      case 'i64':
        return 'i64';
      case 'u128':
        return 'u128';
      case 'i128':
        return 'i128';
      case 'u256':
        return 'u256';
      case 'i256':
        return 'i256';
      case 'f32':
        return 'f32';
      case 'f64':
        return 'f64';
      case 'bytes':
        return 'bytes';
      case 'string':
        return 'string';
      case 'symbol':
        return 'symbol';
      case 'address':
        return 'address';
      case 'option':
        return 'option';
      case 'result':
        return 'result';
      case 'vec':
        return 'vec';
      case 'map':
        return 'map';
      case 'set':
        return 'set';
      case 'tuple':
        return 'tuple';
      default:
        // Handle generic types like Vec<u32>, Map<string, u64>, etc.
        if (normalizedType.startsWith('vec<')) {
          return 'vec';
        }
        if (normalizedType.startsWith('map<')) {
          return 'map';
        }
        if (normalizedType.startsWith('set<')) {
          return 'set';
        }
        if (normalizedType.startsWith('option<')) {
          return 'option';
        }
        if (normalizedType.startsWith('result<')) {
          return 'result';
        }
        throw new Error(`Unknown ScType: ${typeStr}`);
    }
  }

  /**
   * Build function signature
   */
  static buildFunctionSignature(func: ContractFunction): string {
    const args = func.inputs
      .map(input => `${input.name}: ${input.type}`)
      .join(', ');
    const returns =
      func.outputs.length === 1
        ? func.outputs[0]
        : `(${func.outputs.join(', ')})`;
    return `${func.name}(${args}) -> ${returns}`;
  }

  /**
   * Get function by name
   */
  static getFunctionByName(
    abi: ContractAbi,
    name: string
  ): ContractFunction | undefined {
    return abi.functions.find(func => func.name === name);
  }

  /**
   * Get event by name
   */
  static getEventByName(
    events: ContractEvent[],
    name: string
  ): ContractEvent | undefined {
    return events.find(event => event.name === name);
  }

  /**
   * Validate arguments against function signature and return structured errors.
   */
  static validateArgumentsDetailed(
    func: ValidatableContractFunction,
    args: unknown[],
    types?: AbiType[]
  ): ArgumentValidationResult {
    const errors: ArgumentValidationError[] = [];

    if (func.inputs.length !== args.length) {
      errors.push({
        index: -1,
        expected: `${func.inputs.length} argument(s)`,
        received: `${args.length} argument(s)`,
        message: `Argument count mismatch for ${func.name}: expected ${func.inputs.length} argument(s), received ${args.length}`,
      });
      return { valid: false, errors };
    }

    const typeMap = new Map<string, AbiType>();
    if (types) {
      for (const t of types) {
        typeMap.set(t.name.toLowerCase(), t);
      }
    }

    for (let i = 0; i < func.inputs.length; i++) {
      const expected = String(func.inputs[i].type).trim();
      const value = args[i];
      const reason = this.validateValueAgainstType(value, expected, typeMap);
      if (reason !== null) {
        const received = this.describeValue(value);
        errors.push({
          index: i,
          expected,
          received,
          message: `Argument ${i} (${func.inputs[i].name || `arg${i}`}): expected ${expected}, received ${received} (${reason})`,
        });
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate arguments against function signature (boolean wrapper for backward compatibility).
   */
  static validateArguments(
    func: ValidatableContractFunction,
    args: unknown[],
    types?: AbiType[]
  ): boolean {
    return this.validateArgumentsDetailed(func, args, types).valid;
  }

  private static describeValue(value: unknown): string {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'bigint') return `bigint(${value.toString()})`;
    if (typeof value === 'string') {
      const preview = value.length > 24 ? `${value.slice(0, 24)}...` : value;
      return `string(${JSON.stringify(preview)})`;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return `${typeof value}(${String(value)})`;
    }
    if (value instanceof Uint8Array) {
      return `Uint8Array(${value.length})`;
    }
    if (Array.isArray(value)) {
      return `Array(${value.length})`;
    }
    if (value instanceof Map) {
      return `Map(${value.size})`;
    }
    if (value instanceof Set) {
      return `Set(${value.size})`;
    }
    return typeof value;
  }

  private static splitTopLevel(input: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    for (const ch of input) {
      if (ch === '<' || ch === '(') {
        depth++;
        current += ch;
      } else if (ch === '>' || ch === ')') {
        depth = Math.max(0, depth - 1);
        current += ch;
      } else if (ch === ',' && depth === 0) {
        if (current.trim().length > 0) {
          parts.push(current.trim());
        }
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim().length > 0) {
      parts.push(current.trim());
    }
    return parts;
  }

  private static parseIntegerValue(value: unknown): bigint | null {
    if (typeof value === 'bigint') {
      return value;
    }
    if (typeof value === 'number') {
      if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
        return null;
      }
      return BigInt(value);
    }
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
      try {
        return BigInt(value.trim());
      } catch {
        return null;
      }
    }
    return null;
  }

  private static getByteLength(value: unknown): number | null {
    if (value instanceof Uint8Array) {
      return value.byteLength;
    }
    if (typeof value === 'string') {
      if (!HEX_REGEX.test(value)) {
        return null;
      }
      const hex = value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
      if (hex.length % 2 !== 0) {
        return null;
      }
      return hex.length / 2;
    }
    return null;
  }

  private static validateValueAgainstType(
    value: unknown,
    typeSpec: string,
    typeMap: Map<string, AbiType>
  ): string | null {
    const trimmed = typeSpec.trim();
    const lower = trimmed.toLowerCase();

    // Tuple syntax: (T1, T2, ...)
    if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
      const inner = trimmed.slice(1, -1).trim();
      const elementTypes = inner ? this.splitTopLevel(inner) : [];
      if (!Array.isArray(value)) {
        return 'must be a tuple array';
      }
      if (value.length !== elementTypes.length) {
        return `expected tuple of length ${elementTypes.length}, got ${value.length}`;
      }
      for (let i = 0; i < elementTypes.length; i++) {
        const err = this.validateValueAgainstType(value[i], elementTypes[i], typeMap);
        if (err !== null) {
          return `tuple element ${i}: ${err}`;
        }
      }
      return null;
    }

    // BytesN<N>
    const bytesNMatch = lower.match(/^bytesn<(\d+)>$/);
    if (bytesNMatch) {
      const expectedLen = Number(bytesNMatch[1]);
      const actualLen = this.getByteLength(value);
      if (actualLen === null) {
        return `must be Uint8Array, Buffer, or hex string of ${expectedLen} bytes`;
      }
      if (actualLen !== expectedLen) {
        return `expected ${expectedLen} bytes, got ${actualLen}`;
      }
      return null;
    }

    // Integer types with exact bit-width bounds
    if (lower in INT_RANGES) {
      const parsed = this.parseIntegerValue(value);
      if (parsed === null) {
        return `must be a valid ${lower} integer`;
      }
      const { min, max } = INT_RANGES[lower];
      if (parsed < min || parsed > max) {
        return `out of ${lower} range [${min.toString()}, ${max.toString()}]`;
      }
      return null;
    }

    // Generic containers: Option<T>, Vec<T>, Map<K,V>, Set<T>, Result<T,E>
    const genericStart = trimmed.indexOf('<');
    if (genericStart !== -1 && trimmed.endsWith('>')) {
      const base = trimmed.slice(0, genericStart).trim().toLowerCase();
      const inner = trimmed.slice(genericStart + 1, -1).trim();
      const params = this.splitTopLevel(inner);

      if (base === 'option') {
        if (value === null || value === undefined) {
          return null;
        }
        return params.length === 1
          ? this.validateValueAgainstType(value, params[0], typeMap)
          : null;
      }

      if (base === 'vec') {
        if (!Array.isArray(value)) {
          return 'must be an array';
        }
        if (params.length === 1) {
          for (let i = 0; i < value.length; i++) {
            const err = this.validateValueAgainstType(value[i], params[0], typeMap);
            if (err !== null) {
              return `element ${i}: ${err}`;
            }
          }
        }
        return null;
      }

      if (base === 'set') {
        const items = value instanceof Set ? Array.from(value) : Array.isArray(value) ? value : null;
        if (!items) {
          return 'must be a Set or Array';
        }
        if (params.length === 1) {
          for (let i = 0; i < items.length; i++) {
            const err = this.validateValueAgainstType(items[i], params[0], typeMap);
            if (err !== null) {
              return `element ${i}: ${err}`;
            }
          }
        }
        return null;
      }

      if (base === 'map') {
        let entries: Array<[unknown, unknown]> | null = null;
        if (value instanceof Map) {
          entries = Array.from(value.entries());
        } else if (
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value) &&
          !(value instanceof Uint8Array) &&
          !(value instanceof Set)
        ) {
          entries = Object.entries(value as Record<string, unknown>);
        }
        if (!entries) {
          return 'must be a Map or plain object';
        }
        if (params.length === 2) {
          for (const [k, v] of entries) {
            const kErr = this.validateValueAgainstType(k, params[0], typeMap);
            if (kErr !== null) {
              return `map key: ${kErr}`;
            }
            const vErr = this.validateValueAgainstType(v, params[1], typeMap);
            if (vErr !== null) {
              return `map value: ${vErr}`;
            }
          }
        }
        return null;
      }

      if (base === 'result') {
        if (typeof value === 'object' && value !== null && ('ok' in value || 'err' in value)) {
          const rec = value as Record<string, unknown>;
          if ('ok' in rec && params[0]) {
            return this.validateValueAgainstType(rec.ok, params[0], typeMap);
          }
          if ('err' in rec && params[1]) {
            return this.validateValueAgainstType(rec.err, params[1], typeMap);
          }
          return null;
        }
        if (params[0]) {
          return this.validateValueAgainstType(value, params[0], typeMap);
        }
        return null;
      }
    }

    switch (lower) {
      case 'void':
        return value === undefined || value === null ? null : 'must be null or undefined';
      case 'bool':
        return typeof value === 'boolean' ? null : 'must be a boolean';
      case 'f32':
      case 'f64':
        return typeof value === 'number' && Number.isFinite(value)
          ? null
          : `must be a finite number for ${lower}`;
      case 'string':
        return typeof value === 'string' ? null : 'must be a string';
      case 'symbol':
        if (typeof value !== 'string') {
          return 'must be a string symbol';
        }
        if (value.length > 32) {
          return `symbol length ${value.length} exceeds 32 characters`;
        }
        if (!SYMBOL_REGEX.test(value)) {
          return 'symbol may only contain ASCII letters, digits, and underscores';
        }
        return null;
      case 'address':
        if (
          typeof value !== 'string' ||
          (!StrKey.isValidEd25519PublicKey(value) && !StrKey.isValidContract(value))
        ) {
          return 'must be a valid Stellar G-account or C-contract address';
        }
        return null;
      case 'bytes':
        return this.getByteLength(value) !== null
          ? null
          : 'must be Uint8Array, Buffer, or even-length hex string';
      case 'vec':
      case 'tuple':
        return Array.isArray(value) ? null : `must be an array for ${lower}`;
      case 'map':
        return value instanceof Map ||
          (typeof value === 'object' &&
            value !== null &&
            !Array.isArray(value) &&
            !(value instanceof Uint8Array))
          ? null
          : 'must be a Map or plain object';
      case 'set':
        return value instanceof Set || Array.isArray(value) ? null : 'must be a Set or Array';
      case 'option':
      case 'result':
        return null;
      default: {
        // User-defined types (struct / enum) from contract ABI spec
        const udt = typeMap.get(lower);
        if (udt) {
          if (udt.kind === 'struct') {
            if (typeof value !== 'object' || value === null || Array.isArray(value)) {
              return `must be an object matching struct ${udt.name}`;
            }
            const record = value as Record<string, unknown>;
            for (const field of udt.fields || []) {
              if (!(field.name in record)) {
                return `missing required struct field '${field.name}'`;
              }
              const fieldErr = this.validateValueAgainstType(record[field.name], field.type, typeMap);
              if (fieldErr !== null) {
                return `field '${field.name}': ${fieldErr}`;
              }
            }
            return null;
          }
          if (udt.kind === 'enum') {
            const variants = udt.fields || [];
            const variantNames = new Set(variants.map(v => v.name));
            if (typeof value === 'string') {
              return variantNames.has(value)
                ? null
                : `unknown enum variant '${value}' for ${udt.name}`;
            }
            if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
              const rec = value as Record<string, unknown>;
              if (typeof rec.tag === 'string' && variantNames.has(rec.tag)) {
                return null;
              }
              const keys = Object.keys(rec);
              if (keys.length === 1 && variantNames.has(keys[0])) {
                const variant = variants.find(v => v.name === keys[0]);
                if (variant && variant.type) {
                  return this.validateValueAgainstType(rec[keys[0]], variant.type, typeMap);
                }
                return null;
              }
            }
            return `must be a valid variant of enum ${udt.name}`;
          }
        }
        return `unsupported or unknown type '${trimmed}'`;
      }
    }
  }

  /**
   * Extract generic type parameters
   */
  static extractGenericTypeParameters(typeStr: string): string[] {
    const match = typeStr.match(/<(.+)>/);
    if (!match) {
      return [];
    }

    return match[1].split(',').map(param => param.trim());
  }

  /**
   * Check if type is generic
   */
  static isGenericType(typeStr: string): boolean {
    return typeStr.includes('<') && typeStr.includes('>');
  }

  /**
   * Get base type from generic type
   */
  static getBaseGenericType(typeStr: string): ScType {
    const baseType = typeStr.split('<')[0].toLowerCase();
    return this.parseScType(baseType);
  }

  /**
   * Convert ABI to JSON schema
   */
  static abiToJsonSchema(abi: ContractAbi): any {
    return {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: abi.name,
      description: `Contract ABI version ${abi.version}`,
      type: 'object',
      properties: {
        name: { type: 'string', const: abi.name },
        version: { type: 'string', const: abi.version },
        functions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              inputs: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    type: { type: 'string' },
                  },
                  required: ['name', 'type'],
                },
              },
              outputs: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['name', 'inputs', 'outputs'],
          },
        },
        types: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              kind: { type: 'string' },
              fields: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    type: { type: 'string' },
                  },
                  required: ['name', 'type'],
                },
              },
              generics: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['name', 'kind'],
          },
        },
      },
      required: ['name', 'version', 'functions', 'types'],
    };
  }

  /**
   * Merge multiple ABIs
   */
  static mergeAbis(abis: ContractAbi[]): ContractAbi {
    if (abis.length === 0) {
      throw new Error('Cannot merge empty ABI list');
    }

    const firstAbi = abis[0];
    const mergedAbi: ContractAbi = {
      name: firstAbi.name,
      version: firstAbi.version,
      functions: [...firstAbi.functions],
      types: [...firstAbi.types],
    };

    for (let i = 1; i < abis.length; i++) {
      const abi = abis[i];
      mergedAbi.functions.push(...abi.functions);
      mergedAbi.types.push(...abi.types);
    }

    // Remove duplicates
    mergedAbi.functions = this.removeDuplicateFunctions(mergedAbi.functions);
    mergedAbi.types = this.removeDuplicateTypes(mergedAbi.types);

    return mergedAbi;
  }

  /**
   * Remove duplicate functions
   */
  private static removeDuplicateFunctions(
    functions: ContractFunction[]
  ): ContractFunction[] {
    const seen = new Set<string>();
    return functions.filter(func => {
      const signature = this.buildFunctionSignature(func);
      if (seen.has(signature)) {
        return false;
      }
      seen.add(signature);
      return true;
    });
  }

  /**
   * Remove duplicate types
   */
  private static removeDuplicateTypes(types: any[]): any[] {
    const seen = new Set<string>();
    return types.filter(type => {
      if (seen.has(type.name)) {
        return false;
      }
      seen.add(type.name);
      return true;
    });
  }
}
