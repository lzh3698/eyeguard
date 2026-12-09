import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type ProtoScalar =
  | 'double'
  | 'float'
  | 'int32'
  | 'int64'
  | 'uint32'
  | 'uint64'
  | 'sint32'
  | 'sint64'
  | 'fixed32'
  | 'fixed64'
  | 'sfixed32'
  | 'sfixed64'
  | 'bool'
  | 'string'
  | 'bytes'
  | 'enum';

const SCALARS = new Set<string>([
  'double',
  'float',
  'int32',
  'int64',
  'uint32',
  'uint64',
  'sint32',
  'sint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'bool',
  'string',
  'bytes',
]);

const PACKABLE = new Set<string>([
  'double',
  'float',
  'int32',
  'int64',
  'uint32',
  'uint64',
  'sint32',
  'sint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'bool',
]);

export interface ProtoFieldDef {
  name: string;
  jsonName: string;
  number: number;
  repeated: boolean;
  typeName: string;
  map?: { keyType: ProtoScalar; valueType: string };
  oneof?: string;
}

export interface ProtoMessageDef {
  name: string;
  fullName: string;
  fields: ProtoFieldDef[];
  byNumber: Map<number, ProtoFieldDef>;
  byJsonName: Map<string, ProtoFieldDef>;
  byProtoName: Map<string, ProtoFieldDef>;
}

export interface ProtoEnumDef {
  name: string;
  fullName: string;
  values: Map<number, string>;
  byName: Map<string, number>;
}

export interface ProtoMethodDef {
  name: string;
  inputType: string;
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
}

export interface ProtoServiceDef {
  name: string;
  fullName: string;
  methods: Map<string, ProtoMethodDef>;
}

export interface ProtoSchema {
  packageName: string;
  messages: Map<string, ProtoMessageDef>;
  enums: Map<string, ProtoEnumDef>;
  services: Map<string, ProtoServiceDef>;
  warnings: string[];
}

interface Token {
  type: 'ident' | 'number' | 'string' | 'symbol' | 'eof';
  value: string;
  line: number;
}

function tokenize(source: string, file: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let line = 1;
  while (index < source.length) {
    const char = source[index]!;
    if (char === '\n') {
      line += 1;
      index += 1;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\r') {
      index += 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') line += 1;
        index += 1;
      }
      index += 2;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      const start = index;
      while (index < source.length && /[A-Za-z0-9_]/.test(source[index]!)) index += 1;
      tokens.push({ type: 'ident', value: source.slice(start, index), line });
      continue;
    }
    if (/[0-9]/.test(char) || (char === '-' && /[0-9]/.test(source[index + 1] ?? ''))) {
      const start = index;
      if (source[index] === '-') index += 1;
      while (index < source.length && /[0-9A-Fa-fxX.eE+-]/.test(source[index]!)) index += 1;
      tokens.push({ type: 'number', value: source.slice(start, index), line });
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      index += 1;
      let value = '';
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\') {
          const next = source[index + 1] ?? '';
          const escapes: Record<string, string> = {
            n: '\n',
            r: '\r',
            t: '\t',
            '\\': '\\',
            '"': '"',
            "'": "'",
          };
          value += escapes[next] ?? next;
          index += 2;
          continue;
        }
        if (source[index] === '\n') line += 1;
        value += source[index];
        index += 1;
      }
      index += 1;
      tokens.push({ type: 'string', value, line });
      continue;
    }
    tokens.push({ type: 'symbol', value: char, line });
    index += 1;
  }
  tokens.push({ type: 'eof', value: '', line });
  return tokens;
}

class ProtoParser {
  private index = 0;

  private packageName = '';

  private readonly imports: string[] = [];

  constructor(
    private readonly tokens: Token[],
    private readonly file: string,
    private readonly schema: ProtoSchema,
  ) {}

  parse(): string[] {
    while (!this.at('eof')) {
      const token = this.peek();
      if (token.type === 'ident') {
        if (token.value === 'syntax') {
          this.expect('syntax');
          this.expect('=');
          const syntax = this.expectType('string');
          this.expect(';');
          if (syntax !== 'proto3') {
            throw new Error(`${this.file}:${token.line} 只支持 proto3（当前 syntax = "${syntax}"）`);
          }
          continue;
        }
        if (token.value === 'package') {
          this.expect('package');
          this.packageName = this.parseQualifiedName();
          this.schema.packageName = this.packageName;
          this.expect(';');
          continue;
        }
        if (token.value === 'import') {
          this.expect('import');
          this.imports.push(this.expectType('string'));
          this.expect(';');
          continue;
        }
        if (token.value === 'option') {
          this.skipStatement();
          continue;
        }
        if (token.value === 'message') {
          this.parseMessage(this.packageName);
          continue;
        }
        if (token.value === 'enum') {
          this.parseEnum(this.packageName);
          continue;
        }
        if (token.value === 'service') {
          this.parseService();
          continue;
        }
        if (token.value === 'extend') {
          throw new Error(`${this.file}:${token.line} 不支持 extend 语法`);
        }
      }
      throw new Error(`${this.file}:${token.line} 无法识别的顶层语法「${token.value}」`);
    }
    return this.imports;
  }

