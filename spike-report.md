# Architectural Spike Report — Intent-driven Journey Resolution

> **Status: Intermediate Checkpoint (Steps 1–4 complete; Steps 5–6 pending review).**
> This report documents baseline characterization, the minimal intent-driven progression experiment, neutral measurements, completion-semantics analysis, the minimal Step 4 deferred realization experiment (Case I), updated abstraction classifications, and updated hypothesis assessments. **Step 5 (optional on-demand Graph evaluation probe) has not been started, and no final A / B / C / D decision gate is declared here.**

---

## 1. Provenance & Scope

- **Spike specification:** `spike.md` (copied into this isolated worktree).
- **Baseline commit:** `36a2632` (`refactor/ujg-integration`, `"checkpoint 4"`), per explicit approval to use the latest commit.
- **Equivalence to `21d869e`:** Verified `git diff --stat 21d869e..36a2632` is empty across `packages/model-ujg/src/graph/`, `packages/model-ujg/src/planner/`, `packages/model-ujg/src/compile.ts`, `packages/model-ujg/src/acquisition.ts`, and `packages/model-ujg/test/fixtures/ed/semantics/`. (Commits `1a38363` and `36a2632` changed only lowering/observability, generated materialisations, Playwright materialisation, and tests.)
- **Pinned UJG specification revision:** `f5753905b1670fea667caded85dd304668841b4c` (matches `packages/model-ujg/src/versions/ed/terms.ts:3`). The three normative documents referenced in `spike.md` §3 (`specs/ed/graph/index.md`, `specs/ed/modules/scenario/index.md`, `specs/ed/modules/condition/index.md`) were fetched at that exact commit and read directly; all normative citations below refer to those line numbers.
- **Isolation:** Separate sibling git worktree `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh-spike` on branch `spike/intent-driven-resolution` (Step 3 checkpoint committed at `0dae5e7` `"checkpoint 1"` directly on top of `36a2632`; Step 4 changes remain uncommitted on top of `0dae5e7`). **Zero files under `packages/*/src/` or `docs/` were modified relative to `36a2632`.** All experimental code resides in `packages/model-ujg/test/spike/`:
  - `resolver.ts` (466 raw / 402 code LOC; updated from 460 / 397 in Step 3 for the pre-Step-4 `runFrom()`/`resolveMember()` fix)
  - `continue.ts` (390 raw / 342 code LOC; added in Step 4)
  - `measure.ts` (235 raw / 200 code LOC)
  - `fixtures.ts` (399 raw / 352 code LOC; updated from 343 / 300 in Step 3 for Step 4 fixtures)
  - `baseline.test.ts` (339 raw LOC)
  - `intent.test.ts` (746 raw LOC; updated from 704 in Step 3 with the `resolveMember()` regression test)
  - `deferred.test.ts` (896 raw LOC; added in Step 4)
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

All 19 Steps 1–3 tests (`8` baseline, `11` intent/probe including the pre-Step-4 `resolveMember()` regression test) pass, and every accepted proposal with no open invocation is independently replayed through unchanged `replay()` (with `ScenarioAuthority` whenever a `Scenario` is declared).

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

### 3.5 Pre-Step-4 Correctness Fix (`resolveMember()` / `runFrom()`)

Before running Step 4, one sequencing bug in `test/spike/resolver.ts` was fixed:
- When a `{ kind: "member" }` selection was already satisfied (for example `rename-files` with `focused = "Rename"`, or empty `requirements`), `resolveMember()` returned `{ kind: "fulfilled", configuration }` and `runFrom()` terminated the entire selection sequence, skipping trailing selections. `runFrom()` now advances `index++` whenever `outcome.kind === "fulfilled" && index < selections.length` (the trailing implicit `{ kind: "observe" }` still finishes the run).
- `resolveMember()` was also tightened (and shortened by 5 lines net) to pick the outermost unsatisfied active `currentRequirements()` stay first, then emit an `arrival` frontier only for the outermost unidentified `StateCollection` stay in that stay's `ancestry()` (matching `scopeOf()` in `graph/position.ts:43-45`). This stops unrelated sibling unidentified arrivals — and unvisited inner stays nested beneath an unsatisfied outer stay — from blocking `{ kind: "member" }`.
- **Regression test (`intent.test.ts`):** confirms isolated `resolve()` returns `fulfilled` on `withSelection(withMenu(withFiles(), "notes", "Rename"))` after `open-options`, while `runScenarioIntent()` proceeds through `urn:t:rename` and `urn:t:submit` (4 moves, verified by `replay()`), and confirms `{ kind: "member" }` with empty requirements advances to `urn:c:a1` on `scheduleModel`.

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

### 6.5 LOC & Runtime Representations Breakdown (Steps 1–3; Step 4 in §7.3)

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
| `test/spike/resolver.ts` (all sections combined; Step 3: 460 / 397) | 466 | 402 |
| *— imports, types & constants (L1–93)* | *93* | — |
| *— helpers + core `resolve*` (L95–266; incl. `ancestry`-scoped `arrival` & `locatorsOf`)* | *172* | — |
| *— `runFrom` / `runIntent` / `rootFor` / `runScenarioIntent` (L268–392; incl. 17 duplicating `rootFor`)* | *125* | — |
| *— standalone Case J `findUniquePath` probe + types (L394–466)* | *73* | — |
| `test/spike/measure.ts` (harness only) | 235 | 200 |
| `test/spike/fixtures.ts` (fixtures only; Step 3: 343 / 300) | 399 | 352 |
| `test/spike/baseline.test.ts` + `intent.test.ts` (tests; Step 3: 1,043) | 1,085 | — |

**Key LOC observation:** The policy code specific to automatic progression/scheduling (`progression.ts` 58 code + `scheduling.ts` 28 code + `conflicts`/`continuationWrites` in `footprint.ts` ~30 code + `resolutionState`/`optionalMove`/`validateProgressionSelection`/`selectScheduled` in `resolve.ts` ~75 code ≈ **~190 code LOC**) is small compared to `replay.ts` (**542 code LOC**) and `graph/` (**1,630 raw LOC** total). Replacing the resolver while keeping the same `ScenarioAuthority` / `replay()` contract yields a modest LOC reduction (~100 code LOC once private helpers are shared and the Case J probe is excluded), because `resolver.ts` still pays for `conditionSetClosure`, `narrowByRequirements`, `resolveMember`, the 5-way `ResolutionOutcome`, and the `ScenarioAuthority` bridge. (The original plan estimated `findUniquePath` at ~20–25 lines; the actual implementation including required-continuation draining, types, and `ProbeStats` is **73 raw lines**.)

