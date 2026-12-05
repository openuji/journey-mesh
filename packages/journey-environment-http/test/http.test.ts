import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { withResourceScope, type JourneyExecutionContext, type ResourceScopeSettlement } from "@openuji/journey-runner";
import { httpEnvironment, pointer, type HttpOptions, type RequestStep } from "../src/index.js";
import { journeyMeshPlugin } from "../src/plugin.js";

/** The body must complete: a scope whose body failed fails the test with the original error. */
async function completed<T>(settlement: Promise<ResourceScopeSettlement<T>>): Promise<ResourceScopeSettlement<T>> {
  const result = await settlement;
  if (result.kind === "failed") throw result.error;
  return result;
}

const context = (id: string): JourneyExecutionContext => ({ runId: "run", executionId: id, inputMode: { id }, plan: { id: "plan", operations: [] } });
test("HTTP fixtures capture native values, encode paths, assert subsets, isolate input modes and clean up", async () => {
  const events: string[] = []; let current = 0;
  const server = createServer(async (req, res) => {
    events.push(`${req.method} ${req.url}`);
    res.setHeader("Content-Type", "application/json");
    if (req.method === "POST") { current++; res.end(JSON.stringify({ id: current, token: "a/b?", secret: "do-not-publish" })); }
    else if (req.method === "GET") res.end(JSON.stringify([{ id: current, canDelete: false }]));
    else { res.statusCode = 204; res.end(); }
  });
  await new Promise<void>((accept) => server.listen(0, "127.0.0.1", accept));
  try {
    const options: HttpOptions = {
      clients: { api: { baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } }, timeoutMs: 1000,
      setup: [{ id: "create", client: "api", method: "POST", path: "/objects", status: [200], capture: { id: "/id", token: "/token" },
        cleanup: [{ id: "delete", client: "api", method: "DELETE", path: "/objects/{{token}}", status: [204] }] }],
      effects: { check: [{ id: "check", client: "api", method: "GET", path: "/objects", status: [200], assertions: [
        { pointer: "", length: 1 }, { pointer: "", includes: { id: "{{id}}", canDelete: false } }, { pointer: "", excludes: { id: 99 } }
      ] }] }
    };
    const reports: string[] = [];
    const env = httpEnvironment(options, { files: [], read: async () => new Uint8Array(), write: async (item) => {
      reports.push(String(item.data)); return { name: item.name, href: item.name, contentType: item.contentType };
    } });
    for (const id of ["first", "second"]) {
      const execution = context(id);
      const settlement = await completed(withResourceScope({}, async (resources) => {
        await env.setup!(execution, resources);
        await env.verifyEffect!({ context: execution, effect: { id: "check" } } as Parameters<NonNullable<typeof env.verifyEffect>>[0]);
      }));
      assert.deepEqual(settlement.disposition, { kind: "released" });
    }
    assert.deepEqual(events, ["POST /objects", "GET /objects", "DELETE /objects/a%2Fb%3F", "POST /objects", "GET /objects", "DELETE /objects/a%2Fb%3F"]);
    assert.ok(reports.every((report) => !report.includes("do-not-publish") && !report.includes("a/b?")));
  } finally { await new Promise<void>((accept, reject) => server.close((error) => error ? reject(error) : accept())); }
});
test("a fixture whose assertions fail after capture is still cleaned up, also after execution cancellation", async () => {
  const requests: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => { requests.push(init?.method ?? "GET"); return new Response(JSON.stringify({ id: 4 }), { status: 200 }); };
  try {
    const abort = new AbortController();
    const create: RequestStep = { id: "create", client: "api", method: "POST", path: "/", status: [200], capture: { id: "/id" },
      assertions: [{ pointer: "/id", equals: 5 }], cleanup: [{ id: "cleanup", client: "api", method: "DELETE", path: "/{{id}}", status: [200] }] };
    const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 });
    const execution = { ...context("failed"), signal: abort.signal };
    const settlement = await completed(withResourceScope({ cleanupTimeoutMs: 1_000 }, async (resources) => {
      await assert.rejects(async () => env.setup!(execution, resources), /setup step create failed/);
      abort.abort();
    }));
    assert.deepEqual(requests, ["POST", "DELETE"]);
    assert.deepEqual(settlement.disposition, { kind: "released" });
  } finally { globalThis.fetch = original; }
});
test("configuration rejects write polling and malformed pointers without issuing requests", () => {
  const parseContext = { operations: [] } as unknown as Parameters<typeof journeyMeshPlugin.parse>[1];
  const base = { clients: { api: { baseURL: "http://example.test" } }, setup: [{ id: "write", client: "api", method: "POST", path: "/", status: [200], poll: {} }] };
  assert.throws(() => journeyMeshPlugin.parse(base, parseContext), /Only reads can poll/);
  assert.throws(() => pointer({}, "/missing"), /Missing JSON Pointer/);
  assert.throws(() => pointer({}, "/~2"), /Invalid JSON Pointer/);
  assert.throws(() => journeyMeshPlugin.parse({ clients: base.clients,
    effects: { change: [{ id: "hidden-action", client: "api", method: "DELETE", path: "/object", status: [200] }] }
  }, parseContext), /Effect verification must be read-only/);
});