  private parseMessage(scope: string): void {
    this.expect('message');
    const name = this.expectIdent();
    const fullName = scope ? `${scope}.${name}` : name;
    if (this.schema.messages.has(fullName)) {
      throw new Error(`${this.file}:${this.peek().line} 重复的 message「${fullName}」`);
    }
    const def: ProtoMessageDef = {
      name,
      fullName,
      fields: [],
      byNumber: new Map(),
      byJsonName: new Map(),
      byProtoName: new Map(),
    };
    this.schema.messages.set(fullName, def);
    this.expect('{');
    while (!this.at('}')) {
      const token = this.peek();
      if (token.type === 'eof') throw new Error(`${this.file}:${token.line} message「${name}」未闭合`);
      if (token.type === 'ident') {
        if (token.value === 'message') {
          this.parseMessage(fullName);
          continue;
        }
        if (token.value === 'enum') {
          this.parseEnum(fullName);
          continue;
        }
        if (token.value === 'oneof') {
          this.expect('oneof');
          const oneofName = this.expectIdent();
          this.expect('{');
          while (!this.at('}')) {
            const field = this.parseField(fullName, oneofName);
            this.addField(def, field);
          }
          this.expect('}');
          continue;
        }
        if (token.value === 'reserved' || token.value === 'extensions' || token.value === 'option') {
          this.skipStatement();
          continue;
        }
      }
      const field = this.parseField(fullName);
      this.addField(def, field);
    }
    this.expect('}');
  }

  private parseField(scope: string, oneof?: string): ProtoFieldDef {
    let repeated = false;
    let typeName: string;
    if (this.peek().type === 'ident' && ['optional', 'repeated', 'required'].includes(this.peek().value)) {
      const label = this.expectIdent();
      if (label === 'repeated') repeated = true;
      if (label === 'required') {
        throw new Error(`${this.file}:${this.peek().line} proto3 不支持 required`);
      }
    }
    if (this.peek().type === 'ident' && this.peek().value === 'map') {
      this.expect('map');
      this.expect('<');
      const keyType = this.expectIdent();
      if (!SCALARS.has(keyType) || ['double', 'float', 'bytes'].includes(keyType)) {
        throw new Error(`${this.file}:${this.peek().line} 不支持的 map 键类型「${keyType}」`);
      }
      this.expect(',');
      const valueType = this.parseQualifiedName();
      this.expect('>');
      const name = this.expectIdent();
      this.expect('=');
      const number = Number(this.expectType('number'));
      this.skipOptions();
      this.expect(';');
      return {
        name,
        jsonName: toJsonName(name),
        number,
        repeated: true,
        typeName: 'map',
        map: { keyType: keyType as ProtoScalar, valueType },
        ...(oneof === undefined ? {} : { oneof }),
      };
    }
    typeName = this.parseQualifiedName();
    const name = this.expectIdent();
    this.expect('=');
    const number = Number(this.expectType('number'));
    this.skipOptions();
    this.expect(';');
    return {
      name,
      jsonName: toJsonName(name),
      number,
      repeated,
      typeName,
      ...(oneof === undefined ? {} : { oneof }),
    };
  }

  private addField(message: ProtoMessageDef, field: ProtoFieldDef): void {
    if (!Number.isInteger(field.number) || field.number <= 0 || field.number > 536870911) {
      throw new Error(`${this.file}:${this.peek().line} 字段「${field.name}」编号非法：${field.number}`);
    }
    if (message.byNumber.has(field.number)) {
      throw new Error(`${this.file}:${this.peek().line} message「${message.fullName}」字段编号 ${field.number} 重复`);
    }
    if (message.byProtoName.has(field.name)) {
      throw new Error(`${this.file}:${this.peek().line} message「${message.fullName}」字段名「${field.name}」重复`);
    }
    message.fields.push(field);
    message.byNumber.set(field.number, field);
    message.byJsonName.set(field.jsonName, field);
    message.byProtoName.set(field.name, field);
  }

  private parseEnum(scope: string): void {
    this.expect('enum');
    const name = this.expectIdent();
    const fullName = scope ? `${scope}.${name}` : name;
    if (this.schema.enums.has(fullName)) {
      throw new Error(`${this.file}:${this.peek().line} 重复的 enum「${fullName}」`);
    }
    const def: ProtoEnumDef = { name, fullName, values: new Map(), byName: new Map() };
    this.schema.enums.set(fullName, def);
    this.expect('{');
    while (!this.at('}')) {
      const token = this.peek();
      if (token.type === 'eof') throw new Error(`${this.file}:${token.line} enum「${name}」未闭合`);
      if (token.type === 'ident' && ['option', 'reserved'].includes(token.value)) {
        this.skipStatement();
        continue;
      }
      const valueName = this.expectIdent();
      this.expect('=');
      const value = Number(this.expectType('number'));
      this.skipOptions();
      this.expect(';');
      def.values.set(value, valueName);
      def.byName.set(valueName, value);
    }
    this.expect('}');
  }

  private parseService(): void {
    this.expect('service');
    const name = this.expectIdent();
    const fullName = this.packageName ? `${this.packageName}.${name}` : name;
    if (this.schema.services.has(fullName)) {
      throw new Error(`${this.file}:${this.peek().line} 重复的 service「${fullName}」`);
    }
    const def: ProtoServiceDef = { name, fullName, methods: new Map() };
    this.schema.services.set(fullName, def);
    this.expect('{');
    while (!this.at('}')) {
      const token = this.peek();
      if (token.type === 'eof') throw new Error(`${this.file}:${token.line} service「${name}」未闭合`);
      if (token.type === 'ident' && token.value === 'option') {
        this.skipStatement();
        continue;
      }
      this.expect('rpc');
      const methodName = this.expectIdent();
      this.expect('(');
      const clientStreaming = this.peek().type === 'ident' && this.peek().value === 'stream';
      if (clientStreaming) this.expect('stream');
      const inputType = this.parseQualifiedName();
      this.expect(')');
      this.expect('returns');
      this.expect('(');
      const serverStreaming = this.peek().type === 'ident' && this.peek().value === 'stream';
      if (serverStreaming) this.expect('stream');
      const outputType = this.parseQualifiedName();
      this.expect(')');
      if (this.at('{')) {
        this.skipBraces();
      } else {
        this.expect(';');
      }
      if (def.methods.has(methodName)) {
        throw new Error(`${this.file}:${this.peek().line} service「${name}」中 rpc「${methodName}」重复`);
      }
      def.methods.set(methodName, {
        name: methodName,
        inputType,
        outputType,
        clientStreaming,
        serverStreaming,
      });
    }
    this.expect('}');
  }