**Runtime representations involved:**
- *Baseline `scenarioResolver` + `replay`:* `Configuration`, `Evaluation`, `GraphCandidate`, `Candidate`, `Lifecycle`, `Footprint`, `TakenMove`, `Progress`, `IncomingCrossing`, `WalkPoint`, `resolutionState` string, `EligibilityResult`, `MemberRequirement`, `CurrentRequirement`, `Frontier`, `PathProposal`, `Replayer`/`Session`, `ResolvedMove`, `Instruction`, `ResolutionHistory`.
- *Dropped in experimental `resolve()`:* `Footprint`, `TakenMove` (policy history), `Progress`, `IncomingCrossing`, `WalkPoint`, `resolutionState` string.
- *Added in experimental `resolver.ts`:* `ActionMatch`, `Selection`, `ResolveOptions`, `ResolutionOutcome` (`InvalidCode`), `TakenStep`, `RunResult`, `ScenarioRunResult`, and (for Case J probe only) `ProbeStats`, `UniquePathResult`, plus the path-prefix BFS queue node (`{ configuration, subject, path, visited }`).

---

## 7. Step 4 — Minimal Deferred Realization Experiment (Case I)

### 7.1 Scope & Minimal Continuation Adapter (`test/spike/continue.ts`)

Step 4 keeps the experiment strictly scoped to currently supported incremental acquisition semantics (`entering`, `arrival`, `selection`, `objective`), with **zero** production changes, no alternative Graph kernel, no Node–Reference–Frame engine, no on-demand evaluation, and no mutable-collection or general-search expansion.

