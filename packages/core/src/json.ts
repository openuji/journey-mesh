export type JsonPrimitive = null | boolean | number | string;
export type JsonArray = readonly JsonValue[];
export type JsonObject = { readonly [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;

export type Immutable<T> = T extends readonly (infer U)[]
  ? readonly Immutable<U>[]
  : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;

function assertPlainObject(value: object, path: string): void {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    const name = (proto as { constructor?: { name?: string } } | null)?.constructor?.name ?? "non-plain object";
    throw new TypeError(`${path} is not a plain JSON object (${name})`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(`${path} contains symbol-keyed properties`);
  }
}

function cloneArray(value: readonly unknown[], path: string, ancestors: Set<object>): readonly JsonValue[] {
  ancestors.add(value);
  try {
    const copy: JsonValue[] = [];
    for (let index = 0; index < value.length; index++) {
      copy.push(cloneJson(value[index], `${path}[${index}]`, ancestors));
    }
    return Object.freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function clonePlainObject(value: object, path: string, ancestors: Set<object>): JsonObject {
  assertPlainObject(value, path);
  ancestors.add(value);
  try {
    const copy: Record<string, JsonValue> = {};
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor && ("get" in descriptor || "set" in descriptor)) {
        throw new TypeError(`${path}.${key} uses an accessor property`);
      }
      const entry = descriptor?.value;
      if (entry === undefined) continue;
      Object.defineProperty(copy, key, {
        value: cloneJson(entry, `${path}.${key}`, ancestors),
        enumerable: true,
        writable: false,
        configurable: false
      });
    }
    return Object.freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

function cloneJson(value: unknown, path: string, ancestors: Set<object>): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${path} must be a finite number (received ${String(value)})`);
    return value;
  }
  if (typeof value !== "object") throw new TypeError(`${path} is not JSON-serializable (${typeof value})`);
  if (ancestors.has(value)) throw new TypeError(`${path} contains a circular reference`);
  return Array.isArray(value) ? cloneArray(value, path, ancestors) : clonePlainObject(value, path, ancestors);
}

/**
 * Detach and deeply freeze a strict JSON-serializable value.
 * Plain objects omit `undefined`-valued own properties for 1:1 JSON isomorphism;
 * top-level/array `undefined`, non-finite numbers, non-plain objects, accessors,
 * symbol keys, functions, BigInt, and circular references throw `TypeError`.
 */
export function jsonSnapshot<T>(value: T, label = "value"): Immutable<T> {
  return cloneJson(value, label, new Set()) as Immutable<T>;
}

/** Strict JSON snapshot alias used across execution, evidence, and reporting boundaries. */
export function immutableSnapshot<T>(value: T): Immutable<T> {
  return jsonSnapshot(value);
}

/** Verify that `value` belongs to the strict JSON-value domain without exposing mutable references. */
export function assertJsonValue(value: unknown, label = "value"): asserts value is JsonValue {
  cloneJson(value, label, new Set());
}

/** One text for equal JSON values, whatever the order of their keys. The same on every machine, so digests of it can be stored. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : 1);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}
