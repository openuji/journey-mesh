# Target Architecture — Relationship-Centric Materialisation

> **Status: Finalized architecture specification — Checkpoint 1 accepted; Checkpoint 2 implemented and awaiting review (Checkpoint 3 not started).**
> Grounded in Journey Mesh `refactor/ujg-integration` (`d550da3`, code baseline `36a2632`), pinned UJG Editor's Draft `f5753905b1670fea667caded85dd304668841b4c`, and the concluded spike on `spike/intent-driven-resolution` (`spike-report.md`, Decision Gate **B**).
>
> - **Spike concluded:** Experimental files on `spike/intent-driven-resolution` (`packages/model-ujg/test/spike/*`) are **not** extended, promoted, or used as a production foundation.
> - **Foundation retained:** Existing UJG Graph semantics and `Configuration` occurrence state are retained (no Node–Reference–Frame replacement), without claiming `Configuration`'s exact representation is optimal.
> - **Primary acceptance criterion:** Architectural simplicity — not merely reduced resolution work.

---

## 1. Core Thesis

Today, materialisation treats a **whole replayed prefix path** as its unit of work. On every missing concrete fact, `deriveItem()` calls stateless `ModelMaterialisation.resolvePath()`, which rebuilds the model, re-opens from an empty `Configuration`, re-runs `Resolver.resolve()` from step 0, re-runs monolithic `replay()` (`644` raw / `542` code LOC), checks prefix continuity via `noContinuation()`, re-lowers the entire prefix, drops `awaitsMember` placeholders, diffs `performed` steps with `isDeepStrictEqual`, and slices `steps.slice(performed.length)` to find what to run next.

This specification makes an **independently authorized, realized, and verified semantic relationship** the fundamental unit of materialisation:

1. **Enter** — arrive independently at an `OpenRef` for a `SessionKey`, or continue into a current Scenario subject `CompositeState`.
2. **Move** — take one authorized Graph candidate (selected transition, `AdjacentTransition`, `CompositionTransition`, `InvokingTransition`, `OutgoingTransition`, or immediate Graph-required `fromExit` continuation).
3. **Observe** — explicitly observe a designated active `State` without taking a movement.
4. **Establish** — supply the single typed concrete answer for the currently active `Frontier` (`entering`, `arrival`, `selection`, or `objective`).
5. **Finalize** — close the intended experience, enforce explicit completion and witness gates across all participating sessions, attach checks and audit evidence, and produce the reproducible record.

A path is no longer the primary acquisition or realization artifact. It is the **final compiled projection** (`JourneyPlan`) of the realized relationships, so `@journey-mesh/runner` and normal offline execution remain unchanged and model-independent.

```mermaid
flowchart LR
  sel["Selector (step-level; batch adapter for focus)"] -->|"enter / move / observe / complete"| auth["Model binding: Semantic authority"]
  auth -->|"authorized delta + expected continuation (or frontier)"| lower["Local lowering (instructionFor, lowerStep, lowerRecognition)"]
  lower -->|"delta steps or PathFrontier"| host["Host: deriveItem (owns live JourneySession)"]
  host -->|"recognize / derive / run / continueWith"| exec["Executor + Provider + JourneySession"]
  exec -->|"accepted outcome or recognized answer"| host
  host -->|"advance accepted continuation / establish / finalize"| auth
  auth -->|"finalized trace"| fin["Single offline compileTest + MaterialisationRecord"]
```

No new manager, engine, transaction subsystem, session protocol, intention language, generalized search engine, or lowering intermediate representation is introduced.

---

## 2. Settled Design Decisions & Architectural Invariants

### 2.1 Settled Design Decisions

| Topic | Final decision |
| --- | --- |
| **Observation scope** | Observe **selected and explicitly required** `State`s by default. Do **not** preserve automatic sibling observation solely for snapshot compatibility. Preserve legitimate accessibility coverage through explicit requirements (§3). |
| **`ConcreteScope` non-monotonicity** | Retain the currently supported **monotonic evidence model**. Fail explicitly where later evidence would reinterpret an earlier committed experience. Do **not** introduce per-visit concrete identities, mutable collections, general temporal evidence management, or a generalized epistemic dependency tracker (§6–§7). |
| **`ModelMaterialisation` cutover** | Replace the existing contract **coherently** once the replacement supports all existing consumers. Do **not** maintain two permanent materialisation architectures (§12, §14). |
| **Completion** | Completion belongs to the **intended experience**. Active-invocation rejection may remain an explicit compatibility default, not a normative Graph rule. Preserve immediate required exit continuations, and ensure final Scenario completion accounts for obligations across **all participating sessions** (§4). |
| **Sequencing** | Design the **selector contract alongside** relationship-centric materialisation — do not postpone it until after implementation, and do not hide automatic progression/scheduling behind an incremental interface (§5, §14). |

### 2.2 Architectural Invariants

Existing invariants in `docs/architecture.md` remain intact — including `Model authority`, `Preparation boundary`, `Derived materialisation`, `Continuation safety`, `Co-presence`, `Coverage`, `Conditions`, `Document edge`, `Domains`, `Representation`, `Concrete identity`, `Acquisition`, `Execution support`, and `Model independence` — with **one** existing invariant refined when implemented:

- **Resolution** *(replaces `docs/architecture.md:89` when implemented)*: Selection proposes semantic relationships, the Graph permits each movement, and configuration selects a selector or resolver and its declared selection inputs without bypassing Graph authority.

Seven single-sentence boundary rules govern relationship-centric materialisation (to be added to `docs/architecture.md` alongside their enforcing checks in the same implementation commit, per `AGENTS.md`):

1. **Status separation:** Active, recognized, selected, and observed `State` occurrences are distinct; neither co-presence nor transition eligibility creates a progression, recognition, or observation obligation.
2. **Explicit completion:** An intended experience completes only when its declared completion condition holds and no un-deferred required continuation or unresolved obligation remains across its participating sessions.
3. **Single semantic ownership:** Established occurrence state and validated concrete evidence travel together inside one immutable semantic state; derived views and caches never carry independent semantic authority.
4. **Separated continuation concerns:** Fundamental semantic state, selection context, and experience trace remain distinct immutable records even when carried together inside one opaque continuation.
5. **Constrained establishment:** Concrete evidence enters an established semantic state only through a single operation scoped to the active requested frontier, leaving unrelated occurrences and prior evidence unmodifiable by construction.
6. **Authorization before interaction:** Every movement, observation, and recognition request is independently authorized against the Graph and applicable Scenario authority before any physical interaction occurs.
7. **Accepted progression & deterministic publication:** A live session adopts a continuation's next state only after the emitted physical step is accepted, and no generated materialisation document is published unless a single offline compilation over the complete accumulated evidence reproduces the full realized experience.

---

## 3. State Occurrence Statuses & Observation Semantics

Today, `replay.ts:352, 587` emits every `observableLeaf` on every `open()` and `flush()`, collapsing *active* into *observed* (and, once `frontier` is absent, into *must be recognized*, causing `lowering/lower.ts:60` to throw on any skipped unidentified leaf).

### 3.1 Four Distinct Occurrence Statuses

Orthogonal to outgoing-transition **eligibility** and invocation **suspension**:

| Status | Meaning | Obligations created | What it does **not** establish |
| --- | --- | --- | --- |
| **Active** | Currently occupied in `Configuration` (`status === "active"`). | None on its own. | Not an obligation to progress, recognize, or observe. |
| **Recognized** | Its `StateCollection` (and enclosing collection scopes) holds validated evidence (`member` key, locator matches, optional `MemberLocator`, `complete` flag). | None on its own; enables identity/guard lookup and scoped lowering. | Does not select the occurrence, trigger a move, or prove live presence. |
| **Selected** | Designated as the target/source of the current realization step (or an explicit `Observe` step). | Requires its own missing concrete fact (if any) and identification of any unidentified `StateCollection` in its `ancestry()` (`ConcreteScope`). | Does not select co-present siblings or require observing unrelated subtrees. |
| **Observed** | Physically verified via a lowered `StatePlanOperation` at a concrete point in the realization sequence. | Must be identified (with all enclosing `StateCollection`s in `scope`) and have a `MemberLocator` before lowering. | Matches declared locators at that instant only — not stay continuity across checkpoints (`unverifiedRetention`) and not observation of unselected siblings. |

### 3.2 Three Distinct Observation Concepts

| Concept | Definition | Owner |
| --- | --- | --- |
| **Required observation** | A `State` occurrence that must be verified because it is: (a) explicitly requested by an `Observe` step, (b) the identified settled stay opened by `Enter` or entered/resumed by a non-required `Move` (including a resumed invocation source stay), (c) the settled source `State` preceding an interactive `Move` (also supplying `JourneySession.confirmSource()`, `packages/runner/src/journey-session.ts:82-87`), or (d) explicitly required by a `CheckProvider` (e.g. `focus/restore`, `packages/model-ujg/src/planner/checks.ts:114`) or declared `Step` observation requirement. | Selector, semantic authority, and check/coverage declarations |
| **Emitted observation instruction** | A `State` `Instruction` / lowered `StatePlanOperation` placed into the realized trace at a dense `sequence` index (deferred across immediate `required` exit continuations, preserving `planner/verify.ts:move()`). | Step-local emitter + `lowerStep()` |
| **Successful physical verification** | The executor completes `session.run(state)` without error on the live application (matching its scoped `ObservationBinding`s). | Host + executor (`JourneySession`) |

