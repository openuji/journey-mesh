# Architectural Spike Report — Intent-driven Journey Resolution

> **Status: Final Report (Steps 1–4 and Step 6 complete; Step 5 intentionally skipped).**
> This report concludes the spike with baseline characterization, the minimal intent-driven progression experiment, the minimal deferred realization experiment (Case I), neutral four-bucket measurements, Step 6 architectural synthesis and conceptual analysis, finalized hypothesis assessments and abstraction classifications, consolidated limitations, and the decision-gate recommendation.
>
> **Decision Gate: B — Retain the existing Graph and investigate replacing path-centric integration** (design investigation only — not approval of a production refactoring, and **not** approval to promote `test/spike/resolver.ts` or `test/spike/continue.ts` into production). Removing automatic progression and scheduling is treated as a separate semantic correction that may be justified independently. **Node–Reference–Frame replacement (Option C) is not justified by current evidence.**

---

## 1. Provenance & Scope

- **Spike specification:** `spike.md` (copied into this isolated worktree).
- **Baseline commit:** `36a2632` (`refactor/ujg-integration`, `"checkpoint 4"`), per explicit approval to use the latest commit.
- **Equivalence to `21d869e`:** Verified `git diff --stat 21d869e..36a2632` is empty across `packages/model-ujg/src/graph/`, `packages/model-ujg/src/planner/`, `packages/model-ujg/src/compile.ts`, `packages/model-ujg/src/acquisition.ts`, and `packages/model-ujg/test/fixtures/ed/semantics/`. (Commits `1a38363` and `36a2632` changed only lowering/observability, generated materialisations, Playwright materialisation, and tests.)
- **Pinned UJG specification revision:** `f5753905b1670fea667caded85dd304668841b4c` (matches `packages/model-ujg/src/versions/ed/terms.ts:3`). The three normative documents referenced in `spike.md` §3 (`specs/ed/graph/index.md`, `specs/ed/modules/scenario/index.md`, `specs/ed/modules/condition/index.md`) were fetched at that exact commit and read directly; all normative citations below refer to those line numbers.
- **Isolation:** Separate sibling git worktree `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh-spike` on branch `spike/intent-driven-resolution` (Steps 1–3 committed at `0dae5e7` `"checkpoint 1"`, Step 4 committed at `ea8fd9f` `"checkpoint 2, step 4"`, both directly on top of `36a2632`; Step 6 finalization of `spike-report.md` remains uncommitted on top of `ea8fd9f`). **Zero files under `packages/*/src/` or `docs/` were modified relative to `36a2632`.** All experimental code resides in `packages/model-ujg/test/spike/`:
  - `resolver.ts` (466 raw / 402 code LOC; updated from 460 / 397 in Step 3 for the pre-Step-4 `runFrom()`/`resolveMember()` fix)
  - `continue.ts` (390 raw / 342 code LOC; added in Step 4)
  - `measure.ts` (235 raw / 200 code LOC)
  - `fixtures.ts` (399 raw / 352 code LOC; updated from 343 / 300 in Step 3 for Step 4 fixtures)
  - `baseline.test.ts` (339 raw LOC)
  - `intent.test.ts` (746 raw LOC; updated from 704 in Step 3 with the `resolveMember()` regression test)
  - `deferred.test.ts` (896 raw LOC; added in Step 4)
- **Step 5 & Step 6 disposition:** Per review after Step 4, **Step 5 (on-demand Graph evaluation probe) was intentionally skipped**, and Step 6 finalized this report with **no additional experimental infrastructure and no production code changes**.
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
7. **`packages/plugin/src/plugins.ts:111`, `materialisation.ts:17, 24-27`, & `packages/model-ujg/src/plugin.ts:123, 134, 164, 171`:** `ModelMaterialisation.resolvePath(source, selection, request, previous)` is stateless and returns a full `ResolvedPath` carrying opaque `history`. In addition, `journeyMeshPlugin` caches only the raw `ResolvedUjgDocumentGraph` (`plugin.ts:134`) and calls `buildUjgModel()` again on every `resolvePath()`, `integrate()`, and `complete()`.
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
**Note on the Step 4→6 continuation model:** The phrase "stateful acquisition" in Q4–Q5 below contrasts retaining continuation state across frontiers against stateless whole-path re-resolution from step 0. It does **not** require a mutable semantic session manager; §8.7 shows why explicit immutable continuation values are preferred over a mutable session manager.

5. **Could `Frontier`, `ResolutionHistory`, `PathProposal` and acquisition-specific compiler contracts be consolidated?**
   **Partially, with a real trade-off — not a free deletion.** `Frontier`'s 4 local gap shapes stay (only `frontierOf()`/`assertFrontier()`'s global ordering needs scoping). `ResolutionHistory` splits: `noContinuation()`/`gainsOf()` (`history.ts`, 55 code LOC) can be dropped *only* if live acquisition carries an explicit continuation across frontiers (see §8.7), trading prefix reconciliation for boundary validation (and requiring incremental `ResolvedPathStep` lowering in `@journey-mesh/plugin` and `@journey-mesh/host`); meanwhile `digestOf(history)` (or an equivalent canonical digest of final replayed instructions) remains necessary for `requireRecordedResolution()`. `PathProposal` remains necessary while `replay()` is the independent verifier and `packages/focus` emits multiple proposals, though an incremental acquisition contract could accumulate `ProposedStep`s and emit one `PathProposal` at completion.
6. **Is the original Node–Reference–Frame hypothesis still justified by the evidence?**
   **No.** Every scenario across Steps 1–4 — including co-presence, departure, `CompositionTransition`, invocations, `Condition`/`ConditionalTransitionSet`, `StateCollection`, `EntrySelector`, `objective` recognition, nested composite `arrival → arrival`, active-invocation refinement, and unrelated sibling isolation — worked over the existing `Configuration` and `graph/*` with zero production changes. The remaining friction is localized to (a) automatic progression/scheduling policies (~190 code LOC), (b) small Graph/kernel/frontier/plugin contract gaps enumerated in §7.4, and (c) eager whole-configuration `evaluate()` (not yet probed). None of these justifies replacing `graph/*` with a Node–Reference–Frame engine.

---

## 8. Step 6 — Architectural Synthesis & Conceptual Analysis

*(Conceptual analysis grounded directly in the unchanged codebase at `36a2632`. No new experimental code or production changes were introduced in Step 6.)*

### 8.1 Semantic Feasibility vs. Computational Improvement vs. Architectural Simplicity

The single most important discipline in reading this spike is keeping three distinct outcomes apart:

| Dimension | What the spike established | Evidence |
| --- | --- | --- |
| **Semantic feasibility** | **Demonstrated.** Co-presence does not require scheduling; completion does not require quiescence; existing `Configuration` can continue incrementally across `entering`, `arrival`, `selection`, and `objective`; unrelated unresolved sibling arrivals need not block intended progression; repeated whole-path semantic reconstruction is not mandated by UJG. | 27/27 spike tests (`A`–`H`, `J`, `I1`–`I8`), pinned spec `f5753905b1670f`, bit-identical intermediate oracle parity, and final `replay()` / `digestOf(history)` parity (with the production lowering caveat in §11.1). |
| **Computational improvement** | **Zero on equivalent single-stage work; conditional on staged acquisition.** Single-stage equivalent runs (`A`, `E`, `H`) perform identical inferred evaluations and replay takes. On 4-stage acquisition (`I1`/`I2`), `open` drops `8 → 2` and combined inferred evaluations drop `72* → 45*` (`-37.5%`) / `74* → 47*` (`-36.5%`) **only** when `replay()` is deferred to 1 final run (`12 → 6` takes). If `replay()` stays per stage, savings shrink to `-12.5%` / `-12.2%` (`12 → 12` takes), and `representationInformation()` / `integrate()` counts stay unchanged. | §6.1, §7.3. |
| **Architectural simplicity** | **Not substantially achieved by the experimental prototypes.** Removing policy removed `~190` code LOC (and `history.ts` is `55` code LOC), while `resolver.ts` (`402` code LOC) + `continue.ts` (`342` code LOC) added `744` code LOC — and left `replay.ts` (`542` code LOC), `compile.ts` (`179` code LOC), and `graph/` (`1,630` raw LOC) untouched. | §6.5, §7.3, §8.2. |