for (const [name, response] of [
  ["a body that cannot be decoded", () => new Response("{not json", { status: 201 })],
  ["a status other than the expected one", () => Response.json({ id: 4 }, { status: 200 })]
] as const) {
  test(`a fixture request answered with ${name} leaves its disposal unconfirmed and sends no cleanup`, async () => {
    const methods: string[] = [];
    const create: RequestStep = { id: "create", client: "api", method: "POST", path: "/", status: [201], capture: { id: "/id" },
      cleanup: [{ id: "cleanup", client: "api", method: "DELETE", path: "/{{id}}", status: [204] }] };
    const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
      async (_url, init) => { methods.push(init?.method ?? "GET"); return response(); });
    const settlement = await completed(withResourceScope({}, async (resources) => {
      await assert.rejects(async () => env.setup!(context("unconfirmed"), resources), /setup step create failed/);
    }));
    assert.deepEqual(methods, ["POST"]);
    assert.deepEqual(settlement.disposition, { kind: "unknown", errors: [{
      name: "UnconfirmedFixtureError", message: "HTTP fixture create may exist, but its cleanup needs captures: id"
    }] });
  });
}

test("fixed-path cleanup runs even when the setup response fails status or JSON decoding", async () => {
  for (const response of [() => new Response("{not json", { status: 201 }), () => new Response("{}", { status: 500 })]) {
    const methods: string[] = [];
    const create: RequestStep = {
      id: "create-fixed", client: "api", method: "POST", path: "/fixed", status: [201],
      capture: { unused: "/id" },
      cleanup: [{ id: "delete-fixed", client: "api", method: "DELETE", path: "/fixed", status: [204] }]
    };
    const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
      async (_url, init) => {
        methods.push(init?.method ?? "GET");
        return init?.method === "POST" ? response() : new Response(null, { status: 204 });
      });
    const settlement = await completed(withResourceScope({}, async (resources) => {
      await assert.rejects(async () => env.setup!(context("fixed"), resources), /setup step create-fixed failed/);
    }));
    assert.deepEqual(methods, ["POST", "DELETE"]);
    assert.deepEqual(settlement.disposition, { kind: "released" });
  }
});

test("partial captures that satisfy cleanup still compensate even when another capture is missing", async () => {
  const calls: string[] = [];
  const create: RequestStep = {
    id: "create-partial", client: "api", method: "POST", path: "/objects", status: [201],
    capture: { id: "/id", extra: "/missing" },
    cleanup: [{ id: "delete-partial", client: "api", method: "DELETE", path: "/objects/{{id}}", status: [204] }]
  };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
    async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
      return init?.method === "POST" ? Response.json({ id: 77 }, { status: 201 }) : new Response(null, { status: 204 });
    });
  const settlement = await completed(withResourceScope({}, async (resources) => {
    await assert.rejects(async () => env.setup!(context("partial"), resources), /setup step create-partial failed/);
  }));
  assert.deepEqual(calls, ["POST /objects", "DELETE /objects/77"]);
  assert.deepEqual(settlement.disposition, { kind: "released" });
});