  private parseQualifiedName(): string {
    let value = '';
    if (this.at('.')) {
      this.expect('.');
      value = '.';
    }
    value += this.expectIdent();
    while (this.at('.')) {
      this.expect('.');
      value += `.${this.expectIdent()}`;
    }
    return value;
  }

  private skipStatement(): void {
    while (!this.at(';') && !this.at('eof')) {
      if (this.at('{')) {
        this.skipBraces();
        continue;
      }
      this.index += 1;
    }
    this.expect(';');
  }

  private skipBraces(): void {
    this.expect('{');
    let depth = 1;
    while (depth > 0 && !this.at('eof')) {
      if (this.at('{')) depth += 1;
      if (this.at('}')) depth -= 1;
      this.index += 1;
    }
  }

  private skipOptions(): void {
    if (!this.at('[')) return;
    this.expect('[');
    let depth = 1;
    while (depth > 0 && !this.at('eof')) {
      if (this.at('[')) depth += 1;
      if (this.at(']')) depth -= 1;
      this.index += 1;
    }
  }

  private peek(): Token {
    return this.tokens[this.index] ?? { type: 'eof', value: '', line: 0 };
  }

  private at(value: string): boolean {
    const token = this.peek();
    return token.type === 'eof' ? value === 'eof' : token.value === value;
  }

  private expect(value: string): void {
    if (!this.at(value)) {
      const token = this.peek();
      throw new Error(`${this.file}:${token.line} 期望「${value}」，实际「${token.value}」`);
    }
    this.index += 1;
  }

  private expectType(type: Token['type']): string {
    const token = this.peek();
    if (token.type !== type) {
      throw new Error(`${this.file}:${token.line} 期望 ${type}，实际「${token.value}」`);
    }
    this.index += 1;
    return token.value;
  }

  private expectIdent(): string {
    return this.expectType('ident');
  }
}

export function toJsonName(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase());
}

function resolveType(
  raw: string,
  scope: string,
  schema: ProtoSchema,
): { kind: 'scalar'; name: ProtoScalar } | { kind: 'message'; def: ProtoMessageDef } | { kind: 'enum'; def: ProtoEnumDef } {
  if (SCALARS.has(raw)) return { kind: 'scalar', name: raw as ProtoScalar };
  let candidate = raw.startsWith('.') ? raw.slice(1) : raw;
  if (!raw.startsWith('.')) {
    const parts = scope.split('.').filter((part) => part.length > 0);
    for (let length = parts.length; length >= 0; length -= 1) {
      const prefix = parts.slice(0, length).join('.');
      const full = prefix ? `${prefix}.${candidate}` : candidate;
      if (schema.messages.has(full)) return { kind: 'message', def: schema.messages.get(full)! };
      if (schema.enums.has(full)) return { kind: 'enum', def: schema.enums.get(full)! };
    }
    if (schema.packageName) {
      const full = `${schema.packageName}.${candidate}`;
      if (schema.messages.has(full)) return { kind: 'message', def: schema.messages.get(full)! };
      if (schema.enums.has(full)) return { kind: 'enum', def: schema.enums.get(full)! };
    }
  } else if (schema.messages.has(candidate)) {
    return { kind: 'message', def: schema.messages.get(candidate)! };
  } else if (schema.enums.has(candidate)) {
    return { kind: 'enum', def: schema.enums.get(candidate)! };
  }
  throw new Error(`未找到 proto 类型「${raw}」（作用域 ${scope || '<root>'}）`);
}

function resolveSchema(schema: ProtoSchema): void {
  for (const message of schema.messages.values()) {
    for (const field of message.fields) {
      if (field.map) {
        if (!SCALARS.has(field.map.valueType)) {
          const resolved = resolveType(field.map.valueType, message.fullName, schema);
          field.map.valueType = resolved.kind === 'scalar' ? resolved.name : resolved.def.fullName;
        }
        continue;
      }
      const resolved = resolveType(field.typeName, message.fullName, schema);
      field.typeName = resolved.kind === 'scalar' ? resolved.name : resolved.def.fullName;
    }
  }
  for (const service of schema.services.values()) {
    for (const method of service.methods.values()) {
      const input = resolveType(method.inputType, service.fullName, schema);
      const output = resolveType(method.outputType, service.fullName, schema);
      if (input.kind !== 'message') {
        throw new Error(`rpc ${service.fullName}.${method.name} 的请求类型必须是 message`);
      }
      if (output.kind !== 'message') {
        throw new Error(`rpc ${service.fullName}.${method.name} 的响应类型必须是 message`);
      }
      method.inputType = input.def.fullName;
      method.outputType = output.def.fullName;
    }
  }
}

