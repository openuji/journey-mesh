# Target Architecture — Relationship-Centric Materialisation

> **Status: Draft design specification for review (no implementation approved or started).**
> Grounded in Journey Mesh commit `36a2632` (`refactor/ujg-integration`), pinned UJG Editor's Draft `f5753905b1670fea667caded85dd304668841b4c`, and the concluded spike on `spike/intent-driven-resolution` (`spike-report.md`, Decision Gate **B**).
>
> - **Spike concluded:** The experimental files on `spike/intent-driven-resolution` (`packages/model-ujg/test/spike/*`) are **not** extended, promoted, or used as the foundation for production code.
> - **Separate semantic track:** Replacing automatic progression and scheduling (`occurrenceOnce`, `roundRobin`, `quiescent`) is a separate semantic correction that may be justified and sequenced independently of this integration redesign.
> - **Foundation retained:** The existing UJG Graph semantics and `Configuration` occurrence model are retained (not replaced with a Node–Reference–Frame engine).

---

## 1. Core Thesis

Today, materialisation treats a **whole replayed prefix path** as its unit of work. On every missing concrete fact, `deriveItem()` calls stateless `ModelMaterialisation.resolvePath()`, which rebuilds the model, re-opens from an empty `Configuration`, re-runs the resolver from step 0, re-runs monolithic `replay()` (`644` raw / `542` code LOC), checks prefix continuity via `noContinuation()`, re-lowers the entire prefix, drops `awaitsMember` placeholders, diffs `performed` steps with `isDeepStrictEqual`, and slices `steps.slice(performed.length)` to find what to execute next.

This specification changes the fundamental unit of materialisation from a **replayed path prefix** to an **independently authorized, realized, and verified semantic relationship**:

1. **Enter** — arrive at an independent entry (`OpenRef`) for a `SessionKey`, or continue into a current Scenario subject `CompositeState`.
2. **Move** — take one authorized Graph candidate (selected user transition, `AdjacentTransition`, `CompositionTransition`, `InvokingTransition`, `OutgoingTransition`, or immediate Graph-required `fromExit` continuation).
3. **Establish** — supply the single typed concrete answer for the currently requested `Frontier` (`entering`, `arrival`, `selection`, or `objective`).
4. **Finalize** — close the intended experience, enforce explicit completion and witness gates, attach checks and audit evidence, and produce the complete reproducible record.

*(An explicit **Observe** of a designated active `State` is a direct form of step emission when an experience asks to inspect a state without taking a movement; it is not an implicit side effect of co-presence.)*

A path is no longer the primary acquisition artifact. It is the **final compiled projection** (`JourneyPlan`) of the realized relationships, so `@journey-mesh/runner` and normal execution stay unchanged and model-independent.

```mermaid
flowchart LR
  sel["Selector (Scenario / intent / extension)"] -->|"proposes relationship or stop"| auth["Model binding: Semantic authority"]
  auth -->|"returns immutable continuation + frontier or delta"| lower["Local lowering (instructionFor, lowerStep, lowerRecognition)"]
  lower -->|"delta step or PathFrontier"| host["Host: deriveItem (owns live JourneySession)"]
  host -->|"recognize / derive / run"| exec["Executor + Provider"]
  exec -->|"recognized answer or derived ways"| host
  host -->|"establish(continuation, answer) or complete()"| auth
  auth -->|"finalize"| fin["One-shot compileTest + MaterialisationRecord"]
```

No new manager, engine, session protocol, or lowering intermediate representation is introduced.

---

## 2. Architectural Invariants

All existing invariants in `docs/architecture.md` remain intact — in particular `Model authority`, `Preparation boundary`, `Derived materialisation`, `Continuation safety`, `Co-presence`, `Coverage`, `Document edge`, `Domains`, `Representation`, `Concrete identity`, `Acquisition`, `Execution support`, and `Model independence` — with **one** existing invariant refined when implementation begins:

- **Resolution** *(replaces `docs/architecture.md:89` when implemented)*: Selection proposes semantic relationships, the Graph permits each movement, and configuration selects a resolver or strategy but never bypasses Graph authority.

The following single-sentence boundary rules govern relationship-centric materialisation (to be added to `docs/architecture.md` alongside their enforcing checks in the same commit, per `AGENTS.md`, only once implemented):

1. **Status separation:** Active, recognized, selected, and observed `State` occurrences are distinct; neither co-presence nor transition eligibility creates a progression, recognition, or observation obligation.
2. **Explicit completion:** An intended experience ends when its declared completion condition holds and no un-deferred required continuation remains, never merely because no optional transitions remain.
3. **Single semantic ownership:** Established occurrence state and validated concrete evidence travel together inside one immutable semantic value; derived views and caches never carry independent semantic authority.
4. **Constrained establishment:** Concrete evidence enters an established semantic state only through a single operation scoped to the active requested frontier, leaving unrelated occurrences and prior evidence unmodifiable by construction.
5. **Authorization before interaction:** Every movement, observation, and recognition request is independently authorized against the Graph and applicable Scenario authority before any physical interaction occurs.
6. **Linear live binding:** Each immutable continuation value is used at most once against a given live automation session; resuming an earlier continuation requires a matching reset or newly verified live session.
7. **Deterministic publication:** No generated materialisation document is published unless a single offline compilation over the complete accumulated evidence reproduces the exact realized operations and resolution digest.

---

## 3. Four Distinct Statuses of a `State` Occurrence

Today, `replay.ts:352, 587` observes every `observableLeaf` on every `open()` and `flush()`, collapsing *active* into *observed* (and, once `frontier` is absent, into *must be recognized*, causing `lowering/lower.ts:60` to throw on any skipped unidentified leaf). The target architecture keeps four statuses strictly separate (orthogonal to outgoing-transition **eligibility** and invocation **suspension**):

