import { isDeepStrictEqual } from "node:util";
import type { JourneyArtifactStore } from "@openuji/journey-plugin";
import { abortable, type JourneyEnvironment, type ResourceOwner } from "@openuji/journey-runner";

export type Assertion = Readonly<{ pointer: string; equals?: unknown; length?: number; includes?: unknown; excludes?: unknown }>;
export type RequestStep = Readonly<{
  id: string; client: string; method: string; path: string;
  query?: Readonly<Record<string, unknown>>; headers?: Readonly<Record<string, string>>; json?: unknown;
  status: readonly number[]; capture?: Readonly<Record<string, string>>; assertions?: readonly Assertion[];
  cleanup?: readonly RequestStep[]; poll?: Readonly<{ timeoutMs: number; intervalMs: number }>;
}>;
export type HttpOptions = Readonly<{
  clients: Readonly<Record<string, { baseURL: string; headers?: Readonly<Record<string, string>>; auth?: { username: string; password: string } }>>;
  setup: readonly RequestStep[]; effects: Readonly<Record<string, readonly RequestStep[]>>;
  timeoutMs: number;
}>;

export function validateEffectChecks(effects: HttpOptions["effects"]): void {
  for (const [id, checks] of Object.entries(effects)) {
    if (!checks.length) throw new Error(`HTTP effect ${id} requires at least one verification request`);
    if (checks.some((step) => !["GET", "HEAD"].includes(step.method) || step.cleanup?.length)) {
      throw new Error("Effect verification must be read-only; model test actions as UJG transitions");
    }
  }
}

const missingPointer = Symbol("missing-pointer");
function lookupPointer(value: unknown, path: string): unknown {
  if (path === "") return value;
  if (!path.startsWith("/") || /~(?![01])/.test(path)) throw new Error("Invalid JSON Pointer");
  for (const part of path.slice(1).split("/")) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return missingPointer;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function pointer(value: unknown, path: string): unknown {
  const result = lookupPointer(value, path);
  if (result === missingPointer) throw new Error(`Missing JSON Pointer ${path}`);
  return result;
}
function subset(value: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) return !!value && typeof value === "object"
    && Object.entries(expected).every(([key, entry]) => Object.hasOwn(value, key) && subset((value as Record<string, unknown>)[key], entry));
  return isDeepStrictEqual(value, expected);
}

type Scope = Map<string, unknown>;
type Client = HttpOptions["clients"][string];
/** What a setup request with cleanup reports while it runs, so its cleanup knows both settlement and captures. */
type FixtureProgress = Readonly<{
  sending(scope: ReadonlyMap<string, unknown>): void;
  captured(resolved: ReadonlyMap<string, unknown>): void;
  settled(responded: boolean): void;
}>;

const placeholder = /\{\{([\w.-]+)\}\}/g;
function collectReferences(item: unknown, into: Set<string>): void {
  if (typeof item === "string") {
    for (const match of item.matchAll(placeholder)) into.add(match[1]!);
  } else if (Array.isArray(item)) {
    for (const entry of item) collectReferences(entry, into);
  } else if (item && typeof item === "object") {
    for (const entry of Object.values(item)) collectReferences(entry, into);
  }
}

/** Captures that `steps` need before running (excluding captures produced by earlier steps in `steps`). */
function captureReferences(steps: readonly RequestStep[]): Set<string> {
  const needed = new Set<string>();
  const produced = new Set<string>();
  for (const step of steps) {
    const referenced = new Set<string>();
    collectReferences([step.path, step.query, step.headers, step.json], referenced);
    for (const name of referenced) if (!produced.has(name)) needed.add(name);
    for (const name of Object.keys(step.capture ?? {})) produced.add(name);
  }
  return needed;
}

function value(name: string, scope: ReadonlyMap<string, unknown>): unknown {
  if (!scope.has(name)) throw new Error(`Unknown HTTP capture ${name}`);
  return scope.get(name);
}
function expand(item: unknown, scope: ReadonlyMap<string, unknown>, urlPart = false): unknown {
  if (typeof item === "string") {
    const whole = /^\{\{([\w.-]+)\}\}$/.exec(item);
    if (whole && !urlPart) return value(whole[1]!, scope);
    return item.replace(placeholder, (_match, name: string) => {
      const entry = value(name, scope);
      if (typeof entry === "object") throw new Error("URL and text captures must be scalar");
      return urlPart ? encodeURIComponent(String(entry)) : String(entry);
    });
  }
  if (Array.isArray(item)) return item.map((entry) => expand(entry, scope));
  if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, expand(entry, scope)]));
  return item;
}

