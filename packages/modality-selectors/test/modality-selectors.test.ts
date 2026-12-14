import assert from "node:assert/strict";
import test from "node:test";

import { defaultModalitySelector, keyboardOnlyModalitySelector, modalityPreferenceSelector, touchpointModalitySelector } from "../src/index.js";
import { journeyMeshPlugin } from "../src/plugin.js";

const textEntry = "urn:openuji:input-modality:keyboard-text-entry";

const materialization = (id: string, modality: string) => Object.freeze({
  id, transitionId: "transition", modality: Object.freeze({ id: modality }),
  steps: Object.freeze([Object.freeze({ id: `${id}:step`, kind: "activation" })])
});

const transition = Object.freeze({
  transition: Object.freeze({ id: "transition" }),
  touchpointId: "touchpoint",
  interaction: Object.freeze({
    kind: "input" as const,
    requiredInputModalityProfiles: Object.freeze([
      Object.freeze({ id: "keyboard", modalities: Object.freeze([Object.freeze({ id: "keyboard" })]) })
    ]),
    materializations: Object.freeze([materialization("urn:material:keyboard", "keyboard")])
  })
});

const withModalities = (ids: string[], materializations = ids.filter((id) => id !== textEntry).map((id) => materialization(`urn:material:${id}`, id))) => ({
  ...transition,
  interaction: {
    kind: "input" as const,
    requiredInputModalityProfiles: ids.map((id) => ({ id: `inputModalityProfile:${id}`, modalities: [{ id }] })),
    materializations
  }
});

test("shipped modality selectors select UJG modalities and the materialization declared through them", async () => {
  for (const inputMode of [defaultModalitySelector(), keyboardOnlyModalitySelector()]) {
    const select = async (ids: string[]) => inputMode.selectInputModality!(withModalities(ids) as never, { inputMode } as never);
    const text = await select([textEntry]);
    assert.equal(text.modality.id, textEntry);
    assert.equal(text.materialization, undefined);
    const keyboard = await select(["observability:keyboard"]);
    assert.equal(keyboard.modality.id, "observability:keyboard");
    assert.equal(keyboard.materialization?.id, "urn:material:observability:keyboard");
    const either = await select(["observability:pointer", "observability:keyboard"]);
    const expected = inputMode.id === "default" ? "observability:pointer" : "observability:keyboard";
    assert.equal(either.modality.id, expected);
    assert.equal(either.materialization?.id, `urn:material:${expected}`);
  }
});

test("a transition without a materialization through the selected modality is rejected by default", async () => {
  const inputMode = keyboardOnlyModalitySelector();
  await assert.rejects(
    async () => inputMode.selectInputModality!(withModalities(["observability:keyboard"], []) as never, { inputMode } as never),
    /Transition transition has no TransitionMaterialization through observability:keyboard \(input mode keyboard-only\)/
  );
  const pointerOnly = withModalities(["observability:keyboard"], [materialization("urn:material:pointer", "observability:pointer")]);
  await assert.rejects(async () => inputMode.selectInputModality!(pointerOnly as never, { inputMode } as never), /no TransitionMaterialization through observability:keyboard/);
});

test("text entry keeps its optional focus-move materialization", async () => {
  const inputMode = keyboardOnlyModalitySelector();
  const reach = materialization("urn:material:reach", textEntry);
  const decision = await inputMode.selectInputModality!(withModalities([textEntry], [reach]) as never, { inputMode } as never);
  assert.equal(decision.materialization?.id, "urn:material:reach");
});

test("several materializations through one modality need an explicit preference", async () => {
  const both = withModalities(["observability:keyboard"], [
    materialization("urn:material:tabs", "observability:keyboard"),
    materialization("urn:material:shortcut", "observability:keyboard")
  ]);
  const ambiguous = keyboardOnlyModalitySelector();
  await assert.rejects(
    async () => ambiguous.selectInputModality!(both as never, { inputMode: ambiguous } as never),
    /declares 2 TransitionMaterializations through observability:keyboard \(urn:material:tabs, urn:material:shortcut\); list the one to run in input mode keyboard-only option materializationPreference/
  );
  const preferring = keyboardOnlyModalitySelector({ materializationPreference: ["urn:material:unrelated", "urn:material:shortcut"] });
  assert.equal((await preferring.selectInputModality!(both as never, { inputMode: preferring } as never)).materialization?.id, "urn:material:shortcut");
});