| Status | Meaning | Obligations it creates | What it does **not** establish |
| --- | --- | --- | --- |
| **Active** | Currently occupied in `Configuration` (`status === "active"`). | None on its own. | Not an obligation to progress, recognize, or observe. |
| **Recognized** | Its `StateCollection` (and enclosing collection scopes) carries validated evidence (`member` key, locator matches, optional `MemberLocator`, `complete` flag). | None on its own; enables identity/guard lookup and scoped lowering. | Does not select the occurrence, trigger a move, or prove live presence on the current page. |
| **Selected** | Designated as the target/source of the current realization step (or an explicit `Observe` request). | Requires its own missing concrete fact (if any) and identification of any unidentified `StateCollection` in its `ancestry()` (`ConcreteScope`). | Does not select co-present siblings or require observing unrelated subtrees. |
| **Observed** | Emitted as a `StatePlanOperation` and physically checked by the executor at a defined point in the realization sequence. | Must be identified (along with its enclosing `StateCollection`s in `scope`) and backed by a `MemberLocator` before lowering. | Presence establishes locator match at that moment only — not stay continuity across checkpoints (`unverifiedRetention`) and not observation of unobserved siblings. |

### Resulting Rules for Co-Presence, Eligibility, and Observation

- **Unselected unidentified leaves stay out of the plan:** A co-present `StateCollection` leaf outside the selected relationship's `ancestry()` remains *active, unrecognized, unselected, unobserved*. It neither raises a global `arrival` frontier (replacing `frontier.ts:36-42` / `replay.ts:560`) nor emits an `awaitsMember` `State` instruction into the plan (eliminating the `compile.ts:130` stripping workaround and the `lower.ts:60` failure on skipped leaves).
- **Observation attaches to realized relationships, not to all leaves:** By default, a `State` is observed only at: (a) the opened/entered stay of an `Enter` when already identified, (b) the settled source/destination stay of an authorized non-required `Move` (deferred across immediate `required` exit continuations, preserving `replay.ts:533`), (c) a stay explicitly named by an `Observe` selection, or (d) a stay explicitly required by a `CheckProvider` or `Step` contract. Co-present siblings that were not selected remain visibly absent from emitted steps and recorded in omitted/unobserved evidence. *(See §12.1 for the backward-compatibility option on non-collection siblings.)*
- **Enclosing-scope completeness:** `awaitsMember()` (`instruction.ts:24-25`) is strengthened to check not only the leaf's own `member`, but also whether any enclosing `StateCollection` in `instruction.scope` (from `startOf()` at `observability.ts:97-98`) lacks a `member` (today `enclosingMembers()` at `graph/position.ts:40-41` silently skips `undefined` members).
- **Eligible is not selected:** A permitted transition whose `Condition` holds (or is intended) creates no obligation unless the selector chooses it.

---

## 4. Explicit Completion Semantics

Four concepts currently bundled into `walk()`'s `"quiescent"` endpoint and `replay.ts:566-575` are separated cleanly:

1. **Intended-experience completion (selector-owned):** The experience finishes when the selector declares there is no further intended relationship — whether or not optional outgoing transitions remain available. Quiescence is at most one selector's private policy, never a universal completion condition.
2. **Immediate Graph-required continuation (normative UJG):** An un-deferred `fromExit` continuation (`kind: "required"`) is an immediate Graph consequence (`graph/index.md:107-109, 345`) and **must** execute before `Finalize` or before the next optional move (failing if unresolved, conflicted, or ambiguous across multiple sources).
3. **Active-invocation policy (explicit experience predicate):** Refusing to finish while an `InvokingTransition` is active (`kind: "constraint"`) is a Journey Mesh policy, not a normative UJG rule (`graph/index.md:327-373`). `Finalize` evaluates an explicit completion predicate on the experience:
   - *Default:* reject if any invocation remains active in the session (standard end-to-end transaction journeys).
   - *Explicit open-invocation completion:* permit stopping while an invocation is active (e.g. an open-dialog observation test), recording the still-active invocation transparently in evidence.
   - Cross-session `assertNothingPending` (`replay.ts:246-257`) applies only within the active session unless cross-session synchronization is explicitly declared.
4. **Domain evaluation & witness gates (finalization-owned):** Scenario `Step` exhaustion, `ObservableCondition` witnessing, fixture `memberWitnesses`, and `Environment` effect verification are checked explicitly at `Finalize` (and at execution), never conflated with Graph quiescence. A Scenario `Step` ends when its intended progression finishes and its required continuations drain, permitting zero-interaction observation, early exit, and re-experiencing a retained subject without forcing a Graph transition between them (`scenario/index.md:91-93`).

---

## 5. Single Authoritative State, Continuation Values, and Live Consistency

### 5.1 One Authoritative Value vs. Derived Artifacts

The spike exposed the hazard of holding three separately synchronized objects — `Configuration` (which embeds `structure?: ConcreteStructure` without `recognition`), raw `RepresentationInput`, and `KernelView` (which captures validated `Representation` plus a `WeakMap` cache for its lifetime, causing silent stale-recognition bugs whenever `Configuration` is updated alone).

The target architecture replaces that 3-tuple with **one immutable, frozen value** (`RealizationState`), owned exclusively by the model binding's semantic authority. No caller or selector may mutate or assemble its internals.