### 8.2 Complexity Accounting: Eliminated, Unchanged, vs. Moved

| Category | Mechanism / responsibility | Where it lives / moved | Magnitude & note |
| --- | --- | --- | --- |
| **Genuinely eliminated** *(in intent-driven mode only)* | `occurrenceOnce`, `incomingCrossings`, `roundRobin`, `Footprint.conflicts` / `continuationWrites`, `resolutionState` cycle hashing, `quiescent` termination, and artificial `Unresolved schedule` / `Cycle` failures | Removed from intent-driven path (retained only if automatic exploration stays) | `~190` code LOC across `scenario/` and `footprint.ts`. |
| **Unchanged (inherent or still required)** | Graph lifecycle (`CompositeState`, `CompositionTransition`, `InvokingTransition`, `fromExit`, `StateCollection`, `EntrySelector`), `Condition` / `ConditionalTransitionSet`, `ObservableCondition` / `MemberRequirement`, `memberPath`, `concreteStructure`, `integrate()`, compile-time determinism (`digestOf`), `CheckProvider`s, eager `evaluate()` (Step 5 skipped) | Remains in `graph/`, `modules/`, `planner/`, `acquisition.ts`, `representation.ts` | `1,630` raw LOC in `graph/` alone; plus `542` code LOC in `replay.ts` until decomposed. |
| **Moved → Selection inputs** | Choosing which intentional action runs next and when to stop (no automatic progression) | Caller or higher-level authoring / test-generation layer | Case E: `0 → 5` selection items (`4` `Command`s + `member`), or `6` explicit transitions; Case H: `0 → 4` `Command`s. Higher-level objectives without intermediate steps remain unsolved by `resolve()` (Case J). |
| **Moved → Refinement validation** | Guaranteeing a resumed state matches a monotonic extension with intact prior identities | From `history.ts` (`noContinuation` / `gainsOf`, `55` code LOC) → `continue.ts` (`~180` code LOC of validation + `canonicalJson` scans) | Net increase in the unconstrained prototype; §8.8 shows how a constrained operation eliminates most of it by construction. |
| **Moved → Representation synchronization** | Keeping `Configuration.structure`, `RepresentationInput`, and `createKernel()`'s captured `Representation` + `WeakMap` cache aligned (`I4`) | `continue.ts` `IncrementalState` 3-tuple and explicit `refined.structure === nextKernel.representation.structure` check | Entirely new hazard introduced by splitting `structure` and `recognition` across objects; §8.6 shows how to eliminate it. |
| **Moved → Incremental lowering** | Producing `ResolvedPathStep`s (`sequence`, `operationId`, `opensEntry`, `stoppedAt`) and deferred `State` observations before each frontier without re-running `replay()` from step 0 | Currently performed for free by `compile.ts:130` over full `replay()`; would move into step-local emission | Not yet implemented in the spike; required to realize `replay()` savings during live materialisation (§8.5). |
| **Moved → Plugin / host coordination** | Passing continuation state across `ModelMaterialisation`, handling arrival mismatches (`materialise.ts:211`), checking cross-mode representation agreement (`materialise.ts:287`), and compiling/verifying the recorded digest (`materialise.ts:302, 309`) | `@journey-mesh/plugin` and `@journey-mesh/host` (replacing `resolvePath(..., previous)` + `requireContinuation` prefix diff) | Replaces one contract with another; complexity is lower only if the token is explicit and immutable (§8.7) rather than a mutable session manager. |

### 8.3 `Configuration`: Demonstrated Sufficiency vs. Optimality

All 27 spike tests ran on `Configuration` (`graph/configuration.ts:40-46`) without editing `graph/`. That proves **demonstrated sufficiency** for the tested semantics and incremental continuation — it does **not** prove that `Configuration`'s exact representation is optimal or uniquely semantically necessary:

- **Semantically essential content inside `Configuration`:** the occurrence tree of active/exited `JourneyOccurrence`s and `CompositeOccurrence`s, their containment (`parentScope`) and invocation (`invokedFrom`) links, distinct stay identities (`vertexOccurrence`), entry contexts (`entry`), and bound concrete member keys (`member`).
- **Implementation choices (not uniquely necessary and not proven optimal):**
  1. Embedding `structure?: ConcreteStructure` inside `Configuration` (`graph/configuration.ts:45`) rather than alongside `Recognition` in a paired evidence value (which forces cloning `Configuration` maps whenever evidence grows, even when no occurrence changed, as in `I1` stage 0→1 and `I3(a)`).
  2. Mutating `Map` prototypes in place via `sealed()` (`graph/configuration.ts:53-59`), requiring manual shallow copies before re-sealing.
  3. Allocating occurrence IDs via a monotonic counter `next` (`o1`, `o2`, ...), which makes occurrence IDs order-sensitive across unrelated steps.
  4. Keying `createKernel()`'s `WeakMap` cache strictly on `Configuration` object reference (`planner/kernel.ts:59`), producing zero cache reuse whenever `replay()` calls `open()` (`baseline.test.ts`).
  5. Omitting `Recognition` and any per-stay evaluation memoization (leaving `evaluate()` eager over the whole tree).

The right conclusion is **not** "`Configuration` is optimal," but "`Configuration` is sufficient enough that replacing it with a Node–Reference–Frame engine is unjustified by current evidence, while the path-centric integration contract is the clearer bottleneck."

### 8.4 Separating the Six Responsibilities Concentrated in `replay.ts`

`packages/model-ujg/src/planner/replay.ts` (`644` raw / `542` code LOC — nearly 3× the `~190` code LOC of `occurrenceOnce`/`roundRobin`) is not merely an independent move verifier. It bundles six distinct responsibilities into one whole-path loop:

| # | Responsibility | Key functions / state in `replay.ts` | Step-local or end-of-path? | Required to emit the next materialisation step? |
| --- | --- | --- | --- | --- |
| **1** | **Semantic verification** *(structural Graph, assignment & anti-spoofing)* | `replayLimit` (`L54, 122-123`), `assertNoDerivedKeys` / `assertExtensionProvenance` (`L194-207`), `assertNothingPending` (`L246-257`), `assertOpenAssignment` (`L305-309`), `assertStructuralPermission` (`L400-417`), `assertSessionAssignment` (`L437-442`), `kernel.take` (`L535`), `assertFrontier` (`L550-564`) | Mostly step-local; `assertNothingPending` at `finishProposal` is end-of-path (and currently blocks cross-session and on active invocations). | **Yes** (step-local structural & assignment checks); global `assertFrontier` ordering is only needed under current policy. |
| **2** | **Scenario authority** *(Step order, scope, Conditions, members, provenance)* | `SessionScenarioState` (`L63-70`), `assertScenarioProposalShape` (`L153-158`), `assertScenarioArrivalProvenance` / `MoveProvenance` (`L212-230`), `stepAuthority` (`L233-237`), `nextExpectedStep` (`L239-243`), `harvestActiveScenarioStep` (`L294-303`), `assertScenarioOpenAllowed` / `bindScenarioOpen` (`L311-330`), `resolveFreshScenarioSubject` / `bindScenarioArrival` / `commitScenarioArrival` (`L355-384`), `activeScenarioState` (`L419-426`), `scenarioMoveBasis` / `prepareScenarioMove` / `eligibleMove` (`L428-474`), `validateMemberMovement` (`L509-516`), `witnessedRequirements` (`L583-586`), Step-count & fixture-witness gates (`L568-572`) | Active-step scope, guard eligibility, and `assertMemberProgress` are step-local; `ObservableCondition` witnessing, Step exhaustion, and fixture `memberWitnesses` are end-of-step / end-of-path. | **Step-local checks yes** (for the Scenario resolver); end-of-path witness/exhaustion gates only at completion (already skipped when `frontier` is present). |
| **3** | **Observation** *(checkpointing & leaf continuity)* | `Session.observed` / `dirty` (`L77-80`), immediate `observe()` on `open` (`L352`) and `arrive` (`L397`), pre-move `flush()` skipped on `required` continuations (`L533`), `finishProposal` `flush()` (`L574`), `flush` (`L578-580`), `observe` (`L582-600`), `settlePendingMoves` (`L603-609`) | Incremental with 1-step deferral (`dirty` + `observed`); `settlePendingMoves` back-patches prior moves' `atInstruction` and `invocationReturn.sourceCurrent` at the next stable checkpoint. | **Partially:** only the `State` observations that `deriveItem()` actually runs before the next move (`materialise.ts:192`); `continuity` (`walk.ts:58`) is stripped before lowering (`replay.ts:588`). |
| **4** | **Instruction generation** *(lowering input production)* | `ReplayedInstruction` (`L34-40`), `stampOf` (`L185-188`), `guardProvenance` (`L444-451`), `concreteProvenance` (`L477-480`), `recordReplayedMove` / `instructionFor` (`L482-507`), state instruction emission (`L589-593`), `opening` (`L612-617`), `frameOpening` / `openingFrom` / `openingIn` (`L626-644`) | Step-local (plus monotonic `sequence`, `checkpoints`, and one-shot pending `opening` flag). `state.moves` (`ReplayedMove[]`) accumulates only for `CheckProvider`s. | **Yes** for the newly emitted step(s) and `stoppedAt`; `state.moves` for checks is end-of-path only (`compile.ts:131`). |
| **5** | **Recording** *(evidence, coverage & diagnostics)* | `replayEvidenceKeys` (`L57`), `own` assembly (`L138-144`), `resolverEvidence` (`L164-175`), `recordDiscovered` (`L259-261, 537, 573`), `recordExclusions` / `harvestScopedExclusions` (`L263-291, 534`), `executionProblems` (`L515`), `scopeLeftBy` (`L539`), `unverifiedRetention` (`L598`) | Accumulates across the run; `notReached`, `conditionExcluded`, `scopeLeft`, `unverifiedRetention` are emitted at the end (note `executionProblems` is still checked at `compile.ts:123`). | **No** (except `executionProblems` / fail-fast on unsupported moves); purely end-of-path audit evidence. |
| **6** | **Reproducibility & continuation history** | `state.history: HistoryRecord[]` (`L48, 103, 148, 498, 594`), consumed by `noContinuation()` (`history.ts:73-79`, `compile.ts:126`) and `digestOf(history)` (`compile.ts:154`, `record.ts:34`, `compatibility.ts:140-146`) | Append-only per emitted instruction; `noContinuation` runs per stage today, while `digestOf(history)` is only required for the completed record at `compileTest()`. | **No** for mid-materialisation execution if continuation is preserved directly; **yes** (final digest) for compile-time determinism. |

Because `replay.ts` couples all six roles, simplifying a *resolver* never reduces `replay.ts` — and calling `replay()` mid-materialisation forces all six roles (including recording, coverage, and full-prefix history) to execute from step 0 solely to obtain newly unlocked instructions from role 4.

### 8.5 Conceptual Analysis: Producing Physical Requirements Without Path-Level Replay

*(Conceptual only — not implemented.)*

Inspecting `packages/model-ujg/src/planner/instructions.ts`, `lowering/lower.ts`, `lowering/resolvers/scope.ts`, `lowering/recognition.ts`, and `compile.ts` shows that **lowering itself is already local and path-free**:

- **`instructionFor(model.graph, resolvedMove)`** (`instructions.ts:28-40`) consumes only `(before, after, candidate, entered)` — it computes `from`, `to`, `selectedEntry`, `arrivals`, `direction`, and `sourceStates` (active states of `source` and `nestedIn(configuration, source.vertexOccurrence)`), without touching any earlier step.
- **`lowerMovement()`** (`lower.ts:97-119`) and **`lowerState()`** (`lower.ts:69-74`) consume only the single `Instruction`, static `UjgModel` lookups, `LowerContext` (`sequence`, `actorId`, `touchpointId`, `entry`, `references`, `where`), and the `LocatedMember` entries returned by `locatedAround(model.graph, recognition, scope, member)` (`observability.ts:101-102`) for the instruction's own endpoints — never the preceding path.
- **`lowerRecognition()` / `lowerSelection()`** (`lowering/recognition.ts:16-35`) likewise consume only the single `Frontier`, `locatedAround(...)`, and one `stoppedAt: EntryTarget` built via `entryTargetOf()` (`lower.ts:43-45`) from the session's last instruction.
- **`placed()`** (`compile.ts:240-247`) attaches only `opensEntry`, optional `entryOpening`, and static `specVersion` / `compilerId` / `model.nodeSources[graphNodeId]`.

Only **six** cross-step or whole-path items exist in the entire lowering/materialisation pipeline, and none requires re-replaying from step 0 before each step:

1. **`sequence` & `operationId` (`lower.ts:51`, `compile.ts:130`):** a single monotonic integer counter (plus `checkpoint` index for `whereOf` diagnostics). Note `compile.ts:130` assigns `sequence` from the *pre-filter* `replayed.instructions` index (including stripped `awaitsMember` state instructions), so an incremental emitter must keep `operationId` assignment identical to final `compileTest()`, which matches `planned.get(operation.id)` by `isDeepStrictEqual` (`materialise.ts:312-315`).
2. **`opensEntry` / `entryOpening` (`replay.ts:612-644`):** a one-shot pending flag computed once at `open()` from `frameOpening(model, configuration)` and consumed by the next emitted operation.
3. **Deferred checkpoint flushing (`replay.ts:533, 578-600`):** a 1-step `dirty` flag (and optional `observed` reference only if emitting `continuity` into `history`/`unverifiedRetention`; `lowerState()` ignores `continuity`). Crucially, when an `arrival` frontier is resolved, its deferred `State` observation must still be emitted before/alongside subsequent steps (matching `acquisition.test.ts:37-39`), and `deriveItem()` executes each emitted `State` step via `session.run(step)` (`materialise.ts:192`).
4. **`CheckProvider`s & `settlePendingMoves()` (`compile.ts:131, 211-229`, `checks.ts:54-63`, `replay.ts:603-609`):** genuinely whole-path (`collectChecks` reads all `replayed.moves` and binds `steps[check.atInstruction]!.id` and optional `targetInstruction`), but **already skipped** whenever `frontier` is present (`compile.ts:131`).
5. **End-of-path evidence & `digestOf(history)` (`replay.ts:138-144`, `compile.ts:154`):** needed only once the path completes (to record `RecordedPath.resolution` and audit evidence).
6. **Post-acquisition cross-mode agreement & round-trip compile (`materialise.ts:287-323`):** `agreedRepresentations()`, `resolveTest()`, `compileTest()`, and `requireRecordedResolution()` (`compatibility.ts:140-146`) all run *after* every input mode finishes `deriveItem()`.

