/**
 * Small, browser-safe runtime decoders for Contract<T> parsers.
 * Data contracts validate plain JSON values; interface contracts validate runtime capability objects.
 */

export function plainObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object`);
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

export function knownFields(record: Record<string, unknown>, keys: readonly string[], label: string): void {
  for (const key of Object.keys(record)) {
    if (!keys.includes(key)) throw new Error(`${label} has unknown property ${key}`);
  }
}

export function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a nonempty string`);
  return value;
}

export function optionalNonemptyString(value: unknown, label: string): string | undefined {
  return value === undefined ? undefined : nonemptyString(value, label);
}

export function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} must be a finite number`);
  return value;
}

export function safeInteger(value: unknown, label: string, min?: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`${label} must be a safe integer`);
  if (min !== undefined && value < min) throw new Error(`${label} must be at least ${min}`);
  return value;
}

export function httpUrlString(value: unknown, label: string): string {
  const raw = nonemptyString(value, label);
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`${label} must be a valid HTTP(S) URL`); }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label} must be an HTTP(S) URL`);
  }
  return raw;
}

export function oneOf<T extends string>(values: readonly T[], label: string): (value: unknown) => T {
  return (value: unknown): T => {
    if (typeof value !== "string" || !values.includes(value as T)) {
      throw new Error(`${label} must be one of ${values.join(", ")}`);
    }
    return value as T;
  };
}

export function arrayOf<T>(
  parseItem: (value: unknown, label: string) => T,
  label: string
): (value: unknown) => readonly T[] {
  return (value: unknown): readonly T[] => {
    if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
    return Object.freeze(value.map((item, index) => parseItem(item, `${label}[${index}]`)));
  };
}

export function recordOf<T>(
  parseItem: (value: unknown, label: string) => T,
  label: string
): (value: unknown) => Readonly<Record<string, T>> {
  return (value: unknown): Readonly<Record<string, T>> => {
    const object = plainObject(value, label);
    const result: Record<string, T> = {};
    for (const [key, item] of Object.entries(object)) {
      if (item === undefined) continue;
      result[key] = parseItem(item, `${label}.${key}`);
    }
    return Object.freeze(result);
  };
}

export type InterfaceContractSpec = Readonly<{
  requiredStrings?: readonly string[];
  optionalStrings?: readonly string[];
  requiredMethods?: readonly string[];
  optionalMethods?: readonly string[];
}>;

function checkStringMembers(record: Record<string, unknown>, label: string, spec: InterfaceContractSpec): void {
  for (const key of spec.requiredStrings ?? []) {
    nonemptyString(record[key], `${label}.${key}`);
  }
  for (const key of spec.optionalStrings ?? []) {
    if (record[key] !== undefined && typeof record[key] !== "string") {
      throw new Error(`${label}.${key} must be a string`);
    }
  }
}

function checkMethodMembers(record: Record<string, unknown>, label: string, spec: InterfaceContractSpec): void {
  for (const key of spec.requiredMethods ?? []) {
    if (typeof record[key] !== "function") throw new Error(`${label}.${key} must be a function`);
  }
  for (const key of spec.optionalMethods ?? []) {
    if (record[key] !== undefined && typeof record[key] !== "function") {
      throw new Error(`${label}.${key} must be a function`);
    }
  }
}

/** Validate a runtime capability object (client or executor observer) without cloning or freezing closures. */
export function interfaceContract<T>(label: string, spec: InterfaceContractSpec): (value: unknown) => T {
  return (value: unknown): T => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${label} must be an object`);
    }
    const record = value as Record<string, unknown>;
    checkStringMembers(record, label, spec);
    checkMethodMembers(record, label, spec);
    return value as T;
  };
}