| Component | Retained or derived? | Role & lifecycle |
| --- | --- | --- |
| **Occurrence tree** (`journeys`, `composites`, `next` from `Configuration`) | **Retained (primary)** | Established stay identities, containment, invocation origins, entries, and bound member keys. Reused as the demonstrated-sufficient foundation without embedding a duplicate `structure` field (and without claiming its exact layout is optimal). |
| **Validated concrete evidence** (`ConcreteStructure` + `Recognition`) | **Retained (primary)** | Monotonically accumulated, schema-validated structural expectations, arrivals, selections, and recognitions — kept separate from authored UJG definitions and exported verbatim as `RecordedPath.representation` at finalization. |
| **Authority & emission cursor** | **Retained (primary, outside Graph)** | Per-session `SessionKey`, pending one-shot `opening` (`frameOpening`), deferred-observation marker (`dirty` + `observed` stay IDs for `continuity`), monotonic dense `sequence` and `checkpoint` counters, optional active `pendingFrontier` (including its `stoppedAt` target), and (when Scenario authority applies) `nextStepIndex`, `subjectOccurrence`, `experienced`, `witnessed`. |
| **Realized step log** | **Retained (append-only, outside Graph)** | Compact sequence of accepted semantic steps (plus minimal move/evidence metadata needed at `Finalize` for `CheckProvider`s, audit evidence, and `digestOf`). Lowered `ResolvedPathStep`s are **not** retained here; the host keeps only the `PreparedMovement`s it derived. |
| **Epistemic dependencies** *(see §6.2)* | **Retained (compact set, outside Graph)** | Keys of `(entry, scope)` / `(collection, scope)` already consumed as `unknown` by an earlier committed decision, so retroactive invalidation is detected immediately at `Establish`. |
| `UjgModel` | **Derived (immutable)** | Built once per `ResolvedUjgDocumentGraph` snapshot and cached on the model plugin alongside `graphs` (`plugin.ts:134`) rather than rebuilt on every call. |
| `Evaluation` `WeakMap`, `concreteStructure` index `WeakMap`, `SemanticKernel` / `KernelView` | **Derived (ephemeral)** | Pure projections of `(model, occurrenceTree, evidence)`. Cached ephemerally in-process if desired, never stored inside `RealizationState` and never synchronized by callers. |
| `Candidate`s, `Footprint`s, `disagreements`, `Frontier`, `ResolvedPathStep`s, `PathFrontier`s, `PlanCheck`s, `digestOf` | **Derived** | Computed strictly at the point of use. *(Upfront `RepresentationInput` passed to offline non-acquiring compilation may still report `representationDisagreements` in evidence as in `replay.ts:140`; live `Establish` rejects disagreements immediately.)* |

### 5.2 Immutable Continuation Values vs. Mutable Semantic Services

Avoiding repeated whole-path re-resolution does **not** require a mutable semantic session manager.

- **Semantic model & plugin boundary:** Every operation (`start`, `establish`, `finalize`) is a pure function over an immutable `RealizationState`, passed across `@journey-mesh/plugin` as an **opaque, frozen, data-only continuation token** (no closures, no `WeakMap`s — directly analogous to `ResolvedPath.history` today). There is **no** semantic session handle to allocate, track, dispose, or clean up on abort, and no double-`establish` or use-after-`close` state corruption.
- **Host boundary:** Mutability lives in exactly one place that already requires it — `deriveItem()` (`packages/host/src/materialisation/materialise.ts:177-215`), which owns the single live mutable `JourneySession` (browser/device) and reassigns one local `continuation` variable linearly after each accepted physical step.

### 5.3 Why Immutability Does Not Eliminate Live-Application Consistency Requirements

An immutable continuation prevents *in-memory* semantic drift; it does **not** freeze or roll back the live physical application. Six physical-consistency requirements remain and stay explicitly owned by the host and executor:

1. **Linear use per live session:** Because the live application mutates on every `session.run()`, branching or retrying an earlier continuation value against the same `JourneySession` is physically inconsistent. The host must bind each live session to at most one active continuation value (restarting or re-verifying the live session if backtracking).
2. **Page drift between `recognize()` and `derive()` / `perform()`:** A row, option, or entry binding can change on the live application between recognition and interaction. `provider.derive()` and `State` verification still read the live page and fail explicitly (`MaterialisationError`) if the recognized member is gone or altered.
3. **Arrival focus mismatch after an irreversible move:** An `arrival` frontier is read *after* the entering movement has already run on the live app. If focus lands elsewhere than `arrival.intended` (or nowhere, `acquisition.ts:90-94`), immutability cannot undo the move; the host's `requireArrival()` (`materialise.ts:211, 222-229`) remains mandatory to record the uncertain failure and run authorized continuation policy.
4. **Failed canonical movements and fallback search:** `continueMovement()` and `provider.search()` (`materialise.ts:253-281`) mutate the live app before the continuation advances. The host advances to the next semantic step only once the physical movement succeeds (or explicitly records canonical failure plus an authorized fallback under `Continuation safety`).
5. **Cross-input-mode divergence:** `materialise.ts:127-132` runs each applicable input mode in its own fresh `JourneySession`. Even with identical immutable starting continuations, two input modes can observe different concrete pages; `agreedRepresentations()` (`materialise.ts:287-296`) — plus verifying identical realized semantic step sequences — remains mandatory.
6. **Presence vs. continuity & unobserved siblings:** Observing a `State` verifies locator presence, not that a stay was retained rather than recreated (`unverifiedRetention`). Live changes inside skipped unidentified sibling subtrees are invisible by design and are recorded as unobserved, never claimed intact.

---

## 6. Constrained Evidence Establishment & Non-Monotonicity

### 6.1 `Establish`: One Constrained Operation