**Conceptual conclusion:** A selected semantic relationship (together with any deferred stable checkpoint due right before it) can produce its exact `RequiredMovement` / `StatePlanOperation` / `ControlFlowPlanOperation` — or its `PathFrontier` (`lowerRecognition` / `lowerSelection` + `stoppedAt`) — directly on the spot from the current semantic state, `locatedAround` recognition, and a 3-field emission cursor (`sequence`, `checkpoints`, `opening`). Complete path-level replay before every materialisation step is an artifact of coupling role 4 (`instructionFor` + `lowerStep`) to a stateless whole-path `replay()` call. (Note `deriveItem()` also invokes `requireArrival()` at `materialise.ts:211, 222-229` using `movements.at(-1)`, which is already local to the preceding movement.)

### 8.6 Retained State vs. Derived State (Questioning the Synchronized 3-Tuple)

In `continue.ts`, `IncrementalState` maintained a manually synchronized 3-tuple `{ configuration, representation, kernel }`. That synchronization burden is not inherent to the problem — it comes from splitting one logical state across three production boundaries (`Configuration` embeds `structure` without `recognition`; `RepresentationInput` is raw and unvalidated; `createKernel()` captures validated `Representation` plus a `WeakMap` cache for its lifetime):

| Artifact | Retained (primary) or derived? | Why |
| --- | --- | --- |
| `UjgModel` | **Derived** (immutable per document snapshot) | Built deterministically from `ResolvedUjgDocumentGraph`. Currently rebuilt on every `resolvePath`/`integrate`/`complete` (`plugin.ts:123, 164, 171`); can be cached alongside `graphs` (`plugin.ts:134`) without making resolution stateful. |
| Occurrence tree `(journeys, composites, next)` | **Retained (primary)** | Holds established stay identities, containment, invocations, and bound member keys. |
| Validated `ConcreteStructure` + `Recognition` | **Retained (primary, append-only)** | Holds accumulated concrete facts from upfront input and prior acquisitions; also serialized into `RecordedPath.representation` (`record.ts:34`) for later deterministic compilation. |
| Orchestration / emission cursor *(Scenario step index, `subjectOccurrence`, `experienced`, `witnessed`; `sequence`, `checkpoints`, `opening`, `dirty`/`observed`)* | **Retained (primary, tiny, outside Graph)** | Needed only to advance Scenario authority and keep emitted step IDs/openings/checkpoints consistent with final `compileTest()`. |
| Recorded `ProposedStep`s / `HistoryRecord`s / `ReplayedMove`s *(if finalizing via independent replay or running `CheckProvider`s)* | **Retained (append-only, outside Graph)** | Needed only at completion for independent verification, `CheckProvider`s, and `digestOf(history)`. |
| `KernelView` / `SemanticKernel` | **Derived** *(closure wrapper + trust view)* | Holds only `representation` + memoization + method dispatch (`planner/kernel.ts:41-94`). Does not need to be stored as a synchronized third object. |
| `Evaluation` `WeakMap` (`planner/kernel.ts:59`) & `concreteStructure` index `WeakMap` (`graph/concrete.ts:32`) | **Derived** *(ephemeral cache)* | Pure functions of `(model, occurrenceTree, structure)`. Recomputable or cached ephemerally in-process. |
| `Representation.disagreements` | **Derived** | Pure function of `(model, structure, recognition)`; always empty if disagreements are rejected on insertion. |
| `Candidate`s, `Footprint`s, `Frontier`, `ResolvedPathStep`s, `digestOf(history)` | **Derived** | Computed from the primary state at the point of use. |

Collapsing `{ configuration, representation, kernel }` into **one immutable validated semantic state** pairing `(occurrenceTree, validatedEvidence)` — with evaluation caches strictly derived and never part of the semantic contract — eliminates the stale-kernel class of bug (`I4`) and manual synchronization by construction.

### 8.7 Immutable Continuation Values vs. Mutable Semantic Session Manager

Avoiding stateless whole-path re-resolution does **not** require introducing a mutable semantic session manager:

| Property | Explicit immutable continuation value *(functional token)* | Mutable semantic session manager *(handle with methods)* |
| --- | --- | --- |
| **Conceptual shape** | `open(model, ref) → Outcome` and `establish(model, continuation, answer) → Outcome` (where `continuation` is frozen, data-only, opaque across `@journey-mesh/plugin` like `ResolvedPath.history` today) | `session = begin(model, ref); session.supply(answer); session.finish(); session.close()` |
| **Resource lifecycle** | **None.** No `close()`/`dispose()`, no leaks on abort/throw, no cleanup guards. | Adds a new lifecycle (creation, teardown, abort handling, plugin-side memory retention). |
| **Ordering / misuse hazards** | **None.** Reusing an older continuation value is pure and cannot corrupt state; retries and snapshots are trivial. | Must guard against double-`supply`, `supply`-after-`finish`, or use-after-`close`. |
| **Plugin boundary fit** | Matches `@journey-mesh/plugin`'s existing request/response shape (returning only *delta* steps + new opaque continuation token instead of the full prefix + `history`). | Requires a new stateful handle protocol across `@journey-mesh/plugin` and lifetime coupling between host and plugin. |
| **Caching & ergonomics** | Data-only token excludes `WeakMap`s/closures; an in-process `WeakMap` keyed by immutable sub-values (or fresh evaluation on demand) remains purely optional inside the plugin. | Keeps `UjgModel` and `WeakMap` implicitly in closure state. |

**Conclusion:** Explicit **immutable continuation values** are strictly preferable for the semantic and plugin contract (aligning with minimizing lifecycle responsibilities). The only mutable loop needed is the host's existing `deriveItem()` driver (`materialise.ts:177-215`), which already owns the live mutable browser `JourneySession`.

### 8.8 Constrained Evidence Establishment vs. After-the-Fact Preservation Validation

Why did `continue.ts` need `~180` code LOC of after-the-fact validation? Because `refineConfiguration()` sat *outside* `graph/` and accepted an **arbitrary, unconstrained whole `RepresentationInput`** (`nextInput`), forcing it to inspect everything afterwards to prove nothing else was damaged.

Replacing that with a single **constrained operation** inside the Graph/representation boundary — conceptually `establish(state, frontier, answer)` accepting *only* the typed evidence for the one requested `Frontier` (`entering` destinations, `arrival` member + recognition, `selection` entry, or `objective` recognition) — separates incidental checks from genuinely required ones:

| Validation in `continue.ts` | Under constrained `establish(state, frontier, answer)` | Why |
| --- | --- | --- |
| `checkMonotonic()` (`canonicalJson` re-scan of all 5 arrays) | **Eliminated by construction** | An append-only operation for one frontier cannot drop or rewrite prior entries. |
| `findUnsolicitedArrival()` | **Eliminated by construction** | The input addresses only the requested `frontier`; no arrival for another stay can be supplied. |
| `verifyRefinedConfiguration()` structural diff (`next`, map sizes, `composites`, non-target `member`, `vertexOccurrence`/`entry`/`state`/`origin`, `invokedFrom`) | **Eliminated by construction** | `establish()` constructs the next state directly, changing only validated evidence and (for `arrival`) the single waiting stay's `member`. |
| `refined.structure === nextKernel.representation.structure` & `sealed()` map-copy workaround | **Eliminated by construction** | Internal to the paired immutable state value (§8.6). |
| Full `representationInformation()` re-scan of all prior entries | **Reduced to delta validation** | Only the newly added entry is validated against `model` and indexed against existing keys (avoiding `O(K · |R|)` re-validation). |
| Wrong-frontier-kind payload / "no progress" lookup across whole input | **Simplified to typed single-answer presence** | Discriminated directly by `frontier.kind` and `answer`. |
| Structural validity of the *new* delta (scope, non-empty distinct keys, `selectableEntries`, `EntryBinding` uniqueness) | **Genuinely remains** | External evidence from the page/caller is untrusted. |
| Contradiction / `disagreements` against pre-supplied expected structure or prior recognition (including occupied stays vs. `complete` recognition) | **Genuinely remains** | Upfront `RepresentationInput` expectations may still disagree with newly observed recognition (e.g. `acquisition.ts:106, 148`). |
| Answer multiplicity & arrival mismatch (`entering` ≥ 1, `arrival` === 1 plus `focused` vs. `intended` mismatch, `selection` === 1) | **Genuinely remains** | Inherent semantic meaning of an empty collection, ambiguous arrival, focus mismatch (`acquisition.ts:90-94`), or ambiguous/empty selection. |
| `arrival` waiting-stay check (1 active unidentified matching stay, no already-bound descendant under `withinScope`) | **Genuinely remains** *(tiny guard)* | Ensures an `arrival` token matches the live state and cannot silently alter a bound descendant's `ConcreteScope`. |
| End-of-path determinism (`digestOf`) & `compileTest()` verification | **Genuinely remains** *(at completion/compile)* | Guards future compilation against drift in the saved `representation` (`compatibility.ts:140-146`). |

This also clarifies the LOC paradox from Step 4: `continue.ts` (`342` code LOC) was larger than `history.ts` (`55` code LOC) primarily because **general replacement + after-the-fact diffing** is the wrong primitive. A constrained `establish()` operation avoids both `history.ts`'s prefix-reconciliation machinery (`gainsOf`/`refines`) *and* `continue.ts`'s defensive diffing.

---

## 9. Final Abstraction Classifications (`spike.md` §10)

> Finalized with Steps 1–4 experimental evidence and Step 6 code/contract analysis. `Evaluation` remains **Inconclusive** because **Step 5 was intentionally skipped**. Classifications use the exact five categories from `spike.md` §10.

| Abstraction / mechanism | Observed repo consumers (`src/` + notable `test/`) | Final classification (`spike.md` §10) | Production status / contract change needed? | Notes |
| --- | --- | --- | --- | --- |
| `occurrenceOnce` | `scenario/progression.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode; keep only if automatic exploration stays. | Blocks intentional repetition and observation-only runs. |
| `roundRobin` | `scenario/scheduling.ts`, `scenario/resolve.ts`, `test/scenario-resolver.test.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode; keep only if automatic exploration stays. | Not needed when one intentional progression is selected at a time. |
| `Progression` and `Scheduling` | `scenario/progression.ts`, `scenario/scheduling.ts`, `scenario/resolve.ts` (no external `src/` callers) | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode (internal to `scenario/`). | `packages/focus` does not use them. |
| `Footprint` (`footprint.ts`) | `graph/lifecycle.ts` (`subtree`, `continuationWrites`); `graph/kernel.ts` (`footprintOf`); `planner/kernel.ts` (`KernelView.footprint`); `extension.ts`; `scenario/scheduling.ts` (`conflicts`); `test/support/configurations.ts`. **Zero** callers in `packages/focus/src`. | **Split:** `subtree` = **Semantically necessary**; `conflicts` / `continuationWrites` / `Footprint` = **Necessary for a particular exploration policy** | `subtree` stays; `conflicts`/`continuationWrites` unnecessary without `roundRobin` (minor `extension.ts` export change if removed). | Do not delete `subtree` (`lifecycle.ts` relies on it for `writes`). |
| Incoming-crossing history (`incomingCrossings`) | `scenario/progression.ts`, `scenario/resolve.ts` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode. | Exists only to suppress immediate `AdjacentTransition` ping-pong under `occurrenceOnce`. |
| Resolution cycle detection (`resolutionState`) | `scenario/resolve.ts:270-282` (distinct from `configurationKey` in `graph/identity.ts`, used by `members.ts`, `focus/src/search.ts`, and `findUniquePath`) | **Necessary for a particular exploration policy** | `resolutionState` unnecessary for intent-driven mode; `configurationKey` remains necessary for search. | `memberPath` / `focus` / `findUniquePath` still need search-level cycle avoidance. |
| Quiescent endpoint (`"quiescent"`) | `scenario/resolve.ts:49, 173`; string assertions in `test/scenario-resolver.test.ts`, `test/walk.test.ts`, `packages/host/test/{execute,model-extensions}.test.ts`, `packages/host/test/fixtures/model.mjs` | **Necessary for a particular exploration policy** | Unnecessary for intent-driven mode (`replay()` does not require it); test/contract change if retired for `scenario`. | Does not represent completion of an observation-only or partial experience. |
| `GraphCandidate` | `graph/{candidates,kernel,invocation,movement,lifecycle}.ts`, `planner/{kernel,instructions,support}.ts`, `modules/condition.ts` | **Semantically necessary** | Remains necessary; change at `graph/candidates.ts:71` needed to emit structured `arrival` `Unknown` on unidentified-source member transitions (`I7`). | Whether *all* candidates must be materialized eagerly is separate (see `Evaluation`). |
| `Evaluation` | `graph/kernel.ts` (consumed by `planner/kernel.ts` and `test/support/graph.ts`) | **Inconclusive** *(Step 5 intentionally skipped)* | Remains as-is unless a future workload justifies probing on-demand evaluation. | Caches eager whole-configuration evaluation; causes `0%` reduction on equivalent single-stage work and `18* → 30*` growth on extended Case E. |
| `Configuration` | `graph/*`, `planner/*`, `extension.ts`, `packages/focus/src/search.ts` | **Split:** occurrence-tree state = **Semantically necessary**; exact current shape (embedded `structure`, `sealed()` in-place prototype mutation, monotonic `next`) = **Necessary because of the current integration contract** | **Sufficient — retain Graph**, do not claim its exact representation is optimal or uniquely necessary (§8.3). Design investigation should pair occurrence state cleanly with validated evidence and a constrained `establish()` operation (§8.6, §8.8). | Step 4 (`I1`–`I3`, `I6`) proved its occurrence tree suffices for bit-identical incremental continuation. |
| `Frontier` (`frontierOf`, `movementFrontier`) | `planner/{frontier,resolver,replay}.ts`, `compile.ts`, `acquisition.ts`, `plugin.ts`, `extension.ts`, `packages/plugin/src/materialisation.ts`, `packages/host/src/{compile,materialisation/materialise}.ts`, `test/support/resolvers.ts` | **Split:** 4 local `Frontier` shapes = **Semantically necessary**; global `frontierOf` ordering = **Necessary because of the current integration contract** | Local `Frontier` shapes stay; relaxing global `arrivalOf` requires changing `frontier.ts:36-42, 56-57` and `replay.ts:550-564` (`assertFrontier`), plus defining the observation/lowering contract for skipped unidentified leaves (§11.1). | Local gaps are inherent to UJG `StateCollection` / `EntrySelector`; global blocking of unrelated siblings is a contract restriction. |
| `ResolutionHistory` (`noContinuation`) | `planner/history.ts`, `planner/replay.ts`, `compile.ts`, `plugin.ts` (opaque `history` in `ResolvedPath` / `materialise.ts`), `compatibility.ts` (via `digestOf`) | **Split:** `noContinuation` / `gainsOf` = **Potentially redundant** *(once explicit immutable continuation + constrained `establish()` replace whole-path re-resolution)*; final canonical digest = **Necessary because of the current integration contract** | `noContinuation` can be retired only under an incremental continuation contract (§8.7–8.8); final `resolution` digest (`compile.ts:154`, `compatibility.ts:140-146`) remains necessary for compile-time determinism. | Currently serves two separate roles conflated in `history.ts` + `compile.ts`. |
| `PathProposal` | `planner/{resolver,replay}.ts`, `compile.ts`, `extension.ts`, `scenario/resolve.ts`, `packages/focus/src/invocations.ts`, `test/support/resolvers.ts` | **Necessary because of the current integration contract** | Remains necessary for independent end-of-path verification and multi-proposal `packages/focus`; intermediate frontier proposals are avoidable under an incremental continuation + local lowering contract (§8.5). | Decouples untrusted resolver output from independent verification. |
| `SemanticKernel` (`createKernel`) | `planner/{kernel,replay}.ts`, `compile.ts`, `test/support/configurations.ts` | **Necessary because of the current integration contract** | Small internal trust boundary (`94` raw / `78` code LOC), but capturing `representation` for its lifetime creates the synchronized 3-tuple / stale-kernel hazard (`I4`). Under §8.6, it is purely derived and should not be stored alongside `Configuration` and `RepresentationInput`. | Separates `KernelView` from `take`/`denialFor`/`observableLeaves`. |