async function loadFile(
  file: string,
  schema: ProtoSchema,
  seen: Set<string>,
): Promise<void> {
  const absolute = path.resolve(file);
  if (seen.has(absolute)) return;
  seen.add(absolute);
  let source: string;
  try {
    source = await readFile(absolute, 'utf8');
  } catch (error) {
    throw new Error(`无法读取 proto 文件「${absolute}」：${(error as Error).message}`);
  }
  const parser = new ProtoParser(tokenize(source, absolute), absolute, schema);
  const imports = parser.parse();
  for (const imported of imports) {
    if (imported === 'google/protobuf/empty.proto') {
      if (!schema.messages.has('google.protobuf.Empty')) {
        schema.messages.set('google.protobuf.Empty', {
          name: 'Empty',
          fullName: 'google.protobuf.Empty',
          fields: [],
          byNumber: new Map(),
          byJsonName: new Map(),
          byProtoName: new Map(),
        });
      }
      continue;
    }
    if (imported.startsWith('google/protobuf/')) {
      schema.warnings.push(`未内置 ${imported}；若字段引用该文件中的类型会明确报错`);
      continue;
    }
    const resolved = path.resolve(path.dirname(absolute), imported);
    try {
      await loadFile(resolved, schema, seen);
    } catch (error) {
      schema.warnings.push(`导入 ${imported} 读取失败：${(error as Error).message}`);
    }
  }
}

export async function loadProtoSchema(file: string): Promise<ProtoSchema> {
  const schema: ProtoSchema = {
    packageName: '',
    messages: new Map(),
    enums: new Map(),
    services: new Map(),
    warnings: [],
  };
  await loadFile(file, schema, new Set());
  resolveSchema(schema);
  if (schema.services.size === 0) {
    throw new Error(`proto 文件「${file}」没有声明任何 service`);
  }
  return schema;
}

export function findService(schema: ProtoSchema, name: string): ProtoServiceDef {
  const service = schema.services.get(name) ?? schema.services.get(`${schema.packageName}.${name}`);
  if (!service) {
    throw new Error(`proto 中未找到 service「${name}」`);
  }
  return service;
}

export function findMethod(schema: ProtoSchema, service: ProtoServiceDef, name: string): ProtoMethodDef {
  const method = service.methods.get(name);
  if (!method) {
    throw new Error(`service「${service.fullName}」中未找到 rpc「${name}」`);
  }
  if (method.clientStreaming) {
    throw new Error(`rpc「${service.fullName}.${name}」是客户端流式，当前只支持一元调用与服务端流式`);
  }
  return method;
}