Instead of accepting an arbitrary replacement `RepresentationInput` and diffing afterwards (as the spike's `continue.ts` did), concrete evidence enters `RealizationState` exclusively via `establish(model, state, answer)`, which requires `state.pendingFrontier !== undefined` and translates `answer` (`RecognizedMembers` or `RecognizedSelection`) strictly for that single frontier (reusing `acquisition.ts`'s existing `keyed`, `adjacency`, `entryBoundTo`, and `mismatchOf` rules).

To unify all four frontier kinds, `graph/candidates.ts:71` is updated to attach a structured `arrival` `Unknown` (instead of a plain `limit` string with `unknown: undefined`) when a `memberTransition` originates at an unidentified stay.

- **Guaranteed by construction (no after-the-fact diffing needed):**
  - Prior evidence entries cannot be dropped or rewritten (no full-representation `canonicalJson` monotonicity scan).
  - No `arrival`, `movement`, `selection`, or `recognition` can be injected for a non-frontier stay (no unsolicited-arrival scan).
  - `next`, `composites`, non-target `journeys`, `vertexOccurrence`, `entry`, `status`, and `invokedFrom` cannot change (no stay-by-stay preservation diff, and no `sealed()` map-copy workaround outside `graph/`).
  - `structure`, `recognition`, and `Configuration` cannot drift out of sync (no paired-kernel pointer check).
  - Full re-validation of previously accepted evidence is avoided; only the new delta is validated and indexed against existing keys (avoiding `O(K · |R|)` re-scans across `K` frontiers).
- **Still validated on every `Establish` (because external evidence is untrusted):**
  - *Delta structural validity:* scope validity, distinct non-empty keys, `selectableEntries` membership, `EntryBinding` uniqueness, duplicate-key rejection, and `AdjacentTransition` border symmetry (`validateBorders`, `graph/concrete.ts:126-135`) against existing borders.
  - *Contradiction & disagreement checks:* no conflicting recognition for an already-recognized `(collection, scope)` (`acquisition.ts:106`), and no `disagreements` between the new delta and pre-supplied expected structure or currently occupied stays (`representation.ts:15-17`).
  - *Multiplicity & arrival mismatch:* `entering` has ≥ 1 destination (empty `complete` recognition fails); `arrival` has exactly 1 intended member (0 = contradiction, > 1 = ambiguous) plus `focused` vs. `intended` `mismatch` reporting; `selection` has exactly 1 permitted entry; `objective` yields a recognition (with `incomplete` still rejected when evaluating a unique member requirement).
  - *`arrival` waiting-stay precondition:* exactly 1 active unidentified stay matches `(entry, vertex, scope)`, and **no** descendant stay in its `withinScope` already holds a `member` (preventing silent rewriting of a bound descendant's `ConcreteScope`).
  - *Retroactive-invalidation guard:* reject if the delta targets an entry/collection whose `unknown` status was already consumed by an earlier committed decision (§6.2).

### 6.2 Why Append-Only Evidence Does Not Guarantee Preservation of Historical Decisions

Even when evidence is strictly append-only (no prior fact is ever dropped or edited), **six** semantic mechanisms in the existing binding are non-monotonic when new evidence is added later:

1. **`ConditionalTransitionSet` conflict via `unknown → true` (`condition.ts:95-107, 146-155, 173-189`):** Appending recognition for a collection can switch an `ObservableCondition` on a sibling transition from `unknown` to `positive`, turning a previously selected set into `competing-positive` (or tainting an overlapping set) when re-evaluated over the final representation.
2. **Guard exclusion via `unknown → false` (`observability.ts:105-111`, `condition.ts:98, 159-168`):** Switching an `ObservableCondition` from `unknown` to `observed-false` alters `conditionExcluded` and can flip a `required` set to `all-false-required-set`.
3. **Retroactive `arrival` binding on a shared `ConcreteScope` (`graph/arrivals.ts:24-33`, `graph/position.ts:43-45`):** Because `ConcreteScope` uses authored IRIs and ancestor member keys rather than `OccurrenceId`s, visiting `(entry, scope)` *without* identifying it, leaving, and later establishing its `arrival` on a *second* visit retroactively binds the *first* visit on full-representation compilation (changing earlier `ConcreteScope`s, `Instruction.member`, or arrival branching).
4. **Member search, narrowing, and abandonment (`members.ts:58-63, 73-93, 103-106`):** Adding recognition or border movements for a previously unrecognized/partial `(collection, scope)` changes `status` from `unknown` to `complete` (possibly with `0` or `> 1` matches), can shorten `memberPath`, can disagree with an already-occupied member, or can flip `assertMemberProgress` / `witnessedRequirements`.
5. **`knownMembers()` / `entryPositions()` expansion (`graph/concrete.ts:170-184`, `focus/src/invocations.ts:60`):** Adding concrete members expands the offering contexts discovered by coverage resolvers such as `@journey-mesh/focus`, changing the set of emitted proposals.
6. **Audit-evidence reclassification (`evidence.ts:50-80`):** Even when the realized move sequence is identical, later arrivals or recognition can reclassify an unchosen sibling candidate in `scopeLeft` or `conditionExcluded`.

**Architectural handling (two complementary rules, no hidden assumption):**
- *Local guard:* evaluate guard eligibility over the selected candidate's `ConditionalTransitionSet` closure (not unrelated sets on the same state, resolving the spike's Case H divergence with `replay.ts:471`), and reject `Establish` when it writes an `arrival` for an `(entry, scope)` already entered-and-left unidentified or a `recognition` already depended on as `unknown` by an earlier committed decision.
- *Global determinism gate:* retain mandatory single-pass offline compilation over the complete accumulated evidence before publication (§8). If any remaining non-monotonic interaction changes an operation or `resolution` digest, publication **fails explicitly** instead of emitting an irreproducible document.

---