test("late HTTP captures after cancellation and scope close trigger compensation while keeping disposition unknown", async () => {
  const calls: string[] = [];
  let resolvePost!: (response: Response) => void;
  const create: RequestStep = {
    id: "create-late", client: "api", method: "POST", path: "/objects", status: [201],
    capture: { id: "/id" },
    cleanup: [{ id: "delete-late", client: "api", method: "DELETE", path: "/objects/{{id}}", status: [204] }]
  };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 1_000 }, undefined,
    async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
      if (init?.method === "POST") {
        // Ignore init.signal so the response arrives after cancellation and scope close.
        return new Promise<Response>((resolve) => { resolvePost = resolve; });
      }
      return new Response(null, { status: 204 });
    });
  const controller = new AbortController();
  const execution = { ...context("late"), signal: controller.signal };
  const settlement = await completed(withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 40 }, async (resources) => {
    const running = resources.run("setup", () => env.setup!(execution, resources));
    await new Promise<void>((done) => setImmediate(done));
    controller.abort(new Error("cancelled"));
    await assert.rejects(running, /cancelled/);
  }));
  assert.equal(settlement.disposition.kind, "unknown");
  assert.deepEqual(calls, ["POST /objects"]);

  resolvePost(Response.json({ id: 99 }, { status: 201 }));
  await new Promise<void>((done) => setTimeout(done, 20));
  assert.deepEqual(calls, ["POST /objects", "DELETE /objects/99"]);
  assert.equal(settlement.disposition.kind, "unknown");
});

test("fixed-path cleanup waits for an in-flight setup mutation within its window before deleting", async () => {
  const events: string[] = [];
  let resolvePost!: (response: Response) => void;
  let postSent!: () => void;
  const postStarted = new Promise<void>((done) => { postSent = done; });
  const create: RequestStep = {
    id: "create-fixed", client: "api", method: "POST", path: "/fixed", status: [201],
    cleanup: [{ id: "delete-fixed", client: "api", method: "DELETE", path: "/fixed", status: [204] }]
  };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 1_000 }, undefined,
    async (_url, init) => {
      if (init?.method === "POST") {
        events.push("POST:start");
        postSent();
        return new Promise<Response>((resolve) => {
          resolvePost = (response) => { events.push("POST:end"); resolve(response); };
        });
      }
      events.push("DELETE");
      return new Response(null, { status: 204 });
    });
  const controller = new AbortController();
  const execution = { ...context("fixed-in-window"), signal: controller.signal };
  const scopePromise = completed(withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 1_000 }, async (resources) => {
    const running = resources.run("setup", () => env.setup!(execution, resources));
    await postStarted;
    controller.abort(new Error("cancelled"));
    await assert.rejects(running, /cancelled/);
  }));
  await new Promise<void>((done) => setTimeout(done, 20));
  assert.deepEqual(events, ["POST:start"], "cleanup must wait for the in-flight mutation instead of deleting early");
  resolvePost(new Response(null, { status: 201 }));
  const settlement = await scopePromise;
  assert.deepEqual(events, ["POST:start", "POST:end", "DELETE"]);
  assert.equal(settlement.disposition.kind, "unknown");
});