function fieldFor(message: ProtoMessageDef, key: string): ProtoFieldDef | undefined {
  return message.byProtoName.get(key) ?? message.byJsonName.get(key);
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} 必须是数组`);
  return value;
}

function toBigInt(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error(`${label} 必须是整数`);
    return BigInt(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new Error(`${label} 必须是整数或整数字符串`);
}

function writeVarint(value: bigint): Buffer {
  const bytes: number[] = [];
  let remaining = BigInt.asUintN(64, value);
  do {
    let digit = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining > 0n) digit |= 0x80;
    bytes.push(digit);
  } while (remaining > 0n);
  return Buffer.from(bytes);
}

function writeTag(fieldNumber: number, wireType: number): Buffer {
  return writeVarint(BigInt(fieldNumber) * 8n + BigInt(wireType));
}

function encodeScalar(type: ProtoScalar, value: unknown, label: string): Buffer {
  switch (type) {
    case 'int32': {
      const n = toBigInt(value, label);
      return writeVarint(BigInt.asUintN(64, BigInt.asIntN(32, n)));
    }
    case 'int64': {
      const n = toBigInt(value, label);
      return writeVarint(BigInt.asUintN(64, n));
    }
    case 'uint32': {
      const n = toBigInt(value, label);
      return writeVarint(BigInt.asUintN(32, n));
    }
    case 'uint64': {
      const n = toBigInt(value, label);
      return writeVarint(BigInt.asUintN(64, n));
    }
    case 'sint32': {
      const n = BigInt.asIntN(32, toBigInt(value, label));
      return writeVarint(((n << 1n) ^ (n >> 31n)) & 0xffffffffn);
    }
    case 'sint64': {
      const n = BigInt.asIntN(64, toBigInt(value, label));
      return writeVarint(((n << 1n) ^ (n >> 63n)) & 0xffffffffffffffffn);
    }
    case 'bool': {
      if (typeof value !== 'boolean') throw new Error(`${label} 必须是布尔值`);
      return writeVarint(value ? 1n : 0n);
    }
    case 'enum': {
      return writeVarint(toBigInt(value, label));
    }
    case 'fixed32': {
      const buffer = Buffer.alloc(4);
      buffer.writeUInt32LE(Number(BigInt.asUintN(32, toBigInt(value, label))), 0);
      return buffer;
    }
    case 'sfixed32': {
      const buffer = Buffer.alloc(4);
      buffer.writeInt32LE(Number(BigInt.asIntN(32, toBigInt(value, label))), 0);
      return buffer;
    }
    case 'float': {
      if (typeof value !== 'number') throw new Error(`${label} 必须是数字`);
      const buffer = Buffer.alloc(4);
      buffer.writeFloatLE(value, 0);
      return buffer;
    }
    case 'fixed64': {
      const buffer = Buffer.alloc(8);
      buffer.writeBigUInt64LE(BigInt.asUintN(64, toBigInt(value, label)), 0);
      return buffer;
    }
    case 'sfixed64': {
      const buffer = Buffer.alloc(8);
      buffer.writeBigInt64LE(BigInt.asIntN(64, toBigInt(value, label)), 0);
      return buffer;
    }
    case 'double': {
      if (typeof value !== 'number') throw new Error(`${label} 必须是数字`);
      const buffer = Buffer.alloc(8);
      buffer.writeDoubleLE(value, 0);
      return buffer;
    }
    case 'string': {
      if (typeof value !== 'string') throw new Error(`${label} 必须是字符串`);
      return Buffer.from(value, 'utf8');
    }
    case 'bytes': {
      if (typeof value !== 'string') throw new Error(`${label} 必须是 base64 字符串`);
      return Buffer.from(value, 'base64');
    }
  }
  throw new Error(`${label} 的标量类型不受支持`);
}

function scalarWireType(type: ProtoScalar): number {
  if (['fixed64', 'sfixed64', 'double'].includes(type)) return 1;
  if (['fixed32', 'sfixed32', 'float'].includes(type)) return 5;
  if (type === 'string' || type === 'bytes') return 2;
  return 0;
}

function encodeScalarField(type: ProtoScalar, value: unknown, label: string): Buffer {
  const buffer = encodeScalar(type, value, label);
  if (scalarWireType(type) === 2) {
    return Buffer.concat([writeVarint(BigInt(buffer.length)), buffer]);
  }
  return buffer;
}

function encodeFieldValue(
  schema: ProtoSchema,
  field: ProtoFieldDef,
  value: unknown,
  label: string,
): { wireType: number; payload: Buffer } {
  if (field.map) {
    const object = asObject(value, label);
    const entries: Buffer[] = [];
    for (const [key, item] of Object.entries(object)) {
      const entry: Buffer[] = [];
      const keyBuffer = encodeScalarField(field.map.keyType, coerceMapKey(field.map.keyType, key), `${label}.${key} 键`);
      entry.push(writeTag(1, scalarWireType(field.map.keyType)), keyBuffer);
      if (SCALARS.has(field.map.valueType)) {
        const valueType = field.map.valueType as ProtoScalar;
        const valueBuffer = encodeScalarField(valueType, item, `${label}.${key}`);
        entry.push(writeTag(2, scalarWireType(valueType)), valueBuffer);
      } else {
        const message = schema.messages.get(field.map.valueType);
        if (message) {
          const valueBuffer = encodeMessage(schema, message, item, `${label}.${key}`);
          entry.push(writeTag(2, 2), writeVarint(BigInt(valueBuffer.length)), valueBuffer);
        } else {
          const enumDef = schema.enums.get(field.map.valueType);
          if (!enumDef) throw new Error(`${label} 的 map 值类型「${field.map.valueType}」未解析`);
          let numeric: unknown = item;
          if (typeof item === 'string') {
            const found = enumDef.byName.get(item);
            if (found === undefined) throw new Error(`${label}.${key} 不是枚举「${enumDef.fullName}」的合法值`);
            numeric = found;
          }
          entry.push(writeTag(2, 0), encodeScalar('enum', numeric, `${label}.${key}`));
        }
      }
      const entryBuffer = Buffer.concat(entry);
      entries.push(writeTag(field.number, 2), writeVarint(BigInt(entryBuffer.length)), entryBuffer);
    }
    return { wireType: 2, payload: Buffer.concat(entries) };
  }
  if (SCALARS.has(field.typeName)) {
    const type = field.typeName as ProtoScalar;
    const buffer = encodeScalar(type, value, label);
    if (type === 'string' || type === 'bytes') {
      return { wireType: 2, payload: Buffer.concat([writeVarint(BigInt(buffer.length)), buffer]) };
    }
    return { wireType: scalarWireType(type), payload: buffer };
  }
  const message = schema.messages.get(field.typeName);
  if (message) {
    const buffer = encodeMessage(schema, message, value, label);
    return { wireType: 2, payload: Buffer.concat([writeVarint(BigInt(buffer.length)), buffer]) };
  }
  const enumDef = schema.enums.get(field.typeName);
  if (enumDef) {
    let numeric: unknown = value;
    if (typeof value === 'string') {
      const found = enumDef.byName.get(value);
      if (found === undefined) throw new Error(`${label} 不是枚举「${enumDef.fullName}」的合法值`);
      numeric = found;
    }
    return { wireType: 0, payload: encodeScalar('enum', numeric, label) };
  }
  throw new Error(`${label} 的类型「${field.typeName}」未解析`);
}

function coerceMapKey(type: ProtoScalar, key: string): unknown {
  if (type === 'bool') return key === 'true';
  if (['string'].includes(type)) return key;
  return key;
}

function encodeMessage(
  schema: ProtoSchema,
  message: ProtoMessageDef,
  value: unknown,
  label: string,
): Buffer {
  const object = asObject(value, label);
  const chunks: Buffer[] = [];
  const oneofSeen = new Map<string, string>();
  for (const [key, raw] of Object.entries(object)) {
    const field = fieldFor(message, key);
    if (!field) {
      throw new Error(`${label} 含未声明字段「${key}」（message ${message.fullName}）`);
    }
    if (raw === undefined || raw === null) continue;
    if (field.oneof !== undefined) {
      const existing = oneofSeen.get(field.oneof);
      if (existing !== undefined) {
        throw new Error(
          `${label} 的 oneof「${field.oneof}」同时设置了「${existing}」与「${field.name}」，只能设置一个成员`,
        );
      }
      oneofSeen.set(field.oneof, field.name);
    }
    const fieldLabel = `${label}.${field.name}`;
    if (field.map) {
      const encoded = encodeFieldValue(schema, field, raw, fieldLabel);
      chunks.push(encoded.payload);
      continue;
    }
    if (field.repeated) {
      const items = asArray(raw, fieldLabel);
      if (items.length === 0) continue;
      const packable = SCALARS.has(field.typeName)
        && PACKABLE.has(field.typeName);
      if (packable) {
        const parts = items.map((item, index) =>
          encodeScalar(field.typeName as ProtoScalar, item, `${fieldLabel}[${index}]`));
        const body = Buffer.concat(parts);
        chunks.push(writeTag(field.number, 2), writeVarint(BigInt(body.length)), body);
      } else {
        for (const [index, item] of items.entries()) {
          const encoded = encodeFieldValue(schema, field, item, `${fieldLabel}[${index}]`);
          chunks.push(writeTag(field.number, encoded.wireType), encoded.payload);
        }
      }
      continue;
    }
    const encoded = encodeFieldValue(schema, field, raw, fieldLabel);
    chunks.push(writeTag(field.number, encoded.wireType), encoded.payload);
  }
  return Buffer.concat(chunks);
}

export function encodeProtoMessage(schema: ProtoSchema, typeName: string, value: unknown): Buffer {
  const message = schema.messages.get(typeName);
  if (!message) throw new Error(`未找到 message「${typeName}」`);
  return encodeMessage(schema, message, value, typeName);
}

interface Reader {
  buffer: Buffer;
  offset: number;
}

function readVarint(reader: Reader): bigint {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    if (reader.offset >= reader.buffer.length) throw new Error('protobuf 数据在 varint 处截断');
    const byte = reader.buffer[reader.offset]!;
    reader.offset += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
    shift += 7n;
    if (shift > 63n) throw new Error('protobuf varint 超过 64 位');
  }
}

function readLengthDelimited(reader: Reader): Buffer {
  const length = Number(readVarint(reader));
  if (length < 0 || reader.offset + length > reader.buffer.length) {
    throw new Error('protobuf 长度前缀超过剩余数据');
  }
  const body = reader.buffer.subarray(reader.offset, reader.offset + length);
  reader.offset += length;
  return body;
}

function skipField(reader: Reader, wireType: number): void {
  if (wireType === 0) {
    readVarint(reader);
    return;
  }
  if (wireType === 1) {
    reader.offset += 8;
  } else if (wireType === 2) {
    readLengthDelimited(reader);
  } else if (wireType === 5) {
    reader.offset += 4;
  } else {
    throw new Error(`不支持的 protobuf wire type ${wireType}`);
  }
  if (reader.offset > reader.buffer.length) throw new Error('protobuf 数据截断');
}

function decodeScalar(reader: Reader, type: ProtoScalar, wireType: number): unknown {
  if (type === 'string' || type === 'bytes') {
    if (wireType !== 2) throw new Error(`${type} 字段的 wire type 应为 2，实际 ${wireType}`);
    const body = readLengthDelimited(reader);
    return type === 'string' ? body.toString('utf8') : body.toString('base64');
  }
  if (['fixed64', 'sfixed64', 'double'].includes(type)) {
    if (wireType !== 1) throw new Error(`${type} 字段的 wire type 应为 1，实际 ${wireType}`);
    if (reader.offset + 8 > reader.buffer.length) throw new Error('protobuf fixed64 数据截断');
    const value = type === 'double'
      ? reader.buffer.readDoubleLE(reader.offset)
      : type === 'sfixed64'
        ? reader.buffer.readBigInt64LE(reader.offset)
        : reader.buffer.readBigUInt64LE(reader.offset);
    reader.offset += 8;
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (['fixed32', 'sfixed32', 'float'].includes(type)) {
    if (wireType !== 5) throw new Error(`${type} 字段的 wire type 应为 5，实际 ${wireType}`);
    if (reader.offset + 4 > reader.buffer.length) throw new Error('protobuf fixed32 数据截断');
    const value = type === 'float'
      ? reader.buffer.readFloatLE(reader.offset)
      : type === 'sfixed32'
        ? reader.buffer.readInt32LE(reader.offset)
        : reader.buffer.readUInt32LE(reader.offset);
    reader.offset += 4;
    return value;
  }
  if (wireType !== 0) throw new Error(`${type} 字段的 wire type 应为 0，实际 ${wireType}`);
  const raw = readVarint(reader);
  switch (type) {
    case 'int32':
      return Number(BigInt.asIntN(32, raw));
    case 'int64':
      return BigInt.asIntN(64, raw).toString();
    case 'uint32':
      return Number(BigInt.asUintN(32, raw));
    case 'uint64':
      return BigInt.asUintN(64, raw).toString();
    case 'sint32': {
      // raw 是 zigzag 之后的无符号值；先按有符号取模会把 >= 2^31 的值错误地变成负数。
      const n = BigInt.asUintN(32, raw);
      return Number((n >> 1n) ^ -(n & 1n));
    }
    case 'sint64': {
      const n = BigInt.asUintN(64, raw);
      return ((n >> 1n) ^ -(n & 1n)).toString();
    }
    case 'bool':
      return raw !== 0n;
    case 'enum':
      return raw;
  }
  throw new Error(`不支持的 protobuf 标量类型 ${type}`);
}

function decodeFieldValue(
  schema: ProtoSchema,
  field: ProtoFieldDef,
  reader: Reader,
  wireType: number,
): unknown {
  if (field.map) {
    const entry = readLengthDelimited(reader);
    const entryReader: Reader = { buffer: entry, offset: 0 };
    let key: unknown = defaultMapKey(field.map.keyType);
    let value: unknown;
    if (SCALARS.has(field.map.valueType)) {
      value = defaultScalar(field.map.valueType as ProtoScalar);
    } else {
      const enumDef = schema.enums.get(field.map.valueType);
      // 枚举 map 的缺省值必须是 0 值（首个枚举名），不能是空对象。
      value = enumDef ? (enumDef.values.get(0) ?? 0) : {};
    }
    while (entryReader.offset < entryReader.buffer.length) {
      const tag = Number(readVarint(entryReader));
      const number = Math.floor(tag / 8);
      const wire = tag & 7;
      if (number === 1) {
        key = decodeScalar(entryReader, field.map.keyType, wire);
      } else if (number === 2) {
        if (SCALARS.has(field.map.valueType)) {
          value = decodeScalar(entryReader, field.map.valueType as ProtoScalar, wire);
        } else {
          const message = schema.messages.get(field.map.valueType);
          if (message) {
            value = decodeMessage(schema, message, readLengthDelimited(entryReader));
          } else {
            const enumDef = schema.enums.get(field.map.valueType);
            if (!enumDef) throw new Error(`map 值类型「${field.map.valueType}」未找到`);
            const raw = decodeScalar(entryReader, 'enum', wire) as bigint;
            const numeric = Number(raw);
            value = enumDef.values.get(numeric) ?? numeric;
          }
        }
      } else {
        skipField(entryReader, wire);
      }
    }
    return { key: String(key), value };
  }
  if (SCALARS.has(field.typeName)) {
    return decodeScalar(reader, field.typeName as ProtoScalar, wireType);
  }
  const message = schema.messages.get(field.typeName);
  if (message) {
    if (wireType !== 2) throw new Error(`${field.typeName} 字段的 wire type 应为 2，实际 ${wireType}`);
    return decodeMessage(schema, message, readLengthDelimited(reader));
  }
  const enumDef = schema.enums.get(field.typeName);
  if (enumDef) {
    const raw = decodeScalar(reader, 'enum', wireType) as bigint;
    const numeric = Number(raw);
    return enumDef.values.get(numeric) ?? numeric;
  }
  throw new Error(`字段「${field.name}」的类型「${field.typeName}」未解析`);
}

function defaultScalar(type: ProtoScalar): unknown {
  if (type === 'bool') return false;
  if (type === 'string') return '';
  if (type === 'bytes') return '';
  if (['int64', 'uint64', 'sint64', 'fixed64', 'sfixed64'].includes(type)) return '0';
  return 0;
}

function defaultMapKey(type: ProtoScalar): unknown {
  if (type === 'bool') return false;
  if (type === 'string') return '';
  return '0';
}

function decodeMessage(schema: ProtoSchema, message: ProtoMessageDef, buffer: Buffer): Record<string, unknown> {
  const reader: Reader = { buffer, offset: 0 };
  const result: Record<string, unknown> = {};
  const oneofMembers = new Map<string, string[]>();
  for (const field of message.fields) {
    if (field.oneof === undefined) continue;
    const list = oneofMembers.get(field.oneof) ?? [];
    list.push(field.jsonName);
    oneofMembers.set(field.oneof, list);
  }
  while (reader.offset < reader.buffer.length) {
    const tag = Number(readVarint(reader));
    const number = Math.floor(tag / 8);
    const wireType = tag & 7;
    const field = message.byNumber.get(number);
    if (!field) {
      skipField(reader, wireType);
      continue;
    }
    if (field.map) {
      const entry = decodeFieldValue(schema, field, reader, wireType) as { key: string; value: unknown };
      const current = result[field.jsonName];
      if (current === undefined) {
        result[field.jsonName] = { [entry.key]: entry.value };
      } else {
        (current as Record<string, unknown>)[entry.key] = entry.value;
      }
      continue;
    }
    if (field.repeated) {
      const current = (result[field.jsonName] as unknown[] | undefined) ?? [];
      const packable = SCALARS.has(field.typeName) && PACKABLE.has(field.typeName);
      if (packable && wireType === 2) {
        const body = readLengthDelimited(reader);
        const packed: Reader = { buffer: body, offset: 0 };
        const scalarType = field.typeName as ProtoScalar;
        const elementWire = scalarWireType(scalarType);
        while (packed.offset < packed.buffer.length) {
          current.push(decodeScalar(packed, scalarType, elementWire));
        }
      } else {
        current.push(decodeFieldValue(schema, field, reader, wireType));
      }
      result[field.jsonName] = current;
      continue;
    }
    if (field.oneof !== undefined) {
      // protobuf 语义：同一个 oneof 中后出现的成员胜出，先前成员必须被清除。
      for (const member of oneofMembers.get(field.oneof) ?? []) {
        if (member !== field.jsonName) delete result[member];
      }
    }
    result[field.jsonName] = decodeFieldValue(schema, field, reader, wireType);
  }
  return result;
}

export function decodeProtoMessage(
  schema: ProtoSchema,
  typeName: string,
  buffer: Buffer,
): Record<string, unknown> {
  const message = schema.messages.get(typeName);
  if (!message) throw new Error(`未找到 message「${typeName}」`);
  return decodeMessage(schema, message, buffer);
}

// proto3 JSON 映射用于契约校验：只校验已声明字段的存在类型，不强制 proto3 的“全部可选”语义。
const PROTO_JSON_SCALARS: Record<string, Record<string, unknown>> = {
  double: { type: 'number' },
  float: { type: 'number' },
  int32: { type: 'integer' },
  sint32: { type: 'integer' },
  sfixed32: { type: 'integer' },
  uint32: { type: 'integer' },
  fixed32: { type: 'integer' },
  int64: { type: ['integer', 'string'] },
  sint64: { type: ['integer', 'string'] },
  sfixed64: { type: ['integer', 'string'] },
  uint64: { type: ['integer', 'string'] },
  fixed64: { type: ['integer', 'string'] },
  bool: { type: 'boolean' },
  string: { type: 'string' },
  bytes: { type: 'string' },
};

const WELL_KNOWN_PROTO_JSON: Record<string, Record<string, unknown>> = {
  'google.protobuf.Timestamp': { type: 'string' },
  'google.protobuf.Duration': { type: 'string' },
  'google.protobuf.FieldMask': { type: 'string' },
  'google.protobuf.StringValue': { type: 'string' },
  'google.protobuf.BytesValue': { type: 'string' },
  'google.protobuf.BoolValue': { type: 'boolean' },
  'google.protobuf.Int32Value': { type: 'integer' },
  'google.protobuf.UInt32Value': { type: 'integer' },
  'google.protobuf.Int64Value': { type: ['integer', 'string'] },
  'google.protobuf.UInt64Value': { type: ['integer', 'string'] },
  'google.protobuf.FloatValue': { type: 'number' },
  'google.protobuf.DoubleValue': { type: 'number' },
  'google.protobuf.Struct': { type: 'object' },
  'google.protobuf.Value': {},
  'google.protobuf.ListValue': { type: 'array' },
  'google.protobuf.Any': { type: 'object' },
  'google.protobuf.Empty': { type: 'object' },
};

interface ProtoJsonSchemaResult {
  schema?: Record<string, unknown>;
  error?: string;
}

function protoFieldSchema(
  schema: ProtoSchema,
  field: ProtoFieldDef,
  stack: Set<string>,
  warnings: string[],
): ProtoJsonSchemaResult {
  if (field.map) {
    warnings.push(`map 字段「${field.name}」只校验为对象，未逐项校验键值类型`);
    return { schema: { type: 'object' } };
  }
  const scalar = PROTO_JSON_SCALARS[field.typeName];
  let base: Record<string, unknown>;
  if (scalar) {
    base = { ...scalar };
  } else if (schema.enums.has(field.typeName)) {
    // proto3 枚举开放，未知枚举值合法；只校验 JSON 形态（名称字符串或数字）。
    base = { type: ['string', 'integer'] };
  } else if (WELL_KNOWN_PROTO_JSON[field.typeName]) {
    base = { ...WELL_KNOWN_PROTO_JSON[field.typeName]! };
  } else {
    const nested = protoMessageJsonSchema(schema, field.typeName, stack, warnings);
    if (nested.error) return nested;
    base = nested.schema!;
  }
  return {
    schema: field.repeated ? { type: 'array', items: base } : base,
  };
}

function protoMessageJsonSchema(
  schema: ProtoSchema,
  typeName: string,
  stack: Set<string>,
  warnings: string[],
): ProtoJsonSchemaResult {
  const message = schema.messages.get(typeName);
  if (!message) {
    return { error: `proto 契约引用了未声明的 message「${typeName}」` };
  }
  if (stack.has(typeName)) {
    warnings.push(`message「${typeName}」存在递归引用，循环处未展开校验`);
    return { schema: {} };
  }
  if (message.fields.length === 0) return { schema: { type: 'object' } };
  const next = new Set(stack);
  next.add(typeName);
  const properties: Record<string, unknown> = {};
  for (const field of message.fields) {
    const resolved = protoFieldSchema(schema, field, next, warnings);
    if (resolved.error) return resolved;
    properties[field.jsonName] = resolved.schema;
    if (field.name !== field.jsonName) {
      // 兼容 gRPC-gateway 默认 camelCase 与直接使用 proto 字段名的 JSON。
      properties[field.name] = resolved.schema;
    }
  }
  return { schema: { type: 'object', properties } };
}

/**
 * 把单个 proto3 message 转成 JSON Schema，供二进制 gRPC 契约校验解码后的消息。
 * 与 buildProtoContractDocument 共用同一套字段映射与警告。
 */
export function buildProtoMessageSchema(
  schema: ProtoSchema,
  typeName: string,
): { schema?: Record<string, unknown>; warnings: string[]; error?: string } {
  const warnings: string[] = [];
  const built = protoMessageJsonSchema(schema, typeName, new Set(), warnings);
  return { ...built, warnings };
}

/**
 * 把 proto3 声明的 service/message 转成 OpenAPI 3.x 结构，复用现有 contract 模板校验 JSON 响应。
 * 仅覆盖声明的 rpc 与 message；不实现 gRPC 反射、流式调用或二进制帧校验。
 */
export function buildProtoContractDocument(
  schema: ProtoSchema,
): { doc: Record<string, unknown>; warnings: string[]; error?: string } {
  const warnings = [...schema.warnings];
  const paths: Record<string, unknown> = {};
  let methods = 0;
  for (const service of schema.services.values()) {
    for (const method of service.methods.values()) {
      if (method.clientStreaming) {
        warnings.push(`rpc「${service.fullName}.${method.name}」是客户端流式，未纳入契约导入`);
        continue;
      }
      const response = protoMessageJsonSchema(schema, method.outputType, new Set(), warnings);
      if (response.error) return { doc: {}, warnings, error: response.error };
      paths[`/${service.fullName}/${method.name}`] = {
        post: {
          operationId: `${service.fullName}.${method.name}`,
          responses: {
            '200': {
              description: `${service.fullName}.${method.name} 的 proto3 JSON 响应`,
              content: {
                'application/json': { schema: response.schema },
              },
            },
          },
        },
      };
      methods += 1;
    }
  }
  if (methods === 0) {
    return { doc: {}, warnings, error: 'proto 契约没有声明任何可导入的 rpc（客户端流式不计入）' };
  }
  return {
    doc: { openapi: '3.0.3', info: { title: 'proto3 contract', version: '1.0.0' }, paths },
    warnings,
  };
}