## 7. Local Production of Physical Requirements

Existing lowering in `packages/model-ujg/src/lowering/` is already local and path-free: `instructionFor()` (`planner/instructions.ts:28-40`), `lowerStep()` (`lowering/lower.ts:59-159`), `entryTargetOf()` (`lower.ts:43-45`), `lowerRecognition()` / `lowerSelection()` (`lowering/recognition.ts:16-35`), `scopingOf()` (`lowering/resolvers/scope.ts:31-56`), and `placed()` (`compile.ts:240-247`) all read only a single `Instruction` or `Frontier`, `locatedAround()` over `Recognition`, static `UjgModel` lookups, and a tiny `LowerContext`. None reads the preceding path.

They are reused verbatim:

| Transition | Local emission (zero prior-step re-lowering) |
| --- | --- |
| **`Enter`** | Compute one-shot `opening = frameOpening(model, cfg)`. If the selected initial stay is identified (not awaiting an arrival), emit `StatePlanOperation` via `lowerState()` with `sequence++`, `checkpoint++`, consuming `opening`. Otherwise leave `dirty` deferred and derive `stoppedAt` via `entryTargetOf()` carrying `opening`. |
| **`Move`** *(authorized `ResolvedMove`)* | If `!candidate.required` and `dirty`, flush the deferred selected/affected `StatePlanOperation` via `lowerState()` (`sequence++`, `checkpoint++`) and settle any prior `pendingMoves` (`atInstruction`, `invocationReturn.sourceCurrent`). Call `instructionFor(model.graph, resolvedMove)` → `lowerStep()` → `placed()`, consuming `opening` if still pending and incrementing `sequence++`. Emits `RequiredMovement` (`transition`) or `ControlFlowPlanOperation` (`control-flow`). |
| **Missing `Frontier`** | Do **not** flush a stay awaiting `arrival` or the move's pre-selection checkpoint (preserving `frontier.test.ts:58-63`). Call `lowerRecognition()` or `lowerSelection()` with `locatedAround()` over `state.evidence.recognition`, paired with `stoppedAt: EntryTarget` (last emitted step or pending opening target). Record `pendingFrontier` in the returned `RealizationState`. |
| **`Establish`** | Attach validated delta (and bind waiting stay on `arrival`), clear `pendingFrontier`, and return any arrival `mismatch`. On the next step, a previously deferred `arrival` stay is now identified and flushed in place at its exact `sequence` index — no earlier `operationId` shifts. |
| **`Finalize`** | Flush any remaining deferred `StatePlanOperation` (`dirty`), collect `CheckProvider` checks over accumulated `ReplayedMove[]`, and build the final `ResolvedPath` / `JourneyPlan` outputs. |

Because skipped unidentified leaves are never emitted as `awaitsMember` placeholders, `sequence` (`lowering/refs.ts:14`) is always a **dense 0-based index** of emitted `ResolvedPathStep`s — matching `steps[check.atInstruction]!` (`compile.ts:215`) and final `compileTest()` identically (and eliminating the pre-filter vs. post-filter index coupling at `compile.ts:130, 215`).

---

## 8. Independent Verification Before Interaction, and Deterministic Finalization

The trust boundary stays strict: **a selector/resolver never mutates `RealizationState` or supplies evidence directly.** Verification runs in two gates:

### Gate 1 — Pre-Interaction Authorization (per relationship, before physical I/O)

Inside the model binding's verifier, *before* returning any `RequiredMovement`, `StatePlanOperation`, `ControlFlowPlanOperation`, or `PathFrontier` to the host:
- Structural Graph permission (`denialOf` / `perform`, which already runs `verifyLifecycle` and `verifyInvocations`, `graph/kernel.ts:165-190`), immediate `required` continuation precedence, and persona/touchpoint `assignmentFor` check.
- Execution support (`executionProblem()`, `planner/support.ts:13-25`): unsupported-but-resolvable movements fail materialisation before any physical step runs.
- Scenario authority (when active): Step order, `withinSubject`, guard eligibility over the candidate's `ConditionalTransitionSet` closure (`evaluateEligibility` + `recognizedContext`), `assertMemberProgress`, and anti-spoofing provenance key checks.
- Anti-spoofing evidence key ownership (`replayEvidenceKeys`, `derivedMoveKeys`).
- On the host side, every derived movement still passes through `model.complete()` before `session.run()`, and every failure/mismatch passes through `JourneySession` continuation safety (`materialise.ts:211, 222-229, 253-281`).

### Gate 2 — Deterministic Final Compilation & Recording (once, after all input modes finish)

1. **`Finalize` (per input mode):** drains deferred checkpoint, enforces the explicit completion predicate (§4) and Scenario witness/exhaustion gates, runs `CheckProvider`s over accumulated `ReplayedMove[]`, and emits the final `representation` and canonical `resolution` digest (`digestOf` over the realized semantic instructions and lifecycle records).
2. **Cross-mode agreement (host):** `agreedRepresentations()` confirms every applicable input mode produced `isDeepStrictEqual` `representation` **and** identical realized semantic step IDs/sequences (no merging across modes).
3. **One-shot offline `compileTest()` (host):** generates the Operability document (`model.write()`), then runs `compileTest()` **once** (`materialise.ts:309`) with `{ document, waysOf, representationOf }` — dropping the redundant extra `resolveTest()` at `materialise.ts:302`. Re-checks `requireEffectVerifier()` (`assemble.ts:425`) against the full compiled steps (since preflight only saw steps before the first frontier).
4. **Reproducibility check & atomic publish:** verifies `isDeepStrictEqual` between every prepared `TransitionPlanOperation` and `planned.get(operation.id)` (`materialise.ts:312-315`) **and** verifies the offline-compiled `resolution` digest equals `Finalize`'s digest (catching any §6.2 non-monotonicity). Only then does `publication()` (`record.ts:77-88`) atomically publish the generated document and `MaterialisationRecord` (`{ journey, operations, representation, resolution }`, unchanged format).
5. **Normal execution (unchanged):** `suite.ts:61-73` performs zero live acquisition, compiles offline with the recorded `representation`, and enforces `requireRecordedPath()` and `requireRecordedResolution()` (`compatibility.ts:135-146`).