`test/spike/continue.ts` (390 raw / 342 code LOC) introduces:
- **`IncrementalState`:** keeps `{ configuration, representation, kernel }` paired so `configuration.structure` and `kernel.representation.structure` / `recognition` stay synchronized.
- **`refineConfiguration(model, state, frontier, nextInput, makeKernel)`:**
  1. Creates a fresh `nextKernel = makeKernel(nextInput)` (reusing `representationInformation()` / `concreteStructure()` / `recognitionInformation()`) and rejects `UjgCompileError` or non-empty `disagreements`.
  2. Checks monotonicity via `checkMonotonic()` (`canonicalJson` from `@journey-mesh/core`) across `structure.members`, `structure.movements`, `structure.arrivals`, `structure.selections`, and `recognition`: no previously established fact may be dropped or rewritten.
  3. Shallow-copies `before.journeys` and `before.composites` into fresh `Map`s (required because `sealed()` in `graph/configuration.ts:53-59` replaces `Map` prototypes with a closed map in place) and attaches `structure: nextRep.structure`.
  4. Enforces concrete progress for the requested `frontier` (`applyFrontierProgress` / `bindArrival`): non-empty destinations for `entering`; exactly 1 entry for `selection` (disallowed `EntrySelector` entries are already rejected by `concreteStructure()`); `status !== "unknown"` for `objective`; and for `arrival`, exactly 1 active unidentified waiting stay matching `(entry, vertex, scope)`, no already-bound descendant stay under `withinScope`, and exactly 1 supplied arrival member, bound via `withJourney()`.
  5. Rejects unsolicited `arrival` facts targeting any *other* currently unidentified active `StateCollection` stay (`findUnsolicitedArrival`), preventing silent divergence from a fresh `open()` / `apply()`.
  6. Seals the draft and runs `verifyRefinedConfiguration()` stay by stay (`next`, map sizes, exact `composites` equality, exact `journeys` fields except `bound.stayId`'s `member: undefined → bound.member`, occupied members checked against `complete` recognition, and `invokedFrom` → `invokingSource` parity), then verifies `refined.structure === nextKernel.representation.structure`.
- **`runIncremental(...)`:** calls `kernel.open(open)` **once**, drives `resolve()`, calls `acquire` + `refineConfiguration` on `{ kind: "missing" }`, and resumes directly from `(refined.configuration, nextKernel, index, subject)` without reopening or re-applying prior moves.
- **Separate test-only oracle (`runStageOracle` in `deferred.test.ts`):** for every intermediate `RefinementRecord`, opens a brand-new `createKernel(model, rec.nextInput)` from scratch, re-applies `rec.stepsBefore` via `kernel.apply()`, and asserts exact `Configuration` equality (`next`, `journeys`, `composites`) with `rec.after`, plus runs intermediate `replay()` and `noContinuation()` where `assertFrontier` permits.

### 7.2 Case-by-Case Results (`I1`–`I8`)

All 8 Step 4 tests in `packages/model-ujg/test/spike/deferred.test.ts` pass (`I1`–`I8`):

| Sub-case | Scenario / probe | Result | Key finding |
| --- | --- | --- | --- |
| **I1** | `rename-files.yamlld` across 4 stages (`{}` → `withFiles` → `withMenu` → `withSelection`), plus `focused = "Rename"` | **Pass.** `initialOpenCalls = 1`, `kernelCreations = 4`, `3` refinements (`entering → arrival → selection`), exact 6 moves (`notes`, `Rename`, `urn:e:rename-a`, `invocationReturn.position.member === "Rename"`, `sourceCurrent === true`). With `focused = "Rename"`, skips both `option-border` moves (4 moves) via the pre-Step-4 fix. | Intermediate `Configuration`s match the fresh `open/apply` oracle bit-for-bit at all 3 boundaries; `noContinuation` passes across all 3 intermediate `replay()` prefixes + final; final `replay()` matches baseline `ResolutionHistory` and `digestOf(history)` identically. |
| **I2** | `files-menu.yamlld` with real production `integrate()` (`readingOrder = ["urn:t:option-border"]`) | **Pass.** `3` `integrate()` calls, `initialOpenCalls = 1`, exact 6 moves (`urn:locator:notes-file`, `urn:e:rename`). Final `RepresentationInput`, `ResolutionHistory`, and `digestOf(history)` match baseline `acquire()` (`resolvePath` + `integrate`) and `source.references.resolution` identically. | `integrate()` works unchanged inside `acquire`. Note `integrate()` calls `representationInformation()` internally once per call (`acquisition.ts:129, 148`), so total `representationInformation` calls are `4 + 3 = 7` (matching raw baseline `7`, and `3` fewer than `resolveEdAcquisition`'s `10` because `compile.ts:112` is not called). |
| **I3** | `concrete-files.yamlld`: **(a)** `{ structure }` without recognition (`objective`); **(b)** `{}` nested composite `arrival → arrival` | **Pass.** **(a)** Hits `objective` on `files`, moves `a → b`, hits `objective` on `options(b)` (2 recognitions supplied; `options(a)`/`options(c)` never recognized; `before`/`after` occurrence trees identical, `bound = undefined`). **(b)** Hits `arrival(files)` (binds `a`; `scopeOf` of inner `urn:j:options` immediately becomes `optionsScope("a")`), moves `a → b`, hits `arrival(options(b))`, moves `delete → rename`, hits `selection(edit)`, runs `edit → submit`. `options(a)` and `options(c)` are never acquired. | Exposes two contract details: **(1)** at Stage 0 (`{}`), `replay()`'s `open()` immediately calls `observe()` (`replay.ts:352`), recording `urn:s:option` with `member: undefined` in `history` (still passes `noContinuation` and final `replay()`); **(2)** baseline `scenarioResolver` at Stage 1 (`files` bound to `a`) halts on `arrival(options(a))` before moving `a → b` because `frontierOf()` checks all active unidentified stays globally. |
| **I4** | Stale kernel (`concrete-files` `{ structure }` → `full`) | **Pass (demonstrated).** Sealing a fresh `Configuration` carrying updated `structure` while keeping the original `createKernel(model, { structure })` keeps returning `{ kind: "missing", frontier: { kind: "objective" } }` (`stale.representation.recognition.length === 0`). Pairing the exact same refined `Configuration` with `createKernel(model, full)` immediately progresses via `urn:t:row-border`. | Empirically confirms `createKernel()`'s lifetime capture of `representation` (`planner/kernel.ts:41-42`): a fresh `Configuration` alone is silently insufficient because `recognizedContext` / `currentRequirements` / `qualifyingDestinations` / `frontierOf` read `kernel.representation.recognition`. |
| **I5** | Unrelated unresolved sibling arrival: **(a)** plain move `urn:t:a1`; **(b)** sibling A `entering` while B unidentified; **(c)** `rename-files` + extra unidentified sibling `urn:collection:aside`; **(d)** `renameFilesExtended` unselected `urn:t:preview` | **Pass.** **(a)** `0` refinements; final `replay()` passes. **(b)** `1` refinement (`urn:collection:a` only, selects `a2`); final `replay()` passes with `urn:s:item-b` observed at `member: undefined`. **(c)** `3` refinements; `{ kind: "member" }` skips `aside`; final `replay()` passes. **(d)** `3` refinements; `urn:selector:preview` never requested. | In **(b)**, the fresh `open/apply` oracle matches `rec.after` and final `replay()` succeeds (`finishProposal()` does not call `frontierOf()`). **However**, passing the intermediate `entering` frontier proposal to unchanged `replay()` throws `ends at a entering frontier while arrival information of urn:collection:b ... is missing first` (`replay.ts:560`), and baseline `walk(..., subject = urn:j:a)` halts immediately with 0 moves. |
| **I6** | `invokedFrontierModel`: `pick` suspends `urn:s:home`, `choose` hits `entering` inside `urn:j:picker`, `confirm` returns | **Pass.** `1` refinement; `invokedFrom` and `invokingSource` (`id`, `vertexOccurrence`) are preserved identically; `confirm`'s `invocationReturn.source` matches the original suspended stay (`sourceCurrent === true`); oracle & final `replay()` pass. | Verified `scopeOf()` (`graph/position.ts:43-45`) uses `ancestry` (not `containment`), so an invoked Journey's `ConcreteScope` includes its caller and invoking edge (`[{ journey: "urn:j:host" }, { journey: "urn:j:picker", via: "urn:inv:pick" }]`). Lowering slices off the caller portion separately via `enclosingMembers(..., since)` (`graph/position.ts:40-41`). |
| **I7** | Direct `action` selecting `urn:t:option-border` (`forward`) at an unidentified `urn:j:options` stay | **Pass (limitation reproduced).** Returns `{ kind: "invalid", code: "unresolvable" }` (`Source member of urn:collection:options is unknown`), **not** `{ kind: "missing", frontier: arrival }`. | `graph/candidates.ts:71` attaches a plain `limit` string with `unknown: undefined` when `collection !== undefined && source.member === undefined`, so `movementFrontier()` cannot surface a structured `arrival` gap for a direct member transition. |
| **I8** | Rejection matrix (`refineConfiguration` + `verifyRefinedConfiguration`) | **Pass (all 21 negative checks rejected).** Dropped `structure.movements`; rewritten `recognition`; representation disagreement; no-progress at all 4 frontier kinds; empty `entering` destinations; empty `arrival`; ambiguous 2-member `arrival`; `0`, `2`, and disallowed (`urn:e:app`) `EntrySelector` entries; unsolicited `arrival` for sibling `b` during `entering` for `a`; already-bound descendant under unidentified `arrival` stay; tampered `next`, non-target `member`, `vertexOccurrence`, broken `invokedFrom`, tampered suspended host `vertexOccurrence`, and occupied member absent from complete recognition. | Individual boundary validation rejects every tested form of non-monotonicity, contradiction, ambiguity, scope corruption, or identity tampering without needing full replay. |

**Semantic vs. contract distinction for unrelated sibling arrivals (`I5`):** Under pinned `graph/index.md:87`, co-present `subjourneys` are independent and `ConcreteScope` of sibling A does not contain sibling B — so identifying sibling B is **not** a semantic requirement for taking or entering a collection in sibling A (only an *enclosing* stay in `ancestry()` is required because it sits inside the target's `ConcreteScope`). The blocking observed in `I5(b)` comes strictly from `frontierOf()` (`frontier.ts:36-42, 56-57`) scanning all active stays globally and `replay.ts:550-564` (`assertFrontier`) asserting that global `frontierOf()` is empty before any movement frontier. Note the separate observation nuance: `checkpoint()` in `replay.ts:587` observes every `observableLeaf`, so `I3(b)` and `I5(b)` leave `member: undefined` state records for skipped unidentified leaves in `history` (which `compile.ts:130` drops only when `frontier` is present via `awaitsMember`).

### 7.3 Four-Bucket Comparative Measurements

**Provenance legend:** plain integer = **measured**; `*` = **inferred** from `graph/kernel.ts:135, 145-146`; `≤` = **upper bound** from `graph/lifecycle.ts:147`.

**Reproduce:**
```sh
PRINT_SPIKE_METRICS=1 pnpm --filter @journey-mesh/model-ujg exec node --import tsx --test test/spike/deferred.test.ts
```

#### `I1` — `rename-files.yamlld` (6-move path across 3 frontiers / 4 stages)

| Bucket / mode | `open` | Distinct configs | Cand. evals | Lifecycle calcs | Eager arrival applies | `apply` calls | `replay` `take` calls | `sched` (non-empty) | `noContinuation` | `repInfo` checks† |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline resolve** (4 stages) | 4 | 15 | 36* | 36* | ≤32 | 24 | 0 | 10 | 0 | 4 |
| **Baseline replay** (4 stages) | 4 | 15 | 36* | 36* | ≤32 | 0 | 12 | 0 | 3 | (shared) |
| **Baseline total** | **8** | **30** | **72*** | **72*** | **≤64** | **24** | **12** | **10** | **3** | **4** |
| **Bucket 1 — Incremental resolve** (`4` kernels, `6` committed moves) | 1 | 10‡ | 27* | 27* | ≤19 | 13 | 0 | 0 | 0 | 4 |
| **Bucket 2 — Incremental validation** (`3` refinements) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | (incl. in B1) |
| **Bucket 3 — Final replay only** (1 run) | 1 | 7 | 18* | 18* | ≤18 | 0 | 6 | 0 | 0 | 0–1 |
| **B1 + B3 total (final replay only)** *(+ B2 checks below)* | **2** | **17** | **45*** | **45*** | **≤37** | **13** | **6** | **0** | **0** | **4–5** |
| **B3 alt. — If `replay()` kept per stage** (4 runs) | 4 | 15 | 36* | 36* | ≤32 | 0 | 12 | 0 | 3 | (shared) |
| **B1 + B3 alt. (per-stage replay retained)** *(+ B2 checks below)* | **5** | **25** | **63*** | **63*** | **≤51** | **13** | **12** | **0** | **3** | **4** |
| **Bucket 4 — Test-only oracle** *(excluded from totals)* | 6 | 14 | 31* | 31* | ≤27 | 6 | 6 | 0 | 3 | (oracle) |

#### `I2` — `files-menu.yamlld` with real `integrate()` (6-move path across 3 frontiers / 4 stages)

| Bucket / mode | `open` | Distinct configs | Cand. evals | Lifecycle calcs | Eager arrival applies | `apply` calls | `replay` `take` calls | `sched` (non-empty) | `noContinuation` | `integrate` | `repInfo` checks† |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Baseline resolve** (4 stages) | 4 | 15 | 37* | 37* | ≤33 | 24 | 0 | 10 | 0 | 3 | 4 (+3 in `integrate`) |
| **Baseline replay** (4 stages) | 4 | 15 | 37* | 37* | ≤33 | 0 | 12 | 0 | 3 | 0 | (shared; +3 in `compile.ts:112`§) |
| **Baseline total** | **8** | **30** | **74*** | **74*** | **≤66** | **24** | **12** | **10** | **3** | **3** | **7** *(10 via `resolveEdAcquisition`)* |
| **Bucket 1 — Incremental resolve** (`4` kernels, `6` committed moves) | 1 | 10‡ | 28* | 28* | ≤20 | 13 | 0 | 0 | 0 | 0 | 4 |
| **Bucket 2 — Incremental validation** (`3` refinements) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 3 | +3 (inside `integrate`) |
| **Bucket 3 — Final replay only** (1 run) | 1 | 7 | 19* | 19* | ≤19 | 0 | 6 | 0 | 0 | 0 | 0–1 |
| **B1 + B3 total (final replay only)** *(+ B2 checks below)* | **2** | **17** | **47*** | **47*** | **≤39** | **13** | **6** | **0** | **0** | **3** | **7–8** |
| **B3 alt. — If `replay()` kept per stage** (4 runs) | 4 | 15 | 37* | 37* | ≤33 | 0 | 12 | 0 | 3 | 0 | (shared) |
| **B1 + B3 alt. (per-stage replay retained)** *(+ B2 checks below)* | **5** | **25** | **65*** | **65*** | **≤53** | **13** | **12** | **0** | **3** | **3** | **7** |
| **Bucket 4 — Test-only oracle** *(excluded from totals)* | 6 | 14 | 31* | 31* | ≤27 | 6 | 6 | 0 | 3 | 0 | (oracle) |

#### Bucket 2 exact incremental validation counters (identical on `I1` and `I2`, all measured)

| `refinements` | `representationChecks` (1 initial + 3 in `refineConfiguration`) | `monotonicityEntriesChecked` (`previous` entries checked)‖ | `staysChecked` | `compositesChecked` | `invocationsChecked` | `unsolicitedArrivalChecks` |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 4 *(+3 inside `integrate()` on `I2`)* | 14 (`0 + 2 + 12`) | 10 (`2 + 4 + 4`) | 7 (`1 + 3 + 3`) | 0 | 0 |

*† `createKernel()` calls `representationInformation()` once per stage. Baseline shares that kernel with `replay()` in `compile.ts:118-122` (`4` calls on `I1`, `4 + 3 = 7` raw on `I2`). Incremental calls it `1` time on initial open + `3` times on refinement = `4` (`+0` if final `replay()` reuses the stage-3 kernel, `+1` if it creates a separate kernel as in `deferred.test.ts`).*
*‡ `10 = 7` unique configurations along the 6-move path `+ 3` frontier-boundary re-evaluations because each fresh `createKernel()` starts with an empty `WeakMap` (which is semantically necessary at those 3 points because `structure`/`recognition` changed). `files-menu` has 1 more candidate eval at `urn:s:form` than `rename-files` (`urn:t:enter-name`), explaining `36* → 37*`, `27* → 28*`, and `18* → 19*`.*
*§ `resolveEdAcquisition()` (`compile.ts:112`) calls `representationInformation()` one extra time per frontier stage (3 extra calls), bringing total calls in `acquire()` to `10`.*
*‖ `hasAllCanonical()` counts previously established entries checked (`previous.length`); for each non-empty `previous` list it also constructs a `Set` of `canonicalJson` strings over `next` (`0` at stage 0→1, `12` at stage 1→2, `12` at stage 2→3 = `24` `next` entries hashed in addition to the `14` `previous` lookups).*

**Fair-comparison observations (including negative/nuanced results):**
1. **`replay()` does not disappear.** In `I1`/`I2` (final replay only), replay is reduced from `4` runs (`12` takes, `15` configs, `36*`/`37*` evals) to `1` final run (`6` takes, `7` configs, `18*`/`19*` evals) — the final replay is postponed, not eliminated. Total `B1 + B3` inferred candidate evaluations drop `72* → 45*` (`-37.5%`) on `I1` and `74* → 47*` (`-36.5%`) on `I2`, and `open` drops `8 → 2` (`-75%`).
2. **If per-stage `replay()` is kept, most savings vanish.** Because `deriveItem()` (`materialise.ts:197-200`) executes newly lowered steps live between frontiers, keeping `replay()` per stage yields `12` replay takes (`0%` reduction) and `B1 + B3` totals of `63*` vs `72*` (`-12.5%`) on `I1` and `65*` vs `74*` (`-12.2%`) on `I2`, while still paying Bucket 2's boundary checks.
3. **Full-input validation is not yet O(delta).** Both `representationInformation()` (inside `createKernel()` and `integrate()`) and `checkMonotonic()` still re-scan the accumulated `RepresentationInput` on each of the `K` refinements (`4` kernel-creation checks and `3` `integrate()` checks remain equal to baseline raw `7`).

#### Step 4 LOC Comparison (`packages/model-ujg/`)

| File | Raw LOC | Code LOC (non-blank, non-comment) |
| --- | ---: | ---: |
| `src/acquisition.ts` | 152 | 106 |
| `src/representation.ts` | 19 | 15 |
| `src/compile.ts` | 247 | 179 |
| `src/planner/history.ts` | 79 | 55 |
| `src/planner/frontier.ts` | 74 | 43 |
| `src/graph/concrete.ts` | 195 | 159 |
| `src/graph/arrivals.ts` | 64 | 45 |
| `test/spike/continue.ts` *(adapter + validation + driver + stats)* | **390** | **342** |
| `test/spike/resolver.ts` *(+6 raw / +5 code vs Step 3)* | 466 | 402 |
| `test/spike/deferred.test.ts` *(I1–I8 tests + oracle + metrics)* | 896 | — |

**Honest LOC caveat:** `continue.ts` (`342` code LOC, of which ~180 code LOC is boundary-refinement validation) is **larger** than `history.ts` (`55` code) + `frontier.ts` (`43` code) = `98` code LOC combined, and still reuses `representation.ts`, `concrete.ts`, `arrivals.ts`, `acquisition.ts`, and `Frontier`. A native production `refineStructure` / `bindArrival` helper inside `src/graph/` would be smaller (no manual cloning across `sealed()` or metrics structs), but stateful continuation trades stateless prefix-reconciliation code (`history.ts`) for boundary-preservation code — it is a net win on repeated whole-path work and sibling isolation, not a huge LOC shrinkage by itself.

**Runtime representations:** avoids intermediate `ResolutionHistory` / `Resolved` snapshots and `gainsOf()` during live acquisition (still emits final `PathProposal` and `ResolutionHistory` on final `replay()`), and adds `IncrementalState`, `BoundArrival`, `RefineOutcome`, `ValidationStats`, `RefinementRecord`, and `IncrementalRunResult` (the latter three are instrumentation/oracle/driver types).

### 7.4 Exact Production Contract Dependencies & Limitations

1. **`graph/configuration.ts:45, 53-59` & `graph/scope.ts:62-67`:** `Configuration.structure` is attached only inside `openConfiguration()`, and `sealed()` mutates `Map` prototypes in place. There is no `refineStructure` / `bindArrival` operation.
2. **`planner/kernel.ts:41-64`:** `createKernel(model, input)` captures `representation` (`structure` + `recognition`) for its lifetime and caches `Evaluation` in a `WeakMap<Configuration, ...>`. `evaluate()` reads `configuration.structure`, while recognition helpers read `kernel.representation.recognition`. Updating `Configuration.structure` without creating a fresh `createKernel()` leaves recognition silently stale (`I4`).
3. **`graph/candidates.ts:71`:** a `memberTransition` at an unidentified stay (`source.member === undefined`) gets a plain `limit` string with `unknown: undefined` (`resolvable: false`), not a structured `arrival` `Unknown` (`I7`).
4. **`planner/frontier.ts:36-42, 56-57` & `planner/replay.ts:550-564`:** `arrivalOf()` scans all active stays globally, and `assertFrontier()` rejects any movement frontier whenever an earlier `arrival` or `objective` is missing anywhere in the session (`I5(b)`). By contrast, `finishProposal()` (`replay.ts:566-575`) does not call `frontierOf()`.
5. **`planner/replay.ts:352, 582-609`:** `replay()` always starts from empty sessions and `checkpoints: 0`. `open()` calls `observe()` immediately (`replay.ts:352`), recording `member: undefined` state observations for unidentified leaves entered on open (`I3(b)`, `I5(b)`). `checkpoint()`, `settlePendingMoves()`, and `unverifiedRetention()` run inside `replay()` and produce `Instruction`s used by lowering.
6. **`compile.ts:112, 117-157`:** `resolveEdAcquisition()` calls `representationInformation()` a second time at line 112 whenever a frontier is present. `pathOf()` couples `replay()`, `requireContinuation()`, `digestOf(history)` (`source.references.resolution`, line 154), `awaitsMember` stripping (only when `frontier` is present, line 130), and `stoppedAtOf()` (lines 160-164).
7. **`packages/plugin/src/plugins.ts:111` & `materialisation.ts:17, 24-27`:** `ModelMaterialisation.resolvePath(source, selection, request, previous)` is stateless and returns a full `ResolvedPath` carrying opaque `history`.
8. **`packages/host/src/materialisation/materialise.ts:195-215, 232-235, 299-323`, `record.ts:34`, `compatibility.ts:140-146`:** `deriveItem()` executes `steps.slice(performed.length)` live against the executor between `resolvePath()` calls and asserts `isDeepStrictEqual` on every already-performed lowered step; `generate()` calls `resolveTest()` (line 302) and `compileTest()` (line 309) again once all input modes agree to record `RecordedPath = { journey, operations, representation, resolution }` (`record.ts:34`); later compilation enforces `requireRecordedResolution()` (`compatibility.ts:140-146`) against the saved `resolution` digest.
9. **`graph/kernel.ts:189` & `acquisition.ts:129, 148` (reused cleanly):** `perform()` (`kernel.apply`) already runs `verifyLifecycle` and `verifyInvocations` on every move; `integrate()` already prevents contradictory recognition and validates `representationInformation` on every call.

### 7.5 Direct Answers to the Six Step 4 Architectural Questions

1. **Can acquisition be understood as deferred establishment of a selected semantic relationship?**
   **Yes, with three caveats.** For `entering`, `selection`, and `objective`, and for `arrival` scoped to the target's `ancestry()`, `I1`–`I3`, `I5`, and `I6` acquire only the missing concrete fact required by the selected action or outermost unsatisfied `MemberRequirement`. Caveats: (a) `arrival` identifies the *source* member of an already-entered `StateCollection` (an antecedent stay whose key can appear in descendant `ConcreteScope`s, `graph/position.ts:43-45`), and `graph/candidates.ts:71` does not yet emit a structured `arrival` `Unknown` on a direct `memberTransition` (`I7`); (b) `replay.ts:352` eagerly records `member: undefined` observations on `open()` for skipped unidentified leaves (`I3(b)`, `I5(b)`); (c) acquisition still requires external recognition integration (`integrate()`) and arrival-mismatch handling (`materialise.ts:211, 222-229`).
2. **Does `Configuration` already contain sufficient information for incremental continuation?**
   **Yes for its occurrence tree; no for its refinement API and `Recognition` pairing.** All semantic state required to resume (`journeys`, `composites`, `next`, `vertexOccurrence`, `member`, `invokedFrom`, `parentScope`) is already in `Configuration`, yielding bit-identical intermediate states against a fresh `open/apply` oracle (`I1`–`I3`, `I6`). What is missing is a small `refineStructure` / `bindArrival` helper (since `sealed()` closes `Map` prototypes in place and `openConfiguration()` is the only place attaching `structure`) plus explicit pairing with a refreshed `createKernel()` (since `Configuration` does not hold `Recognition` and `createKernel()` captures `representation` for its lifetime, `I4`). Scenario step cursors and selection cursors belong outside `Configuration` in the caller/session.
3. **Can semantic validation operate at individual realization boundaries?**
   **Yes for Graph structure, monotonicity, and stay preservation; not as a standalone replacement for end-of-path `replay()`.** `I8` shows that `representationInformation()`, monotonicity, frontier progress / single-member arrival binding, unsolicited-arrival rejection, and stay-by-stay preservation (combined with `kernel.apply()`'s existing `verifyLifecycle`/`verifyInvocations`) catch every tested tampering or contradiction at the boundary. However, independent `take()` replay of `PathProposal`, `ScenarioAuthority` step/condition/witness checks, `checkpoint()`/`settlePendingMoves()`/`unverifiedRetention()`, and the `digestOf(history)` resolution fingerprint still live in `replay.ts` / `compile.ts`.
4. **Is repeated path reconstruction fundamentally necessary?**
   **No for semantic resolution; yes only under the current stateless `plugin`/`host` integration.** `I1`–`I3`, `I5`, and `I6` resume from one `open()` without reconstructing prior moves (`open: 4 → 1` in Bucket 1). Repeated mid-acquisition reconstruction is forced solely by `ModelMaterialisation.resolvePath` being stateless and `deriveItem()` needing freshly lowered `ResolvedPathStep`s at each frontier (`materialise.ts:195-215`). One-shot post-acquisition `resolveTest()`/`compileTest()` (`materialise.ts:302, 309`) and `requireRecordedResolution()` (`compatibility.ts:140-146`) are deterministic compile-time reproducibility checks, not mid-acquisition reconstruction, and match the incremental run's final `digestOf(history)` identically (`I1`, `I2`).
5. **Could `Frontier`, `ResolutionHistory`, `PathProposal` and acquisition-specific compiler contracts be consolidated?**
   **Partially, with a real trade-off — not a free deletion.** `Frontier`'s 4 local gap shapes stay (only `frontierOf()`/`assertFrontier()`'s global ordering needs scoping). `ResolutionHistory` splits: `noContinuation()`/`gainsOf()` (`history.ts`, 55 code LOC) can be dropped *only* if live acquisition becomes stateful, trading it for boundary-preservation validation (and requiring a stateful session + incremental `ResolvedPathStep` lowering in `@journey-mesh/plugin` and `@journey-mesh/host`); meanwhile `digestOf(history)` (or an equivalent canonical digest of final replayed instructions) remains necessary for `requireRecordedResolution()`. `PathProposal` remains necessary while `replay()` is the independent verifier and `packages/focus` emits multiple proposals, though a stateful acquisition session could accumulate `ProposedStep`s and emit one `PathProposal` at completion.
6. **Is the original Node–Reference–Frame hypothesis still justified by the evidence?**
   **No.** Every scenario across Steps 1–4 — including co-presence, departure, `CompositionTransition`, invocations, `Condition`/`ConditionalTransitionSet`, `StateCollection`, `EntrySelector`, `objective` recognition, nested composite `arrival → arrival`, active-invocation refinement, and unrelated sibling isolation — worked over the existing `Configuration` and `graph/*` with zero production changes. The remaining friction is localized to (a) automatic progression/scheduling policies (~190 code LOC), (b) small Graph/kernel/frontier/plugin contract gaps enumerated in §7.4, and (c) eager whole-configuration `evaluate()` (not yet probed). None of these justifies replacing `graph/*` with a Node–Reference–Frame engine.

---

## 8. Updated Abstraction Classifications (`spike.md` §10)

> Updated with direct Step 4 evidence for `Configuration`, `Frontier`, `ResolutionHistory`, `PathProposal`, and `SemanticKernel`. `Evaluation` remains unprobed (Step 5 deferred). Classifications use the exact five categories in `spike.md` §10.

| Abstraction / mechanism | Observed repo consumers (`src/` + notable `test/`) | Classification (`spike.md` §10) | Production status / contract change needed? | Notes |
| --- | --- | --- | --- | --- |
| `occurrenceOnce` | `scenario/progression.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode; keep only if automatic exploration stays. | Blocks intentional repetition and observation-only runs. |
| `roundRobin` | `scenario/scheduling.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode; keep only if automatic exploration stays. | Not needed when one intentional progression is selected at a time. |
| `Progression` and `Scheduling` | `scenario/progression.ts`, `scenario/scheduling.ts`, `scenario/resolve.ts` (no external `src/` callers) | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode (internal to `scenario/`). | `packages/focus` does not use them. |
| `Footprint` (`footprint.ts`) | `graph/lifecycle.ts` uses `subtree` & `continuationWrites`; `graph/kernel.ts` (`footprintOf`); `planner/kernel.ts` (`KernelView.footprint`); `extension.ts`; `scenario/scheduling.ts` (`conflicts`); `test/support/configurations.ts`. **Zero** callers in `packages/focus/src`. | **Split:** `subtree` = **Semantically necessary**; `conflicts` / `continuationWrites` / `Footprint` = **Necessary for a particular exploration policy** | `subtree` stays; `conflicts`/`continuationWrites` unnecessary without `roundRobin` (minor `extension.ts` export change if removed). | Do not delete `subtree` (`lifecycle.ts` relies on it for `writes`). |
| Incoming-crossing history (`incomingCrossings`) | `scenario/progression.ts`, `scenario/resolve.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode. | Exists only to suppress immediate `AdjacentTransition` ping-pong under `occurrenceOnce`. |
| Resolution cycle detection (`resolutionState`) | `scenario/resolve.ts:270-282` (distinct from `configurationKey` in `graph/identity.ts`, used by `members.ts`, `focus/src/search.ts`, and `findUniquePath`) | **Necessary for a particular exploration policy** | `resolutionState` unnecessary for intent-driven mode; `configurationKey` remains necessary for search. | `memberPath` / `focus` / `findUniquePath` still need search-level cycle avoidance. |
| Quiescent endpoint (`"quiescent"`) | `scenario/resolve.ts:49, 173`; string assertions in `test/scenario-resolver.test.ts`, `test/walk.test.ts`, `packages/host/test/{execute,model-extensions}.test.ts`, `packages/host/test/fixtures/model.mjs` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode (`replay()` does not require it); test/contract change if retired for `scenario`. | Does not represent completion of an observation-only or partial experience. |
| `GraphCandidate` | `graph/{candidates,kernel,invocation,movement,lifecycle}.ts`, `planner/{kernel,instructions,support}.ts`, `modules/condition.ts` | **Semantically necessary** | Remains necessary; small change at `graph/candidates.ts:71` needed to emit structured `arrival` `Unknown` on unidentified-source member transitions (`I7`). | Whether *all* candidates are materialized eagerly is separate (see `Evaluation`). |
| `Evaluation` | `graph/kernel.ts` (consumed by `planner/kernel.ts` and `test/support/graph.ts`) | **Inconclusive** | Remains necessary unless replaced/narrowed in Step 5. | Caches eager whole-configuration evaluation; causes 0% reduction on equivalent work and `18* → 30*` growth on extended Case E. |
| `Configuration` | `graph/*`, `planner/*`, `extension.ts`, `packages/focus/src/search.ts` | **Semantically necessary** | Remains necessary; **requires small production contract addition** (`refineStructure` / `bindArrival` helper alongside `sealed()` and `openConfiguration()`). | Step 4 (`I1`–`I3`, `I6`) proved its occurrence tree is already sufficient for bit-identical incremental continuation. |
| `Frontier` (`frontierOf`, `movementFrontier`) | `planner/{frontier,resolver,replay}.ts`, `compile.ts`, `acquisition.ts`, `plugin.ts`, `extension.ts`, `packages/plugin/src/materialisation.ts`, `packages/host/src/{compile,materialisation/materialise}.ts`, `test/support/resolvers.ts` | **Split:** 4 local `Frontier` shapes = **Semantically necessary**; global `frontierOf` ordering = **Necessary because of the current integration contract** | Local `Frontier` shapes remain necessary; relaxing global `arrivalOf` requires changing `frontier.ts:36-42, 56-57` and `replay.ts:550-564` (`assertFrontier`), plus deciding how `observe()`/`awaitsMember` handles skipped leaves (`I3(b)`, `I5(b)`). | Local gaps are inherent to UJG `StateCollection` / `EntrySelector`; global blocking of unrelated siblings is a contract restriction. |
| `ResolutionHistory` (`noContinuation`) | `planner/history.ts`, `planner/replay.ts`, `compile.ts`, `plugin.ts` (opaque `history` in `ResolvedPath` / `packages/host/src/materialisation/materialise.ts`), `compatibility.ts` (via `digestOf`) | **Split:** `noContinuation` / `gainsOf` = **Necessary because of the current integration contract**; canonical final digest = **Necessary because of the current integration contract** (compile-time determinism) | `noContinuation` becomes unnecessary **only** if `plugin`/`host` adopt a stateful acquisition session + incremental lowering; final `resolution` digest (`compile.ts:154`, `compatibility.ts:140-146`) remains necessary. | Dropping `noContinuation` replaces 55 code LOC of prefix checking with boundary-preservation validation (`continue.ts`). |
| `PathProposal` | `planner/{resolver,replay}.ts`, `compile.ts`, `extension.ts`, `scenario/resolve.ts`, `packages/focus/src/invocations.ts`, `test/support/resolvers.ts` | **Necessary because of the current integration contract** | Remains necessary for independent `replay()` and multi-proposal `packages/focus`; intermediate frontier proposals could be dropped only with a stateful acquisition session + incremental lowering. | Allows `replay()` to validate a whole proposal independently from empty state. |
| `SemanticKernel` (`createKernel`) | `planner/{kernel,replay}.ts`, `compile.ts`, `test/support/configurations.ts` | **Necessary because of the current integration contract** | Remains necessary (94 raw / 78 code LOC); **requires small production contract addition** to pair/refresh `representation` (or `refine(input)`) so `Configuration.structure` cannot drift from `kernel.representation` (`I4`). | Internal trust boundary separating `KernelView` from `take`/`denialFor`/`observableLeaves`. |

---

## 9. Updated Assessment of Hypotheses (H1–H5)

- **H1 — Co-presence does not require scheduling:** *Supported* for explicit transition/action selection (Cases A–F, H, and Step 4 `I5` succeeded with 0 scheduling calls and 0 conflict checks while preserving co-present siblings and `CompositionTransition` semantics). *Caveat:* unscoped higher-level objective search (Case J) re-introduces sibling interleaving unless scoped or constrained.
- **H2 — Selection substantially simplifies resolution:** *Mixed / nuanced.* It cleanly eliminates artificial scheduling-conflict and cycle failures and removes ~190 code LOC of policy machinery (`progression.ts`, `scheduling.ts`, `conflicts`, `resolutionState`). However, on equivalent single-stage work with unchanged `KernelView` and `replay()`, it produces **zero** reduction in candidate evaluations, lifecycle calculations, or replay work, leaves `replay.ts` (542 code LOC) and `graph/` (1,630 raw LOC) untouched, and transfers step-selection responsibility to the caller (`resolver.ts` is 402 code LOC including the bridge, duplicated private helpers, and Case J probe).
- **H3 — Completion is independent of quiescence:** *Supported* semantically (Cases A partial, D, and pinned `graph/index.md` / `scenario/index.md`). However, **Journey Mesh's current `replay.ts`** still imposes three non-quiescence end-of-proposal gates: `assertNothingPending` (active invocation + cross-session blockers), `ObservableCondition` witnessing, and fixture `memberWitnesses`.
- **H4 — Acquisition is deferred resolution:** *Supported semantically, qualified architecturally.*
  - *Supported:* `I1`–`I3`, `I5`, and `I6` resume directly from one `open()` across all 4 frontier kinds (including real `integrate()`, nested composite `arrival → arrival`, active invocation, and unrelated unresolved siblings), matching a fresh `open/apply` oracle bit-for-bit at every boundary and reducing total `B1 + B3` inferred evaluations by `37.5%` on `I1` (`72* → 45*`) and `36.5%` on `I2` (`74* → 47*`) when `replay()` is deferred to a single final run (with `I3(b)` also avoiding acquisition of `options(a)`).
  - *Qualified:* `replay()` does not disappear (only postpones to 1 final run, and if retained per stage for live `deriveItem()` lowering, replay takes stay `12 → 12` and total eval savings shrink to `-12.5%` / `-12.2%`); `arrival` still acts on an antecedent stay's `ancestry()` (`graph/candidates.ts:71` misses it on direct `memberTransition`, `I7`); `representationInformation()` and monotonicity still re-scan accumulated `RepresentationInput`; and stateful continuation replaces `history.ts` (55 code LOC) with boundary-validation logic (`continue.ts`, 342 code LOC including driver/stats) plus requires a stateful `plugin`/`host` session and incremental lowering to realize the savings in production.
- **H5 — Existing Graph semantics may be sufficient:** *Supported* for both single-stage intentional progression (Steps 1–3) and incremental continuation (Step 4). All 27 spike tests ran with **zero** edits to `graph/`. Only localized API/edge-case adjustments were identified — not a replacement of `Configuration` or Graph lifecycle: (1) eager `evaluate()` grows candidate evaluations with unrelated affordances (`18* → 30*`, Step 5 deferred); (2) `leavesSuspendedSource` (`graph/kernel.ts:76-82`) is stricter than `graph/index.md:405`; (3) `Configuration` lacks a `refineStructure`/`bindArrival` helper alongside `sealed()`; (4) `createKernel()` captures `representation` for its lifetime without a paired `refine()` method (`I4`); and (5) `graph/candidates.ts:71` omits a structured `arrival` `Unknown` (`I7`).
- **Node–Reference–Frame redesign:** *Not justified by Steps 1–4 evidence.* Every requirement was satisfied over existing `Configuration` and `graph/*` with zero production changes; the remaining complexity lies in policy (~190 code LOC), localized integration/contract boundaries (§7.4), and unprobed eager `evaluate()`.

---

## 10. Verification & Isolation Audit

### 10.1 Verification Results (in `../journey-mesh-spike`, post-Step-4)

| Command | Result | Notes |
| --- | --- | --- |
| `pnpm build` | **PASS** (exit 0) | `tsc -b` + `apps/report-renderer` Vite build (`42` of `43` workspace projects). |
| `pnpm typecheck` | **PASS** (exit 0) | `tsc -b --pretty false` + all `42` workspace projects including `typecheck:test` (`17s`). |
| `pnpm lint` | **PASS** (exit 0) | `node scripts/lint.mjs`: 0 architecture/vocabulary/complexity violations; 33 pre-existing advisory warnings (unchanged from Step 3). |
| `pnpm --filter @journey-mesh/model-ujg test` | **PASS** (exit 0) | `498/498` passed (`471` existing + `27` spike tests: `8` baseline, `11` intent/probe, `8` deferred). |
| `pnpm test` (workspace-wide) | `9/9` script tests **PASS**; 1 pre-existing failure in `@journey-mesh/example-nextcloud-filesharing` (`16/17`, test 6 `JourneyConfigError`) | Same pre-existing failure on `36a2632`: `test/architecture.test.ts` reports `examples/nextcloud-filesharing/generated/ios-recipient-sharing.ujg.yamlld is outdated, because the policy of executor web-ios changed` (commit `36a2632` modified `packages/executor-playwright/src/materialisation/policy.ts` and updated only `native-recipient-sharing`, not `ios-recipient-sharing`). Confirmed independently on the untouched main workspace. |
| `pnpm -r --no-bail --filter '!@journey-mesh/example-nextcloud-filesharing' --if-present run test` | **PASS** (exit 0) | `Scope: 41 of 43 workspace projects` (all remaining projects excluding `example-nextcloud-filesharing` and root passed, `22s`). |

### 10.2 Isolation Audit

Branch `spike/intent-driven-resolution` at `0dae5e7` (`"checkpoint 1"`, one commit above `36a2632` `"checkpoint 4"`):

`git -C ../journey-mesh-spike diff --stat 36a2632` (all committed + modified tracked files vs. baseline `36a2632`):
```text
 packages/model-ujg/test/spike/baseline.test.ts | 339 +++++++++++
 packages/model-ujg/test/spike/fixtures.ts      | 399 +++++++++++++
 packages/model-ujg/test/spike/intent.test.ts   | 746 +++++++++++++++++++++++++
 packages/model-ujg/test/spike/measure.ts       | 235 ++++++++
 packages/model-ujg/test/spike/resolver.ts      | 466 +++++++++++++++
 spike-report.md                                | 524 +++++++++++++++++
 spike.md                                       | 464 +++++++++++++++
 7 files changed, 3173 insertions(+)
```

`git -C ../journey-mesh-spike status --short --untracked-files=all` (uncommitted Step 4 changes on top of `0dae5e7`, including all untracked experimental files):
```text
 M packages/model-ujg/test/spike/fixtures.ts
 M packages/model-ujg/test/spike/intent.test.ts
 M packages/model-ujg/test/spike/resolver.ts
 M spike-report.md
?? packages/model-ujg/test/spike/continue.ts
?? packages/model-ujg/test/spike/deferred.test.ts
```

Total files added/changed relative to baseline `36a2632`: **9 files** (7 under `packages/model-ujg/test/spike/`, plus `spike-report.md` and `spike.md`). **Zero** files under `packages/*/src/` or `docs/` (or any tracked file in `36a2632`) were modified.

Main workspace `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh` (`git status --short --untracked-files=all`, branch `refactor/ujg-integration` at `36a2632`):
```text
?? spike.md
```

---

## 11. Step 4 Review Gate & Recommendation

**Stopping here per the approved plan. Step 5 (on-demand Graph evaluation) and Step 6 (final decision gate) have not been started, and no production refactoring or Step 4 commit has been made.**

### Recommended Next Step

The only remaining open question in the entire spike is `Evaluation` (eager whole-configuration `evaluate()` in `graph/kernel.ts:142-155`):

1. **Primary recommendation — Proceed directly to Step 6 (final decision gate) without Step 5** *if* compile/resolution CPU time on current fixture/app sizes is not an active bottleneck:
   - Steps 1–4 already produced decisive, reproducible evidence for `H1`–`H5`, `13` of `14` abstractions, and all `6` Step 4 architectural questions, without needing a separate on-demand evaluation backend.
   - Proceeding directly to Step 6 keeps the spike minimal and lets us make the formal **A / B / C / D** decision (note: the evidence points away from **C** and **D**, and frames the real trade-off cleanly between **A** — smallest change, retaining Graph + stateless `resolvePath` while simplifying progression and adding small `candidates.ts:71` / `compile.ts:112` / `assertFrontier` fixes — and **B** — also introducing a stateful acquisition session + incremental lowering so `replay()` drops from `O(K · N)` to `O(N)`).
2. **Optional alternative — Approve a tiny, strictly isolated Step 5 (on-demand evaluation probe) first** *only if* you expect large pages with many co-present sibling affordances (where Step 3 measured `18* → 30*` `+67%` on adding 3 unrelated affordances) and want `Evaluation` classified before deciding between **A** and **B**. If run, Step 5 must explicitly separate complete semantic validation (including `leavesSuspendedSource` and pending `fromExit` blockers) from a scoped performance-only probe, and keep zero production edits.
3. **Do not add generalized search machinery** or start a Node–Reference–Frame prototype in either option.