function target(item: RequestStep, client: Client, scope: Scope): URL {
  const path = String(expand(item.path, scope, true));
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("HTTP path must be relative to the configured origin");
  const url = new URL(path, client.baseURL);
  if (url.origin !== new URL(client.baseURL).origin) throw new Error("HTTP path changed the configured origin");
  for (const [key, entry] of Object.entries(item.query ?? {})) url.searchParams.set(key, String(expand(entry, scope)));
  return url;
}

function requestInit(item: RequestStep, client: Client, scope: Scope, signal: AbortSignal): RequestInit {
  const headers: Record<string, string> = { ...client.headers, ...expand(item.headers ?? {}, scope) as Record<string, string> };
  if (client.auth) headers.Authorization = `Basic ${Buffer.from(`${client.auth.username}:${client.auth.password}`).toString("base64")}`;
  if (item.json !== undefined) headers["Content-Type"] = "application/json";
  return { method: item.method, headers, redirect: "manual", signal, ...(item.json === undefined ? {} : { body: JSON.stringify(expand(item.json, scope)) }) };
}

async function readBody(item: RequestStep, response: Response): Promise<unknown> {
  if (!item.status.includes(response.status)) {
    await response.body?.cancel();
    throw new Error(`Expected status ${item.status.join("/")}, got ${response.status}`);
  }
  if (Object.keys(item.capture ?? {}).length || item.assertions?.length) return response.json();
  await response.body?.cancel();
  return undefined;
}

function holds(assertion: Assertion, body: unknown, scope: Scope): boolean {
  const actual = pointer(body, assertion.pointer);
  const expected = expand(Object.hasOwn(assertion, "equals") ? assertion.equals
    : Object.hasOwn(assertion, "includes") ? assertion.includes : assertion.excludes, scope);
  if (Object.hasOwn(assertion, "equals")) return isDeepStrictEqual(actual, expected);
  if (!Array.isArray(actual)) return false;
  if (assertion.length !== undefined) return actual.length === assertion.length;
  const found = actual.some((entry) => subset(entry, expected));
  return Object.hasOwn(assertion, "includes") ? found : !found;
}

/** Checks the response, reports resolved captures to the fixture, binds shared scope when all resolve, then checks assertions. */
async function accept(item: RequestStep, response: Response, scope: Scope, fixture?: FixtureProgress): Promise<void> {
  const body = await readBody(item, response);
  const resolved = new Map<string, unknown>();
  let missing: string | undefined;
  for (const [name, path] of Object.entries(item.capture ?? {})) {
    const entry = lookupPointer(body, path);
    if (entry === missingPointer) missing ??= path;
    else resolved.set(name, entry);
  }
  if (resolved.size) fixture?.captured(resolved);
  if (missing !== undefined) throw new Error(`Missing JSON Pointer ${missing}`);
  for (const [name, entry] of resolved) scope.set(name, entry);
  for (const assertion of item.assertions ?? []) if (!holds(assertion, body, scope)) throw new Error(`JSON assertion failed at ${assertion.pointer}`);
}

async function awaitInFlight(
  pending: Promise<void>,
  signal: AbortSignal | undefined,
  onWindowAbort: () => void
): Promise<void> {
  if (!signal) { await pending; return; }
  if (signal.aborted) { onWindowAbort(); signal.throwIfAborted(); }
  signal.addEventListener("abort", onWindowAbort, { once: true });
  try { await abortable(() => pending, signal); }
  finally { signal.removeEventListener("abort", onWindowAbort); }
}