---

## 9. Reference Walkthrough: File–Menu–Form

**Model:** `files-menu.yamlld` (`urn:j:app` → `urn:s:frame` → `urn:j:files` → `urn:s:row` / `urn:j:file` → `urn:s:menu` / `urn:j:options` → `urn:t:rename` [`InvokingTransition`, `urn:selector:rename`] → `urn:j:rename` [`urn:e:rename` → `urn:s:form` → `urn:t:submit` → `urn:x:submitted`]), **plus** an unrelated co-present sibling `urn:j:aside` (`urn:e:aside` → `urn:s:aside-item` in `urn:collection:aside`, never acquired). Fixture requirement: `urn:collection:files → urn:locator:notes-file`. Model option: `readingOrder: ["urn:t:option-border"]`.

| # | Unit / call | `aside@aside-item` & target status | Semantic authority | Emitted delta (dense `seq`) / `Frontier` | Host + live app |
| --: | --- | --- | --- | --- | --- |
| 0 | `Enter` (`urn:e:app`) | `files@list`: active, sel., obs. `aside`: **active only** (unrec., unsel., unobs.) | Opens `app@frame`; sets `opening = urn:e:app`; consumes on `list`. | `seq 0`: `state urn:s:list` (`opensEntry: true`) | Opens app entry; runs `seq 0`. |
| 1 | `Move` (`urn:t:select`) | `files` destinations unknown | Authorized candidate has `unknown: members`; records `pendingFrontier`. | `Frontier(entering, files)` at `stoppedAt = seq 0` | `recognize(seq 0)` → `[report, urn:locator:notes-file]`, `complete: true`. |
| 2 | `Establish` (`entering files`) → `Move` (`select`) | `files`: rec.; `notes-file`: sel. | Validates & appends `movements(select)` + `recognition(files)`; narrows to `notes-file`; marks `file-item` `dirty`. | `seq 1`: `required-movement urn:t:select` | Derives, `complete()`, runs `select`. |
| 3 | `Move` (`urn:t:open-options`) | `file-item`: obs.; then `options@option`: active, unidentified | Flushes `file-item`; authorizes `open-options`; leaves `options@option` deferred (`dirty`, no member yet). | `seq 2`: `state urn:s:file-item`; `seq 3`: `required-movement urn:t:open-options` | Runs `seq 2`; derives, `complete()`, runs `open-options`. |
| 4 | `Move` (to `Rename` via `option-border`) | `options@option`: active, sel., unidentified. `aside`: **ignored** (not in `ancestry`) | Unidentified stay in `ancestry()` (and structured `arrival` `Unknown` if `option-border` chosen directly). | `Frontier(arrival, options)` at `stoppedAt = seq 3` | `recognize(seq 3, arrival: true)` → `[Open, Share, Rename, Delete]`, `{ intended: 0, focused: 0 }`. |
| 5 | `Establish` (`arrival options`) | `options@option`: rec., bound to `Open` | Checks 1 waiting stay, no bound descendant, `focused === intended` *(else returns `mismatch` → `requireArrival` on `seq 3`)*; appends `arrival(Open)`, reading-order borders, `recognition(options)`; binds `member = Open`. | *(no step yet; `dirty` stays set)* | Continues with new immutable continuation. |
| 6 | `Move` (`option-border`, `Open → Share`) | `option(Open)`: obs.; `Share`: active | Flushes `option(Open)` in `notes-file`; authorizes `Open → Share`. | `seq 4`: `state urn:s:option` (`Open`); `seq 5`: `required-movement option-border` | Runs `seq 4`; derives, `complete()`, runs `Open → Share`. |
| 7 | `Move` (`option-border`, `Share → Rename`) | `option(Share)`: obs.; `Rename`: active (`dirty`) | Flushes `option(Share)` in `notes-file`; authorizes `Share → Rename`. | `seq 6`: `state urn:s:option` (`Share`); `seq 7`: `required-movement option-border` | Runs `seq 6`; derives, `complete()`, runs `Share → Rename`. |
| 8 | `Move` (`urn:t:rename`) | `urn:selector:rename` unknown | `unknown: selection`; `option(Rename)` stays deferred (not flushed yet). | `Frontier(selection, urn:selector:rename)` at `stoppedAt = seq 7` | `recognizeSelection(seq 7)` → `{ value: "rename" }`. |
| 9 | `Establish` (`selection`) → `Move` (`rename`) | `option(Rename)`: obs., **suspended**; `rename@form`: active (`dirty`) | Resolves `"rename"` → `urn:e:rename` via `EntryBinding`; appends selection; flushes `option(Rename)`; witnesses `urn:condition:rename`; authorizes `InvokingTransition`, allocates root `urn:j:rename` with `invokedFrom`. | `seq 8`: `state urn:s:option` (`Rename`); `seq 9`: `required-movement urn:t:rename` | Runs `seq 8`; derives, `complete()`, runs `rename`. |
| 10 | `Move` (`urn:t:submit`) | `form`: obs. *(not scoped inside `notes-file` via `startOf()`)*; `option(Rename)`: **resumed** | Flushes `form`; exits `urn:x:submitted`; resumes exact original `option(Rename)` `vertexOccurrence`; records `invocationReturn`. | `seq 10`: `state urn:s:form`; `seq 11`: `required-movement urn:t:submit` | Runs `seq 10`; derives, `complete()`, runs `submit`. |
| 11 | `Finalize` | `option(Rename)`: obs. (`retained` → `unverifiedRetention`); `aside`: **unobserved, omitted from plan** | Flushes `option(Rename)` (`invocationReturn.sourceCurrent = true`); checks 0 required blockers, 0 active invocations, Step/witness gates; runs `CheckProvider`s on dense `0..12`; computes `resolution = digestOf(...)`. | `seq 12`: `state urn:s:option` (`Rename`) + final `representation` & digest | Runs `seq 12`; closes input mode's `JourneySession`. |
| 12 | `generate()` *(once after all input modes)* | — | Single offline `compileTest()` over saved `representation` + generated document (no extra `resolveTest()`). | Compiled `JourneyPlan` + `MaterialisationRecord` | Checks `agreedRepresentations()`, `isDeepStrictEqual` per operation ID, matching `resolution` digest, `requireEffectVerifier()`, then atomic `publication()`. |

