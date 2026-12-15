# Architectural Spike Report — Intent-driven Journey Resolution

> **Status: Intermediate Checkpoint (Steps 1–3 complete; Steps 4–6 pending review).**
> This report documents baseline characterization, the minimal intent-driven progression experiment, neutral measurements, completion-semantics analysis, and preliminary abstraction classifications. **No Step 4 (deferred realization) or Step 5 (optional follow-up) code has been written, and no final A / B / C / D decision gate is declared here.**

---

## 1. Provenance & Scope

- **Spike specification:** `spike.md` (copied into this isolated worktree).
- **Baseline commit:** `36a2632` (`refactor/ujg-integration`, `"checkpoint 4"`), per explicit approval to use the latest commit.
- **Equivalence to `21d869e`:** Verified `git diff --stat 21d869e..36a2632` is empty across `packages/model-ujg/src/graph/`, `packages/model-ujg/src/planner/`, `packages/model-ujg/src/compile.ts`, `packages/model-ujg/src/acquisition.ts`, and `packages/model-ujg/test/fixtures/ed/semantics/`. (Commits `1a38363` and `36a2632` changed only lowering/observability, generated materialisations, Playwright materialisation, and tests.)
- **Pinned UJG specification revision:** `f5753905b1670fea667caded85dd304668841b4c` (matches `packages/model-ujg/src/versions/ed/terms.ts:3`). The three normative documents referenced in `spike.md` §3 (`specs/ed/graph/index.md`, `specs/ed/modules/scenario/index.md`, `specs/ed/modules/condition/index.md`) were fetched at that exact commit and read directly; all normative citations below refer to those line numbers.
- **Isolation:** Separate sibling git worktree `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh-spike` on branch `spike/intent-driven-resolution`. **Zero files under `packages/*/src/` or `docs/` were modified.** All experimental code resides in `packages/model-ujg/test/spike/`:
  - `resolver.ts` (460 raw / 397 code LOC)
  - `measure.ts` (235 raw / 200 code LOC)
  - `fixtures.ts` (343 raw / 300 code LOC)
  - `baseline.test.ts` (339 raw LOC)
  - `intent.test.ts` (704 raw LOC)
- **Unchanged production code:** `graph/*`, `KernelView` / `SemanticKernel`, `modules/*`, `replay()`, `compile.ts`, `acquisition.ts`, `plugin`, `host`, `runner`, and all executors remain completely untouched.

---

## 2. Step 1 — Baseline Characterization

Baseline suites prior to adding spike tests:
- `@journey-mesh/model-ujg`: `471/471` passed (3.3 s).
- `@journey-mesh/focus`: `50/50` passed (0.7 s).

Key architectural mechanisms observed directly in `packages/model-ujg/src/`:

1. **Progression and scheduling coupling (`scenario/resolve.ts`, `progression.ts`, `scheduling.ts`):**
   - `walk()` evaluates `stepCandidates`, runs `occurrenceOnce` (tracking `decided` vertex occurrences and `incomingCrossings` for immediate-reverse `AdjacentTransition` suppression), then passes `selected` to `roundRobin` (which runs pairwise `conflicts()` over `Footprint` and selects the next Journey path in code-unit order).
   - `resolutionState()` (`resolve.ts:270-282`) hashes every Journey's `(positionKey, entry, status, moved, incomingCrossing)` plus the last moved Journey path; revisiting a state throws `Cycle`.
   - `walk()`'s `subject` can be a single `Journey` occurrence in unit tests (`walk(..., subject = urn:j:a)`), which isolates `urn:j:a` cleanly (`[a1, a2]`). However, in UJG `Scenario`, `Step.subject` **must** reference a `CompositeState` or `Scenario`, never a single `Journey` (`scenario/index.md:45`), so `resolveScenario()` always pulls all co-present child Journeys into scope.
2. **Eager whole-configuration evaluation (`graph/kernel.ts`, `graph/lifecycle.ts`):**
   - `evaluate(model, configuration)` (`graph/kernel.ts:142-155`) iterates every active non-suspended Journey (`originating`), calls `candidatesAt`, and calls `offersAt` → `authorizedLifecycle` (`calculate`) for **every** candidate regardless of which occurrence a caller cares about.
   - `outcomes()` (`graph/lifecycle.ts:144-153`) keeps `apply()` lazy unless `before.structure?.arrivals?.length` is truthy, in which case `movementArrivals()` eagerly applies every unlimited candidate.
   - `createKernel()` (`planner/kernel.ts:41-64`) memoizes `evaluate()` in a `WeakMap<Configuration, ...>`. Although `compile.ts:118-122` passes the same `kernel` instance to both `resolver.resolve()` and `replay()`, `replay()` calls `kernel.open()` and obtains fresh `Configuration` references, so there is **zero** `WeakMap` cache reuse between resolution and replay (verified in `baseline.test.ts`: `7 + 7 = 14` distinct configurations on `rename-files`).
3. **Completion criteria vs. `replay()`:**
   - `walk()` returns `endpoint: "exit" | "quiescent" | "frontier"`.
   - Notably, `replay()` (`planner/replay.ts:566-575`) does **not** enforce `quiescent`, `occurrenceOnce`, or `roundRobin`. It checks: `assertNothingPending` (no pending `required` continuation and no active `constraint` invocation across **all** open sessions, `replay.ts:246-257, 407-415`), all expanded Scenario Steps visited (`nextStepIndex === steps.length`), all Step `ObservableCondition`s witnessed (`replay.ts:299-301`), all fixture `members` witnessed (`replay.ts:572`), and flushes checkpoints.
4. **Replay and compiler restrictions affecting custom/alternative resolvers:**
   - `compile.ts:174-186` binds `ScenarioAuthority` and `conditionAssumptions` **only** when `use === "scenario"`.
   - `replay.ts:466-474` evaluates `evaluateEligibility` over **all** `stepCandidates` of the active Step subject (not just the `ConditionalTransitionSet` of the chosen move).
   - `replay.ts:550-564` (`assertFrontier`) enforces global `frontierOf()` ordering (`arrival` → `objective` across the whole session) before allowing any movement frontier (`entering` / `selection`). In `baseline.test.ts`, a sibling with an unidentified `StateCollection` arrival halts `walk()` at `endpoint: "frontier"` with 0 moves even when `subject` is narrowed to the unrelated sibling `urn:j:a`.
   - `frontier.ts:30` (`locatorsOf`), `frontier.ts:36` (`arrivalOf`), `resolve.ts:184` (`undecided`), and `resolve.ts:333` (`rootFor`) are unexported private helpers, so any external/experimental resolver must either re-implement them or stay inside `scenario/`.
