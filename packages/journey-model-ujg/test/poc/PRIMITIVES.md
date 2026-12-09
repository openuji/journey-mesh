# Composable UJG semantic primitives at Stage 9a

## Review (main session, after the run)

**What I reran in the worktree:**
- `node --import tsx --test test/poc/*.test.ts`: 138 tests, 137 pass, 0 fail, 1 todo (the sibling finding).
- `measure.ts` reproduces every Stage 9a figure below.
- `git diff` of src, package.json and the lockfile is empty.

**What I read:** `primitives/movement.ts`, `lifecycle.ts` and `kernel.ts`. I spot-checked the spec citations they carry against `specs/ed/graph/index.md`: lines 109, 219, 235, 311, 329, 339, 349 and 397–405. They hold.

These claims hold in the code:

- **OutgoingTransition intent:** its producer states `{ kind: "depart", occurrence, entry }` and nothing else.
- **Cancellation:** the one `close` derives it from the departure worklist. An invoked root left without its own completion is cancelled, and the cancellation departs its retained source's root scope. The closure contains no class names.
- **Completion:**
  - It arises only from the `exit` primitive, whose authorization requires a declared `Transition` into an exit of the occurrence's own Journey.
  - The canonical candidate comes from discovery, so the edge is a real Transition from the current vertex.
  - A retargeted OutgoingTransition cannot complete an invocation.
- **D10:** the check reads only the before- and after-configurations (`observed`), compares them with the calculation, and does not trust candidate metadata (§7).
- **Separation:** Graph authorization (`grounds`) is separate from the binding restrictions (`stage9a`, `stage9`).
- **Equal scope:** the comparison is now at equal scope. The production kernel runs 231 ms, kernel-style 228 ms and primitives 229 ms.

**I agree with the recommendation.** Its deciding criterion is honest:
- The primitives are 3 dependency references larger than the kernel-style Stage 9a baseline: 38 against 35.
- The extra references are the authorization (12 lines).
- That size buys out the baseline's 7 duplicated decision parts.
- It also buys refusal of all 4 faulty producers before application. The baseline refuses 3 only after application, and it never refuses a producer that leaves an unrelated occurrence.

**Two changes are needed before this shape goes to production:**

1. **An unauthorized intent must fail closed everywhere.**
   - Today `check` reports it as a `not-offered` denial, while `candidates()` still lists the same candidate, unchanged and possibly `supported: true`.
   - So discovery and application can disagree, which breaks Stage 9's "Candidate discovery and application must agree on support".
   - With correct producers this never happens. A producer whose intent the Graph does not ground is a binding defect, though, so `assess` should throw rather than produce a denial a resolver could treat as ordinary.
2. **The duplication count is co-location, not a single derivation.**
   - "0 duplicated decisions" means each primitive declares its `writes` and performs its change in one unit.
   - These are still two expressions, as the agent's caveat says, and mutation kills a divergence only through parity.
   - In production, derive writes from the change where an existing operation allows it, or keep the corpus parity harness as the guard.

**Still open, unchanged:** the sibling constraint break. During an invocation a sibling's supported Transition is denied as `constraint`; it should be `unsupported` (spec 343, "Supported subset"). `findings.test.ts` holds it as a todo.

**Correction to REPORT.md:** the first experiment's reference counts were inflated (typed 185 → 111, current 39 → 36). Its conclusion about the declarative form is unchanged.

---

*The agent's report follows, unchanged.*

## Recommendation

**Adopt the native-primitives structure for implementing Stage 9a.** This does not make Stage 9a implemented. It stays a proposed production stage, and everything here is test-only under `packages/journey-model-ujg/test/poc/`.

**Deciding criterion: dependency references.** This is the one gate criterion the primitives do not meet outright.

- At equal scope the primitives have 40 function units and 38 references. The kernel-style baseline has 37 and 35.
- The whole excess is the primitives' Graph authorization of producer intent (`entryKind`, `grounds.*`, `grounded`: 12 lines, 7 units, 4 references). The baseline has nothing like it.
- Without the authorization, the primitives are smaller on every measure: 303 lines, 33 units and 34 references, against 325, 37 and 35.
- What the extra size buys:
  - the 7 duplicated decision parts the baseline carries drop to 0;
  - faulty extensions are refused before application in 4 of 4 cases, against 0 of 4 for the baseline (3 refused only after application, 1 not refused at all).