*(If the test intentionally stopped after step 9 to observe the open Rename dialog, `Finalize` would run there under the explicit open-invocation completion predicate; under the default predicate it would reject.)*

Across the live derivation of one input mode, `open` runs **1** time (vs. 4 resolve + 4 replay = 8 today), **13** steps are lowered (`1 + 3 + 4 + 5`, vs. `1 + 4 + 8 + 13 = 26` today), `urn:j:aside` triggers **0** acquisitions and **0** `lower.ts:60` failures, and offline `compileTest()` runs **1** time to confirm determinism.

---

## 10. Impact on Existing Abstractions, Modules, and Contracts

### Retained Unchanged
- `packages/model-ujg/src/graph/{model,edges,position,identity,movement,invocation,lifecycle}.ts` — core Graph semantics and occurrence transitions.
- `packages/model-ujg/src/modules/{core,condition,scenario,effect,observability,entry-binding}.ts` — domain models, eligibility, and `locatedAround()` *(note: delta helpers may be added alongside `recognitionInformation()`)*.
- `packages/model-ujg/src/surface/assignment.ts`, `versions/ed/*`, `lowering/{lower,recognition,refs}.ts`, `lowering/resolvers/*`.
- `packages/model-ujg/src/planner/{instructions,checks,conditions,recognition,evidence,search,support}.ts`.
- `packages/runner/*`, `packages/execution-model/*`, all executors, observers, reporters, and `apps/report-renderer`.
- `packages/plugin/src/materialisation.ts` executor-facing types (`MaterialisationProvider`, `RecognizedMembers`, `RecognizedSelection`, `DerivedWays`, `RequiredMovement`, `PathFrontier`).
- `packages/host/src/materialisation/{record,compatibility}.ts` and `packages/host/src/execute.ts` — record format, compatibility fingerprints, `requireRecordedPath`, `requireRecordedResolution`, and atomic publication stay intact.
- `packages/focus/src/invocations.ts` and `ujgModelExtension/v2` — multi-proposal batch `Resolver`s stay supported by feeding their `ProposedStep`s through the exact same step verifier and finalizer in a thin wrapper (no separate replay engine).

### Simplified or Decomposed

| Module / contract | Change |
| --- | --- |
| `graph/configuration.ts`, `scope.ts`, `arrivals.ts`, `concrete.ts` | Keep occurrence tree and validation; move `structure` out of `Configuration` into the paired `RealizationState` evidence (eliminating duplication and map-copying on non-arrival evidence); support delta validation against existing `concreteStructure` indexes. |
| `graph/candidates.ts:71` | Emit a structured `arrival` `Unknown` for a `memberTransition` originating at an unidentified stay (instead of a plain `limit` string). |
| `graph/kernel.ts`, `planner/kernel.ts` | Treat `Evaluation` `WeakMap`s and `KernelView` / `SemanticKernel` strictly as internal derived projections of `(model, occurrenceTree, evidence)`, not as a lifetime-pinned holder of `representation`. |
| `representation.ts`, `acquisition.ts` | Unify `integrate()` with constrained `establish(model, state, answer)` (delta validation + single-frontier `arrival` binding + mismatch reporting); keep `representationInformation()` for full-input offline compilation. |
| `instruction.ts:24-25` | Extend `awaitsMember()` to also reject unidentified enclosing `StateCollection`s in `instruction.scope` (from `startOf()`). |
| `planner/frontier.ts` | Keep the 4 `Frontier` shapes, `movementFrontier()`, `sameFrontier()`, and `describeFrontier()`; replace global `frontierOf()` scanning with `ancestry()`-scoped lookup for the selected relationship, and export `locatorsOf()`. |
| `planner/replay.ts` *(644 raw / 542 code LOC)* | Decompose its 6 bundled roles into: (a) step-local verifier + emitter (structural/assignment checks, Scenario-local checks, deferred observation, `instructionFor` + `opening`), (b) end-of-experience finalizer (completion predicate, witnesses, `CheckProvider`s, evidence, `digestOf`), and (c) a tiny batch loop for offline `compile()` and multi-proposal extensions (`packages/focus`). |
| `planner/authority.ts`, `planner/members.ts` | Keep as shared authority; scope requirement checks to selected/active requirements and support the selected candidate's `ConditionalTransitionSet` closure. |
| `compile.ts`, `plugin.ts` | Cache derived `UjgModel` alongside `graphs` (`plugin.ts:134`); replace `resolveEdAcquisition()` (including its duplicate `representationInformation()` at `compile.ts:112`) and `pathOf()`'s per-frontier `replay()` / `requireContinuation()` / `awaitsMember`-stripping with the single `start` / `establish` / `finalize` pipeline. Offline `compileEdJourneyPlan` / `completeEdJourneyPlan` run the same pipeline over full `representation`. |
| `packages/host/src/materialisation/materialise.ts` | `deriveItem()` holds one local immutable `continuation` and runs only newly emitted delta steps; `generate()` drops the redundant `resolveTest()` at `L302`, confirms the compiled `resolution` digest matches `Finalize`, and re-checks `requireEffectVerifier()`. |
| `packages/host/src/compile.ts`, `manual.ts`, `suite.ts` | Emit/compose delta steps sequentially by dense offset; `resolveTest()` (serving `openTest`, `manual.ts:29`, `suite.ts:54, 81`) becomes a thin wrapper running `start` (advancing until frontier or completion with no acquisition). |
| `docs/architecture.md` | Update `Resolution` (`L89`) and add the §2 invariants in the same commit as the implementation and its enforcing checks. |