5. **Existing acquisition and continuation contract (preview for Step 4):**
   - `ModelMaterialisation.resolvePath` (`packages/plugin/src/plugins.ts:111`), `deriveItem` (`packages/host/src/materialisation/materialise.ts:196-235`), `pathOf` (`compile.ts:117-157`), and `noContinuation` (`planner/history.ts:73-79`) re-create the kernel, re-resolve, and re-replay from step 0 on every frontier, verifying prefix refinement on `ResolutionHistory` and `isDeepStrictEqual` on every already-performed lowered step. On `rename-files.yamlld`, this executes 4 whole-path resolutions and replays `0 + 2 + 4 + 6 = 12` moves (for a 6-move plan).

---

## 3. Step 2 — Minimal Intent-Driven Progression

### 3.1 Selection Levels Demonstrated

The spike keeps caller-input levels strictly distinct (without inventing new standardized UJG vocabulary):

| Level | Experimental input | Demonstrated in Steps 1–2? | Where |
| --- | --- | --- | --- |
| **0. Observe / no action** | `{ kind: "observe" }` | Yes | Case D (and implicit terminal step of `runFrom`) |
| **1. Explicit transition selection** | `{ kind: "action", match: { transition, direction?, target? } }` | Yes | Case E extended (6-transition control), Case G (iii), `urn:inv:quiet` execution-support test |
| **2. Intentional action selection** | `{ kind: "action", match: { command, journey?, state?, effect? } }` (+ `MemberRequirement` narrowing) | Yes | Cases A, B, C, E, F, G (i–iii), H |
| **2b. Active-collection member navigation** | `{ kind: "member" }` (delegates to existing `memberPath`) | Yes (reuses existing BFS) | Case E (`Open → Share → Rename` inside `urn:collection:options`) |
| **3. Higher-level objective resolution** | Standalone `findUniquePath` probe (not part of `resolve()`) | **Partial probe only** (complete representations; fails with sibling-interleaving ambiguity on unscoped co-present Journeys) | Case J, Case F (cyclic unreachable) |

Full objective-level resolution across co-present siblings and unresolved frontiers (e.g. `"rename notes"` without intermediate selections or manual sibling scoping) is **not** demonstrated by `resolve()`.

### 3.2 Semantic Resolvability vs. Execution Support

Preserved directly from `Candidate` (`planner/kernel.ts:19, 43-47`):
- `urn:t:close` (`moves.yamlld`, Command-backed `Transition` leaving `CompositeState urn:s:page`) and `urn:inv:quiet` (`invocation.yamlld`, commandless `InvokingTransition`) have `resolvable: true, supported: false`. `resolve()` applies them semantically (`kind: "progressed"`) and attaches `executionProblem`, matching `replay.ts:515` (which records `executionProblems` while keeping the move, leaving `compile.ts:123` to fail executable compilation).
- `candidate.unknown !== undefined` is routed to `{ kind: "missing", frontier }` **before** `!candidate.resolvable` (important because `unknown.kind === "selection"` with structurally permitted entries sets `established: false` and `resolvable: true`, `graph/candidates.ts:99`).
- `urn:ct:replace-body` (`invocation.yamlld`, while `urn:inv:share` is active) is denied by `leavesSuspendedSource` as `held` (`resolvable: false`).

### 3.3 Case-by-Case Results (Cases A–H and J)

All 18 tests (`8` baseline, `10` intent/probe) pass, and every accepted proposal with no open invocation is independently replayed through unchanged `replay()` (with `ScenarioAuthority` whenever a `Scenario` is declared).

| Case | Fixtures | Baseline (`36a2632`) | Experimental (`resolve` / `findUniquePath`) | Independent `replay()` |
| --- | --- | --- | --- | --- |
| **A** | `schedule.yamlld` | Page walk interleaves `[a1, b1, a2]`; `subject=j:a` (walk-only) yields `[a1, a2]`. | `[a1, a2]`, `[a1]`, `[b1]`, and `[a1, b1, a2]` all succeed; unselected siblings untouched. | Passes (matches exact edges). |
| **B** | `schedule.yamlld` (`a-leave`, `a-pre`), `moves.yamlld` (`body-wizard`) | `Unresolved schedule` against `urn:t:b1`. | `urn:t:a-leave` + automatic required `urn:t:after-a` (and `a-pre` + `a-leave` + `after-a`; nested `step-done` + `wizard-done` + `leave-on-done`). B never moves. | Passes. |
| **C** | `schedule.yamlld` (`a-nav`, `a-nav`+`b2`), `progression.yamlld` (`left-current`) | `Unresolved schedule` on `a-nav`; `left-current` takes `show-list` once and records `omitted`. | `urn:ct:to-b2` retains `urn:j:a` stay, moves `urn:j:b` to `b2`, leaves `urn:j:c` untouched, does not take `b-finish`. Already-current target retains both stays. | Passes. |
| **D** | `schedule.yamlld`, `invocation.yamlld`, `guardedRequiredExit`, `rename-files.yamlld` | `walk()` takes 3 moves (no observe mode). `replay()` rejects ending with active invocation. | `observe` returns `fulfilled` with 0 optional moves (even on `b-branch`, `a-leave`, `a-loop`). Pending required exit continuation still executes; missing/all-false guarded required exit returns `invalid` (`condition-conflict`). Open dialog returns `fulfilled` with explicit `lifecycleBlocker` (`constraint`). | Passes when no blocker; rejects open dialog (`replay.ts:567`) and unwitnessed `ObservableCondition` (`replay.ts:300`). |
| **E** | `rename-files.yamlld`, extended (`+Preview`, `Download`, `Search`), cancel copy | Base resolves 6 moves; extended fails `Unresolved branch at urn:j:file ... urn:t:download, urn:t:open-options`. | Both base and extended produce the exact same 6 moves, preserving `notes`, `Rename`, `urn:e:rename-a`, and `invocationReturn` retaining `Rename`. Cancel copy selects `urn:t:cancel`. Missing recognition on `files` returns `objective` frontier. | Passes with `ScenarioAuthority`. |
| **F** | `schedule.yamlld` (`a-loop`, `a-self`), `progression.yamlld` (`left-current`) | Throws `Cycle` on both `a-loop` and `a-self`. | `loop` 3×, `self` 2× (fresh `vertexOccurrence`s), and `show-list` 2× all succeed and fulfill. `maxMoves: 2` stops 3-step run (`limit-exceeded`). Cyclic unreachable probe terminates (`truncated: false`). | Passes (3× loop, 2× self). |
| **G** | `publishOrDelete`, `sharedCommandSiblings`, `sharedCommandSameState`, `schedule.yamlld` (`b-branch`, reversed) | `Unresolved branch` on `publishOrDelete` and `b-branch`. | Underspecified match returns `ambiguous` with identical candidate set under forward and reversed node/`subjourneys` order. Minimum discriminators verified (see §4). | n/a for `ambiguous`; selected steps pass. |
| **H** | `example-04-conditional.yamlld`, extended (`+help`, `+other-set`) | Resolves 2-Step checkout (6 moves) under step-path assumptions. | Resolves same 6 moves; ignores unrelated eligible (even intended) `#help`; ignores unrelated unresolved `#other-set`; returns `unresolved-guard` when `#express`/`#standard` absent; returns `condition-conflict` on competing positives and intended-vs-false. **Divergence noted below** on unrelated conflicted `#other-set`. | Passes on valid 2-Step Scenario; **rejects** unrelated conflicted `#other-set` (`replay.ts:471`). |
| **J** | `rename-files.yamlld`, extended, `schedule.yamlld` (`a-pre`), `diamond`, `convergingDiamond`, `unequalFork` | Not applicable (no objective query). | `findUniquePath` probe: uniquely finds 5-step path to `urn:c:rename` on base fixture, and `[a-pre, a-leave]` when scoped to `urn:j:a`; returns `ambiguous` on equal-length diamond (`2` vs `2`), converging diamond (`3` vs `3`), and unequal fork (`1` vs `2`); fails closed on truncation (`maxDepth: 1`). **Returns `ambiguous` on unscoped `a-pre` and extended `rename-files` due to sibling interleaving** (see §3.4). | Not required for probe-only ambiguity; unique path matches Case E. |