test("requireMaterialization false allows executors with direct commands", async () => {
  const touch = modalityPreferenceSelector({ id: "touch", modalityPreference: ["urn:openuji:input:touch-tap"], requireMaterialization: false });
  const decision = await touch.selectInputModality!(withModalities(["urn:openuji:input:touch-tap"], []) as never, { inputMode: touch } as never);
  assert.equal(decision.modality.id, "urn:openuji:input:touch-tap");
  assert.equal("materialization" in decision, false);
});

test("the modality selector plugin parses materialization options for presets and custom selectors", async () => {
  const parse = (options: Record<string, unknown>) => journeyMeshPlugin.parse(options, {} as never);
  assert.deepEqual(parse({ preset: "keyboard-only" }), {
    kind: "preset", preset: "keyboard-only", selection: { materializationPreference: [], requireMaterialization: true, fallbackModalities: [] }
  });
  const custom = parse({ id: "touch", modalityPreference: ["urn:openuji:input:touch-tap"], requireMaterialization: false, materializationPreference: ["urn:m"] });
  assert.deepEqual(custom, {
    kind: "custom", id: "touch", modalityPreference: ["urn:openuji:input:touch-tap"],
    selection: { materializationPreference: ["urn:m"], requireMaterialization: false, fallbackModalities: [] }
  });
  assert.throws(() => parse({ preset: "default", materializationPreference: "urn:m" }), /materializationPreference must be an array/);
  const touch = await journeyMeshPlugin.create(custom as never, {} as never);
  const decision = await touch.selectInputModality!(withModalities(["urn:openuji:input:touch-tap"], []) as never, { inputMode: touch } as never);
  assert.equal(decision.materialization, undefined);
});

test("modality selectors snapshot preferences and publish frozen decisions", async () => {
  const preference = ["keyboard"];
  const child = modalityPreferenceSelector({ id: "child", modalityPreference: preference });
  preference[0] = "changed";
  const composite = touchpointModalitySelector({ id: "composite", selectors: { touchpoint: child } });
  const decision = await composite.selectInputModality!(transition as never, { inputMode: composite } as never);

  assert.equal(decision.modality.id, "keyboard");
  assert.equal(decision.materialization?.id, "urn:material:keyboard");
  assert.equal(decision.inputModeId, "composite");
  assert.ok(Object.isFrozen(child));
  assert.ok(Object.isFrozen(composite));
  assert.ok(Object.isFrozen(decision));
});

/** A transition without InputModalityProfile constraints: only its declared materializations. */
const unconstrained = (...materializations: ReturnType<typeof materialization>[]) => ({
  transition: Object.freeze({ id: "move" }), touchpointId: "touchpoint",
  interaction: { kind: "input" as const, requiredInputModalityProfiles: [], materializations }
});

test("without required InputModalityProfiles, the first preferred modality that declares a materialization is selected", async () => {
  const inputMode = modalityPreferenceSelector({ id: "prefers-pointer", modalityPreference: ["observability:pointer", "observability:keyboard"] });
  const byKeyboard = materialization("urn:material:next", "observability:keyboard");
  const decision = await inputMode.selectInputModality!(unconstrained(byKeyboard) as never, { inputMode } as never);
  assert.deepEqual(decision, { inputModeId: "prefers-pointer", modality: byKeyboard.modality, materialization: byKeyboard });
  assert.equal(Object.hasOwn(decision, "inputModalityProfile"), false);
});

test("without required InputModalityProfiles, materializationPreference breaks a tie and an unbroken tie is rejected", async () => {
  const first = materialization("urn:material:first", "observability:keyboard");
  const second = materialization("urn:material:second", "observability:keyboard");
  const tied = unconstrained(first, second);
  const preferring = modalityPreferenceSelector({ id: "keyboard", modalityPreference: ["observability:keyboard"], materializationPreference: ["urn:material:second"] });
  assert.equal((await preferring.selectInputModality!(tied as never, { inputMode: preferring } as never)).materialization, second);
  const guessing = modalityPreferenceSelector({ id: "keyboard", modalityPreference: ["observability:keyboard"] });
  await assert.rejects(async () => guessing.selectInputModality!(tied as never, { inputMode: guessing } as never), /declares 2 TransitionMaterializations through observability:keyboard/);
});

test("without required InputModalityProfiles, no materialization in a preferred modality is rejected even when materializations are optional", async () => {
  const inputMode = modalityPreferenceSelector({ id: "keyboard", modalityPreference: ["observability:keyboard"], requireMaterialization: false });
  const pointerOnly = unconstrained(materialization("urn:material:click", "observability:pointer"));
  await assert.rejects(async () => inputMode.selectInputModality!(pointerOnly as never, { inputMode } as never), /No supported input modality for move in input mode keyboard/);
});