---

## 10. Final Assessment of Hypotheses (H1–H5)

| Hypothesis | Verdict | Semantic feasibility | Computational effect | Architectural impact |
| --- | --- | --- | --- | --- |
| **H1** — Co-presence does not require scheduling | **Supported** *(with unscoped-search caveat)* | Supported (Cases A–F, H, `I5`: 0 scheduling / conflict checks). | Eliminates scheduling & conflict calls; does not reduce eager `evaluate()`. | Removes `roundRobin` + `Footprint.conflicts` for intent-driven mode; unscoped objective search still interleaves (Case J). |
| **H2** — Selection substantially simplifies resolution | **Partially supported / mixed** | Supported (eliminates artificial `Unresolved schedule` and `Cycle` failures). | `0%` reduction in candidate evals, lifecycle calcs, or replay on equivalent single-stage work. | Removes `~190` code LOC of policy, but leaves `replay.ts` (`542` code LOC) and `graph/` (`1,630` raw LOC) untouched and moves selection responsibility to callers (`resolver.ts` is `402` code LOC). |
| **H3** — Completion is independent of quiescence | **Supported** *(semantically)* | Supported (Cases A partial, D, pinned `graph/index.md` / `scenario/index.md`). | Avoids executing unneeded optional moves when stopping early. | Current `replay.ts` still enforces non-quiescence gates (`assertNothingPending`, `ObservableCondition` witness, fixture `memberWitnesses`), which are Journey Mesh policies. |
| **H4** — Acquisition is deferred resolution | **Supported semantically; qualified architecturally** | Supported (`I1`–`I3`, `I5`, `I6` resume from 1 `open()`, bit-identical to oracle; `I3(b)` avoids `options(a)`). | `-37.5%` / `-36.5%` total evals (`12 → 6` replay takes) **only** if `replay()` is deferred to the end; `-12.5%` / `-12.2%` if kept per stage. `repInfo` unchanged. | Requires decomposing `replay.ts`, local lowering, constrained `establish()`, and immutable continuation across `plugin`/`host` to simplify architecture (not unconstrained `continue.ts`). |
| **H5** — Existing Graph semantics may be sufficient | **Supported** *(sufficiency, not optimality)* | Supported (all 27 tests ran with zero edits to `graph/`). | Eager `evaluate()` remains unprobed (Step 5 skipped; `18* → 30*` on extended Case E). | Existing `Configuration` is sufficient — Node–Reference–Frame is not justified — though its exact representation is not proven optimal (§8.3) and small API gaps remain (`candidates.ts:71`, `refine`/`establish`, `leavesSuspendedSource`). |

*(Detailed supporting rationale for H1–H5 matches §§3–8 above.)*

---

## 11. Consolidated Limitations & Semantic Gaps

1. **Final semantic `replay()` does NOT establish production lowering or execution for skipped unidentified leaves *(critical Step 4/6 limitation)*:**
   In `I3(b)` (`concrete-files`, skipping `options(a)`) and `I5(b)` (`siblingArrivalAndEnteringModel`, skipping `urn:collection:b`), `replay()` passes on the final proposal (`frontier === undefined`) while leaving `state` instructions with `member: undefined` in `history` (emitted immediately by `open()` → `observe()` at `replay.ts:352`). In the production compiler, `compile.ts:130` strips `awaitsMember` instructions **only** when `frontier` is present, so when `frontier === undefined`, **`lowering/lower.ts:60` throws `Concrete member identity at <vertex> is unresolved`**. Furthermore, `awaitsMember()` (`instruction.ts:24-25`) checks only the leaf's own `member` (not whether an enclosing ancestor in `instruction.scope` has `member === undefined`, which `enclosingMembers()` at `graph/position.ts:40-41` silently skips), `materialise.ts:192` executes every emitted `state` step via `session.run(step)`, and `lowerCheck()` (`compile.ts:215`) indexes `steps[check.atInstruction]!` assuming a 1-to-1 index mapping with `replayed.instructions`. Any production design allowing skipped unidentified leaves must define their observation, lowering, and check-indexing contract explicitly.
2. **Unidentified-source member transition (`I7`):** `graph/candidates.ts:71` returns a plain `limit` string (`unknown: undefined`) when `collection !== undefined && source.member === undefined`, rather than a structured `arrival` `Unknown`, so direct selection of a `memberTransition` fails as `unresolvable` instead of `missing(arrival)`.
3. **Global intermediate frontier ordering (`I5(b)`):** `frontierOf()` (`frontier.ts:36-42, 56-57`) and `assertFrontier()` (`replay.ts:550-564`) block an intermediate `entering`/`selection` frontier whenever an unrelated sibling has an unidentified `arrival` (whereas `finishProposal()` at `replay.ts:566-575` does not).
4. **Global active-invocation completion blocker & cross-session blocking (Case D):** `replay.ts:246-257, 407-415, 567` forbid ending a proposal while an invocation is active (e.g. observing an open dialog) and block session B while session A has a pending blocker. Both are Journey Mesh policies, not normative UJG rules (§5).
5. **Global vs. scoped `ConditionalTransitionSet` conflict evaluation (Case H):** `replay.ts:471` evaluates `evaluateEligibility` over all `stepCandidates`, rejecting a proposal when an unrelated `ConditionalTransitionSet` has competing positive assumptions, whereas `resolver.ts`'s `conditionSetClosure` permits it.
6. **Invocation suspension departure (`graph/kernel.ts:76-82`):** `leavesSuspendedSource` is stricter than pinned `graph/index.md:367, 405` (which state leaving/replacing a suspended source cancels its invocation).
7. **Higher-level objective resolution & caller burden (Case J, §4.3):** `resolve()` does not resolve high-level objectives without intermediate selections; the standalone naive BFS probe (`findUniquePath`) returns `ambiguous` on unscoped co-present siblings due to structural interleaving (which is not necessarily intention ambiguity). Also, UJG `Scenario` `Step.subject` cannot name a single `Journey` (`scenario/index.md:45`).
8. **Eager `evaluate()` remains unprobed (Step 5 skipped):** `Evaluation` stays `Inconclusive`. On extended Case E, adding 3 unrelated affordances raised inferred candidate evaluations from `18*` to `30*` (`+67%`) on explicit transitions (`34*` with `{ kind: "member" }`).
9. **Scope boundaries of Step 4:** Limited to currently supported monotonic incremental acquisition semantics; does not cover mutable collections, arbitrary application-state mutation, multi-session interleaving, or live physical executor runs.
10. **Prototype-only status of `test/spike/*`:** `resolver.ts` and `continue.ts` omit `validateScenarioPolicies`, `omitted` evidence formatting, multi-session re-entry error checks, `Resolver.bind()`, and `compile.ts` lowering, duplicate private production helpers, and use an unconstrained replacement-plus-diff design strictly to avoid editing `src/`. **Neither is suitable for direct promotion into production.**
11. **Pre-existing baseline test failure on `36a2632`:** `@journey-mesh/example-nextcloud-filesharing` fails 1/17 tests due to an outdated `ios-recipient-sharing` materialisation file predating the spike (§15).

