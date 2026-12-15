import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import type { InputModalityDecision, ResolvedAccessibleLocator, ResolvedTransitionMaterialization, TransitionPlanOperation } from "@journey-mesh/execution-model";
import { attemptOf, runJourney, type JourneyPlanOperation, type RunResult } from "@journey-mesh/runner";
import { withObservedAttempt } from "../src/attempt.js";
import { playwrightExecutor, type PlaywrightOperationObservation } from "../src/index.js";

let browser: Browser;
/** What the local server answers with, so that pages have an origin to send requests to. */
let served = "ok";
const server = createServer((_request, response) => { response.end(served); });
before(async () => {
  browser = await chromium.launch({ headless: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
after(async () => { await browser?.close(); server.close(); });
const origin = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function withPage(body: string, work: (page: Page) => Promise<void>): Promise<void> {
  const page = await browser.newPage();
  try {
    await page.goto(origin());
    await page.setContent(body);
    await work(page);
  } finally { await page.close(); }
}

/** What is reported of an attempt that presses `key` at the object with id `at`, and then fails. */
async function afterMove(body: string, key = "ArrowDown", command: "move" | "activate" = "move"): Promise<ReturnType<typeof attemptOf>> {
  let attempt: ReturnType<typeof attemptOf> | undefined;
  await withPage(body, async (page) => {
    await page.locator("#at").focus();
    await withObservedAttempt(page, async ({ send }) => {
      await send(command, () => page.keyboard.press(key));
      await page.waitForTimeout(100);
      throw new Error("focus is at the wrong object");
    }).catch((error: Error) => {
      assert.equal(error.message, "focus is at the wrong object", "the failure itself stays the same");
      attempt = attemptOf(error);
    });
  });
  return attempt!;
}

test("a move that only changes where the user is leaves no observed change", async () => {
  const menu = `<div role="menu" aria-label="Actions" id="menu"><div role="menuitem" tabindex="0" id="at">Open</div><div role="menuitem" tabindex="-1" id="next">Copy</div></div>`;
  assert.deepEqual(await afterMove(menu), { kind: "observed-unchanged" }, "the menu ignores the key");
  const roving = `${menu}<script>document.getElementById("menu").addEventListener("keydown", () => {
    const next = document.getElementById("next"); document.getElementById("at").tabIndex = -1; next.tabIndex = 0; next.focus(); fetch("/read");
  });</script>`;
  assert.deepEqual(await afterMove(roving), { kind: "observed-unchanged" }, "focus, the roving tabindex and a read request are not changes of the application");
  const listbox = `<ul role="listbox" aria-label="Files" tabindex="0" id="at" aria-activedescendant="a"><li role="option" id="a">A</li><li role="option" id="b">B</li></ul>
    <script>document.getElementById("at").addEventListener("keydown", (event) => event.currentTarget.setAttribute("aria-activedescendant", "b"));</script>`;
  assert.deepEqual(await afterMove(listbox), { kind: "observed-unchanged" });
});

test("a move that changes the application makes the attempt uncertain", async () => {
  const onKey = (work: string) => `<button id="at">Files</button><p id="status" role="status"></p><script>document.getElementById("at").addEventListener("keydown", (event) => { const at = event.currentTarget; ${work} });</script>`;
  for (const [what, body, reason] of [
    ["selects a tab", `<div role="tablist"><button role="tab" id="at" aria-selected="false">Drafts</button></div><script>at.onkeydown = () => at.setAttribute("aria-selected", "true");</script>`, /objects on the page changed/],
    ["checks a radio button", `<input type="radio" name="size" aria-label="S" id="at" checked><input type="radio" name="size" aria-label="M">`, /objects on the page changed/],
    ["changes a native value", `<input type="number" aria-label="Copies" id="at" value="1">`, /objects on the page changed/],
    ["changes a custom value", `<div role="slider" aria-label="Volume" tabindex="0" id="at" aria-valuenow="3"></div><script>at.onkeydown = () => at.setAttribute("aria-valuenow", "4");</script>`, /objects on the page changed/],
    ["opens something", onKey(`at.setAttribute("aria-expanded", "true");`), /objects on the page changed/],
    ["changes a text", onKey(`document.getElementById("status").textContent = "Saved";`), /objects on the page changed/],
    ["changes a frame", `<button id="at">Files</button><iframe srcdoc="<p>one</p>"></iframe><script>at.onkeydown = () => { document.querySelector("iframe").contentDocument.querySelector("p").textContent = "two"; };</script>`, /objects on the page changed/],
    ["writes", onKey(`fetch("/save", { method: "POST" });`), /the page sent a POST request/],
    ["changes the address", onKey(`history.pushState({}, "", "/other");`), /the page navigated/]
  ] as const) {
    const attempt = await afterMove(body, "ArrowDown");
    assert.equal(attempt.kind, "uncertain", `a move that ${what}`);
    assert.match(attempt.kind === "uncertain" ? attempt.reason : "", reason, `a move that ${what}`);
  }
  const reloaded = await afterMove(onKey(`location.reload();`));
  assert.equal(reloaded.kind, "uncertain");
});

test("input that can take the transition is never called unchanged, whatever the page shows", async () => {
  const attempt = await afterMove(`<button id="at">Files</button>`, "Enter", "activate");
  assert.deepEqual(attempt, { kind: "uncertain", reason: "input that can take the transition was sent (activate)" });
});

test("a dispatch that does not complete is uncertain, and an attempt that sent nothing is unchanged", async () => {
  await withPage(`<button>Files</button><p id="clock">0</p>`, async (page) => {
    const interrupted = await withObservedAttempt(page, ({ send }) => send("move", async () => { throw new Error("the browser went away"); })).catch(attemptOf);
    assert.deepEqual(interrupted, { kind: "uncertain", reason: "sending a move did not complete" });
    const unsent = await withObservedAttempt(page, async () => {
      await page.evaluate(() => { document.getElementById("clock")!.textContent = "1"; });
      throw new Error("start not reached");
    }).catch(attemptOf);
    assert.deepEqual(unsent, { kind: "observed-unchanged" }, "a change that came before any input is not the attempt's");
  });
});

const locator = (role: string, accessibleName: string): ResolvedAccessibleLocator =>
  ({ id: `urn:locator:${role}`, role, accessibleName, features: [{ id: "urn:feature:exact", name: "accessible-name-exact", value: "true" }], contexts: [] });
const open = locator("button", "Open"), dialog = locator("dialog", "Rename");

/** One State, one transition with a keyboard way and a pointer fallback, and its destination. */
async function rename(body: string, checks = false): Promise<{ result: RunResult; stages: readonly string[]; focus?: unknown }> {
  const page = { actorId: "user", touchpointId: "web", entry: { id: "entry", stateId: "closed" }, entryBinding: { id: "binding", value: "/" } };
  const state = (id: string, sequence: number, at: ResolvedAccessibleLocator): JourneyPlanOperation => {
    const bindings = [{ id: `binding:${id}`, locators: [at] }];
    return { ...page, id, sequence, kind: "state", state: { id }, surface: { id: "page" }, target: { bindings, expectedMatchCount: 1, observation: { stateId: id, surfaceId: "page", expectedMatchCount: 1, bindings } } } as never;
  };
  const way = (id: string, modality: string, steps: ResolvedTransitionMaterialization["steps"], startLocator?: ResolvedAccessibleLocator): ResolvedTransitionMaterialization =>
    ({ id, transitionId: "open", modality: { id: modality }, steps, ...(startLocator ? { startLocator } : {}) });
  const canonical = way("by-keyboard", "observability:keyboard", [{ id: "k1", kind: "activation", locator: open }], locator("link", "Home"));
  const byPointer = way("by-pointer", "observability:pointer", [
    { id: "p1", kind: "move", moveKind: { id: "operability:pointAt", type: "move" }, locator: open }, { id: "p2", kind: "activation", previousStepId: "p1" }
  ]);
  const transition = {
    ...page, id: "open", sequence: 1, kind: "transition", transition: { id: "open", from: "closed", to: "opened" }, from: { id: "closed", type: "State" }, to: { id: "opened", type: "State" }, effects: [],
    interaction: { kind: "input", requiredInputModalityProfiles: [], materializations: [canonical], fallbacks: [byPointer] },
    observation: { surface: { id: "page" }, event: { id: "event" }, bindings: [{ id: "binding:open", locators: [open] }] }
  } as unknown as TransitionPlanOperation;
  served = body;
  const stages: string[] = [];
  let focus: unknown;
  const result = await runJourney({
    plan: {
      id: "rename", operations: [state("closed", 0, open), transition, state("opened", 2, dialog)],
      ...(checks ? { checks: [{ id: "check", kind: "focus", at: "opened", target: "open" }] } : {})
    },
    inputModes: [{ id: "keyboard", selectInputModality: () => ({ inputModeId: "keyboard", modality: { id: "observability:keyboard" }, materialization: canonical, fallbacks: [byPointer] }) }],
    executor: playwrightExecutor({
      browser, assertionTimeoutMs: 300,
      client: { resolveEntry: () => ({ url: origin() }), resolveTransitionValue: () => undefined } as never,
      executionObservers: [{
        name: "stages",
        async observeOperation(observation: PlaywrightOperationObservation) {
          stages.push(observation.stage);
          if (observation.stage === "state-asserted" && checks && observation.operation.id === "opened") focus = await observation.targetFocus?.("open");
        }
      }]
    })
  });
  return { result, stages, ...(focus ? { focus } : {}) };
}

const page = `<a href="#home">Home</a><button onclick="document.querySelector('[role=dialog]').hidden = false">Open</button><div role="dialog" aria-label="Rename" hidden>Name</div>`;

test("the executor reports that the start was not reached, and the journey goes on from where the user is", async () => {
  const { result, stages } = await rename(page);
  assert.equal(result.ok, false);
  assert.match(result.errors[0]!.message, /start not reached, the user must start at link "Home" \(urn:locator:link\).*focus is at the document/s);
  const [, transition, destination] = result.evidence.executions[0]!.operations;
  assert.equal(transition!.continuedWith, "by-pointer");
  assert.equal(destination!.outcome.kind, "passed");
  assert.deepEqual(stages, ["state-asserted", "transition-ready", "transition-continued", "state-asserted"], "the source State is confirmed without a second observation");
});

test("after a fallback, the activated object is the one the fallback pressed", async () => {
  const { focus } = await rename(page, true);
  assert.deepEqual(focus, { status: "focused" }, "the pointer pressed the button the fallback names");
});

test("Playwright verifies concrete sourceLocator and destinationLocator: rejects missing, ambiguous, hidden, and checks destination after typing", async () => {
  const entry = { actorId: "user", touchpointId: "web", entry: { id: "entry", stateId: "closed" }, entryBinding: { id: "binding", value: "/" } };
  const stateOp = (id: string, sequence: number, at: ResolvedAccessibleLocator): JourneyPlanOperation =>
    ({ ...entry, id, sequence, kind: "state", state: { id }, surface: { id: "page" }, target: { bindings: [{ id: `b:${id}`, locators: [at] }], expectedMatchCount: 1, observation: { stateId: id, surfaceId: "page", expectedMatchCount: 1, bindings: [{ id: `b:${id}`, locators: [at] }] } } }) as never;
  const runCase = async (body: string, canonical: ResolvedTransitionMaterialization, fallback?: ResolvedTransitionMaterialization, opts: { text?: string; target?: ResolvedAccessibleLocator; profiles?: unknown[] } = {}) => {
    served = `<body>${body}</body>`;
    const target = opts.target ?? open;
    const transition = {
      ...entry, id: "act", sequence: 1, kind: "transition", transition: { id: "act", from: "closed", to: "opened" }, from: { id: "closed", type: "State" }, to: { id: "opened", type: "State" }, effects: [],
      interaction: { kind: "input", requiredInputModalityProfiles: opts.profiles ?? [], materializations: [canonical], ...(fallback ? { fallbacks: [fallback] } : {}) },
      observation: { surface: { id: "page" }, event: { id: "event" }, bindings: [{ id: "b:act", locators: [target] }] }
    } as unknown as TransitionPlanOperation;
    return runJourney({
      plan: { id: "ep", operations: [stateOp("closed", 0, target), transition] },
      inputModes: [{
        id: "m",
        selectInputModality: () => ({
          inputModeId: "m", modality: canonical.modality,
          ...(opts.profiles?.length ? { inputModalityProfile: opts.profiles[0] } : {}),
          materialization: canonical,
          ...(fallback ? { fallbacks: [fallback] } : {})
        } as InputModalityDecision)
      }],
      executor: playwrightExecutor({ browser, assertionTimeoutMs: 200, client: { resolveEntry: () => ({ url: origin() }), resolveTransitionValue: () => opts.text } as never })
    });
  };

  const ptrSteps: ResolvedTransitionMaterialization["steps"] = [
    { id: "p1", kind: "move", moveKind: { id: "operability:pointAt", type: "move" }, locator: open },
    { id: "p2", kind: "activation", previousStepId: "p1" }
  ];
  const fallback: ResolvedTransitionMaterialization = { id: "fb", transitionId: "act", modality: { id: "observability:pointer" }, steps: ptrSteps };
  const row = locator("region", "Row A");
  const done = locator("status", "Saved");

  // Missing, ambiguous, and hidden sourceLocator fail BEFORE input -> observed-unchanged -> fallback continues.
  for (const [label, html] of [
    ["missing", `<button>Open</button>`],
    ["ambiguous", `<div role="region" aria-label="Row A">A1</div><div role="region" aria-label="Row A">A2</div><button>Open</button>`],
    ["hidden", `<div role="region" aria-label="Row A" hidden>A</div><button>Open</button>`]
  ] as const) {
    const res = await runCase(html, { id: "c", transitionId: "act", modality: { id: "observability:pointer" }, sourceLocator: row, steps: ptrSteps }, fallback);
    assert.equal(res.ok, false, label);
    assert.match(res.errors[0]!.message, /source endpoint/, label);
    assert.equal(res.evidence.executions[0]!.operations[1]!.continuedWith, "fb", `${label} sourceLocator fails pre-input so fallback continues`);
  }

  // Missing destinationLocator fails AFTER activation -> uncertain -> fallback refused.
  const badDest = await runCase(
    `<div role="region" aria-label="Row A">A</div><button>Open</button>`,
    { id: "c", transitionId: "act", modality: { id: "observability:pointer" }, sourceLocator: row, destinationLocator: done, steps: ptrSteps },
    fallback
  );
  assert.equal(badDest.ok, false);
  assert.match(badDest.errors[0]!.message, /destination endpoint/);
  assert.equal(badDest.evidence.executions[0]!.operations[1]!.continuedWith, undefined);
  assert.match(badDest.evidence.executions[0]!.operations[1]!.notContinued ?? "", /may have changed/);

  // Valid source + destination pass.
  const okRes = await runCase(
    `<div role="region" aria-label="Row A">A</div><button onclick="document.querySelector('[role=status]').hidden = false">Open</button><div role="status" aria-label="Saved" hidden>ok</div>`,
    { id: "c", transitionId: "act", modality: { id: "observability:pointer" }, sourceLocator: row, destinationLocator: done, steps: ptrSteps }
  );
  assert.equal(okRes.ok, true, JSON.stringify(okRes.errors));

  // Text entry: destinationLocator runs AFTER typeAtFocus (only visible once typed value appears).
  const field = locator("textbox", "Title");
  const textMod = { id: "urn:openuji:input-modality:keyboard-text-entry" };
  const textProfiles = [{ id: "pt", modalities: [textMod] }];
  const textMat: ResolvedTransitionMaterialization = {
    id: "ct", transitionId: "act", modality: textMod, destinationLocator: done,
    steps: [{ id: "k1", kind: "move", moveKind: { id: "operability:nextStop", type: "focus" }, locator: field }]
  };
  const typedHtml = `<input aria-label="Title" oninput="if (this.value === 'hello') document.querySelector('[role=status]').hidden = false" /><div role="status" aria-label="Saved" hidden>ok</div>`;
  const typedOk = await runCase(typedHtml, textMat, undefined, { text: "hello", target: field, profiles: textProfiles });
  assert.equal(typedOk.ok, true, JSON.stringify(typedOk.errors));
  const typedBad = await runCase(typedHtml, textMat, undefined, { text: "other", target: field, profiles: textProfiles });
  assert.equal(typedBad.ok, false);
  assert.match(typedBad.errors[0]!.message, /destination endpoint/);
});