test("delayed fixed-path HTTP mutation that outlives its cleanup window reconciles once it settles", async () => {
  const events: string[] = [];
  let resolvePost!: (response: Response) => void;
  let postSent!: () => void;
  const postStarted = new Promise<void>((done) => { postSent = done; });
  const create: RequestStep = {
    id: "create-fixed-late", client: "api", method: "POST", path: "/fixed", status: [201],
    cleanup: [{ id: "delete-fixed-late", client: "api", method: "DELETE", path: "/fixed", status: [204] }]
  };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 1_000 }, undefined,
    async (_url, init) => {
      if (init?.method === "POST") {
        events.push("POST:start");
        postSent();
        return new Promise<Response>((resolve) => {
          resolvePost = (response) => { events.push("POST:end"); resolve(response); };
        });
      }
      events.push("DELETE");
      return new Response(null, { status: 204 });
    });
  const controller = new AbortController();
  const execution = { ...context("fixed-late"), signal: controller.signal };
  const settlement = await completed(withResourceScope({ signal: controller.signal, cleanupTimeoutMs: 30 }, async (resources) => {
    const running = resources.run("setup", () => env.setup!(execution, resources));
    await postStarted;
    controller.abort(new Error("cancelled"));
    await assert.rejects(running, /cancelled/);
  }));
  assert.equal(settlement.disposition.kind, "unknown");
  assert.deepEqual(events, ["POST:start"]);

  resolvePost(new Response(null, { status: 201 }));
  for (let waited = 0; waited < 500 && events.length < 3; waited += 10) {
    await new Promise<void>((done) => setTimeout(done, 10));
  }
  assert.deepEqual(events, ["POST:start", "POST:end", "DELETE"]);
  assert.equal(settlement.disposition.kind, "unknown");
});

test("client-side abort or timeout on a sent fixed-path mutation attempts cleanup and leaves disposal unconfirmed", async () => {
  const methods: string[] = [];
  const create: RequestStep = {
    id: "create-aborted", client: "api", method: "POST", path: "/fixed", status: [201],
    cleanup: [{ id: "delete-aborted", client: "api", method: "DELETE", path: "/fixed", status: [204] }]
  };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
    async (_url, init) => {
      methods.push(init?.method ?? "GET");
      if (init?.method === "POST") throw new DOMException("The operation was aborted", "AbortError");
      return new Response(null, { status: 204 });
    });
  const settlement = await completed(withResourceScope({}, async (resources) => {
    await assert.rejects(async () => env.setup!(context("aborted-fixed"), resources), /setup step create-aborted failed/);
  }));
  assert.deepEqual(methods, ["POST", "DELETE"]);
  assert.equal(settlement.disposition.kind, "unknown");
  if (settlement.disposition.kind === "unknown") {
    assert.match(settlement.disposition.errors[0]?.message ?? "", /did not receive a server response/);
  }
});

test("a fixture that fails before its request is sent owns nothing", async () => {
  const create: RequestStep = { id: "create", client: "api", method: "POST", path: "/{{missing}}", status: [201],
    cleanup: [{ id: "cleanup", client: "api", method: "DELETE", path: "/", status: [204] }] };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
    async () => { throw new Error("must not send"); });
  const settlement = await completed(withResourceScope({}, async (resources) => {
    await assert.rejects(async () => env.setup!(context("unsent"), resources), /setup step create failed/);
  }));
  assert.deepEqual(settlement.disposition, { kind: "released" });
});

test("a failing cleanup step is reported once its fixture's other cleanup steps ran", async () => {
  const methods: string[] = [];
  const create: RequestStep = { id: "create", client: "api", method: "POST", path: "/", status: [200], capture: { id: "/id" },
    cleanup: [
      { id: "trash", client: "api", method: "POST", path: "/trash/{{id}}", status: [200] },
      { id: "purge", client: "api", method: "DELETE", path: "/trash/{{id}}", status: [204] }
    ] };
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [create], effects: {}, timeoutMs: 100 }, undefined,
    async (url, init) => {
      methods.push(`${init?.method} ${new URL(String(url)).pathname}`);
      return new URL(String(url)).pathname === "/" ? Response.json({ id: 7 }) : new Response(null, { status: 500 });
    });
  const settlement = await completed(withResourceScope({}, async (resources) => { await env.setup!(context("failed-cleanup"), resources); }));
  assert.deepEqual(methods, ["POST /", "POST /trash/7", "DELETE /trash/7"]);
  assert.deepEqual(settlement.cleanupErrors.map((error) => error.message), [
    "HTTP fixture create cleanup failed: HTTP cleanup step trash failed (status 500); HTTP cleanup step purge failed (status 500)"
  ]);
  assert.equal(settlement.disposition.kind, "unknown");
});