test("a selector rejects a no-input transition if called directly", async () => {
  const inputMode = defaultModalitySelector();
  await assert.rejects(
    async () => inputMode.selectInputModality!({ transition: { id: "auto" }, touchpointId: "touchpoint", interaction: { kind: "none" } } as never, { inputMode } as never),
    /Transition auto requires no user input/
  );
});

test("a decision offers the prepared fallbacks of its own modality, and others only when the input mode names them", async () => {
  const keyboard = "observability:keyboard", pointer = "observability:pointer", touch = "urn:test:touch";
  const prepared = [materialization("urn:fallback:pointer", pointer), materialization("urn:fallback:touch", touch), materialization("urn:fallback:walk", keyboard)];
  const offered = async (options: { fallbackModalities?: readonly string[] }, operation: ReturnType<typeof withModalities> | ReturnType<typeof unconstrained>, fallbacks: readonly unknown[] | undefined = prepared) => {
    const inputMode = keyboardOnlyModalitySelector(options);
    const decision = await inputMode.selectInputModality!({ ...operation, interaction: { ...operation.interaction, ...(fallbacks ? { fallbacks } : {}) } } as never, { inputMode } as never);
    return decision.fallbacks?.map(({ id }) => id);
  };
  const free = unconstrained(materialization("urn:material:keyboard", keyboard));
  assert.deepEqual(await offered({}, free), ["urn:fallback:walk"]);
  assert.deepEqual(await offered({ fallbackModalities: [touch, pointer] }, free), ["urn:fallback:walk", "urn:fallback:touch", "urn:fallback:pointer"], "its own modality first, then the configured order");
  assert.deepEqual(await offered({ fallbackModalities: [touch, pointer] }, withModalities([keyboard, pointer])), ["urn:fallback:walk", "urn:fallback:pointer"], "the profiles of the transition must allow it");
  assert.deepEqual(await offered({}, free, []), [], "none prepared is not the same as no continuation");
  const inputMode = keyboardOnlyModalitySelector();
  assert.equal(Object.hasOwn(await inputMode.selectInputModality!(free as never, { inputMode } as never), "fallbacks"), false);
  assert.deepEqual((journeyMeshPlugin.parse({ preset: "default", fallbackModalities: [pointer] }, {} as never) as { selection: { fallbackModalities: readonly string[] } }).selection.fallbackModalities, [pointer]);
  assert.throws(() => journeyMeshPlugin.parse({ preset: "default", fallbackModalities: pointer }, {} as never), /fallbackModalities must be an array/);
});