- **No automatic sibling dumps:** Co-present `State`s — whether inside an unidentified `StateCollection` or an ordinary already-identified sibling Journey — are **not** emitted unless they are required observations. Existing snapshot tests that depended on automatic sibling dumps are updated explicitly in Checkpoint 1 (dropping unrequested sibling assertions or declaring explicit observation requirements where coverage is intended).
- **Accessibility coverage via explicit requirements:** Accessibility observers (such as `observer-axe`) and check providers (such as `focus/restore`) retain full coverage through explicit `Observe` steps, selected/entered/resumed `State`s, and `CheckProvider` anchors — never by accidental emission of unrelated co-present siblings. Unobserved active siblings remain transparently absent from emitted steps and recorded in omitted/unobserved evidence.
- **Enclosing-scope completeness:** `awaitsMember()` (`instruction.ts:24-25`) is strengthened to check both the leaf's own `member` and every enclosing `StateCollection` in `instruction.scope` from `startOf()` (`observability.ts:97-98`), because `enclosingMembers()` (`graph/position.ts:40-41`) currently skips `undefined` members silently.

### 3.3 Semantic Occurrence Retention vs. Physical Observation vs. `CheckProvider` Anchoring

Eliminating automatic sibling emission requires separating three properties that previously coincided when every stable configuration emitted all `observableLeaves`:

| Concept | Meaning | How established |
| --- | --- | --- |
| **Semantic occurrence retention** (`invocationReturn.sourceCurrent`) | Whether the exact resumed `vertexOccurrence` still exists at the first following stable configuration (after immediate `required` continuations drain) that has at least one observable leaf. | Pure Graph lifecycle (`Configuration.journeys`), independent of whether an unrequested sibling `StatePlanOperation` was emitted. Absent (`undefined`) only when no observable stable configuration follows (for example, exiting a root Journey leaves zero observable leaves, so `focus/restore` fails closed). |
| **Physical observation** (`StatePlanOperation`) | An emitted and executed check of declared `ObservationBinding`s at a point in the sequence. | Only for required observations (§3.2). Replacing a resumed stay with a multi-leaf `CompositeState` does not emit unrequested sibling `StatePlanOperation`s. |
| **`CheckProvider` anchoring** (`ReplayedMove.atInstruction` → `PlanCheck.at`) | The emitted `StatePlanOperation` at which a run-side observer (such as `focusRestoreObserver`, on `stage === "state-asserted"`) executes a proposed check. | Set only when an actual `State` checkpoint is emitted after the move. If a provider proposes a check after a move with no emitted checkpoint (e.g., an arbitrary provider after an unobserved multi-leaf re-entry, or `focus/restore` after a root exit), compilation fails closed (`checks.ts:114`). If a resumed stay survived, §3.2(b) emits it automatically; if it was replaced by a multi-leaf `CompositeState`, Graph lifecycle sets `sourceCurrent = false` so `focus/restore` emits no spurious check and no sibling is dumped. |

---

## 4. Explicit Completion Semantics

1. **Experience-owned completion:** An intended experience finishes when its selector returns `complete`, independent of whether optional outgoing Graph transitions remain available. Quiescence (`"quiescent"`) is not a completion rule of this architecture.
2. **Immediate Graph-required continuations:** An un-deferred `fromExit` continuation (`kind: "required"`) is an immediate normative UJG consequence (`graph/index.md:107-109, 345`) and **must** drain before `Finalize` or before any subsequent optional movement (failing if unresolved, conflicted, or ambiguous across multiple sources).
3. **Active-invocation policy (compatibility default, not a Graph rule):** Refusing to finish while an `InvokingTransition` is active (`kind: "constraint"`) is a Journey Mesh policy, not a normative UJG rule (`graph/index.md:327-373`). The experience carries an explicit completion predicate checked at `Finalize`:
   - *Compatibility default:* reject completion if any participating session has an active invocation.
   - *Explicit open-invocation completion:* permit completing while an invocation remains active (e.g. an open-dialog inspection test), recording the still-active invocation explicitly in evidence.