export function httpEnvironment(options: HttpOptions, artifacts?: JourneyArtifactStore, request: typeof fetch = fetch): JourneyEnvironment {
  options = structuredClone(options);
  validateEffectChecks(options.effects);
  let captures: Scope = new Map();
  let context: Parameters<NonNullable<JourneyEnvironment["setup"]>>[0];
  let facts: object[] = [];
  async function evidence() {
    if (artifacts) await artifacts.write({ name: `http/${encodeURIComponent(context.executionId)}.json`,
      contentType: "application/json", scope: { runId: context.runId, executionId: context.executionId, inputModeId: context.inputMode.id },
      data: JSON.stringify(facts, null, 2) });
  }
  /** One attempt; `fixture` learns that a request that may create something is on its way. */
  function send(item: RequestStep, scope: Scope, deadline: number, signal?: AbortSignal, fixture?: FixtureProgress): Promise<Response> {
    const client = options.clients[item.client]!;
    const url = target(item, client, scope);
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(options.timeoutMs, deadline - Date.now())));
    const init = requestInit(item, client, scope, signal ? AbortSignal.any([signal, timeout]) : timeout);
    fixture?.sending(scope);
    return request(url, init);
  }
  async function step(item: RequestStep, stage: string, signal: AbortSignal | undefined, scope: Scope, fixture?: FixtureProgress): Promise<void> {
    const deadline = Date.now() + (item.poll?.timeoutMs ?? options.timeoutMs);
    let lastStatus: number | undefined;
    for (;;) {
      signal?.throwIfAborted();
      let responded = false;
      try {
        const response = await send(item, scope, deadline, signal, fixture);
        responded = true;
        lastStatus = response.status;
        await accept(item, response, scope, fixture);
        facts.push({ id: item.id, stage, status: response.status, ok: true });
        await evidence(); return;
      } catch {
        if (item.poll && !signal?.aborted && Date.now() < deadline) {
          await new Promise<void>((resume) => setTimeout(resume, Math.min(item.poll!.intervalMs, Math.max(1, deadline - Date.now()))));
          continue;
        }
        facts.push({ id: item.id, stage, status: lastStatus, ok: false });
        await evidence();
        // Network errors and response bodies may contain secrets. Keep failure messages detached.
        throw new Error(`HTTP ${stage} step ${item.id} failed${lastStatus === undefined ? "" : ` (status ${lastStatus})`}`);
      } finally {
        fixture?.settled(responded);
      }
    }
  }
  /** Every cleanup step runs, sharing the fixture's captures; the failures are reported together. */
  async function cleanUp(fixture: RequestStep, scope: Scope, signal?: AbortSignal): Promise<void> {
    const failures: Error[] = [];
    for (const item of fixture.cleanup ?? []) await step(item, "cleanup", signal, scope).catch((error: Error) => { failures.push(error); });
    if (failures.length) throw new AggregateError(failures, `HTTP fixture ${fixture.id} cleanup failed: ${failures.map((error) => error.message).join("; ")}`);
  }
  /**
   * Owns a setup request's cleanup before the request is sent. Cleanup tracks request settlement
   * independently of capture availability: it waits for an in-flight setup request to settle within
   * its cleanup window before compensating, reconciles late via `resources.defer` if the request
   * outlives the window, and marks disposal unconfirmed whenever captures are missing or the request
   * failed via client-side abort/timeout without a server response.
   */
  function ownFixture(item: RequestStep, resources: ResourceOwner): FixtureProgress {
    const needed = captureReferences(item.cleanup ?? []);
    const ownCaptures = new Set(Object.keys(item.capture ?? {}));
    const known: Scope = new Map();
    let sent = false;
    let inFlight: Promise<void> | undefined;
    let finishAttempt: (() => void) | undefined;
    let serverResponded = false;
    let reconcileOnSettle = false;
    const missing = () => [...needed].filter((name) => !known.has(name));
    resources.defer(`HTTP fixture ${item.id} cleanup`, async (signal) => {
      if (!sent) return;
      if (inFlight) await awaitInFlight(inFlight, signal, () => { reconcileOnSettle = true; });
      const unresolved = missing();
      if (unresolved.length) {
        resources.unconfirmed({
          name: "UnconfirmedFixtureError",
          message: `HTTP fixture ${item.id} may exist, but its cleanup needs captures: ${unresolved.join(", ")}`
        });
        return;
      }
      try {
        await cleanUp(item, new Map(known), signal);
      } finally {
        if (!serverResponded) {
          resources.unconfirmed({
            name: "UnconfirmedFixtureError",
            message: `HTTP fixture ${item.id} did not receive a server response before abort or timeout; disposal cannot be confirmed`
          });
        }
      }
    });
    return {
      sending(scope) {
        sent = true;
        serverResponded = false;
        for (const [name, entry] of scope) if (!ownCaptures.has(name)) known.set(name, entry);
        inFlight = new Promise<void>((resolve) => { finishAttempt = resolve; });
      },
      captured(resolved) {
        for (const [name, entry] of resolved) known.set(name, entry);
      },
      settled(responded) {
        if (!finishAttempt) return;
        serverResponded = responded;
        const finish = finishAttempt;
        finishAttempt = undefined;
        inFlight = undefined;
        finish();
        if (reconcileOnSettle && !missing().length) {
          reconcileOnSettle = false;
          resources.defer(`HTTP fixture ${item.id} late cleanup`, (signal) => cleanUp(item, new Map(known), signal));
        }
      }
    };
  }
  return {
    async setup(input, resources) {
      context = input; captures = new Map(); facts = [];
      for (const item of options.setup) await step(item, "setup", input.signal, captures, item.cleanup?.length ? ownFixture(item, resources) : undefined);
    },
    async verifyEffect({ effect, context }) {
      const checks = options.effects[effect.id];
      if (!checks) throw new Error(`No HTTP checks for effect ${effect.id}`);
      for (const item of checks) await step(item, `effect:${effect.id}`, context.signal, captures);
    }
  };
}