**Notable finding in Case H (`conditionSetClosure` vs. `replay()`):** Evaluating `evaluateEligibility` only over the `ConditionalTransitionSet` closure of matched candidates (`resolver.ts:113-134`) allows selecting `#continue-address` even when an unrelated `#other-set` on the same `State` has competing positive assumptions (`#cond-other-a = true, #cond-other-b = true`). However, unchanged `replay()` evaluates `evaluateEligibility` over **all** `stepCandidates` (`replay.ts:471`) and rejects the proposal (`competing expected-true transitions`). A production design must choose explicitly whether contradictory assumptions on unrelated sets fail the whole Step (matching `replay()`) or remain local to the invoked command.

### 3.4 Standalone BFS Probe (`findUniquePath`) Findings — Case J

Treated strictly as an investigative probe (not part of `resolve()`, and **not** extended with extra search machinery):
- **Why existing `breadthFirst` (`src/planner/search.ts:8-27`) was insufficient alone:** it keeps one global `visited` set across the whole search, so once an intermediate state (such as `urn:s:s3` in `convergingDiamond`) is visited via one branch, the second branch converging on `urn:s:s3` is pruned and the ambiguity disappears.
- **Exact ambiguity on co-present siblings (observed verbatim):**
  - Unscoped `schedule.yamlld` (`a-pre`, goal `{ command: "urn:c:leave" }`):
    `[["urn:t:a-pre","urn:t:a-leave"], ["urn:t:a-pre","urn:t:b1","urn:t:a-leave"]]`
  - Extended `rename-files` (goal `{ command: "urn:c:rename" }`, subject `urn:s:frame`):
    `[["urn:t:select","urn:t:open-options","urn:t:option-border","urn:t:option-border","urn:t:rename"], ["urn:t:select","urn:t:search","urn:t:open-options","urn:t:option-border","urn:t:option-border","urn:t:rename"]]`
- **Core takeaway:** **Structural path ambiguity is not necessarily ambiguity of user intention.** Interleaving unrelated `urn:t:b1` or `urn:t:search` creates distinct structural paths without representing competing user intentions toward `leave` or `rename`. Conversely, in `unequalFork` (`[fast]` vs. `[slow1, slow2]`), structural minimality does **not** establish that `[fast]` realizes the intended experience (the user may have intended to visit `urn:s:s1`). Naive unweighted search cannot separate those two cases without either caller-supplied scoping/steps or extra relevance/independence assumptions — and introducing complex search machinery risks recreating the policy complexity this spike investigates.

---

## 4. Semantic Selection & Complexity Transfer (`spike.md` §6)

### 4.1 Role and Sufficiency of Existing UJG Concepts

| Concept | Spec basis (`f5753905b1670f`) | Sufficient for intent-driven selection? |
| --- | --- | --- |
| `Scenario` | Ordered, reusable chain of `Step`s (`scenario/index.md:17, 80-89`). | **No.** Orders `CompositeState` experiences; must not create traversal, order child Journeys, or select child entries. |
| `Step` | Distinct intended experience of one `CompositeState` or `Scenario`, plus optional `conditions` (`scenario/index.md:43-50`). | **No.** Cannot name a single child `Journey`, an action, a target vertex, or a completion predicate; two materially different experiences (`publish` vs. `delete`) share identical `Scenario` + `Step` + `Condition`. |
| `Command` | Stable identity of an intentional invocation (`graph/index.md:441-445`). | **Partially.** Sufficient whenever each intentional choice at the current scope has a unique `Command` (Cases A–C, F, G-i, H). Insufficient when shared across sibling Journeys (G-ii) or across multiple unguarded transitions from one `State` (G-iii), and says nothing about intermediate steps. |
| `Condition` / `ConditionalTransitionSet` | Guard eligibility and mutual branch alternatives at a source occurrence (`condition/index.md:11-14, 183-191`). | **For eligibility, not intent.** Explicitly *not* for user-choice branches (`condition/index.md:26-27`). Distinguishes guarded transitions sharing a `Command` (Case H), provided runtime premises/recognition are supplied. |
| `StateCollection` (+ `ObservableCondition` / fixture locator) | Repeated parts sharing a `memberState`; no order or identity (`graph/index.md:125-159`). | **For narrowing member identity, not triggering action.** Combined with `MemberRequirement` locators, uniquely selects `notes` and `Rename` in Case E; still leaves ambiguous which member to enter if no requirement is supplied. |
| `Effect` | What a transition produces/consumes (`modules/effect.ts`). | **Optional discriminator only.** Disambiguates `open-a` (`urn:eff:read`) vs. `open-b` (`urn:eff:edit`) in G-iii when declared and distinct, but many transitions declare no `Effect` and two transitions may share one. |

### 4.2 Minimum Additional Discriminators (Case G)

| Ambiguity pattern | Minimum discriminator observed |
| --- | --- |
| Distinct actions at one `State` (`publish` vs. `delete`, `by` vs. `bz`) | `command` IRI |
| Same `Command` offered by two co-present siblings (`left` vs. `right`) | `command` + `journey` (or `state` when distinct; `ConcreteScope` if the same Journey appears twice) |
| Same `Command` on two unguarded transitions from the same `State` | `transition` IRI, `target` vertex IRI, or distinct `effect` IRI |
| Same `Command` on guarded alternatives in a `ConditionalTransitionSet` | `Condition` context (Step `conditions` + explicit assumptions / recognition) |
| Same `AdjacentTransition` border | `direction` (`forward` / `backward`) or `target` / `MemberRequirement` |
| Same transition entering a `StateCollection` with multiple members | `MemberRequirement` (locator matching a single member in complete recognition) |