The brief requires the second point.

Gate, criterion by criterion:

1. **Correctness: pass.**
   - Stage 9 parity with the production kernel: 0 mismatches.
   - Stage 9a parity: 0 mismatches over 11,610 candidates (341 deliberate differences, each checked against the §5 shape, the kernel's footprint and the other implementations).
   - Acceptance: 16 of 16 cases.
   - Faults: 4 of 4 refused before application. Misdirected intents: 4 of 4 refused before application.
   - Mutation: 44 of 45 killed. The one survivor is removing the D10 check, which changes no verdict: it only verifies the calculation.
2. **Each decision made in exactly one unit: pass.** No decision part is made twice. The only re-derivation is the D10 check the brief requires: 3 units, one per invocation decision.
3. **Size: larger in dependency references by 3, and smaller in lines by 10.** The numbers above show what the extra references buy. I don't use any thresholds of my own.

The typed relational delta is not recommended. At equal scope it is the largest (523 lines, 79 units, 89 references), and it duplicates the most decision parts (12): it validates the facts producers state by deriving them again.

## Smallest viable architecture

Each producer states only a direct Graph movement intent. One calculation per (configuration, candidate) derives every lifecycle consequence. Application, footprint, evidence, the restrictions and the D10 check all read that calculation.

| File | Lines | Contents |
|---|---|---|
| `test/poc/primitives/movement.ts` | 28 | the intent boundary |
| `test/poc/primitives/lifecycle.ts` | 121 | the one calculation |
| `test/poc/primitives/kernel.ts` | 118 | Graph authorization, the binding restrictions, the D10 check, evidence and the kernel-shaped surface |

The primitives reuse these existing operations directly:

- `scope.ts`: `activateRoot`, `exitJourney`, `removeJourney`, `removeNested`, `replaceVertex`, `selectVertex`;
- `configuration.ts`;
- `footprint.ts`: `subtree`, `withExitContinuations`;
- the shared candidate discovery (`stage9a.ts#discover` over the src rules' `candidates`).

There is no second configuration representation, no fact store and no rule language. Replay is untouched.

### Core types and signatures

```ts
// movement.ts
type Movement =
  | { kind: "enter"; occurrence; vertex; selection? }   // spec 219, 235
  | { kind: "exit"; occurrence; exit }                  // spec 349
  | { kind: "select"; occurrence; vertex; entry }       // spec 397–405
  | { kind: "suspend"; occurrence; edge; entry? }       // spec 329, 339
  | { kind: "depart"; occurrence; entry? };             // spec 311
type World = { model; before: Configuration; candidate: Candidate };
type Producer = (world: World) => Movement | undefined;
const producers = { ... } satisfies Record<CandidateRule, Producer>;

// lifecycle.ts
type InvocationOutcome = { kind: "preserved" } | { kind: "completed"; invocationReturn } | { kind: "cancelled" } | { kind: "sourceLeft"; source };
type Calculation = { movement?; reads; writes; scheduled; departed: JourneyOccurrence[]; invocations: Map<OccurrenceId, InvocationOutcome>; enter(c): Configuration };
function calculate(world: World, movement: Movement | undefined): Calculation;
const applyCalculation = (before: Configuration, calculation: Calculation): Configuration;
// private: primitives: { [K in Movement["kind"]]: (world, movement) => Effect }, structuralRoot, rootScope, close (the shared closure)

// kernel.ts
const grounds: { [K in Movement["kind"]]: (world, movement) => boolean };   // Graph authorization
type Restriction = (world: World, calculation: Calculation) => string | undefined;  // binding restriction
const stage9a = { occupiedDestination, writesSuspendedSource } satisfies Record<string, Restriction>;
const stage9 = { cancelsInvocation, ...stage9a };
function createPrimitives(model, { producers?, restrictions? }): KernelLike;  // candidates, denialFor, footprint, resolve
```

How the shared closure works:

- A departed occurrence leaves its structural root scope (the Stage 9 whole-root policy).
- An invoked root departed without its own completion is `cancelled`. Cancellation departs the retained source, and that departure repeats the rule for further invocations.
- An invocation whose source is written while the invocation stays is `sourceLeft`. This is source-side cancellation: recorded, and refused by the binding.

How the §8 rules land in the primitives:

- **Suspended-source exception:** there is no exemption code. Protection is the `sourceLeft` outcome, which by construction never covers an invocation the closure cancels.
- **Suspended-origin prohibition:** the `offered` filter.
- **Out-of-scope restriction:** the `outside` check in `check`.
- **Required-continuation precedence:** the last step of `check`. Denials keep the kernel's order: not-offered, then constraint, then unsupported, then required.

Graph authorization (`grounds`) and the binding restrictions (`stage9a`/`stage9`) are separate. Authorization checks the producer's intent against the declared edge and the before-configuration, and nothing else.

### Sign out trace in UJG terms (M1 → calculation → M2)

**M1:** Account `o1` stays at `urn:s:signed-in` (stay `o2`). Settings `o3` stays at `urn:s:general` (stay `o4`), invoked from `o2` through `urn:inv:settings`.

The selected candidate is the OutgoingTransition `urn:out:sign-out` at `o3`, with toEntry `urn:e:signed-out`.

- **Producer:** `{ kind: "depart", occurrence: "o3", entry: "urn:e:signed-out" }`. It states no cancellation.
- **Authorization:** the edge is declared outgoing, the occurrence is the source and the entry is the toEntry, so the intent is grounded.
- **Calculation:**
  - The depart effect reads `o3` and departs `o3`.
  - Closure: `o3` is an invoked root, so its root scope is `{o3}`. It was departed without its own completion, so it is `cancelled`, and the retained source `o1` departs, with root scope `{o1}`.
  - Result: `departed [o3, o1]`, `writes {o1, o3}`, `invocations {o3: cancelled}`.
- **Restrictions:**
  - `occupiedDestination`: Account's only occurrence, `o1`, is a departed root being re-entered (§6), so it passes.
  - `writesSuspendedSource`: no `sourceLeft` outcome, so it passes.
- **Application:** remove the scopes of `o3` and `o1`, then `activateRoot(urn:e:signed-out)`.
- **D10:** the observed outcome for `o3` is `cancelled`, as calculated.

**M2:** Account `o5` stays at `urn:s:signed-out` (stay `o6`), a fresh root with no invocation origin.

The evidence records removed `[o1, o3]`, entered `[o5]` and retained `[]`, and no `invocationReturn`. The footprint is reads `[o3]`, writes `[o1, o3]`, the same as the kernel's.

## Comparison at equal scope

The scope is the whole Stage 9 corpus plus Stage 9a as tmp/stage9a.md §4–§8 specifies. Source-side cancellation, nested invocation and deferred-continuation discard are excluded for all three.

How each column is counted:

- **Kernel-style baseline:**
  - `kernel9a/` (the copied kernel path, plus outgoing extended in the current style);
  - from the reused src rules, only the lifecycle members: `footprint`, `apply`, `constraints`, and the `enterTarget` helper;
  - `footprint.ts`;
  - `walk.ts#declaredExit`, `#returnedInvocation`, `#resolveMove`;
  - `scope.ts#completeExit`.
- **Typed delta:** without its beyond-scope steps (63 lines) and without its Stage 9-only `cancelsInvocation`.
- **Primitives:** without `stage9.cancelsInvocation`.
- **Left out of every column:** candidate discovery (shared by all three), plan-lowering `instruction` members, and the harness adapters.

| | Kernel-style baseline | Typed delta | Primitives |
|---|---|---|---|
| Code lines (no blank or comment lines) | 325 | 523 | 315 |
| Function units / references between them | 37 / 35 | 79 / 89 | 40 / 38 (33 / 34 without Graph authorization) |
| scope.ts operations: referencing units / references | 4 / 7 | 1 / 4 | 5 / 6 |
| Duplicated decision parts (with the D10 check) | 7 (11) | 12 (15) | 0 (3) |
| Construct-class tests in shared code | `cancelledBy`, `cancelledByDeparture`, `walk#declaredExit` | `delta.ts` `localTarget` 2, `sibling`, `declaredExit`, `checks.suspend` (closure: 0) | lifecycle: 0; Graph authorization `grounds.exit`/`select`/`suspend`/`depart` |
| OutgoingTransition construct fan-out | 6 (`activateRoot`, `ancestry`, `nestedIn`, `removeJourney`, `removeNested`, `subtree`) | 1 (`offered`) | 0 |
| Corpus run time, best of 3 (production kernel: 231 ms) | 228 ms | 190 ms | 229 ms |
| Acceptance suite (16 cases) | 16/16 | 16/16 | 16/16 |
| Stage 9a parity (25 fixtures, 11,610 candidates, 341 deliberate) | 0 mismatches | 0 | 0 |
| Stage 9 parity with the production kernel | — (Stage 9a rules only) | 0 | 0 |
| Faults refused before application | 0/4: 3 after application, `leavesUnrelated` not refused | 4/4 | 4/4, plus 4/4 misdirections |
| Mutation | 9/12 Stage 9a additions killed; 3 named survivors | closure steps killed in mutation.test.ts (first experiment) | 44/45 killed; 1 named survivor |

Corpus run time varies by about ±10 ms between runs.

**Performance.** The first measurement was 317–321 ms for the primitives. Profiling showed that candidate discovery dominates. The `candidates.ts` and rules modules plus the shared `discover` adapter take most of the samples. `calculate`, `close` and the lifecycle code together take about 6%.

The cause was the primitives' kernel surface rediscovering candidates 5 times per judged candidate, against the kernel's 3:

- once more in `footprint`;
- twice in `resolve`.

To make the comparison fair:

- `denialFor` and `resolve` now share one `check`;
- `footprint` assesses the given candidate directly, as the kernel's footprint does.

That brought the primitives to the kernel's time. Memoizing the calculation per configuration saved only about 8%. I measured it in a scratch copy and did not keep it.

## Duplicated semantic decisions

A unit makes a decision when it computes the outcome from the configuration and the movement. It does not make it when it only reads another unit's result. Parts are distinct pieces of one decision. Duplication counts the units beyond one per part.

The classification lives in `measure.ts`, with checks that every named unit exists.

| Decision | Kernel-style baseline | Typed delta | Primitives |
|---|---|---|---|
| Departure scope | **2**: root (`departure`); scope of the root (`departure`, `outgoingRule.apply`); invoked side (`departure`, `outgoingRule.apply`). D10: `cancelledByDeparture` | **6**: enclosing (`closure.policy.enclosing`, `leaveChecks.enclosing`); a left stay's Journey (`closure.departure.orphaned`, `leaveChecks.orphaned`, `integrityProblems`); contained (`closure.departure.contained`, `leaveChecks.contained`, `integrityProblems`); invoked side (`closure.cancellation.leaves`, `leaveChecks.cancelled`) | **0**: `structuralRoot`; `rootScope`; `close` |
| Suspended-source protection | **0**: origin (`evaluate`); leaving the source (`protectSuspended`). D10: `invocationBreach` | **1**: origin (`closure.integrity`, `selectionProblems`); leaving (`lifecycle.writesSuspendedSource`). D10: `decided` | **0**: origin (`createPrimitives`); leaving (`close`). D10: `observed` |
| Cancellation outcome | **1**: the invocation the source lies in (`departure`); the movement cancels it (`outgoingRule.apply`, `cancelledBy`). D10: `cancelledByDeparture` | **1**: `closure.cancellation.departed`, `checks.cancel`. D10: `decided` | **0**: `close`. D10: `observed` |
| Completion and return evidence | **1**: own exit completes (`scope#completeExit`, `walk#returnedInvocation`); the return (`returnedInvocation`). D10: `invocationBreach` | **4**: completes (`closure.local`, `completes`, `checks.complete`); the return (`closure.completion`, `checks.return`, `checks.resume`). D10: `decided` | **0**: `primitives.exit`; `close`. D10: `observed` |
| Footprint writes | **3**: local (`localFootprint`, `enterTarget`); composition (`compositionRule.footprint`, `.apply`); invocation (`invocationRule.footprint`, `.apply`); scheduled (`withExitContinuations`) | **0**: `closure.footprint`; `scheduled` | **0**: `primitives.enter`, `.exit`, `.select`, `.suspend`; `withExitContinuations` |
| Destination collision | **0**: `unsupportedReason` | **0**: `lifecycle.occupiedDestination` | **0**: `stage9a.occupiedDestination` |
| **Total (with D10)** | **7 (11)** | **12 (15)** | **0 (3)** |

Caveat: within each primitive, the declared writes and the actual change are still two expressions in one unit. Mutants of either are killed by parity, but the single-unit property does not make them a single expression.

## Reference experiment

- **The OutgoingTransition declares departure and destination entry only.** Its producer is `{ kind: "depart", occurrence, entry }`: no cancellation, no scope, no footprint.
- **Cancellation is derived.** The shared closure derives cancellation and the source departure.
- **Legitimate completion is preserved.** Save, Cancel and Escape each complete Settings through its own JourneyExit, with a return. Escape is the Cancel Transition, not Graph cancellation.
- **Unrelated occurrences are preserved.** The oracle checks that unrelated occurrences keep their exact state.
- **Missing or unauthorized consequences cannot pass.** Faulty producers in the style of test/outgoing.test.ts:

| Fault | Kernel-style baseline | Typed delta | Primitives |
|---|---|---|---|
| Omits leaving the retained source | after application | before application | before application |
| Leaves an unrelated occurrence | **not refused** | before application | before application |
| Retargets to the invoked Journey's own exit, claiming completion | after application | before application | before application |
| A cancellation the declared movement does not ground | after application | before application | before application |

- The revised D10 check runs after application in all three implementations.
- The primitives' own misdirections (enter, select, suspend, and a silent producer) are all refused before application.

## Scalability

**A new internal producer composed of an existing primitive** (primitives.test.ts):

- The producer is `dismiss = ({ candidate }) => ({ kind: "depart", occurrence: candidate.source, entry: "urn:e:home" })`. It is internal only, not a UJG term.
- It obtains all of these from the unchanged closure:
  - `departed [o3, o1]`;
  - `{ o3: cancelled }`;
  - `writes [o1, o3]`;
  - M2: Home `o5` at `urn:s:home` (stay `o6`).
- No existing producer, `lifecycle.ts` or `kernel.ts` changed.

**Measured dependency reduction.** The OutgoingTransition construct's own units reference:

| | Functions referenced | Of which |
|---|---|---|
| Kernel-style baseline | 6 | the scope operations and `ancestry` |
| Typed delta | 1 | `offered` |
| Primitives | 0 | — |

A new departing rule in the baseline must also be added to two construct-specific shared branches:

- `cancelledBy`, which tests rule identity;
- `cancelledByDeparture`, which tests the edge kind `outgoing`.

Otherwise suspended-source protection blocks it and the D10 check refuses it. The primitives' lifecycle has 0 construct-class tests.

**Limits of the claim:**

- Being offered by `createPrimitives` still requires Graph authorization. An intent grounded by an existing edge class needs no change. A new edge class needs one `grounds` entry. That is authorization, not lifecycle.
- Registering a producer for a new candidate kind needs a `CandidateRule` value. `calculate` itself accepts any `Movement`.

**When a genuinely new semantic primitive changes shared lifecycle code.** Shared code changes only when the semantics add a consequence that no primitive's effect or the closure derives. Adding a new `Movement` kind forces a `primitives` entry and a `grounds` entry at compile time, through the mapped types. `close` changes only for a new invocation outcome or a new consequence rule.

- **Source-side cancellation (spec 367, 405).** A CompositionTransition, or leaving the retained CompositeState, while the invocation is active.
  - The closure already records it as `sourceLeft`.
  - Three shared changes would be needed:
    1. `close`: turn `sourceLeft` into `cancelled`, and push the invoked root onto the departure worklist (one branch);
    2. `kernel.ts#check`: relax the binding's invocation-scope constraint, which today denies these movements as `constraint` before support;
    3. drop `writesSuspendedSource` from the binding.
  - Why shared: this is a new consequence of an existing effect (writing a source), not a new intent.
  - `observed` already classifies the result as `cancelled`. Discarding deferred continuations (spec 345) would be a further closure rule.
- **Nested propagation (spec 365).** No lifecycle change.
  - The unchanged worklist already cancels nested invocations transitively: `departed [o5, o3, o1]`, with `o3` and `o5` cancelled, in primitives.test.ts.
  - Only the `nestedInvocation` discovery restriction keeps it unreachable. That restriction is in src discovery, outside the lifecycle.
  - Lifting it is a discovery and binding change, not a new primitive.

## Mutation results

Each mutant copies the mutated file and its PoC importers into a temp directory; everything else stays the unmutated original. Checks run cheapest first: acceptance, faults, misdirections (primitives only), Stage 9a parity, then Stage 9 parity (primitives only). Survivors are named in the test, and it asserts that they keep surviving.

- **Primitives: 45 mutants, 44 killed.** They cover each primitive, closure branch, restriction, grounding entry, producer and kernel-surface step. Survivor: "no D10 check after application". It is verification only: the calculation decides every invocation's outcome.
- **Baseline: 12 mutants (one per Stage 9a addition), 9 killed.** Survivors are three conditions of `cancelledByDeparture`:
  - "source inside the invocation";
  - "departed source";
  - "departed scope".

  No equal-scope check can tell them apart: they are after-application conditions that none of the equal-scope checks reaches.

Two things the mutation run exposed in the shared suite, both fixed:

1. The Stage 9 root-scope branch for an unowned root CompositeState was unexercised. I added the `urn:s:frame` root CompositeState to `stage9a.yamlld`, and a 16th acceptance case: Sign out from Status leaves every child.
2. The `grounds` entries for enter, select and suspend, and the silent-producer refusal, were unexercised. I added `misdirected` / `misdirections` in faults.ts, asserted in primitives.test.ts.

## Changes to existing PoC files and deviations

- **Correction to the first experiment's dependency figures.** The measure's reference test counted property keys and member reads as references to same-named functions. One predicate (`isReference`) now excludes them. REPORT.md (committed in M1, row 74) quotes the old figures:

| | Old | Corrected |
|---|---|---|
| Declarative code references | 113 | 86 |
| Typed references | 185 | 111 |
| Current code references | 39 | 36 |

  The declarative rule graph (192 edges) is unchanged.
- **During this experiment:**
  - the binding's root policy (`structuralRoot`) moved from the depart primitive into the closure, so the primitive states only its intent;
  - `createPrimitives` gained the shared `check`.
- **Small edits to existing PoC files:**
  - `stage9a.yamlld` gained Home, Security/Panel/Status, the new OutgoingTransitions and the Frame;
  - `scenarios.ts` gained `withHome`;
  - `suites.ts` exports `differs` and `occurrences`;
  - mutation.test.ts imports the shared `attempt` from differential.ts;
  - `stage9a.ts#Support` is now read-only.
- **Copied code:** the primitives' `local` producer repeats the two-line entry selection from src `enterTarget`. It cannot reuse `enterTarget`, because that function also performs the completion consequence.
- **Left as is:** the sibling-constraint finding stays the todo in findings.test.ts. REPORT.md is untouched.
- **Nothing committed:** no commit, push, amend or reset. src, package.json and the lockfile are unchanged.

## Files

New, under `packages/journey-model-ujg/test/poc/`:

- `primitives/movement.ts`, `primitives/lifecycle.ts`, `primitives/kernel.ts`
- `kernel9a/kernel.ts`, `kernel9a/outgoing.ts`
- `stage9a.ts`, `implementations.ts`, `differential.ts`, `acceptance.ts`, `faults.ts`
- `acceptance.test.ts`, `primitives.test.ts`, `mutation9a.test.ts`

Modified in the same directory: `fixtures/stage9a.yamlld`, `measure.ts`, `mutation.test.ts`, `scenarios.ts`, `suites.ts`.

To reproduce the measurements, run `node --import tsx test/poc/measure.ts` from `packages/journey-model-ujg`. The Stage 9a sections follow the first experiment's output.

## Verification outputs

**Root**, run as separate commands:

```
pnpm build      exit 0
pnpm typecheck  exit 0
pnpm lint       exit 0   (32 advisory warnings, pre-existing; boundaries and complexity limits hold)
pnpm test       exit 0   every package: fail 0 (packages/journey-model-ujg: tests 174, pass 174)
```

**`pnpm --filter @openuji/journey-model-ujg run typecheck:test`:** exit 0.

**`node --import tsx --test test/poc/*.test.ts`:** exit 0, with 138 tests: 137 pass, 0 fail, 1 todo. The todo is the sibling-constraint finding (spec 343).

**`git diff -- '*/src/**' '*package.json' pnpm-lock.yaml`:** empty.