### Replaced or Retired

| Module / contract | Disposition |
| --- | --- |
| `planner/history.ts` (`noContinuation`, `gainsOf`, `refines`, `Resolved`) | **Retired from live acquisition.** Only the canonical instruction/lifecycle record hashed by `digestOf` remains in finalization. |
| `ModelMaterialisation.resolvePath(..., previous)` & paired whole-representation `integrate(...)` (`packages/plugin/src/plugins.ts:111-116`) and `ResolvedPath.history` (`materialisation.ts:26`) | **Replaced** by pure immutable-continuation operations (`start`, `establish`, `finalize` — conceptual names, returning delta steps + opaque `continuation` + `frontier` or final summary). |
| `requireContinuation()` full-prefix `isDeepStrictEqual` (`materialise.ts:232-235`) | **Retired** (prior steps are never re-emitted during live derivation; offline reproducibility is still verified by `compileTest()` at `generate()`). |
| `planner/resolvers/scenario/{progression,scheduling}.ts`, `resolutionState`, `"quiescent"`, `Footprint.conflicts` / `continuationWrites` | **Out of scope here (separate track):** retired or scoped only when the independent semantic-correction track introduces explicit intent selection. |

---

## 11. Why This Architecture Is Simpler — Not Merely Faster

1. **One verification pipeline instead of two:** Today a resolver walks the Graph to build a `PathProposal`, and `replay.ts` (`644` raw LOC) re-walks the entire Graph from step 0 with six bundled roles — and then `compile.ts` strips `awaitsMember` instructions and `materialise.ts` diffs the lowered prefix. Here, live materialisation *and* offline batch compilation both run the same small step-local verifier + finalizer, reusing `instructionFor()` and `lowerStep()` directly.
2. **Invalid states removed by construction instead of patched after the fact:** Merging occurrence state and validated evidence into one immutable value removes the 3-tuple synchronization bug (`I4`). Restricting evidence intake to `establish(state, answer)` for the active frontier removes `noContinuation()` / `gainsOf()` / `refines()` (`history.ts`), removes `requireContinuation()` prefix diffing (`materialise.ts:232-235`), and avoids the spike `continue.ts`'s `~180`-LOC after-the-fact preservation diffing — without introducing a mutable session manager.
3. **One clean rule for unidentified leaves instead of contradictory special cases:** Separating *active*, *recognized*, *selected*, and *observed* removes the conflict between global `assertFrontier()` (`replay.ts:560`) and `finishProposal()` (`replay.ts:566`), removes `compile.ts:130`'s frontier-only `awaitsMember` stripping, aligns dense `sequence` indices with `lowerCheck()` (`compile.ts:215`), and removes the `lower.ts:60` failure on skipped unidentified leaves.
4. **Zero new infrastructure layers:** No semantic session manager, no new lowering IR, no change to `@journey-mesh/runner` or `MaterialisationRecord`, and no Node–Reference–Frame engine.
5. **Honest accounting of what remains:** `replay.ts`'s six responsibilities are *separated*, not abolished; offline `compileTest()` remains mandatory because append-only evidence does not eliminate non-monotonicity (§6.2); live-application consistency stays in the host (§5.3); and authoring explicit intent remains on the separate semantic-correction track.

---

## 12. Open Design Questions for Review

Before any implementation begins, please confirm:

1. **Default observation scope for co-present leaves (§3):** Should checkpoints observe strictly selected/affected stays by default (leaving unselected siblings unobserved unless opted in), or should already-identified non-collection siblings remain observed on existing `Scenario` `Step`s to avoid churning snapshot tests?
2. **Non-monotonicity on revisited `ConcreteScope`s (§6.2):** Is failing closed at `Establish` (via the consumed-`unknown` guard) plus failing at final `compileTest()` sufficient, or should `ConcreteScope` / `arrival` records ever be disambiguated per visit?
3. **Transition of `ModelMaterialisation` (`packages/plugin`):** Since `@journey-mesh/model-ujg` is the sole model plugin in the workspace, replace `resolvePath` + `integrate` directly with the immutable-continuation operations (keeping a thin `resolveTest()` helper in `host` for `openTest`, `manual.ts`, and `suite.ts`)?
4. **Active-invocation completion & cross-session blocking (§4):** Keep active-invocation rejection as the default with explicit opt-in for open-invocation observation tests, and scope pending-blocker checks to the active session unless declared otherwise?
5. **Sequencing with the separate semantic-correction track:** Land this Option B integration contract first using the existing `scenario` resolver as the initial step selector (preserving all current suite definitions with zero new authoring input), and layer explicit intent selection afterward — or design the selector input contract alongside it?