test("effect recipes are detached so callers cannot turn verification into hidden actions", async () => {
  const check: RequestStep = { id: "check", client: "api", method: "GET", path: "/", status: [204] };
  const methods: string[] = [];
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup: [],
    effects: { check: [check] }, timeoutMs: 100 }, undefined,
    async (_url, init) => { methods.push(init?.method ?? "GET"); return new Response(null, { status: 204 }); });
  Object.assign(check, { method: "DELETE" });
  const execution = context("detached");
  await completed(withResourceScope({}, async (resources) => {
    await env.setup!(execution, resources);
    await env.verifyEffect!({ context: execution, effect: { id: "check" } } as Parameters<NonNullable<typeof env.verifyEffect>>[0]);
  }));
  assert.deepEqual(methods, ["GET"]);
});

test("fixture cleanup retains its captures across later fixtures and effects and shares captures within its group", async () => {
  const calls: string[] = [];
  let nextId = 0;
  const setup: RequestStep[] = ["first", "second"].map((id) => ({
    id, client: "api", method: "POST", path: "/objects", status: [200], capture: { id: "/id" },
    cleanup: [
      { id: `trash-${id}`, client: "api", method: "POST", path: "/trash/{{id}}", status: [200], capture: { id: "/trashId" } },
      { id: `purge-${id}`, client: "api", method: "DELETE", path: "/trash/{{id}}", status: [204] }
    ]
  }));
  const env = httpEnvironment({ clients: { api: { baseURL: "http://example.test" } }, setup,
    effects: { changed: [{ id: "check", client: "api", method: "GET", path: "/state", status: [200], capture: { id: "/id" } }] },
    timeoutMs: 100 }, undefined, async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(`${init?.method} ${path}`);
    if (path === "/objects") return Response.json({ id: ++nextId });
    if (path === "/state") return Response.json({ id: 999 });
    if (init?.method === "POST") return Response.json({ trashId: Number(path.split("/").pop()) * 10 });
    return new Response(null, { status: 204 });
  });
  const execution = context("cleanup-scopes");
  await completed(withResourceScope({}, async (resources) => {
    await env.setup!(execution, resources);
    await env.verifyEffect!({ context: execution, effect: { id: "changed" } } as Parameters<NonNullable<typeof env.verifyEffect>>[0]);
  }));
  assert.deepEqual(calls, ["POST /objects", "POST /objects", "GET /state", "POST /trash/2", "DELETE /trash/20", "POST /trash/1", "DELETE /trash/10"]);
});

test("empty effect checks fail preflight through both the plugin and direct API", () => {
  const options: HttpOptions = { clients: { api: { baseURL: "http://example.test" } }, setup: [],
    effects: { changed: [] }, timeoutMs: 100 };
  const parseContext = { operations: [{ kind: "transition", effects: [{ id: "changed" }] }] } as unknown as Parameters<typeof journeyMeshPlugin.parse>[1];
  assert.throws(() => journeyMeshPlugin.parse(options, parseContext), /changed.*at least one/);
  assert.throws(() => httpEnvironment(options), /changed.*at least one/);
});

test("parse rejects checks for undeclared effects and verifiedEffects reports the configured effect IDs", () => {
  const options = { clients: { api: { baseURL: "http://example.test" } }, effects: { changed: [{ id: "read-state", client: "api", method: "GET", path: "/state" }] } };
  const contextFor = (...ids: string[]) => ({ operations: [{ kind: "transition", effects: ids.map((id) => ({ id })) }] }) as unknown as Parameters<typeof journeyMeshPlugin.parse>[1];
  assert.throws(() => journeyMeshPlugin.parse(options, contextFor()), /Unknown HTTP effect changed/);
  const settings = journeyMeshPlugin.parse(options, contextFor("changed")) as HttpOptions;
  assert.deepEqual([...journeyMeshPlugin.verifiedEffects!(settings)], ["changed"]);
});

test("the environment no longer takes a cleanup timeout of its own; the run's cleanup window bounds fixture cleanup", () => {
  const parseContext = { operations: [] } as unknown as Parameters<typeof journeyMeshPlugin.parse>[1];
  assert.throws(() => journeyMeshPlugin.parse({ clients: { api: { baseURL: "http://example.test" } }, cleanupTimeoutMs: 100 }, parseContext), /cleanupTimeoutMs/);
});