### 4.3 Has Complexity Disappeared or Been Transferred to the Caller?

Both happen, in different layers:

- **Genuinely eliminated (within intent-driven mode):** `occurrenceOnce` decided-occurrence bookkeeping, `incomingCrossings` reverse-crossing suppression, `roundRobin` cross-Journey ordering, pairwise `Footprint` scheduling conflict detection, `resolutionState` policy-cycle hashing, and `quiescent` termination — together with the artificial `Unresolved schedule` and `Cycle` failures they cause when co-present Journeys or intentional loops exist. Note: this only holds *for intent-driven resolution*; automatic exploration (if retained) still needs those policies.
- **Unchanged (still required in core):** Graph lifecycle (`CompositeState`, `CompositionTransition`, `InvokingTransition`, `fromExit`, `StateCollection`, `EntrySelector`), `Condition` / `ConditionalTransitionSet` eligibility, `ObservableCondition` / `MemberRequirement` narrowing, `memberPath`, independent `replay()` validation, and eager whole-configuration `evaluate()` (unless changed separately).
- **Transferred to the caller (or a higher-level authoring/test-generation layer):** Deciding *which* intentional action to invoke next and *when* to stop.
  - In **Case E** (`rename-files`), baseline required `0` selection items (only `journeyId` + `members` fixture). Experimental required **5** selection items (`4` `Command` fields + `{ kind: "member" }`) — or **6** explicit transition items (`8` fields) to avoid calling `memberPath` — plus the same `members` fixture.
  - In **Case H** (`checkout` 2-step), baseline required `0` selection items (only `journeyId` + `conditionAssumptions`). Experimental required **4** `Command` items (`4` fields) plus the same `conditionAssumptions`.
  - In **Case A** (equivalent 3-move walk), baseline required `0` selection items; experimental required **3** `Command` items (`3` fields).
  - Crucially, the caller did **not** have to supply `fromExit` continuations (Case B, Case H), `CompositionTransition` retention semantics (Case C), or `ConditionalTransitionSet` branch choices (Case H — only the `Command` plus existing `Condition` premises).