test("preparation selectModalities agrees with execution selectInputModality across constraints, preferences and fallbacks", async () => {
  const keyboard = "observability:keyboard", pointer = "observability:pointer", touch = "urn:test:touch";
  const all = [keyboard, pointer, textEntry];
  const openOperation = (requiredProfileModalities: readonly string[]) => ({
    transition: Object.freeze({ id: "move" }),
    touchpointId: "touchpoint",
    interaction: {
      kind: "input" as const,
      requiredInputModalityProfiles: requiredProfileModalities.map((id) => ({ id: `inputModalityProfile:${id}`, modalities: [{ id }] })),
      materializations: []
    }
  });

  /** Materialise according to `selectModalities`, then verify `selectInputModality` chooses the identical canonical and fallback modalities. */
  async function assertAgrees(
    selector: ReturnType<typeof modalityPreferenceSelector>,
    requiredProfileModalities: readonly string[],
    available: readonly string[],
    expected: Readonly<{ canonical: string; fallbacks: readonly string[] }>,
    options: Readonly<{ omitCanonicalForTextEntry?: boolean }> = {}
  ) {
    const open = openOperation(requiredProfileModalities);
    const prepared = await selector.selectModalities!(open as never, available, { inputMode: selector } as never);
    assert.deepEqual(prepared, expected);
    assert.ok(Object.isFrozen(prepared));
    assert.ok(Object.isFrozen(prepared.fallbacks));

    const preparedOp = {
      ...open,
      interaction: {
        ...open.interaction,
        materializations: options.omitCanonicalForTextEntry ? [] : [materialization(`urn:canonical:${prepared.canonical}`, prepared.canonical)],
        fallbacks: available.map((id) => materialization(`urn:fallback:${id}`, id))
      }
    };
    const decision = await selector.selectInputModality!(preparedOp as never, { inputMode: selector } as never);
    assert.equal(decision.modality.id, prepared.canonical);
    assert.deepEqual(decision.fallbacks?.map((item) => item.modality.id), prepared.fallbacks);
  }

  // Unconstrained transitions: preference + default same-modality fallback + explicit cross-modality fallback.
  await assertAgrees(defaultModalitySelector(), [], [keyboard, pointer], { canonical: pointer, fallbacks: [pointer] });
  await assertAgrees(keyboardOnlyModalitySelector(), [], [keyboard, pointer], { canonical: keyboard, fallbacks: [keyboard] });
  await assertAgrees(keyboardOnlyModalitySelector({ fallbackModalities: [pointer] }), [], [keyboard, pointer], { canonical: keyboard, fallbacks: [keyboard, pointer] });
  await assertAgrees(keyboardOnlyModalitySelector({ fallbackModalities: [touch, pointer] }), [], [keyboard, pointer], { canonical: keyboard, fallbacks: [keyboard, pointer] });

  // Constrained transitions: InputModalityProfiles restrict canonical choice and cross-modality fallbacks.
  await assertAgrees(defaultModalitySelector(), [keyboard], all, { canonical: keyboard, fallbacks: [keyboard] });
  await assertAgrees(keyboardOnlyModalitySelector({ fallbackModalities: [pointer] }), [keyboard], all, { canonical: keyboard, fallbacks: [keyboard] });
  await assertAgrees(keyboardOnlyModalitySelector({ fallbackModalities: [touch, pointer] }), [keyboard, pointer], all, { canonical: keyboard, fallbacks: [keyboard, pointer] });
  await assertAgrees(keyboardOnlyModalitySelector({ fallbackModalities: [touch, pointer] }), [keyboard, pointer, touch], [keyboard, pointer], { canonical: keyboard, fallbacks: [keyboard, pointer] });

  // Text entry: agrees both when focus moves are materialised and when the field needs no steps.
  await assertAgrees(keyboardOnlyModalitySelector(), [textEntry], all, { canonical: textEntry, fallbacks: [textEntry] });
  await assertAgrees(keyboardOnlyModalitySelector(), [textEntry], all, { canonical: textEntry, fallbacks: [textEntry] }, { omitCanonicalForTextEntry: true });

  // Touchpoint delegation preserves exact agreement.
  const composite = touchpointModalitySelector({ id: "composite", selectors: { touchpoint: keyboardOnlyModalitySelector({ fallbackModalities: [pointer] }) } });
  await assertAgrees(composite, [keyboard, pointer], [keyboard, pointer], { canonical: keyboard, fallbacks: [keyboard, pointer] });
});

test("preparation selectModalities rejects unsupported, unavailable, multi-modality and no-input transitions", async () => {
  const keyboard = "observability:keyboard", pointer = "observability:pointer", touch = "urn:test:touch";
  const kb = keyboardOnlyModalitySelector();
  await assert.rejects(
    async () => kb.selectModalities!(unconstrained() as never, [pointer], { inputMode: kb } as never),
    /No supported input modality for move in input mode keyboard-only/
  );
  // Constrained transition whose preferred modality is unavailable must reject rather than silently picking another modality.
  const prefersTouch = modalityPreferenceSelector({ id: "prefers-touch", modalityPreference: [touch, keyboard] });
  await assert.rejects(
    async () => prefersTouch.selectModalities!(withModalities([touch, keyboard], []) as never, [keyboard, pointer], { inputMode: prefersTouch } as never),
    /selects urn:test:touch \(input mode prefers-touch\), which is not available to materialise/
  );
  const multiProfile = {
    transition: { id: "move" }, touchpointId: "touchpoint",
    interaction: { kind: "input" as const, requiredInputModalityProfiles: [{ id: "both", modalities: [{ id: keyboard }, { id: pointer }] }], materializations: [] }
  };
  await assert.rejects(
    async () => kb.selectModalities!(multiProfile as never, [keyboard, pointer], { inputMode: kb } as never),
    /InputModalityProfile both must contain exactly one modality/
  );
  await assert.rejects(
    async () => kb.selectModalities!({ transition: { id: "auto" }, touchpointId: "touchpoint", interaction: { kind: "none" } } as never, [keyboard], { inputMode: kb } as never),
    /Transition auto requires no user input/
  );
  const execOnly = touchpointModalitySelector({ id: "exec-only", selectors: { touchpoint: { id: "custom" } } });
  await assert.rejects(
    async () => execOnly.selectModalities!(unconstrained() as never, [keyboard], { inputMode: execOnly } as never),
    /Modality selector custom cannot select modalities for materialisation/
  );
});