4. **All participating sessions at final Scenario completion:** During realization, co-present sessions do not create progression obligations for one another (while an un-deferred `required` continuation in a session must still drain before ending or leaving that step's obligation unresolved). At **final Scenario completion**, `Finalize` verifies obligations across **all participating sessions**: zero pending `required` exit continuations, satisfaction of the active-invocation completion predicate in every participating session, exhaustion of all expanded Scenario `Step`s (`nextStepIndex === steps.length`), witnessing of every required `ObservableCondition`, and witnessing of every fixture `MemberRequirement` (with `Environment` effect verification at execution). A Scenario `Step` ends when its intended progression completes and its required continuations drain, permitting zero-interaction observation, early exit, and re-experiencing a retained subject (`scenario/index.md:91-93`).

---

## 5. Resolver-Independent Selection Contract

**`Scenario` is only one possible resolver — not the fundamental abstraction of Journey Mesh.** Scenario `Step`s, `Condition`s, `MemberRequirement`s, and explicit `Command` selection lists are *not* universal resolver requirements. Both the built-in `scenario` resolver and external model-extension resolvers consume the same native step-level selection contract over `SemanticState`, while any Scenario-specific validation (`ScenarioAuthority`) is attached orthogonally by the verifier and remains excluded from model extensions (`docs/architecture.md:91`).

### 5.1 Why `Resolver.resolve()` Cannot Stay the Fundamental Contract

Today, `Resolver.resolve(input): readonly PathProposal[]` (`planner/resolver.ts`) returns complete `PathProposal`s (or frontier-ending prefixes) from scratch. On every acquisition, the legacy loop re-opened every session, re-ran `walk()` over `occurrenceOnce` + `roundRobin`, and rebuilt the entire prefix just to advance one frontier.

### 5.2 Native Step-Level Contract (`StepResolver` and `Selector`)

Built-in and external resolvers share one pure step-level contract, `Selector`: the offline driver (`planner/replay.ts:drive()`) turns each decision of either into one step for the step-local verifier (`planner/verify.ts:verifyStep()`). An extension registers a `StepResolver`, whose `start()` returns its `Selector`, through the existing `ujgModelExtension/v2` contract without introducing a new extensibility framework (`UjgModelExtension.resolvers` accepts `ModelResolver = Resolver | StepResolver`). The compiler builds the built-in `scenario` selector directly, together with its orthogonal `ScenarioAuthority`, from one parse of the Scenario options:

- **`StepResolver<C>`** (`planner/resolver.ts`, `extension.ts`):
  - `name: string`, optional `policies?: ResolverPolicies`, optional `bind?(policies): StepResolver<C>`.
  - `start(input: SelectionInput) → Selector<C>`, where `SelectionInput = { model, selection?, options? }` (`selection` and `options` are opaque to the core and host — never required to be a Scenario IRI or a `Command` list; a resolver validates its own input once at startup).
- **`Selector<C>`** (`planner/resolver.ts`, `extension.ts`):
  - `name: string` (nonempty; it names an external selector's proposal, so no resolver's `selection` becomes proposal identity), optional `policies?: ResolverPolicies`, optional `completion?: CompletionMode` (validated fail-closed against the two declared modes; default `"reject-active-invocations"`).
  - `initialContext() → C` — returns the resolver's opaque, immutable cursor (kept strictly outside `SemanticState`, §6).
  - `select(model, semanticView, selectionContext) → { context: nextSelectionContext, decision }`.
- **`semanticView`** is a read-only view of the current `SemanticState` (per-session `configuration`, `candidates`, `permitted`, optional `blocker`, plus read-only `KernelView` for speculative lookahead — never mutable state and never exposing `perform()`/`take()`). `extension.ts` also exports `sessionId`, the key of `semanticView.sessions`, and `observableLeaves`, so external step-level resolvers can read their sessions and construct `StayRef` values for `observe` without re-implementing either.
- **Cursor ownership:** Callers adopt `nextSelectionContext` **only** when `decision` is accepted; `needs` and rejected decisions leave the accepted cursor unchanged.
- **Orthogonal authority:** The compiler/verifier binds `authority?: ScenarioAuthority` *separately* from `Selector`. `Selector` never embeds `ScenarioCursor`, `ScenarioAuthority`, or Scenario provenance requirements; external resolvers operate strictly on the structural Graph and are rejected if they receive `conditionAssumptions` or emit Scenario-owned provenance keys (`docs/architecture.md:91`, enforced by `planner/verify.ts:assertExtensionProvenance()`, the compiler's `conditionAssumptions` refusal, `boundaries.test.ts`, and the native step-resolver cases in `resolver.test.ts`).
- **`decision`** is one of five exhaustive outcomes:
  1. `enter(openOrArrive, provenance?)` — independent arrival (`OpenRef` + `SessionKey`) or continuation arrival at a current subject `CompositeState`.
  2. `move(candidateRef, provenance?)` — one currently offered Graph candidate (including any `required` exit continuation, `AdjacentTransition` member step, `CompositionTransition`, `InvokingTransition`, or `OutgoingTransition`).
  3. `observe(stayRef, provenance?)` — explicitly observe a designated active `State` without taking a movement.
  4. `needs(frontier)` — request a single missing `arrival` or `objective` `Frontier` when the selector cannot name a `candidateRef` without first identifying an active stay or recognizing a collection. *(The semantic verifier independently checks that `frontier` is genuinely missing and lies in the relevant `ancestry()`; a selector can never fabricate a frontier.)*
  5. `complete(evidence?)` — declare that no further relationship is requested by the intended experience (with optional selector-owned planned evidence).

**Why proposals are never reconstructed after acquisition:** After `Establish` updates `SemanticState` with the newly acquired fact, the host does **not** call `select()` from step 0. It calls `select(model, view(semanticState'), selectionContext)` with the retained `selectionContext`, resuming directly at the exact unresolved point for *any* `StepResolver` — built-in `scenario` or external.

**Built-in `scenario` selector — one implementation of `Selector` (no new intention language, no generalized search):**
- Uses only existing UJG IRIs and existing Scenario/observability structures supplied via `ResolverSelection.options` (`packages/plugin/src/plugins.ts:80`):
  - *Immediate required continuations:* selected deterministically whenever `candidate.required` is pending (narrowed only by declared `MemberRequirement`s when multiple concrete destinations exist); fails closed if unresolved, conflicted, or ambiguous.
  - *Explicit selection items:* matches permitted candidates in scope using existing UJG IRIs (`Command`, `transition`, `journey`, `state`, `target`, `direction`, `effect`), filtered by `Condition` eligibility (within the selected candidate's `ConditionalTransitionSet` closure) and narrowed by `MemberRequirement`s (reusing `memberPath()` in `planner/members.ts:73-93` for bounded `StateCollection` adjacency traversal — no generalized graph search).
  - *Explicit `observe` / end of list:* emits `observe(stayRef)` for an explicit inspection target or `complete()` once all selections (and Scenario `Step`s) are exhausted.
  - *Fail-closed ambiguity:* if zero permitted eligible candidates match, reports why (`not-offered`, `held`, `excluded`, `unresolved-guard`, `condition-conflict`); if more than one matches (e.g. two siblings sharing a `Command`, or `publish` vs. `delete`), fails closed as ambiguous — never breaking ties by serialization order, alphabetical order, or round-robin.
  - *No missing-evidence bypass:* if a candidate carries `candidate.unknown` (`entering`, `selection`, or the new structured `arrival` from `graph/candidates.ts:71`), or if narrowing/guard evaluation/member navigation depends on an unrecognized collection in `ancestry()`, `Frontier` is emitted *before* committing the move.

**No hidden automatic progression or scheduling:**
- The `Selector` contract has **no** `Progression` slot, **no** `Scheduling` slot, **no** `occurrenceOnce`, **no** `roundRobin`, **no** `incomingCrossings`, **no** `resolutionState` cycle hashing, and **no** `"quiescent"` endpoint. Automatic progression and scheduling (`scenario/{progression,scheduling}.ts`) are **not** hidden behind `select()` or stored inside `selectionContext`.
- Suites that declare a `Scenario` without explicit selection disambiguation where multiple optional transitions exist (e.g. co-present `Search` + `Download` + `Open options`) fail closed as ambiguous rather than being scheduled automatically. *(As a temporary Checkpoint 1–4 compatibility bridge, `selectUnambiguous()` handles strictly linear single-path Scenarios with `options.select === undefined` so committed example sidecars remain valid until Checkpoint 5 refreshes them.)*

### 5.3 Preserving Batch Proposals for Coverage Extensions (`@journey-mesh/focus`)

Coverage extensions such as `@journey-mesh/focus` (`packages/focus/src/invocations.ts`, via `ujgModelExtension/v2`) legitimately compute **multiple** complete structural witness `PathProposal`s (one per `InvokingTransition → JourneyExit` return alternative) without consuming Scenario `Condition`s (`docs/architecture.md:90`) and without using Scenario-style selection inputs. They remain supported on `UjgModelExtension.resolvers` as batch `Resolver`s: a proposal is already a list of `ProposedStep`s, so the offline driver feeds each one to the same step-local verifier, local lowering and finalizer, without an adapter. Whole-path generation stays strictly an extension strategy, never the fundamental realization contract.

### 5.4 Speculative Lookahead vs. Authoritative Realization

The architecture strictly separates **speculative lookahead** from **authoritative realization**:

- **Speculative lookahead (`KernelView.open`, `KernelView.apply`):** Read-only, side-effect-free simulation that a resolver may invoke *internally* when planning (for example `memberPath()`'s bounded adjacency BFS over a `StateCollection`, `qualifyingDestinations()` where one movement has several concrete destinations, `focus/invocations`'s witness search, or `enterStep()`'s one-time entry-assignment lookup). Speculative `Configuration`s are discarded on return, never mutate `SemanticState`, and never produce `ResolvedMove`s or instructions. An ordinary single-step `scenarioSelector` movement does **not** call `kernel.apply()` at all (member-subject updates record `subjectOwner` and resolve from the authoritative next `SemanticView`). Such a movement therefore costs no lookahead and exactly one authoritative application.
- **Authoritative realization (`perform()` / `resolveMove()`):** Executed **exactly once** per accepted relationship inside the step-local verifier, producing the expected post-state `SemanticState` and `ResolvedMove` from which `instructionFor()` and `lowerStep()` emit steps.

Temporary drivers, duplicated transformations, and adapters of the migration, and the checkpoint that removes each:

| Temporary mechanism | Why it exists | Removal checkpoint |
| --- | --- | --- |
| `scenario/resolve.ts:moved()` `kernel.apply()` | Previously computed `subjectAfter()` eagerly inside `moved()`. | **Removed** *(Checkpoint 1 follow-up; replaced by reading `subjectOwner` from the authoritative next `SemanticView`)*. |
| `selector.ts`: `driveSelector()`, `applyEnter()`, `applyMove()`, `applyObserve()`, `decisionToStep()`, `collectProposal()`, `proposalSelector()` | Bridged `Selector` into monolithic whole-proposal `replay()`, applying each movement twice. | **Removed** *(Checkpoint 2; `drive()` passes each decision to `verifyStep()`)*. |
| `compile.ts:resolveProposals()` whole-proposal `replay()` handoff | Fed `PathProposal[]` to monolithic `replay()`. | **Removed** *(Checkpoint 2)*. |
| `scenario/resolve.ts:scenarioResolver()` | Legacy `Resolver` wrapper used only by tests. | **Removed** *(Checkpoint 2)*. |
| `compile.ts`: `awaitsMember` stripping | Frontier-only stripping of emitted placeholders. | **Removed** *(Checkpoint 2; a deferred observation is never emitted)*. |
| `compile.ts:resolveEdAcquisition()` | Legacy acquisition helper. | **Checkpoint 4**. |
| `planner/finalize.ts:assertFrontier()` global `frontierOf()` | Validates frontiers across the whole configuration until `Establish` lands. | **Checkpoint 3**. |
| `ModelMaterialisation.resolvePath` / `integrate`, `ResolvedPath.history`, `requireContinuation()` | Existing plugin/host prefix-reconciliation contract. | **Checkpoint 4**. |
| `scenario/resolve.ts:selectUnambiguous()`, `history.ts` (`noContinuation`, `gainsOf`, `refines`, `Resolved`), `Footprint.conflicts` / `continuationWrites` | Keeps linear committed example sidecars (`resolver: null`) and legacy compatibility tests intact until final refresh and cutover. | **Checkpoint 5**. |

---

## 6. Retained State & Continuation Model

### 6.1 Three Distinct Immutable Records Inside One Opaque Continuation

Between realization calls, the opaque, frozen, data-only continuation crossing `@journey-mesh/plugin` carries **three distinct immutable records** — `(semantic, selection, trace)` — rather than one undifferentiated object. Fundamental Graph state stays strictly separate from selection progress and compilation bookkeeping:

| Record | Ownership | Purpose |
| --- | --- | --- |
| **`SemanticState`** | Semantic authority (Graph + evidence) | The authoritative meaning of the established experience right now. Zero selector cursors, zero `sequence` numbers, zero lowered steps, zero `WeakMap`s. |
| **`SelectionContext`** | Selector (plus verifier-owned Scenario slice) | Where selection stands in the intended experience (selector cursor + explicit completion predicate + when Scenario authority is active, a separate verifier-updated Scenario progress slice that external selectors cannot write, preserving `docs/architecture.md:90`). |
| **`ExperienceTrace`** | Emitter / finalizer (compilation bookkeeping) | Append-only semantic history, check metadata, emission counters, deferred-observation marker, and audit accumulators needed only for local lowering continuity, `CheckProvider`s, and `Finalize`. |

*(Note on naming: this opaque value is the model's realization continuation — distinct from `@journey-mesh/runner`'s fallback-attempt `Continuation` type in `packages/runner/src/continuation.ts:12`.)*

### 6.2 Field-by-Field Review (Including Dropped & Derived Items)

Every proposed field is accounted for explicitly:

| Field | Owner | Justification |
| --- | --- | --- |
| `sessions`: `Map<SessionKey, Configuration>` *(occurrence tree only: `journeys`, `composites`, `next`)* | `SemanticState` | Established multi-session stay identities, containment, invocations, entries, and bound member keys. Embedded `structure` is **removed** from `Configuration` so it cannot duplicate or drift from `evidence`; the Graph kernel is given it with each evaluation. |
| `evidence`: validated `(ConcreteStructure, Recognition)` | `SemanticState` | Single monotonic concrete-evidence snapshot shared across sessions; exported verbatim as `RecordedPath.representation` at finalization. Until `Establish` replaces it between realizations (Checkpoint 3), it is the planner kernel's one `representation`. |
| `pendingFrontier?`: semantic `ConcreteFrontier` identity (`{ session, kind, ... }`) | `SemanticState` | Names the single active missing fact awaiting `Establish` (without carrying lowered `stoppedAt` or `sequence`). |
| `cursor`: selector's opaque immutable state | `SelectionContext` *(selector slice)* | Resumes `select()` after `Establish` or `Move` without reconstructing earlier proposals (e.g. selection index, or batch `(proposalIndex, stepIndex)`). |
| `completion`: explicit completion predicate | `SelectionContext` *(verifier slice)* | Governs active-invocation acceptance at `Finalize` (default: reject active invocations). |
| `scenario?`: `{ nextStepIndex, memberWitnesses, sessions: { stepIndex, subjectOccurrence, experienced, witnessed } }` | `SelectionContext` *(verifier slice, Scenario only)* | Updated **only** by the verifier; enforces Scenario `Step` order, subject scoping, and per-session and fixture-member witnessing without letting selectors spoof authority. |
| `history`: canonical `HistoryRecord[]` *(session, instruction, occurrence, lifecycle, checkpoint/continuity, `opensEntry`/`entryOpening`)* | `ExperienceTrace` | Canonical semantic record of emitted steps; feeds `digestOf` (`resolution`) and complete-experience parity at `generate()` without retaining lowered `ResolvedPathStep`s. |
| `moves`: `ReplayedMove[]` + `pendingMoves` indices | `ExperienceTrace` | Settled at each checkpoint (`atInstruction`, `invocationReturn.sourceCurrent`) and passed to `CheckProvider`s at `Finalize`. |
| `emission`: `{ sequence, checkpoint, nextSessionInstance, bySession: { instance, opening?, pendingObservations, lastObservedStays, lastTarget? } }` | `ExperienceTrace` | Dense `sequence`/`checkpoint` counters, one-shot `opening` (`frameOpening`), required stays awaiting deferred flush, last-observed `vertexOccurrence`s (for `continuity`), and `lastTarget` (`EntryTarget`) for `stoppedAt`. |
| `audit`: `{ discovered, conditionExcluded, seenExclusions, scopeLeft, unverifiedRetention, resolverEvidence }` | `ExperienceTrace` | Planned coverage and diagnostic evidence emitted at `Finalize` (`evidence.ts`). |
| **Generalized `Epistemic dependencies` set** *(from earlier draft)* | **Dropped** | **Not introduced.** Avoids a new dependency-tracking subsystem; replaced by establish-before-commit, rejecting unsupported refinements, and deterministic final compilation (§7.2). |
| `UjgModel`, static `ScenarioAuthority` | **Derived (cached per snapshot)** | Built once per `ResolvedUjgDocumentGraph` and cached on the plugin alongside `graphs` (`plugin.ts:134`). |
| `Evaluation` `WeakMap`, `concreteStructure` index `WeakMap`, `SemanticKernel` / `KernelView` | **Derived (ephemeral)** | Pure projections of `(model, semantic.sessions, semantic.evidence)`; never stored in the continuation or synchronized by callers. |
| `Candidate`s, `Footprint`s, `disagreements`, `ResolvedPathStep`s, `PathFrontier`s, `PlanCheck`s, `digestOf` | **Derived (on demand)** | Computed at the point of use. *(Offline non-acquiring compilation with upfront `RepresentationInput` may still surface `representationDisagreements` in evidence as in `planner/finalize.ts`; live `Establish` rejects disagreements immediately.)* |

### 6.3 Immutable Continuation Values vs. Mutable Semantic Services

Every model-binding operation (`start`, `step`, `establish`, `finalize`) is a pure function returning frozen, data-only values (no closures, no `WeakMap`s, no handles). There is **no** mutable semantic session service to allocate, track, dispose, or guard against use-after-close. Mutability stays confined to the single component that already owns a mutable live application: `deriveItem()` (`packages/host/src/materialisation/materialise.ts:177-215`) and its `JourneySession` (§9).

---

## 7. Constrained Evidence Establishment & Non-Monotonicity

### 7.1 `Establish`: One Constrained Operation

Concrete evidence enters `SemanticState` exclusively through `establish(model, continuation, answer)`, requiring `semantic.pendingFrontier !== undefined` and translating `answer` (`RecognizedMembers` or `RecognizedSelection`) strictly for that single frontier (reusing `acquisition.ts`'s `keyed`, `adjacency`, `entryBoundTo`, and `mismatchOf` rules). `graph/candidates.ts:71` is updated to attach a structured `arrival` `Unknown` (instead of a plain `limit` string) when a `memberTransition` originates at an unidentified stay.

- **Guaranteed by construction (no after-the-fact diffing):** prior evidence cannot be dropped or rewritten; no fact can be injected for a non-frontier stay; `next`, `composites`, non-target `journeys`, `vertexOccurrence`, `entry`, `status`, and `invokedFrom` cannot change; no `sealed()` map-copy workaround or paired-kernel pointer check is needed; and only the new delta is validated against existing `concreteStructure` / `recognitionInformation` indexes (avoiding `O(K · |R|)` full re-scans).
- **Still validated on every `Establish` (untrusted external evidence):**
  - *Delta structural validity:* scope, distinct non-empty keys, `selectableEntries`, `EntryBinding` uniqueness, duplicate-key rejection, and `AdjacentTransition` border symmetry (`validateBorders`, `graph/concrete.ts:126-135`).
  - *Contradiction & disagreement checks:* no conflicting recognition for an already-recognized `(collection, scope)` (`acquisition.ts:106`), and no `disagreements` against pre-supplied expected structure or currently occupied stays (`representation.ts:15-17`).
  - *Multiplicity & arrival mismatch:* `entering` ≥ 1 destination; `arrival` === 1 intended member plus `focused` vs. `intended` `mismatch` reporting (`acquisition.ts:90-94`); `selection` === 1 permitted entry; `objective` yields a recognition (`incomplete` fails when evaluating a unique member requirement).
  - *`arrival` waiting-stay precondition:* exactly 1 active unidentified stay matches `(entry, vertex, scope)`, and **no** descendant stay in its `withinScope` already holds a `member` (preventing silent rewriting of a bound descendant's `ConcreteScope`).
  - *Unsupported refinement rejection:* rejects `arrival` for an `(entry, scope)` that already appears in `ExperienceTrace` as previously entered-and-left unidentified, or any refinement that contradicts an already-committed history record — directly over the existing trace, without introducing a separate dependency-tracking subsystem.

### 7.2 Monotonic Evidence & Non-Monotonic Decisions

The architecture **retains the currently supported monotonic evidence model** (no per-visit concrete identities, no mutable collections, no temporal evidence management). Append-only evidence alone still does **not** guarantee preservation of all historical semantic decisions; six mechanisms remain non-monotonic:

1. **`ConditionalTransitionSet` conflict via `unknown → true` (`condition.ts:95-107, 146-155, 173-189`):** later recognition can flip a sibling `ObservableCondition` from `unknown` to `positive`, causing `competing-positive` or set taint on full-evidence compilation.
2. **Guard exclusion via `unknown → false` (`observability.ts:105-111`, `condition.ts:98, 159-168`):** flips `unresolved` to `observed-false` (affecting `conditionExcluded` or turning a `required` set into `all-false-required-set`).
3. **Retroactive `arrival` binding on a shared `ConcreteScope` (`graph/arrivals.ts:24-33`, `graph/position.ts:43-45`):** because `ConcreteScope` uses authored IRIs and ancestor member keys rather than `OccurrenceId`s, leaving `(entry, scope)` unidentified on visit 1 and establishing its `arrival` on visit 2 would retroactively bind visit 1 on offline compilation.
4. **Member search, narrowing, and abandonment (`members.ts:58-63, 73-93, 103-106`):** new recognition or borders can shift `status` from `unknown` to `complete` (`0` or `> 1` matches), alter `memberPath`'s shortest path, disagree with an occupied member, or flip `assertMemberProgress` / `witnessedRequirements`.
5. **`knownMembers()` / `entryPositions()` expansion (`graph/concrete.ts:170-184`, `focus/src/invocations.ts:60`):** expands offering contexts for coverage resolvers like `@journey-mesh/focus`.
6. **Audit-evidence reclassification (`evidence.ts:50-80`):** later evidence can reclassify an unchosen sibling candidate in `scopeLeft` or `conditionExcluded`.

**Three-part handling (no epistemic dependency subsystem):**
1. **Establish before committing:** never commit a movement whose target/selection/`ancestry()` arrival, or whose `ConditionalTransitionSet` closure's relevant `ObservableCondition`, is still `unknown` — emit the `Frontier` first (and scope eligibility to the selected candidate's `ConditionalTransitionSet` closure rather than unrelated sets on the same state, resolving the spike's Case H divergence with `replay.ts:471`).
2. **Reject unsupported refinements:** fail closed at `Establish` on contradictions, disagreements, or unsupported retroactive `arrival` refinements (§7.1).
3. **Deterministic final compilation:** run one offline `compileTest()` over the complete accumulated evidence before publication (§10.2). If any non-monotonic interaction causes the complete-evidence compilation to reinterpret an earlier committed step or fail complete-experience parity, publication **fails explicitly**.

---

## 8. Local Production of Physical Requirements

Existing lowering in `packages/model-ujg/src/lowering/` is already local and path-free — `instructionFor()` (`planner/instructions.ts:28-40`), `lowerStep()` (`lowering/lower.ts:59-159`), `entryTargetOf()` (`lower.ts:43-45`), `lowerRecognition()` / `lowerSelection()` (`lowering/recognition.ts:16-35`), `scopingOf()` (`lowering/resolvers/scope.ts:31-56`), and `placed()` (`compile.ts:240-247`) read only one `Instruction` or `Frontier`, `locatedAround()` over `Recognition`, static `UjgModel` lookups, and a `LowerContext`. They are reused verbatim:

| Transition | Local emission (zero prior-step re-lowering) |
| --- | --- |
| **`Enter`** | Compute one-shot `opening = frameOpening(model, cfg)`. If the selected initial stay is identified (not awaiting `arrival`), emit its `StatePlanOperation` via `lowerState()` (`sequence++`, `checkpoint++`, consuming `opening`). Otherwise leave it in `pendingObservations` and store `lastTarget = entryTargetOf(...)` carrying `opening`. |
| **`Move`** *(authorized `ResolvedMove`)* | If `!candidate.required` and `pendingObservations` is non-empty, flush those required `StatePlanOperation`s via `lowerState()` (`sequence++`, `checkpoint++`) and settle `pendingMoves` (`atInstruction`, `invocationReturn.sourceCurrent`). Call `instructionFor(model.graph, resolvedMove)` → `lowerStep()` → `placed()`, consuming `opening` if still pending and incrementing `sequence++`. Emits `RequiredMovement` (`transition`) or `ControlFlowPlanOperation` (`control-flow`). Enqueues the newly entered/resumed stay in `pendingObservations` when required (§3.2). |
| **`Observe`** | Emit the designated active `StatePlanOperation` via `lowerState()` (`sequence++`, `checkpoint++`), consuming `opening` if still pending (must be identified; else emits `arrival` `Frontier`). |
| **Missing `Frontier`** | Do **not** flush a stay awaiting `arrival` or the pre-selection stay of an un-established move (preserving `frontier.test.ts:58-63`). Call `lowerRecognition()` or `lowerSelection()` with `locatedAround()` over `semantic.evidence.recognition`, paired with `stoppedAt = lastTarget`. |
| **`Establish`** | Attach validated delta (and bind waiting stay on `arrival`), clear `pendingFrontier`, and return any arrival `mismatch`. On the next step, a previously deferred `arrival` stay is now identified and flushed at its exact `sequence` index — no earlier `operationId` shifts. |
| **`Finalize`** | Requires `pendingObservations` already empty (trailing required observations on `complete` are flushed first via `realize`, or directly in offline compile); verifies §4 completion and witness gates, collects `CheckProvider` checks over `trace.moves`, and emits the finalized summary. |

Because skipped unidentified leaves are never emitted as `awaitsMember` placeholders, `sequence` (`lowering/refs.ts:14`) is always a **dense 0-based index** of emitted `ResolvedPathStep`s — aligning `steps[check.atInstruction]!` (`compile.ts:215`) and final `compileTest()` identically and eliminating the `compile.ts:130` pre-filter stripping workaround.

---

## 9. Physical Realization Boundary & Live Consistency

### 9.1 Ordinary Movements Without Acquisition

Most movements require no acquisition (for example `open-options`, `option-border`, and `submit` in file–menu–form). The host runs a single tight loop in `deriveItem()` (`materialise.ts:177-215`) using one local variable `accepted` (initialized by `start()`) and the existing `JourneySession` (`packages/runner/src/journey-session.ts:26-37`):

1. Call `step(model, accepted)` → selects, authorizes (Gate 1), and locally lowers **one** semantic relationship (plus any required deferred `StatePlanOperation`s directly preceding it), returning:
   - `{ kind: "realize", steps, expected }` — where `expected` is the **authorized expected post-state** continuation (never buffering a subsequent movement ahead of physical execution),
   - `{ kind: "frontier", frontier, awaiting }` — where `awaiting` sets `pendingFrontier` and emits no movement, or
   - `{ kind: "ready", continuation }` — selector returned `complete` and no `pendingObservations` remain (if trailing required observations remain on `complete`, `step()` first flushes and emits them via `realize` so the host executes and accepts them before calling `finalize()`).
2. On `realize`, execute `steps` sequentially through `JourneySession` (`reach(step)` calls `session.open(step)` once per `id`; `StatePlanOperation` and `ControlFlowPlanOperation` run via `session.run(step)`; `RequiredMovement` runs via existing `prepareMovement()` at `materialise.ts:237-260`: `provider.modalitiesFor` → `inputMode.selectModalities` → `declaredMovementModalities` → `provider.derive` → `model.complete` → `selectDeclaredDecision` → `session.run`).

### 9.2 Authorized Expected Post-State vs. Physically Accepted Outcome

`expected` is **only** what semantic authority says will hold if the live interaction succeeds. The host replaces `accepted = expected` **strictly** after the outcome is physically accepted — reusing existing `JourneySession` and `packages/runner/src/continuation.ts` (`authorizeContinuation`, `continueAfter`) with **no** new manager or transaction engine:

| Emitted outcome | Physically accepted when… | On failure / mismatch (when `accepted` is **not** consumed) |
| --- | --- | --- |
| `StatePlanOperation` | `session.run(state)` resolves. `JourneySession` appends `state` to its internal `source` list (`journey-session.ts:82-86`). | Throws `afterMovement(...)`; `accepted` stays unchanged; `withJourneySession` aborts and cleans up. |
| `RequiredMovement` *(canonical succeeds)* | `session.run(first.operation, { ...decision, fallbacks: [] })` resolves (`JourneySession` verifies modeled `Effect`s and clears `source = []`). Recorded with `result: { kind: "performed" }`. | — |
| `RequiredMovement` *(canonical fails)* | Existing `session.continueWith()` (or, if exhausted, `session.authorizeContinuation()` → `provider.search()` → `model.complete()` → `session.continueWith()`, `materialise.ts:253-281`) returns `{ kind: "continued", materializationId }`. Recorded with `result: { kind: "failed", message, continuedWith }` (canonical failure stays recorded). | If `refused` or `exhausted`, throws `MaterialisationError("unreachable-destination")`; `accepted` is **never** advanced; `withJourneySession` tears down. |
| `ControlFlowPlanOperation` | `session.run(step)` resolves. | Throws; `accepted` is **never** advanced. |
| `Frontier` → `Establish` | `reach(frontier.target)` + `provider.recognize()` / `recognizeSelection()` returns an answer, `establish(awaiting, answer)` returns `{ continuation, mismatch: undefined }`, → host sets `accepted = continuation`. | If `unrecognized`, throws `MaterialisationError("recognition")` without calling `establish()`. If `mismatch` is returned, host calls existing `requireArrival()` (`materialise.ts:211, 222-229`), which wraps `mismatch` as `TransitionAttemptError(..., { kind: "uncertain" })` and passes it to `session.continueWith()` on `movements.at(-1)` (`authorizeContinuation` refuses `uncertain` attempts unconditionally, `continuation.ts:38-39`); `accepted` is adopted only if `requireArrival()` does not throw. |

**Direct reuse of `JourneySession.confirmSource()`:** `confirmStates()` (`journey-session.ts:101-105`) re-confirms every `StatePlanOperation` asserted since the previous movement and refuses continuation if `source` is empty (`"no State was asserted since the movement before it"`). Emitting the settled source `StatePlanOperation` as a required observation before an interactive `RequiredMovement` (§3.2) satisfies `confirmSource()` directly — without inventing a second confirmation or transaction mechanism.

### 9.3 Live-Application Consistency Requirements That Remain

An immutable continuation prevents *in-memory* semantic drift; it does **not** freeze or roll back the live physical application:

1. **Linear use per live session:** Because every `session.run()` mutates the live application, branching or reusing an earlier continuation value against the same `JourneySession` is physically invalid unless the host restarts or re-verifies the live session.
2. **Page drift between `recognize()` and `derive()` / `perform()`:** `provider.derive()` and `StatePlanOperation` checks still read the live page and fail explicitly if a recognized member changed or disappeared.
3. **Irreversible live moves & arrival mismatch:** `arrival` is read after the entering move already ran; immutability cannot undo it, so `requireArrival()` remains mandatory.
4. **Cross-input-mode divergence:** Each applicable input mode runs in its own fresh `JourneySession` (`materialise.ts:127-132`); cross-mode agreement (§10.2) remains mandatory.
5. **Presence vs. continuity & unobserved siblings:** `StatePlanOperation` checks verify presence, not stay retention (`unverifiedRetention`), and live drift in unobserved siblings is invisible by design and recorded as unobserved.

---

## 10. Independent Verification & Deterministic Final Compilation

### 10.1 Gate 1 — Fail-Fast Authorization Before Physical Interaction

Final publication checks are **never** a substitute for pre-interaction verification. Inside `step()` and `establish()`, *before* returning any `RequiredMovement`, `StatePlanOperation`, `ControlFlowPlanOperation`, or `PathFrontier`:
- Structural Graph permission (`denialOf` / `perform`, running `verifyLifecycle` and `verifyInvocations`, `graph/kernel.ts:165-190`), immediate `required` continuation precedence, and persona/touchpoint `assignmentFor`.
- Execution support (`executionProblem()`, `planner/support.ts:13-25`): unsupported-but-resolvable movements fail immediately before physical I/O.
- Scenario authority (when active): `Step` order, `withinSubject`, guard eligibility over the selected candidate's `ConditionalTransitionSet` closure (`evaluateEligibility` + `recognizedContext`), `assertMemberProgress`, and anti-spoofing provenance key checks.
- Anti-spoofing evidence key ownership (`replayEvidenceKeys`, `derivedMoveKeys`).
- On the host, every derived movement still passes through `model.complete()` before `session.run()`.

### 10.2 Gate 2 — Replacing `resolveTest()` & Complete-Experience Final Parity

Today, `generate()` (`materialise.ts:302-308`) calls `resolveTest(test, compiler, loaded.path, loaded.env, representations)` solely to verify `incomplete.length === 0` and compute `path = pathOf(resolved.steps)` (ordered operation IDs per journey item) for `waysOf()`, and then `materialise.ts:312-315` checks `isDeepStrictEqual` on `TransitionPlanOperation`s only (while copying `resolution` from `compileTest()` at `L320` without comparing it to the live run).

Under the target architecture:

1. **`Finalize` (per journey item, per input mode):** once all trailing `pendingObservations` have been realized and accepted, enforces §4 completion and witness gates across all participating sessions, runs `CheckProvider`s over `trace.moves`, and returns `{ representation, operations, checks, resolution, references }` (where `operations` is the ordered dense list of item operation IDs, and `resolution` is `digestOf(trace.history)`). In parallel, `deriveItem()` computes a canonical digest (or retains the lightweight array) of the non-movement `StatePlanOperation` and `ControlFlowPlanOperation` steps it **actually executed**, alongside its `PreparedMovement[]`.
2. **Cross-mode agreement & replacing `resolveTest()`:** `generate()` verifies that every applicable input mode produced identical `representation`, `operations`, `resolution` digest, executed non-movement step digest, and `checks` (extending `agreedRepresentations()` so no differences are merged). It derives `path` (`RecordedPath[]` operation-ID lists) directly from the agreed finalized items — **eliminating the redundant `resolveTest()` call at `materialise.ts:302`**.
3. **Single offline `compileTest()` (`materialise.ts:309`):** generates the Operability document (`model.write()`), then runs `compileTest()` **once** with `{ document, waysOf, representationOf }` (running the deterministic `Selector` + step-local verifier + local lowering + finalizer from scratch with zero physical I/O).
4. **Complete-experience parity check (before publication):** `generate()` asserts exact equality between the agreed live realized experience and the offline-compiled `CompiledTest` across **every** dimension:
   - *Ordering & IDs:* exact ordered `operation.id` list and dense `sequence` indices across all operations.
   - *Observations:* every `StatePlanOperation` matches what `deriveItem()` executed (state IRI, surface, scoped target bindings/locators).
   - *Scoped identities:* every operation's concrete `from`/`to` positions, member keys, selected entries, arrivals, and `occurrenceId` / `concrete` references match.
   - *Entry openings:* `opensEntry` and `entryOpening` match on every operation (plus `entryOpeningProblem()`).
   - *Movement & control-flow operations:* `isDeepStrictEqual` between `offeredIn(inputMode, itemId, planned.get(operation.id))` and each prepared `TransitionPlanOperation` across every input mode, plus exact `ControlFlowPlanOperation` equality (plus `planTransitionProblem()`).
   - *Required checks:* `compiled.plan.checks` matches the finalized `PlanCheck[]` (`id`, `kind`, `at`, `target`, `label`, references), plus `stepCheckProblem()`.
   - *Resolution digest & effects:* `segments.get(itemId).references.resolution` equals `Finalize`'s `resolution` digest, and `requireEffectVerifier()` (`assemble.ts:425`) passes over the complete compiled operations.
5. **Atomic publication & offline execution (unchanged):** only if every check passes does `publication()` (`record.ts:77-88`) swap the generated document and `MaterialisationRecord` (`{ journey, operations, representation, resolution }`, unchanged format). Normal execution (`suite.ts:61-73`) compiles offline with the recorded `representation`, performs zero live acquisition, and enforces `requireRecordedPath()` and `requireRecordedResolution()` (`compatibility.ts:135-146`).

---

## 11. Reference Walkthrough: File–Menu–Form

**Model:** `files-menu.yamlld` (`urn:j:app` → `urn:s:frame` → `urn:j:files` → `urn:s:row` / `urn:j:file` → `urn:s:menu` / `urn:j:options` → `urn:t:rename` [`InvokingTransition`, `urn:selector:rename`] → `urn:j:rename` [`urn:e:rename` → `urn:s:form` → `urn:t:submit` → `urn:x:submitted`]), **plus** an unrelated co-present sibling `urn:j:aside` (`urn:e:aside` → `urn:s:aside-item` in `urn:collection:aside`, never acquired). Fixture requirement: `urn:collection:files → urn:locator:notes-file`. Reading order: `["urn:t:option-border"]`.

| # | Call / decision | `aside` & target status | Authority + local emission (dense `seq`) | Host + `JourneySession` (adoption of `accepted`) |
| --: | --- | --- | --- | --- |
| 0 | `start()`, `step()` → `Enter(urn:e:app)` | `files@list`: active, sel., req. obs. `aside`: **active only** (unrec., unsel., unobs.) | Opens `app@frame`; sets `opening = urn:e:app`; emits `seq 0`: `state urn:s:list` (`opensEntry: true`). | Opens app; `session.run(seq 0)` passes (`source = [seq 0]`) → **accepts `expected`**. |
| 1 | `step()` → `Move(urn:t:select)` | `files` destinations unknown | `select` has `unknown: members`; emits `Frontier(entering, files)` at `stoppedAt = seq 0`. | `recognize(seq 0)` → `[report, urn:locator:notes-file]`, `complete: true`. |
| 2 | `establish()` → `step()` → `Move(select)` | `files`: rec.; `notes-file`: sel. | Appends `movements(select)` + `recognition(files)`; clears `pendingFrontier`; narrows to `notes-file`; emits `seq 1`: `required-movement select`; enqueues `file-item` in `pendingObservations`. | Adopts `established`; derives, `complete()`, `session.run(seq 1)` passes (`source = []`) → **accepts `expected`**. |
| 3 | `step()` → `Move(urn:t:open-options)` *(ordinary, no acquisition)* | `file-item`: req. obs. → `options@option`: active, unidentified | Flushes `seq 2`: `state urn:s:file-item` (in `notes-file`); authorizes `open-options`; emits `seq 3`: `required-movement open-options`; enqueues `options@option` (deferred while unidentified). | `session.run(seq 2)` (`source = [seq 2]`); derives, `complete()`, `session.run(seq 3)` passes → **accepts `expected`**. |
| 4 | `step()` → `Move` (toward `Rename`) | `options@option`: active, sel., unidentified. `aside`: **ignored** | Unidentified stay in `ancestry()` (and structured `arrival` `Unknown` if `option-border` selected directly); emits `Frontier(arrival, options)` at `stoppedAt = seq 3`. | `recognize(seq 3, arrival: true)` → `[Open, Share, Rename, Delete]`, `{ intended: 0, focused: 0 }`. |
| 5 | `establish(arrival)` | `options@option`: rec., bound to `Open` | Checks 1 waiting stay, no bound descendant, `focused === intended` *(else `mismatch` → `requireArrival` on `seq 3`)*; appends `arrival(Open)`, reading-order borders, `recognition(options)`; binds `member = Open`. | No `mismatch` → **accepts `established`** (resumes `SelectionContext` at the same objective). |
| 6 | `step()` → `Move(option-border, Open → Share)` *(ordinary)* | `option(Open)`: obs.; `Share`: active | Flushes `seq 4`: `state option(Open)`; emits `seq 5`: `required-movement option-border`. | `session.run(seq 4)` (`source = [seq 4]`); derives, `complete()`, `session.run(seq 5)` *(if canonical fails cleanly, `confirmSource()` re-checks `seq 4`)* → **accepts `expected`**. |
| 7 | `step()` → `Move(option-border, Share → Rename)` *(ordinary)* | `option(Share)`: obs.; `Rename`: active (pending obs.) | Flushes `seq 6`: `state option(Share)`; emits `seq 7`: `required-movement option-border`. | `session.run(seq 6)`; derives, `complete()`, `session.run(seq 7)` → **accepts `expected`**. |
| 8 | `step()` → `Move(urn:t:rename)` | `urn:selector:rename` unknown | `unknown: selection`; `option(Rename)` stays deferred; emits `Frontier(selection, urn:selector:rename)` at `stoppedAt = seq 7`. | `recognizeSelection(seq 7)` → `{ value: "rename" }`. |
| 9 | `establish(selection)` → `step()` → `Move(rename)` | `option(Rename)`: obs., **suspended**; `rename@form`: active | Resolves `"rename"` → `urn:e:rename`; appends selection; flushes `seq 8`: `state option(Rename)` (witnessing `urn:condition:rename`); authorizes `InvokingTransition`, allocates root `urn:j:rename` with `invokedFrom`; emits `seq 9`: `required-movement rename`. | `session.run(seq 8)` (`source = [seq 8]`); derives, `complete()`, `session.run(seq 9)` → **accepts `expected`**. |
| 10 | `step()` → `Move(urn:t:submit)` *(ordinary)* | `form`: obs. *(not scoped in `notes-file` via `startOf()`)*; `option(Rename)`: **resumed** | Flushes `seq 10`: `state urn:s:form`; exits `urn:x:submitted`; resumes exact `option(Rename)` `vertexOccurrence`; records `invocationReturn`; emits `seq 11`: `required-movement submit`; enqueues resumed `option(Rename)`. | `session.run(seq 10)`; derives, `complete()`, `session.run(seq 11)` → **accepts `expected`**. |
| 11 | `step()` *(trailing flush)* → `step()` → `ready` → `finalize()` | `option(Rename)`: obs. (`retained` → `unverifiedRetention`); `aside`: **unobserved, omitted** | On `complete`, first `step()` flushes `seq 12`: `state option(Rename)` (`sourceCurrent = true`) via `realize`; after acceptance, next `step()` returns `ready`; `finalize()` checks all participating sessions (0 required blockers, 0 active invocations, Step/witness gates), runs `CheckProvider`s on dense `0..12`, and computes `resolution = digestOf(trace.history)`. | `session.run(seq 12)` passes → **accepts `expected`**; calls `finalize()`; records executed step summary; closes input mode's `JourneySession`. |
| 12 | `generate()` *(once, all input modes)* | — | Cross-mode agreement; derives `path` from finalized items (no `resolveTest()`); `model.write()`; single offline `compileTest()` over saved `representation`. | Asserts 7-point complete-experience parity (§10.2), then atomic `publication()`. |

*(If an experience stops after step 9 to inspect the open Rename dialog, `finalize()` runs there under the explicit open-invocation completion predicate; under the compatibility default it rejects.)*

> **Projected estimates (not demonstrated implementation results):** For this walkthrough model, the target design projects `1` `open` per input mode during live derivation (vs. `8` today: `4` resolve + `4` replay), `13` lowered steps during derivation (`1 + 3 + 4 + 5`, vs. `1 + 4 + 8 + 13 = 26` today), `0` `urn:j:aside` acquisitions or `lower.ts:60` failures, and `1` offline `compileTest()` pass (plus removing `resolveTest()` at `materialise.ts:302`). Actual counts will be measured during implementation and are secondary to architectural simplicity.

---

## 12. Impact on Existing Abstractions, Modules & Contracts

### Retained Unchanged
- `packages/model-ujg/src/graph/{model,edges,position,identity,movement,invocation,lifecycle}.ts`
- `packages/model-ujg/src/modules/{core,condition,scenario,effect,observability,entry-binding}.ts` *(delta validation helpers may be added alongside `recognitionInformation()`)*
- `packages/model-ujg/src/surface/assignment.ts`, `versions/ed/*`, `lowering/{lower,recognition,refs}.ts`, `lowering/resolvers/*`
- `packages/model-ujg/src/planner/{instructions,checks,conditions,recognition,evidence,search,support}.ts`
- `packages/runner/*` *(including `JourneySession`, `withJourneySession`, `authorizeContinuation`, `continueAfter`)*, `packages/execution-model/*`, all executors, observers, reporters, and `apps/report-renderer`
- `packages/plugin/src/materialisation.ts` executor-facing types (`MaterialisationProvider`, `RecognizedMembers`, `RecognizedSelection`, `DerivedWays`, `RequiredMovement`, `PathFrontier`)
- `packages/host/src/materialisation/{record,compatibility}.ts` and `packages/host/src/execute.ts`
- `packages/focus/src/{invocations,provider}.ts` *(fed into the step pipeline via the thin batch-to-step adapter, §5.3)*

### Simplified or Decomposed

| Module / contract | Change |
| --- | --- |
| `planner/resolver.ts`, `extension.ts` | Introduce the resolver-independent step-level `StepResolver` / `Selector` contract (§5.2) as the fundamental realization contract; accept `ModelResolver = Resolver \| StepResolver` additively on `ujgModelExtension/v2` (exporting step-level types and `observableLeaves`); keep batch `Resolver` strictly for coverage extensions (§5.3). |
| `graph/configuration.ts`, `scope.ts`, `arrivals.ts`, `concrete.ts` | Keep occurrence tree (`journeys`, `composites`, `next`); remove embedded `structure` from `Configuration` (passed alongside from `SemanticState.evidence`); support delta validation against existing `concreteStructure` indexes. |
| `graph/candidates.ts:71` | Emit structured `arrival` `Unknown` for a `memberTransition` originating at an unidentified stay. |
| `graph/kernel.ts`, `planner/kernel.ts` | Treat `Evaluation` `WeakMap`s and `KernelView` / `SemanticKernel` strictly as internal derived projections of `(model, semantic.sessions, semantic.evidence)`, not a lifetime-pinned holder of `representation`. |
| `representation.ts`, `acquisition.ts` | Unify `integrate()` with constrained `establish(model, continuation, answer)` (delta validation + single-frontier `arrival` binding + mismatch reporting); keep `representationInformation()` for full-input offline compilation. |
| `instruction.ts:24-25` | Extend `awaitsMember()` to check unidentified enclosing `StateCollection`s in `instruction.scope` from `startOf()`. |
| `planner/frontier.ts` | Keep the 4 `Frontier` shapes, `movementFrontier()`, `sameFrontier()`, `describeFrontier()`; replace global `frontierOf()` scanning with `ancestry()`-scoped lookup; export `locatorsOf()`. |
| `planner/replay.ts` *(644 raw / 542 code LOC)* | Decompose its 6 bundled roles into: (a) step-local verifier + emitter over `(SemanticState, SelectionContext, ExperienceTrace)`, (b) end-of-experience finalizer (multi-session obligations, witnesses, `CheckProvider`s, evidence, `digestOf`), and (c) a tiny driver running `start`/`step`/`finalize` offline for `compile()` and batch `Resolver`s. |
| `planner/authority.ts`, `planner/members.ts` | Keep as shared authority; scope `Condition` eligibility to the selected candidate's `ConditionalTransitionSet` closure; reuse `memberPath()` for bounded collection navigation. |
| `compile.ts`, `plugin.ts` | Cache derived `UjgModel` alongside `graphs` (`plugin.ts:134`); implement `start` / `step` / `establish` / `finalize` returning opaque `(semantic, selection, trace)` continuations; drive offline `compileEdJourneyPlan` / `completeEdJourneyPlan` through the same pipeline over full `representation`. |
| `packages/host/src/materialisation/materialise.ts` | `deriveItem()` separates `accepted` from `expected` continuation, advances linearly only after `JourneySession` accepts each emitted delta step, and records executed non-movement step digests; `generate()` uses finalized items directly, drops `resolveTest()` at `L302`, and enforces 7-point complete-experience parity against offline `compileTest()`. |
| `packages/host/src/compile.ts`, `manual.ts`, `suite.ts` | Compose delta steps sequentially by dense offset; update `resolveTest()` (`openTest`, `manual.ts:29`, `suite.ts:54, 81`) to a thin wrapper over `start` + `step` (no acquisition) until frontier or ready. |
| `docs/architecture.md` | Refine `Resolution` (`L89`) and add the §2.2 invariants in the same commit as their enforcing checks. |

### Replaced or Retired (No Permanent Dual Architecture)

| Module / contract | Disposition |
| --- | --- |
| `planner/resolvers/scenario/{progression,scheduling}.ts` (`occurrenceOnce`, `roundRobin`, `incomingCrossings`), `resolutionState`, `"quiescent"` | **Retired from the default realization contract** (never hidden behind `Selector`). Replaced by explicit selection using existing UJG IRIs (§5.2). |
| `graph/footprint.ts` (`conflicts`, `continuationWrites`, `Footprint`) | **Retired** once `roundRobin` has no callers *(retain `subtree`, used by `graph/lifecycle.ts`)*. |
| `planner/history.ts` (`noContinuation`, `gainsOf`, `refines`, `Resolved`) | **Retired.** Only the canonical `HistoryRecord` shape hashed by `digestOf` remains in `ExperienceTrace` / finalization. |
| `compile.ts:107-115` (`resolveEdAcquisition`) & `compile.ts:130` (`awaitsMember` stripping) | **Retired** (superseded by `step()` / `establish()` and required-only observation). |
| `ModelMaterialisation.resolvePath(..., previous)`, separate `ModelMaterialisation.integrate(...)` (`packages/plugin/src/plugins.ts:111-116`), `ResolvedPath.history` (`materialisation.ts:26`) | **Replaced coherently** by pure immutable-continuation operations (`start`, `step`, `establish`, `finalize`) once all five host consumers cut over. |
| `requireContinuation()` full-prefix `isDeepStrictEqual` (`materialise.ts:232-235`) | **Retired** (prior steps are never re-emitted; full parity is checked once against offline `compileTest()` in `generate()`). |

---

## 13. Why This Architecture Is Simpler — Not Merely Faster

1. **One verification pipeline instead of two:** Live materialisation, offline `compile()`, and batch coverage extensions (`@journey-mesh/focus`) all execute the exact same step-local verifier + local lowering + finalizer — eliminating the duplicated walk between `Resolver.resolve()` and `replay.ts`.
2. **Invalid states eliminated by construction instead of diffed afterwards:** Pairing `sessions` and `evidence` in `SemanticState` eliminates 3-way synchronization; scoping evidence intake to `establish(continuation, answer)` eliminates `noContinuation()` / `gainsOf()` / `refines()` (`history.ts`), `requireContinuation()` (`materialise.ts:232-235`), and after-the-fact preservation diffing — without introducing a mutable session manager or an epistemic dependency tracker.
3. **One observation rule instead of contradictory workarounds:** Separating *active*, *recognized*, *selected*, and *observed* removes the conflict between global `assertFrontier()` (`replay.ts:560`) and `finishProposal()` (`replay.ts:566`), removes frontier-only `awaitsMember` stripping (`compile.ts:130`), fixes the pre-filter vs. post-filter `lowerCheck()` index gap (`compile.ts:130, 215`), and eliminates `lower.ts:60` failures on skipped unidentified leaves.
4. **Zero new runtime layers:** Reuses `Configuration`, `instructionFor()`, `lowerStep()`, `JourneySession`, `authorizeContinuation()`, `continueAfter()`, `MaterialisationRecord`, and `@journey-mesh/runner` directly.
5. **Honest accounting of what stays:** `replay.ts`'s six responsibilities are *separated*, not abolished; explicit selection input replaces implicit automatic scheduling; offline `compileTest()` stays mandatory because append-only evidence does not eliminate non-monotonicity (§7.2); and live-application consistency stays in the host (§9.3).

---

## 14. Implementation Plan — Bounded Replacement Checkpoints

> **Not yet approved for execution.** Each checkpoint leaves the workspace passing `pnpm build && pnpm typecheck && pnpm lint && pnpm test` (noting the pre-existing `ios-recipient-sharing` failure on `36a2632` is addressed only if still present when Checkpoint 5 refreshes generated materialisations). Whenever a checkpoint introduces or updates a §2.2 invariant, it updates `docs/architecture.md` in the same commit as the enforcing check (per `AGENTS.md`). Do not proceed to the next checkpoint until the current checkpoint's exit evidence is satisfied.

| # | Checkpoint | Scope | Existing mechanisms replaced | Invariants retained | Required exit evidence |
| --: | --- | --- | --- | --- | --- |
| **1** | **Selection & observation semantics** | Define resolver-independent step-level `StepResolver` / `Selector` (`enter` / `move` / `observe` / `needs` / `complete`) shared by built-in and external resolvers on `ujgModelExtension/v2`, with `ScenarioAuthority` kept orthogonal; implement the built-in `scenario` `StepResolver` and explicit selection input using existing UJG IRIs (reusing `memberPath()`); add `proposalSelector()` batch-to-step adapter for `Resolver` (`@journey-mesh/focus`); implement explicit completion predicate (active-invocation compatibility default, `required` exit continuations, multi-session Scenario completion); restrict default observation to selected and explicitly required `State`s while establishing `invocationReturn.sourceCurrent` from Graph lifecycle independently of sibling emission (§3.3); extend `awaitsMember()` to enclosing `StateCollection`s; preserve accessibility and retention coverage via explicit requirements. | `Resolver.resolve()` as the sole selection contract; automatic progression/scheduling (`occurrenceOnce`, `roundRobin`, `incomingCrossings`, `resolutionState`, `"quiescent"`) removed from default intended-experience selection (never hidden behind `Selector`); automatic emission of unselected co-present `observableLeaves`; eager `kernel.apply()` inside `scenario/resolve.ts:moved()`. | `Resolution` (updated), `Explicit completion` *(landed in `docs/architecture.md`)*, `Conditions`, `Co-presence`, `Coverage`, `Execution support`, `Supported subset`, `Model authority`. *(`Status separation` deferred until Checkpoints 3 & 5 remove global `assertFrontier()` and `selectUnambiguous()`.)* | Tests proving: explicit selection without scheduling; external native `StepResolver` works without Scenario and cannot spoof Scenario authority; fail-closed ambiguity invariant to serialization order; `focus/invocations` + `focus/restore` pass (including multi-leaf `CompositeState` re-entry without sibling emission) without Scenario `Condition`s; unselected siblings (identified & unidentified) are omitted from emitted `State` steps; `awaitsMember()` catches unidentified enclosing collections; completion covers open-invocation opt-in vs. default, required continuations, and multi-session obligations; ordinary `scenarioSelector` moves do not call `kernel.apply()`. |
| **2** | **Local semantic verification & instruction production** | Split continuation into `(SemanticState, SelectionContext, ExperienceTrace)` (no epistemic dependency tracker); remove embedded `structure` from `Configuration`; make `Evaluation` `WeakMap`s and `KernelView` strictly derived; decompose `replay.ts` into step-local verifier + emitter (Gate 1, deferred required observations, `instructionFor()`, `frameOpening()`, dense `sequence`), end-of-experience finalizer (Gate 2, `CheckProvider`s, evidence, `digestOf`), and thin offline driver for `compile()` and batch `Resolver`s; execute authoritative `perform()`/`resolveMove()` once per accepted relationship (§5.4); lower locally via existing `lowerStep()` and `placed()`; scope eligibility to the selected candidate's `ConditionalTransitionSet` closure. | Monolithic 6-role `replay.ts` loop; temporary `selector.ts` bridge (`driveSelector`, `applyEnter`, `applyMove`, `applyObserve`, `decisionToStep`, `collectProposal`); `Configuration.structure` duplication; lifetime-pinned `createKernel()` representation coupling; frontier-only `awaitsMember` stripping (`compile.ts:130`) and pre/post-filter `lowerCheck()` index gap (`compile.ts:215`). | `Preflight`, `Document edge`, `Domains`, `Representation`, `Concrete identity`, `Execution support`, `Model independence`, `Evidence`, `Verdicts`, `Single semantic ownership`, `Separated continuation concerns`, `Authorization before interaction`. | Offline compile parity tests across single- and multi-session scenarios (modulo Checkpoint 1 observation changes); fail-fast tests showing unsupported, unauthorized, unassigned, conflicted, or spoofed moves fail before returning any `RequiredMovement`; counting test proving one authoritative `perform()` per ordinary accepted move (separate from speculative lookahead); `focus/restore` dense-index anchoring tests; `pnpm lint` and `boundaries.test.ts` confirm no new monolith or cross-layer leakage. |
| **3** | **Constrained evidence establishment** | Implement frontier-scoped `establish(model, continuation, answer)` unifying `acquisition.ts` rules with delta validation (`concreteStructure`, `validateBorders`, `recognitionInformation` without prior re-scans), contradiction/disagreement checks (including occupied stays), multiplicity checks, arrival mismatch reporting, waiting-stay precondition (1 active unidentified stay, no bound descendant), and trace check rejecting retroactive `arrival` on a previously exited unidentified `(entry, scope)`; emit structured `arrival` `Unknown` at `graph/candidates.ts:71`; replace global `frontierOf()` with `ancestry()`-scoped lookup. | Global `frontierOf()` (`frontier.ts:36-42`) and global `assertFrontier()` blocking (`replay.ts:560`); plain `limit` string at `graph/candidates.ts:71`; whole-`RepresentationInput` replacement between frontiers; duplicate `representationInformation()` at `compile.ts:112`. | `Representation`, `Concrete identity`, `Acquisition`, `Constrained establishment`, `Supported subset`, monotonic evidence model (no per-visit/mutable/temporal evidence). | Tests covering all 4 frontier kinds (`files-menu` with `readingOrder` + `EntryBinding`, `concrete-files` nested `arrival → arrival`, active invocation across refinement, direct `memberTransition` at unidentified stay, unrelated unidentified sibling isolation, arrival mismatch); negative tests rejecting contradictions, border-symmetry errors, empty/ambiguous answers, bound descendants, and non-monotonic reinterpretations (revisited `ConcreteScope`, late `ObservableCondition` conflict). |
| **4** | **Plugin/host integration cutover** | Coherently replace `ModelMaterialisation.resolvePath` + `integrate` + `ResolvedPath.history` in `@journey-mesh/plugin` with pure immutable-continuation operations (`start`, `step`, `establish`, `finalize`); cache derived `UjgModel` alongside `graphs` (`plugin.ts:134`); update all five host consumers (`openTest`, `deriveItem`, `generate`, `manual.ts:29`, `suite.ts:54, 81`); in `deriveItem()`, separate `accepted` from `expected` continuation using existing `JourneySession` / `continueWith` / `authorizeContinuation` / `requireArrival`; in `generate()`, replace `resolveTest()` (`materialise.ts:302`) with agreed finalized trace and enforce 7-point complete-experience parity against single offline `compileTest()`. | `ModelMaterialisation.resolvePath`, separate `integrate`, `ResolvedPath.history`; `resolveEdAcquisition()` (`compile.ts:107-115`); `requireContinuation()` (`materialise.ts:232-235`); `steps.slice(performed.length)`; redundant `resolveTest()` (`materialise.ts:302`). | `Preparation`, `Preparation boundary`, `Derived materialisation`, `Continuation safety`, `Sequencing`, `Verification`, `Observation`, `Ownership`, `Lifecycle`, `Uncertainty`, `Reproducibility`, `Accepted progression & deterministic publication`, `Model independence`, `MaterialisationRecord` format. | All 5 host consumers pass; scripted `deriveItem()` tests prove ordinary non-acquisition moves advance 1-by-1, failed `State` or refused/exhausted fallback never consumes `expected`, valid fallback preserves `confirmSource()` and advances `accepted`, arrival mismatch stops via `requireArrival()`, cross-mode divergence fails before publish, and 7-point parity catches deliberate drift in observations, scoped identities, entry openings, movements, checks, or digest. |
| **5** | **Consolidation & end-to-end acceptance** | Remove remaining retired code and temporary migration shims (`noContinuation`, `gainsOf`, `refines`, `Resolved` in `history.ts`; `Footprint.conflicts` / `continuationWrites` while keeping `subtree`; any legacy checkpoint adapter) so only one materialisation architecture exists; verify every `docs/architecture.md` invariant matches its enforcing check; refresh any affected generated example materialisations cleanly; run full verification and simplicity audit. | All leftover prefix-reconciliation code, unused `extension.ts` / `compile.ts` shims, unused `Footprint` policy exports, and stale generated artifacts. | All `docs/architecture.md` + §2.2 invariants enforced by code/lint/tests; CLI contracts intact; zero permanent dual architecture. | Full `pnpm build && pnpm typecheck && pnpm lint && pnpm test` pass (no unapproved `complexity-baseline.json` additions); **simplicity audit** confirming removal of dual pipelines, `noContinuation`/`gainsOf`, `requireContinuation`, `awaitsMember` stripping, and 3-tuple state sync with no new managers/engines/IRs; measured `files-menu` counts recorded alongside §11 estimates; zero remaining references to retired contracts; offline `journey-mesh run` executes generated materialisations with zero live acquisition. |