---

## 12. Answers to the Six Final Spike Questions (`spike.md` §14)

1. **Is the current complexity inherent to UJG or introduced by Journey Mesh's policies?**
   **Split across three sources, in ascending order of code size:** automatic progression/scheduling policies (`~190` code LOC) are **Journey Mesh policy** (not UJG) and cause the artificial `Unresolved schedule` / `Cycle` failures; the **path-centric integration and monolithic `replay.ts`** (`542` code LOC + `compile.ts` + stateless `resolvePath` + `history.ts`) are **Journey Mesh integration architecture** (driven by stateless whole-path replay and bundling 6 roles together); and the **Graph/module semantics** (`graph/` `1,630` raw LOC, `Condition`, `StateCollection`, `EntrySelector`, `integrate()`) are **largely inherent to UJG** (aside from minor policy choices in §5 and eager `evaluate()`).
2. **Can the existing Graph support intention-driven resolution without fundamental restructuring?**
   **Yes.** All 27 spike tests — including Steps 1–3 progression and Step 4 incremental continuation — succeeded over the unchanged `graph/*` implementation. Only localized additions/fixes are needed (chiefly `graph/candidates.ts:71`, pairing occurrence state with validated evidence, and a constrained `establish()` operation; plus `leavesSuspendedSource` if spec parity on cancelling suspended siblings is required).
3. **Is a new Node or Frame abstraction actually necessary?**
   **No.** Nothing in Steps 1–4 justifies replacing the Graph runtime with a Node–Reference–Frame engine. Existing `Configuration` is demonstrated sufficient, even though its exact representation is not proven optimal (§8.3).
4. **What minimum information must an intended experience provide?**
   Enough to uniquely select each intentional progression at the current configuration without relying on serialization order (§4.2): `command` IRI when unique at the state; `command` + `journey` (or `state` / `ConcreteScope`) when shared across siblings; `transition`, `target`, or distinct `effect` when shared across unguarded transitions from one state; `Condition` context for guarded `ConditionalTransitionSet` alternatives; `direction` or `MemberRequirement` for `AdjacentTransition` / multi-member `StateCollection` entry; and an explicit stop (`observe` / end of list) rather than quiescence.
5. **Can acquisition become local deferred realization?**
   **Yes semantically, with contract work required in `replay`/lowering/`plugin`/`host`.** `I1`–`I3`, `I5`, and `I6` show missing concrete information can be resolved locally without re-opening or re-applying prior moves, and §8.5 shows lowering is already local and path-free. Realizing it cleanly in production requires separating `replay.ts`'s 6 roles, accepting only requested evidence via a constrained `establish()` operation (§8.8), carrying explicit immutable continuation values across `plugin`/`host` (§8.7), and defining the contract for skipped unidentified leaves (§11.1).
6. **Which changes would deliver the greatest simplification at the lowest architectural cost?**
   Two separate, scoped levers (see §14): (1) **Design Direction (Option B):** replacing the path-centric, 6-role `replay` / stateless `resolvePath` acquisition loop with a single-truth immutable continuation + constrained `establish()` + step-local lowering (while keeping whole-path finalization/determinism at compile time); and (2) **Independent semantic correction:** removing automatic progression obligations (`occurrenceOnce`, `roundRobin`, `quiescent`) and clarifying completion/sibling-blocking policies for intent-driven resolution, once callers have an explicit selection input.

---

## 13. What we learned about fundamental architectural simplicity

The spike began with the intuition that Journey Mesh's resolution complexity might stem mainly from automatic progression (`occurrenceOnce` + `roundRobin`) — and that replacing it with explicit intent and deferred realization would collapse the architecture. The evidence showed something sharper and more humbling:

1. **Removing a bad policy solves semantic fragility, not structural mass.** Eliminating `occurrenceOnce` and `roundRobin` immediately turned artificial `Unresolved schedule` and `Cycle` failures into clean, predictable behavior — yet removed only `~190` code LOC. The real structural mass sits downstream in `graph/` (`1,630` raw LOC, mostly inherent UJG semantics) and `replay.ts` (`542` code LOC, a 6-role monolith) plus the stateless `plugin`/`host` re-resolution loop.
2. **Bolting incrementalism onto a path-centric contract merely shifts complexity around.** When Step 4 layered incremental continuation *outside* unchanged `graph/`, `kernel.ts`, and `replay.ts`, it reduced repeated work only when `replay()` was deferred — while adding `342` code LOC of continuation machinery, a new synchronized 3-tuple (`{ configuration, representation, kernel }`), a new stale-kernel bug class (`I4`), and `~180` code LOC of after-the-fact preservation diffing that was *larger* than the `55`-code-LOC `history.ts` it avoided.
3. **Genuine simplicity comes from eliminating invalid states and redundant boundaries by construction, not from writing smarter adapters or checkers.** Three concrete boundaries showed this:
   - Storing `(occurrenceTree, validatedEvidence)` as **one immutable value** (with caches strictly derived) eliminates 3-way synchronization without a single runtime assertion.
   - Accepting **only the requested frontier's evidence** via a constrained `establish()` operation eliminates monotonicity scans, unsolicited-arrival checks, and stay-by-stay diffing without weakening safety.
   - Carrying **explicit immutable continuation values** eliminates both prefix-reconciliation (`noContinuation`) *and* the lifecycle machinery of a mutable session manager.
4. **Honest measurement prevents trading real simplicity for an illusion of speed.** Keeping semantic feasibility, computational improvement, and architectural simplicity separate — and refusing to claim `replay()` vanished when it was only postponed — prevented us from replacing a small, transparent `55`-LOC prefix check with a larger, harder-to-reason-about adapter.

---

## 14. Decision Gate & Smallest Coherent Next Direction

### Decision Gate: **B — Retain the existing Graph and investigate replacing path-centric integration**

> **Scope of this decision:** This approves an **architectural design investigation** only. It does **not** approve a production refactoring, and it does **not** approve promoting `test/spike/resolver.ts` or `test/spike/continue.ts` into production or using them as a production foundation.