- **New friction introduced:** If callers do *not* want to author step-by-step `Command` lists (and want high-level objectives like `"rename notes"`), something must still supply the missing scoping or intermediate actions (as Case J's naive probe demonstrated).

---

## 5. Completion Semantics: Normative UJG vs. Journey Mesh Policy

The spike separates four concepts that the current pipeline partially bundles together:

1. **Selection fulfillment:** the caller's selection list is exhausted and no further intentional action is requested (`resolve()` returns `kind: "fulfilled"`).
2. **Observation:** a `State` checkpoint is emitted/performed (still subject to `unverifiedRetention` in `replay.ts:598` — presence alone does not prove stay continuity — and `awaitsMember` in `instruction.ts:24`).
3. **Evaluation:** `ObservableCondition` witnesses (`replay.ts:299-301`), fixture `memberWitnesses` (`replay.ts:572`), check providers (`compile.ts:131`), `Effect` verification, and downstream observer verdicts.
4. **Lifecycle completion:** whether Graph-level obligations remain (`required` exit continuation vs. `constraint` active invocation in `graph/kernel.ts:118-127`, `replay.ts:245-257, 567`).

Checking each current rule against the pinned UJG ED specs (`f5753905b1670fea667caded85dd304668841b4c`):

| Rule / behavior in Journey Mesh | Source location | Classification | Basis in pinned spec (`f5753905b1670f`) |
| --- | --- | --- | --- |
| `subjourneys` implies no order, priority, sync, or joint completion | `graph/configuration.ts`, `scenario/scheduling.ts` | **Normative UJG** | `graph/index.md:87` |
| Graph describes possible movement; does not define scheduling/execution | — | **Normative UJG** | `graph/index.md:7` |
| `fromExit` parent `Transition` is taken when child reaches exit (deferred while retained composite is suspended by active invocation; discarded on cancellation) | `graph/candidates.ts:67-68`, `graph/kernel.ts:99, 111-116` | **Normative UJG** (immediate consequence) | `graph/index.md:107-109, 345` |
| Invoked Journey must declare an exit; source suspended; reaching own exit resumes source; leaving either cancels | `graph/model.ts:51`, `graph/invocation.ts`, `graph/lifecycle.ts` | **Normative UJG** | `graph/index.md:335-371` |
| **Refusing to end a walk/proposal while an invocation is active** (`constraint` blocker — e.g. open-dialog observation test) | `graph/kernel.ts:119-121`, `resolve.ts:198-201`, `replay.ts:255-256, 567` | **Journey Mesh policy** | `graph/index.md:327-373` specifies how invocations suspend/complete/cancel if continued, and never forbids a trace or test from ending while an invocation is active. |
| **Cross-session `assertNothingPending`** (active invocation or pending continuation in session A blocks `open`/`arrive`/`move` in session B) | `replay.ts:246-257, 407-415` | **Journey Mesh policy** | `graph/index.md` defines no cross-session blocking rule. |
| Refusing concurrent pending `fromExit` continuations at two sources | `graph/kernel.ts:111-115` | **Journey Mesh binding limit** | `graph/index.md` defines no ordering when ending an invocation releases two retained composites simultaneously. |
| Refusing `leavesSuspendedSource` unless departure cancels what suspends it (e.g. `CompositionTransition` replacing a suspended sibling) | `graph/kernel.ts:76-82` | **Journey Mesh binding limit** (stricter than spec) | `graph/index.md:367, 405` state leaving/replacing a suspended source cancels its invocation (and nested invocations). |
| `occurrenceOnce`, `roundRobin`, `incomingCrossings`, `resolutionState` cycle error, `quiescent` Step endpoint | `scenario/resolve.ts`, `progression.ts`, `scheduling.ts` | **Journey Mesh policy** | `scenario/index.md:84-95` states each Step follows completion of its predecessor without defining quiescence or automatic progression. |
| Forbidding re-entry / re-experiencing a retained already-experienced Step subject or reopening a session | `resolve.ts:312, 323`, `replay.ts:314-316, 358-360` | **Journey Mesh policy** | `scenario/index.md:91-93, 159-162` explicitly allow repeated subjects without requiring a Graph transition between them. |
| `childEntry` choosing a Journey's sole entry when `defaultEntry` is omitted | `graph/scope.ts:36` | **Journey Mesh policy** (documented in code) | `graph/index.md:555-559` uses only `defaultEntry`; otherwise leaves selection unresolved. |
| Guarded transition eligible only when Condition holds; `ConditionalTransitionSet` as branch alternatives; Scenario `conditions` describe intended circumstances (not runtime satisfaction) | `modules/condition.ts`, `planner/conditions.ts` | **Normative UJG** (runtime assumption checks and rejecting unrelated conflicted sets at `replay.ts:471` are binding policy choices) | `condition/index.md:46-48, 126-128, 183-191`; `scenario/index.md:100-108` |
| Requiring every `ObservableCondition` and fixture `MemberRequirement` to be witnessed before proposal ends | `replay.ts:299-301, 572` | **Journey Mesh policy** | `scenario/index.md:117-119` leaves evaluation and establishment outside the Scenario module. |

**Implication for Case D (open-dialog test):** Separating `fulfilled` (selection fulfillment) from `lifecycleBlocker` (active `constraint` invocation) aligns with UJG Graph. Current `replay.ts:567` rejects ending while an invocation is active strictly because of Journey Mesh's global completion-blocker policy, not because UJG forbids observing an open dialog and stopping.

---

## 6. Neutral Comparative Measurements (`spike.md` §12)

**Provenance legend:** plain integer = **directly measured** via wrapper/counter; `*` = **inferred** deterministically from unchanged `graph/kernel.ts:135, 145-146` or `scheduling.ts:36-37` (not intercepted inside private ESM bindings); `≤` = **upper bound** (e.g. `assertNoConflict` short-circuiting on first conflict, or unlimited candidates eagerly applied by `outcomes()` when `structure.arrivals` is non-empty).

**Reproduce:**
```sh
PRINT_SPIKE_METRICS=1 pnpm --filter @journey-mesh/model-ujg exec node --import tsx --test test/spike/baseline.test.ts test/spike/intent.test.ts
```

### 6.1 Equivalent-Work Comparisons (Isolating Pure Overhead on Unchanged `KernelView`)

| Case (identical move sequence) | Side | Caller input (items / fields) | Opt. moves | Distinct configs (resolve) | Cand. evals (resolve) | Lifecycle calcs (resolve) | Eager arrival applies | Non-empty sched. calls | Conflict checks | Replay takes | Replay distinct configs / cand. evals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A (`[a1, b1, a2]`)** | Baseline (`walk`) | 0 / 0 | 3 | 4 | 5* | 5* | ≤0 | 3 | 2* | n/a (walk-only) | n/a |
| **A (`[a1, b1, a2]`)** | Exp (`Command`) | 3 / 3 | 3 | 4 | 5* | 5* | ≤0 | 0 | 0 | 3 | 4 / 5* |
| **A (`[a1, a2]`)** | Baseline (`walk`, `subject=j:a`)† | 0 / 0 | 2 | 3 | 5* | 5* | ≤0 | 2 | 0* | n/a (walk-only) | n/a |
| **A (`[a1, a2]`)** | Exp (`Command`) | 2 / 2 | 2 | 3 | 5* | 5* | ≤0 | 0 | 0 | 2 | 3 / 5* |
| **E (`rename`, full, 6 moves)** | Baseline (`scenario`) | 0 / 0 (+fixture) | 6 | 7 | 18* | 18* | ≤18 | 4‡ | 0*‡ | 6 | 7 / 18* |
| **E (`rename`, full, 6 moves)** | Exp (`Command` + `member`) | 5 / 4 (+fixture) | 6 | 7 | 18* | 18* | ≤18 | 0 | 0 | 6 | 7 / 18* |
| **H (`checkout` 2-step, 6 moves)** | Baseline (`scenario`) | 0 / 0 (+assump.) | 4 | 7 | 10* | 10* | ≤0 | 4‡ | 0*‡ | 6 | 7 / 10* |
| **H (`checkout` 2-step, 6 moves)** | Exp (`Command`) | 4 / 4 (+assump.) | 4 | 7 | 10* | 10* | ≤0 | 0 | 0 | 6 | 7 / 10* |

*† `subject=urn:j:a` is possible in direct `walk()` calls only; UJG `Scenario` `Step.subject` cannot name a single `Journey`.*
*‡ Measured by running `walk()` with `instrumentPolicies()` on the exact same opened configuration, context, and requirements, asserting identical move sequences (because `scenarioResolver` binds `policyFunctions` privately).*

**Observation:** On equivalent work with unchanged `KernelView` and `replay()`, candidate evaluations, lifecycle calculations, eager arrival applies, and replay operations are **100% identical** (`5*` vs `5*`, `18*` vs `18*`, `10*` vs `10*`). Only scheduling calls and pairwise conflict checks drop to zero.

### 6.2 Less-or-Different-Work Comparisons (Compared Against Baseline Page `walk()` of 3 Moves)

| Case | Caller input (items / fields) | Opt. / unrelated moves | Distinct configs (resolve) | Cand. evals (resolve) | Lifecycle calcs (resolve) | Eager arrival applies | Non-empty sched. / conflicts | Replay takes (configs / evals) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline `A/D` (`page`) | 0 / 0 | 3 / 1 (for A) or 3 (for D) | 4 | 5* | 5* | ≤0 | 3 / 2* | n/a |
| Exp `A (want A only)` | 2 / 2 | 2 / 0 | 3 | **5*** | **5*** | ≤0 | 0 / 0 | 2 (3 / 5*) |
| Exp `A (stop after a1)` | 1 / 1 | 1 / 0 | 2 | 4* | 4* | ≤0 | 0 / 0 | 1 (2 / 4*) |
| Exp `A (want B only)` | 1 / 1 | 1 / 0 | 2 | 3* | 3* | ≤0 | 0 / 0 | 1 (2 / 3*) |
| Exp `D (observe, active moves)` | 0 / 0 | 0 / 0 | 1 | 2* | 2* | ≤0 | 0 / 0 | 0 (1 / 2*) |
| Exp `J (probe → rename)`§ | 1 / 1 | 5 / 0 | 6 | 16* | 16* | ≤16 | 0 / 0 | n/a |

*§ Stops at `urn:c:rename` (5 moves, omitting `urn:c:submit`); `findUniquePath` probe stats: `popped = 6`, `generated = 5` (directly measured).*

**Observation:** Even when performing *fewer* moves (`A (want A only)`: 2 vs. 3 moves, 3 vs. 4 distinct configs), inferred candidate evaluations and lifecycle calculations stay at **`5*` vs. `5*`** because eager `evaluate()` still evaluates idle `urn:j:b`'s `urn:t:b1` at `(a0, b0)`, `(a1, b0)`, and `(a2, b0)` (2 + 2 + 1 = 5).

### 6.3 Baseline-Blocked Cases (No Equivalent Baseline Run)

| Case | Baseline failure (before throwing) | Exp. level (items / fields) | Exp. opt. (+ req.) moves | Exp. distinct configs (resolve) | Exp. cand. / lifecycle | Exp. eager applies | Replay takes (configs / evals) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **B (`a-leave`)** | `Unresolved schedule` (1 cfg, 2* evals, 1 sched, ≤1 conflict) | `Command` (1 / 1) | 1 (+1 req) | 3 | 4* / 4* | ≤0 | 2 (3 / 4*) |
| **B (`a-pre → leave`)** | `Unresolved schedule` (2 cfgs, 4* evals, 2 sched, ≤2 conflicts) | `Command` (2 / 2) | 2 (+1 req) | 4 | 6* / 6* | ≤0 | 3 (4 / 6*) |
| **C (`a-nav`)** | `Unresolved schedule` (1 cfg, 2* evals, 1 sched, ≤1 conflict) | `Command` (1 / 1) | 1 (+0 req) | 2 | 4* / 4* | ≤0 | 1 (2 / 4*) |
| **E (`+Preview/Download/Search`)** | `Unresolved branch` (`download`, `open-options`) | `Command` + `member` (5 / 4) | 6 (+0 req) | **8** | **34*** / **34*** | **≤34** | 6 (7 / 30*) |
| **E (extended, explicit transitions)** | *(same)* | `explicit-transition` (6 / 8) | 6 (+0 req) | 7 | 30* / 30* | ≤30 | 6 (7 / 30*) |
| **F (`loop 3×`)** | `Cycle: loop-back` (6 cfgs, 8* evals, 5 sched, 2* conflicts) | `Command` (3 / 3) | 3 (+0 req) | 4 | 8* / 8* | ≤0 | 3 (4 / 8*) |
| **F (`self 2×`)** | `Cycle: a-self` (5 cfgs, 7* evals, 4 sched, 2* conflicts) | `Command` (2 / 2) | 2 (+0 req) | 3 | 6* / 6* | ≤0 | 2 (3 / 6*) |

**Observation on extended Case E:** Adding 3 unrelated affordances (`Preview`, `Download`, `Search`) causes zero change in the selected 6 moves, yet raises inferred candidate/lifecycle evaluations from `18*` to `30*` (`+67%`) on explicit transitions (purely from eager `evaluate()`), and to `34*` (`+89%`, `8` distinct configs instead of `7`) when `{ kind: "member" }` calls `memberPath` with the full `urn:s:frame` subject (switching to explicit transitions without `{ kind: "member" }` returns `distinctConfigs` to `7` and `candEvals` to `30*`).

### 6.4 Baseline Staged Acquisition Preview (Case I — Input to Step 4 Decision)

| Case | Whole-path runs | Moves per stage | Total distinct configs (resolve) | Total cand. / lifecycle (resolve) | Total eager arrival applies | Total non-empty sched. / conflicts‡ | Total replay takes | Total replay configs / cand. evals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **I (`rename-files`, 4 stages)** | 4 | `0, 2, 4, 6` | 15 | 36* / 36* | ≤32 | 10 / 0* | 12 | 15 / 36* |

Combined with the `replay()` kernel (`15` configs, `36*` evals — verified not shared via `WeakMap` even in `compile.ts`), resolving a 6-move path across 3 frontiers currently performs `30` distinct configuration evaluations, `72*` inferred candidate/lifecycle evaluations, and `12` replay `take()` operations (plus `3` `noContinuation()` prefix checks).

### 6.5 LOC & Runtime Representations Breakdown

> **Feature-parity caveat:** Do not compare prototype LOC directly with production LOC without accounting for scope. `test/spike/resolver.ts` omits `Scenario` policy slot validation (`validateScenarioPolicies`), `omitted` evidence formatting, multi-session re-entry error checks in `runScenarioIntent`, and `Resolver` `bind()` — while also including ~62 raw lines duplicating private production helpers (`locatorsOf`, `arrivalOf`, `undecided`, `rootFor`) that could not be imported without editing `src/`, plus the 73-line standalone Case J BFS probe.

| Group / File (`packages/model-ujg/`) | Raw LOC | Code LOC (non-blank, non-comment) |
| --- | --- | --- |
| `src/planner/resolvers/scenario/resolve.ts` | 356 | 290 |
| `src/planner/resolvers/scenario/progression.ts` | 89 | 58 |
| `src/planner/resolvers/scenario/scheduling.ts` | 40 | 28 |
| `src/planner/resolvers/scenario/members.ts` | 16 | 11 |
| **Subtotal: baseline `scenario/` resolver** | **501** | **387** |
| `src/graph/footprint.ts` | 48 | 36 |
| `src/planner/frontier.ts` | 74 | 43 |
| `src/planner/history.ts` | 79 | 55 |
| `src/planner/members.ts` | 106 | 76 |
| `src/planner/search.ts` | 27 | 23 |
| `src/planner/kernel.ts` | 94 | 78 |
| `src/planner/authority.ts` | 83 | 51 |
| `src/planner/replay.ts` | 644 | 542 |
| **Subtotal: major `graph/*.ts` (8 files measured by `countLoc`)** | **1,329** | **943** |
| *— remaining 6 small `graph/*.ts` (`arrivals` 64, `edges` 59, `footprint` 48 [also listed above], `identity` 17, `model` 56, `position` 57)* | *301* | *(not split)* |
| **Subtotal: all 14 `graph/*.ts` files (unique, via `wc -l`)** | **1,630** | *(not split)* |
| `test/spike/resolver.ts` (all sections combined) | 460 | 397 |
| *— imports, types & constants (L1–93)* | *93* | — |
| *— helpers + core `resolve*` (L95–264; incl. ~45 duplicating private `src/` helpers)* | *170* | — |
| *— `runFrom` / `runIntent` / `rootFor` / `runScenarioIntent` (L266–386; incl. 17 duplicating `rootFor`)* | *121* | — |
| *— standalone Case J `findUniquePath` probe + types (L388–460)* | *73* | — |
| `test/spike/measure.ts` (harness only) | 235 | 200 |
| `test/spike/fixtures.ts` (fixtures only) | 343 | 300 |
| `test/spike/baseline.test.ts` + `intent.test.ts` (tests) | 1,043 | — |

**Key LOC observation:** The policy code specific to automatic progression/scheduling (`progression.ts` 58 code + `scheduling.ts` 28 code + `conflicts`/`continuationWrites` in `footprint.ts` ~30 code + `resolutionState`/`optionalMove`/`validateProgressionSelection`/`selectScheduled` in `resolve.ts` ~75 code ≈ **~190 code LOC**) is small compared to `replay.ts` (**542 code LOC**) and `graph/` (**1,630 raw LOC** total). Replacing the resolver while keeping the same `ScenarioAuthority` / `replay()` contract yields a modest LOC reduction (~100 code LOC once private helpers are shared and the Case J probe is excluded), because `resolver.ts` still pays for `conditionSetClosure`, `narrowByRequirements`, `resolveMember`, the 5-way `ResolutionOutcome`, and the `ScenarioAuthority` bridge. (The original plan estimated `findUniquePath` at ~20–25 lines; the actual implementation including required-continuation draining, types, and `ProbeStats` is **73 raw lines**.)

**Runtime representations involved:**
- *Baseline `scenarioResolver` + `replay`:* `Configuration`, `Evaluation`, `GraphCandidate`, `Candidate`, `Lifecycle`, `Footprint`, `TakenMove`, `Progress`, `IncomingCrossing`, `WalkPoint`, `resolutionState` string, `EligibilityResult`, `MemberRequirement`, `CurrentRequirement`, `Frontier`, `PathProposal`, `Replayer`/`Session`, `ResolvedMove`, `Instruction`, `ResolutionHistory`.
- *Dropped in experimental `resolve()`:* `Footprint`, `TakenMove` (policy history), `Progress`, `IncomingCrossing`, `WalkPoint`, `resolutionState` string.
- *Added in experimental `resolver.ts`:* `ActionMatch`, `Selection`, `ResolveOptions`, `ResolutionOutcome` (`InvalidCode`), `TakenStep`, `RunResult`, `ScenarioRunResult`, and (for Case J probe only) `ProbeStats`, `UniquePathResult`, plus the path-prefix BFS queue node (`{ configuration, subject, path, visited }`).

---

## 7. Preliminary Abstraction Classifications (`spike.md` §10)

> **Preliminary only:** Classifications for `Frontier`, `ResolutionHistory`, and `PathProposal` await Step 4 (deferred realization) for direct evidence, and `Evaluation` / `GraphCandidate` reflect unchanged `graph/kernel.ts` (no on-demand backend tested yet).

| Abstraction / mechanism | Observed repo consumers (`src/` + notable `test/`) | Preliminary classification | Notes |
| --- | --- | --- | --- |
| `occurrenceOnce` | `scenario/progression.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Not needed once selection is explicit; also blocks intentional repetition and observation-only runs. |
| `roundRobin` | `scenario/scheduling.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Not needed when one intentional progression is selected at a time. |
| `Progression` and `Scheduling` | `scenario/progression.ts`, `scenario/scheduling.ts`, `scenario/resolve.ts` (no external `src/` callers) | **Necessary for a particular exploration policy** | Only the `scenario` resolver implements them; `packages/focus` does not use them. |
| `Footprint` (`footprint.ts`) | `graph/lifecycle.ts` uses `subtree` & `continuationWrites`; `graph/kernel.ts` (`footprintOf`); `planner/kernel.ts` (`KernelView.footprint`); `extension.ts` (re-export); `scenario/scheduling.ts` (`conflicts`); `test/support/configurations.ts`. **Zero** callers in `packages/focus/src`. | **Split: `subtree` = Semantically necessary; `conflicts` / `continuationWrites` / `Footprint` = Necessary for a particular exploration policy** | Do not delete `subtree` (`lifecycle.ts` relies on it for `writes`). `conflicts` and `continuationWrites` serve only `roundRobin`'s conflict check (plus `extension.ts` public type export). |
| Incoming-crossing history (`incomingCrossings`) | `scenario/progression.ts`, `scenario/resolve.ts` | **Necessary for a particular exploration policy** | Exists only to suppress immediate `AdjacentTransition` ping-pong under `occurrenceOnce`. |
| Resolution cycle detection (`resolutionState`) | `scenario/resolve.ts:270-282` (separate from `configurationKey` in `graph/identity.ts`, used by `members.ts`, `focus/src/search.ts`, and `findUniquePath`) | **Necessary for a particular exploration policy** | Policy-state hashing disappears; however, **search-level** cycle avoidance (`configurationKey` in `memberPath` / `focus` / `findUniquePath`) remains necessary whenever a resolver searches for a target. |
| Quiescent endpoint (`"quiescent"`) | `scenario/resolve.ts:49, 173`; string assertions in `test/scenario-resolver.test.ts`, `test/walk.test.ts`, `packages/host/test/{execute,model-extensions}.test.ts`, `packages/host/test/fixtures/model.mjs` | **Necessary for a particular exploration policy** | `replay()` does not require it. Does not represent completion of an observation-only or partial experience. |
| `GraphCandidate` | `graph/{candidates,kernel,invocation,movement,lifecycle}.ts`, `planner/{kernel,instructions,support}.ts`, `modules/condition.ts` | **Semantically necessary** (as structured move descriptor; whether *all* candidates must be materialized eagerly is separate) | Cleanly decouples candidate identity from Graph edges. |
| `Evaluation` | `graph/kernel.ts` (consumed by `planner/kernel.ts` and `test/support/graph.ts`) | **Inconclusive** (currently caches eager whole-configuration evaluation) | Works unchanged, but causes 0% evaluation reduction on equivalent work and `18* → 30*` growth on extended Case E. Kept separate from Step 2. |
| `Configuration` | `graph/*`, `planner/*`, `extension.ts`, `packages/focus/src/search.ts` | **Semantically necessary** (tentatively sufficient; Step 4 will test `Configuration.structure` immutability on continuation) | Already captures co-presence, nested scopes, invocations, and scoped members without requiring a new Node/Frame engine in Steps 1–2. |
| `Frontier` (`frontierOf`, `movementFrontier`) | `planner/{frontier,resolver,replay}.ts`, `compile.ts`, `acquisition.ts`, `plugin.ts`, `extension.ts`, `packages/plugin/src/materialisation.ts`, `packages/host/src/{compile,materialisation/materialise}.ts`, `test/support/resolvers.ts` | **Semantically necessary (as missing-evidence concept); global `frontierOf` ordering is Necessary because of the current integration contract** *(pending Step 4)* | Local missing concrete information is inherent to UJG `StateCollection` / `EntrySelector`; global `arrivalOf` blocking unrelated siblings is a `frontier.ts` / `replay.ts` contract choice. |
| `ResolutionHistory` (`noContinuation`) | `planner/history.ts`, `planner/replay.ts`, `compile.ts`, `plugin.ts` (opaque `history` in `ResolvedPath` / `packages/host/src/materialisation/materialise.ts`) | **Necessary because of the current integration contract** *(pending Step 4)* | Exists solely to verify prefix continuity across stateless whole-path re-resolutions (and to compute the `resolution` digest in `compile.ts:154`). |
| `PathProposal` | `planner/{resolver,replay}.ts`, `compile.ts`, `extension.ts`, `scenario/resolve.ts`, `packages/focus/src/invocations.ts`, `test/support/resolvers.ts` | **Necessary because of the current integration contract** *(pending Step 4)* | Required because `replay()` validates whole-path proposals from empty sessions (and `focus/invocations` emits multiple proposals). |
| `SemanticKernel` | `planner/{kernel,replay}.ts`, `compile.ts`, `test/support/configurations.ts` | **Necessary because of the current integration contract** (internal trust boundary separating `KernelView` from `take`/`denialFor`/`observableLeaves`) | Tiny (94 raw / 78 code LOC including `createKernel` and `KernelView`). Not driven by `occurrenceOnce`/`roundRobin`. |

---

## 8. Preliminary Assessment of Hypotheses (H1–H5)

- **H1 — Co-presence does not require scheduling:** *Tentatively supported* for explicit transition/action selection (Cases A–F, H succeeded with 0 scheduling calls and 0 conflict checks while preserving co-present siblings and `CompositionTransition` semantics). *Caveat:* unscoped higher-level objective search (Case J) re-introduces sibling interleaving unless scoped or constrained.
- **H2 — Selection substantially simplifies resolution:** *Mixed / nuanced.* It cleanly eliminates artificial scheduling-conflict and cycle failures and removes ~190 code LOC of policy machinery (`progression.ts`, `scheduling.ts`, `conflicts`, `resolutionState`). However, on equivalent work with unchanged `KernelView` and `replay()`, it produces **zero** reduction in candidate evaluations, lifecycle calculations, or replay work, leaves `replay.ts` (542 code LOC) and `graph/` (1,630 raw LOC) untouched, and transfers step-selection responsibility to the caller (plus `resolver.ts` itself is 397 code LOC including the bridge, duplicated private helpers, and Case J probe).
- **H3 — Completion is independent of quiescence:** *Supported* semantically (Cases A partial, D, and pinned `graph/index.md` / `scenario/index.md`). However, **Journey Mesh's current `replay.ts`** still imposes three non-quiescence end-of-proposal gates: `assertNothingPending` (active invocation + cross-session blockers), `ObservableCondition` witnessing, and fixture `memberWitnesses`.
- **H4 — Acquisition is deferred resolution:** *Not yet tested* (gated on Step 4; baseline Case I preview confirms 4 whole-path resolutions and 12 replay `take()` operations, plus global `arrivalOf` blocking an unrelated sibling).
- **H5 — Existing Graph semantics may be sufficient:** *Tentatively supported* for single-step and multi-Step intentional progression (Cases A–H and J ran with **zero** edits to `graph/`). Two concrete caveats were observed: eager `evaluate()` grows candidate evaluations with unrelated affordances (`18* → 30*`), and `leavesSuspendedSource` (`graph/kernel.ts:76-82`) is stricter than `graph/index.md:405`. Step 4 will test whether `Configuration.structure` immutability and `createKernel()`'s lifetime capture of `representation` prevent local continuation.
- **Node–Reference–Frame redesign:** Nothing observed in Steps 1–2 establishes that a Node–Reference–Frame engine is necessary; simplifying progression and clarifying completion/continuation contracts are far smaller levers and remain untested at Step 4.

---

## 9. Verification & Isolation Audit

### 9.1 Verification Results (in `../journey-mesh-spike`)

| Command | Result | Notes |
| --- | --- | --- |
| `pnpm build` | **PASS** (exit 0) | `tsc -b` + `apps/report-renderer` Vite build. |
| `pnpm typecheck` | **PASS** (exit 0) | All 42 workspace projects including `typecheck:test` (after adding an explicit type annotation on one array literal in `test/spike/intent.test.ts:197`). |
| `pnpm lint` | **PASS** (exit 0) | Re-run after the `intent.test.ts` type-annotation edit: 0 architecture/complexity violations; 33 pre-existing advisory warnings. |
| `pnpm --filter @journey-mesh/model-ujg test` | **PASS** (exit 0) | `489/489` passed (`471` existing + `18` spike tests). |
| `pnpm test` (workspace-wide) | `9/9` script tests + 41/42 packages **PASS**; 1 pre-existing failure in `@journey-mesh/example-nextcloud-filesharing` (`16/17`) | Pre-existing on `36a2632`: `test/architecture.test.ts` reports `examples/nextcloud-filesharing/generated/ios-recipient-sharing.ujg.yamlld is outdated, because the policy of executor web-ios changed` (commit `36a2632` modified `packages/executor-playwright/src/materialisation/policy.ts` and updated only `native-recipient-sharing`, not `ios-recipient-sharing`). Confirmed independently on the untouched main workspace. |
| `pnpm -r --no-bail --filter '!@journey-mesh/example-nextcloud-filesharing' --if-present run test` | **PASS** (exit 0) | All 41 of 41 other workspace projects passed (including `@journey-mesh/model-ujg` `489/489` and `@journey-mesh/focus` `50/50`). |

### 9.2 Isolation Audit

`git -C ../journey-mesh-spike status --short --untracked-files=all` (branch `spike/intent-driven-resolution` at `36a2632`):
```text
?? packages/model-ujg/test/spike/baseline.test.ts
?? packages/model-ujg/test/spike/fixtures.ts
?? packages/model-ujg/test/spike/intent.test.ts
?? packages/model-ujg/test/spike/measure.ts
?? packages/model-ujg/test/spike/resolver.ts
?? spike-report.md
?? spike.md
```

`git -C ../journey-mesh-spike diff --stat 36a2632`: empty (zero tracked files modified; zero edits under `packages/*/src/` or `docs/`).

Main workspace `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh` (`git status --short --untracked-files=all`, branch `refactor/ujg-integration` at `36a2632`):
```text
?? spike.md
```

---

## 10. Intermediate Review Gate & Recommendation

**Stopping here per the approved plan. Steps 4–6 have not been started.**

### Recommended Next Step

1. **Approve Step 4 (minimal deferred realization experiment — Case I):** *Justified.*
   - The biggest unmeasured cost still sitting in the pipeline is stateless whole-path re-resolution (`4` full runs, `12` replay takes, `72*` combined inferred evaluations, `≤32` eager arrival applies on `rename-files`), plus global `arrivalOf` blocking an unrelated sibling.
   - H4 and the exact classifications of `Frontier`, `ResolutionHistory`, and `PathProposal` cannot be concluded honestly without testing a tiny incremental `Configuration` + `createKernel(model, nextRepresentation)` continuation adapter (and verifying every intermediate refinement boundary, not only final `replay()`).
2. **Keep Step 5 (isolated on-demand Graph evaluation probe) deferred until after Step 4:**
   - The `18* → 30*` (`+67%`) eager evaluation increase on extended Case E and the `5*` vs `5*` result on Case A make it a real, distinct finding — but it should only be investigated separately if runtime evaluation cost on larger pages matters, and never by silently duplicating `graph/kernel.ts` validation.
3. **Do not add generalized search machinery in Step 5** unless a concrete requirement demands unscoped objective-level resolution across co-present siblings; Case J showed clearly that structural path ambiguity and intention ambiguity differ.
4. **Alternative if you want to stop the experiment earlier:** skip Steps 4–5 and jump directly to Step 6 to finalize the report with H4 explicitly marked `Inconclusive`.