Why the other three options are not selected:
- **A (Retain Graph and simplify the resolver only):** Necessary as a *separate semantic correction*, not sufficient as the sole architectural answer — it removes only `~190` code LOC, leaves the 6-role `replay.ts` monolith and `O(K · N)` stateless re-resolution intact, and fails to address global frontier blocking or per-stage replay.
- **C (Investigate compositional Node and Frame representations):** **Not justified by current evidence.** Existing `Configuration` and `graph/*` supported every tested case across Steps 1–4 with zero edits; replacing the Graph runtime would incur high cost without targeting the observed bottleneck.
- **D (Retain the current architecture):** Leaves artificial scheduling/cycle failures, global sibling-arrival blocking, the `lower.ts:60` / `awaitsMember` gap, and stateless whole-path re-resolution unresolved.

### Smallest Coherent Next Architectural Design Direction

Rather than applying a scatter of independent micro-optimizations, investigate **one cohesive contract** — an **immutable, single-truth, step-incremental continuation pipeline** over the existing Graph:

1. **One immutable validated semantic state:** pair the occurrence tree with accumulated validated `(ConcreteStructure, Recognition)` (plus the minimal Scenario and emission cursor outside the Graph). Keep `UjgModel` caching, `Evaluation` `WeakMap`s, `disagreements`, and `SemanticKernel` dispatch strictly derived — never synchronized across three caller-held objects (§8.6).
2. **One constrained evidence operation (`establish`):** accept only the typed answer for the currently requested `Frontier`, validating only the new delta, contradictions/disagreements, multiplicity, arrival mismatch, and waiting-stay precondition — letting monotonicity, non-target preservation, and unsolicited-arrival rejection hold by construction (§8.8). Include structured `arrival` reporting for unidentified-source `memberTransition`s (`graph/candidates.ts:71`) as part of the same frontier contract.
3. **Decompose `replay.ts` along step-local vs. end-of-path lines:** split its 6 roles (§8.4) so step-local verification, Scenario-step guard/scope checks, entry-opening, and `instructionFor()` + existing path-free `lowerStep()` emit only the newly unlocked `ResolvedPathStep` delta (and `PathFrontier` when missing), while deferring `CheckProvider`s, whole-run evidence, `digestOf(history)`, and deterministic `compileTest()` verification to end-of-path finalization (§8.5).
4. **Explicit contract for skipped unidentified leaves:** as part of the observation boundary (and before relaxing global `assertFrontier`), settle how an unidentified leaf outside the intended progression is represented, lowered, and indexed by checks — closing the `I3(b)`/`I5(b)` vs. `lower.ts:60` gap (§11.1).
5. **Opaque immutable continuation token across `@journey-mesh/plugin` and `@journey-mesh/host`:** pass an explicit immutable continuation value (not a mutable semantic session manager, §8.7) between `deriveItem()` and `ModelMaterialisation`, keeping the single mutable loop in the host where `JourneySession` already lives, while keeping `integrate()` for recognition translation, `agreedRepresentations()`, and post-acquisition `compileTest()` + `requireRecordedResolution()` intact.

### Separate & Deferred Work

- **Independent semantic correction (separate track):** Replacing or scoping `occurrenceOnce`, `roundRobin`, and `quiescent` — together with defining the explicit caller selection input, revisiting the `replay.ts:567` active-invocation completion policy, and deciding the `replay.ts:471` unrelated-conflict scope — is a **separate semantic correction** that can be designed and justified independently of the Option B integration redesign.
- **Explicitly deferred:** Step 5 (on-demand Graph `evaluate()`), generalized objective-directed search, mutable collections, and any Node–Reference–Frame exploration remain deferred until a concrete requirement establishes their necessity.

---

## 15. Final Verification & Isolation Audit

### 15.1 Verification Results (in `../journey-mesh-spike`)

Step 6 edited **only** `spike-report.md` (zero edits to any `.ts`, `.mjs`, `.json`, or `docs/` file since the Step 4 verification pass). `pnpm lint` and the git isolation audit were re-run after finalizing `spike-report.md`.

| Command | When run | Result | Notes |
| --- | --- | --- | --- |
| `pnpm build` | Post-Step-4 *(no code changes in Step 6)* | **PASS** (exit 0) | `tsc -b` + `apps/report-renderer` Vite build (`42` of `43` workspace projects). |
| `pnpm typecheck` | Post-Step-4 *(no code changes in Step 6)* | **PASS** (exit 0) | `tsc -b --pretty false` + all `42` workspace projects including `typecheck:test` (`17s`). |
| `pnpm --filter @journey-mesh/model-ujg test` | Post-Step-4 *(no code changes in Step 6)* | **PASS** (exit 0) | `498/498` passed (`471` existing + `27` spike tests: `8` baseline, `11` intent/probe, `8` deferred). |
| `pnpm test` (workspace-wide) | Post-Step-4 *(no code changes in Step 6)* | `9/9` script tests **PASS**; 1 pre-existing failure in `@journey-mesh/example-nextcloud-filesharing` (`16/17`, test 6 `JourneyConfigError`) | Pre-existing on `36a2632`: `test/architecture.test.ts` reports outdated `examples/nextcloud-filesharing/generated/ios-recipient-sharing.ujg.yamlld` (`web-ios` policy changed in `36a2632`, which updated only `native-recipient-sharing`). Confirmed independently on the untouched main workspace. |
| `pnpm -r --no-bail --filter '!@journey-mesh/example-nextcloud-filesharing' --if-present run test` | Post-Step-4 *(no code changes in Step 6)* | **PASS** (exit 0) | `Scope: 41 of 43 workspace projects` (all remaining projects excluding `example-nextcloud-filesharing` and root passed, `22s`). |
| `pnpm lint` | **Post-Step-6** *(re-run after final report edit)* | **PASS** (exit 0) | `node scripts/lint.mjs`: 0 architecture/vocabulary/complexity violations; 33 pre-existing advisory warnings. |

### 15.2 Isolation Audit

Branch `spike/intent-driven-resolution` at `ea8fd9f` (`"checkpoint 2, step 4"`, above `0dae5e7` `"checkpoint 1"` and baseline `36a2632` `"checkpoint 4"`):

`git -C ../journey-mesh-spike diff --stat 36a2632` (all 9 files added relative to baseline `36a2632`):
```text
 packages/model-ujg/test/spike/baseline.test.ts | 339 ++++++++++
 packages/model-ujg/test/spike/continue.ts      | 390 +++++++++++
 packages/model-ujg/test/spike/deferred.test.ts | 896 +++++++++++++++++++++++++
 packages/model-ujg/test/spike/fixtures.ts      | 399 +++++++++++
 packages/model-ujg/test/spike/intent.test.ts   | 746 ++++++++++++++++++++
 packages/model-ujg/test/spike/measure.ts       | 235 +++++++
 packages/model-ujg/test/spike/resolver.ts      | 466 +++++++++++++
 spike-report.md                                | 722 ++++++++++++++++++++
 spike.md                                       | 464 +++++++++++++
 9 files changed, 4657 insertions(+)
```

`git -C ../journey-mesh-spike status --short --untracked-files=all` (uncommitted Step 6 report finalization on top of `ea8fd9f`; zero untracked files):
```text
 M spike-report.md
```

Total files added relative to baseline `36a2632`: **9 files** (7 under `packages/model-ujg/test/spike/`, plus `spike-report.md` and `spike.md`). **Zero** files under `packages/*/src/` or `docs/` (or any file tracked in `36a2632`) were modified.

Main workspace `/Users/zavalit/Projects/openuji/funding/applications/fediversity/journey-mesh` (`git status --short --untracked-files=all`, branch `refactor/ujg-integration` at `36a2632`):
```text
?? spike.md
```
