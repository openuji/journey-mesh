# Concrete instance binding and compilation

Journey Mesh prepares a test from an authored UJG, a realization of its concrete experience and a resolver's testing objective. Materialization resolution and lowering produce an immutable execution plan for supported execution contracts or an inspection of concrete expectations. The runner performs and verifies that plan. Authority flows from preparation to execution. A physical navigation attempt supplies evidence about what happened.

| Checkpoint | Review status | Boundary |
|---|---|---|
| A · Canonical local edges | Accepted through `e544971` · [CI passed](https://github.com/openuji/journey-mesh/actions/runs/48881049302) | One oriented reading of local declarations and one shared candidate discovery pass per evaluation. |
| B · Concrete semantic binding | Accepted at `7e51d10` · [CI passed](https://github.com/openuji/journey-mesh/actions/runs/48886469967) | Handwritten realizations, scoped stay bindings and authorized movement in the production kernel. |
| C · Resolution | Accepted at `ea3fdf2` · [CI passed](https://github.com/openuji/journey-mesh/actions/runs/48890636347) | Concrete candidate references, independent replay, bounded search and Scenario progression. |
| D · Inspection | Functional results accepted at `b2ad55b` · [CI passed](https://github.com/openuji/journey-mesh/actions/runs/48895273342). Closure correction in the next commit on `review/concrete-compilation-inspection`. | Every concrete lowered operation carries its inspection witness from the first result the compiler returns. |

The test-only experiment at `1eb92cb` established the need for scoped endpoints. The canonical interpretation at `3207d63` and its performance correction at `e544971` are the accepted baseline. Concrete execution, automated discovery, preparation infrastructure, recognition extensions, prepared interaction alternatives, primary/fallback migration and specification changes are outside these checkpoints.

## B · Semantic authority

The authored Graph owns each State, Journey, entry and transition once. A handwritten expectation selects arrivals and states the intended endpoint pairs for a collection's declarations. An explicit empty set of destinations can identify an ordinary boundary. A missing relation leaves the movement unresolved. A triggered required continuation remains pending until it can be taken.

Recognized structure supplies scoped Surface instances and their containing or invoking owners. Repeated keys can occur across panes or Surfaces. For this checkpoint a fixture can stand in for all preparation sources. Application-provided menu structure can eventually come from discovery. The existence, absence or outcome of a physical attempt neither establishes a Graph relationship nor discharges a testing objective.

A realization is pinned to the typed model and a revision. The configuration carries the arrival context and a binding for each active semantic stay. The address identifies the scope, Surface and instance key. The Surface identifies the shared vertex, which has at most one owning StateCollection. A concrete candidate identifies the oriented declaration, live source, affected sibling or exited child when applicable, and scoped endpoints. Two legal destinations offered by the same directed edge remain separate candidates.

Collection ownership refines the endpoints of the ordinary local rules. The production kernel still checks the declaration, child exit, movement intent, materialization support, invocation constraints and required precedence. Its structural lifecycle privately calculates and applies the change. The binding resolves the fresh stays, including nested entries and explicitly associated detached scopes, and preserves each retained address. The result passes independent binding and invocation postconditions before publication. A failed nested lookup leaves the input and allocator available for another movement.

Ordinary self-re-entry creates a new stay at the same member. A CompositionTransition selecting an already-current vertex retains its stay, concrete member and nested subtree, even when the ordinary arrival selection for that definition names another member. A different target definition follows the existing sibling selection semantics. Replacing a retained member of the same definition would require separate specification-grounded approval.

## Review fixture

One Browser graph contains Items and Toolbar Journeys. The Files collection owns a composite FileRow with an Actions child. The Shortcuts collection owns a simple Shortcut. The fixture repeats key B across both collections and a second pane. Each layout selects File B on ordinary entry, independently of recognition order.

| Layout | File order | Shortcut order | Forward from File B | Backward from File B |
|---|---|---|---|---|
| L1 | A, B, C | B, S, T | C | A |
| L2 | C, B, A | T, S, B | A | C |

The tests exercise directed B→S and B→T choices, known boundaries, re-entry and sibling retention. They follow a child exit through a required member movement into an alternate child entry, and follow invocation through return or cancellation. Separate tests corrupt claims and postconditions, remove recognized destinations and child placements, and vary the physical attempt independently. [Authored Graph](packages/model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld) · [Handwritten layouts](packages/model-ujg/test/support/concrete-browser.ts) · [Kernel tests](packages/model-ujg/test/concrete-binding.test.ts)

## C · Resolution and replay

The resolver selects its testing objectives. On the fixture, the same File C objective produces a forward crossing from B on L1 and a backward crossing from B on L2. An objective for Shortcut S can be checked against the replayed destination even though the same edge also permits T. Collection membership alone creates no traversal obligation. [Resolver and replay tests](packages/focus/test/concrete-resolution.test.ts)

The semantic opener pins the typed Graph, validated layout and root. Each logical arrival includes that pin, the entry and child selections, the Graph-assigned Persona and Touchpoint, and the ordinal of its proposal and open. Replay obtains those ordinals from the proposal stream. It regenerates offers, requires one matching candidate identity, checks permission and support, and applies the canonical candidate through the production kernel. Resolvers and replay share the same candidate and configuration types.

Bounded search compares each current Journey path and its scoped address, including retained owners and invokers. Re-entering the same member with a fresh stay yields the same search state. A reference to the old stay expires. Scenario progression uses the incoming endpoints to recognize an immediate reverse crossing. A missing nested placement records a blocked movement with its endpoints and lets search continue. Authorization and postcondition defects propagate.

The concrete opener requires a Graph-assigned session and a recognized Surface address for every active Journey occurrence. Failure to bind the initial configuration prevents that open. The representative use case fits these restrictions. Root selection and layout preparation remain internal. Concrete replay establishes the semantic movements that D projects into inspection output.

## D · Concrete compilation and inspection

Each selected objective names an edge and scoped endpoints, with an optional direction. The internal inspection entry uses the same validated Graph, resolver selection, kernel replay, check providers, materialization resolution and operation lowering as ordinary compilation. It resolves each objective independently against the pinned layout. A disposition records either the matching lowered steps or a blocking reason. A legal alternative keeps its own lowered destination. Graph-level omission and discovery evidence has a separate field and cannot discharge a concrete objective.

A movement carries its authorized reference and exact source and destination stays. A checkpoint starts from the actual observable leaves of the applied configuration. Its witness carries the entry, scoped Surface address and containment or invocation ancestry for that stay. Inspection checks the leaf against the semantic observation and lowered Surface, then finds the destination in the following checkpoint of that movement. A return must identify the retained invoking stay. A child exit and its required continuation share the next stable checkpoint.

The same File B→C objective selects the forward materialization on L1 and the backward materialization on L2. Both layout dumps include the directed Shortcut S and T alternatives, a composite destination observed through its child, required continuation, invocation return and ordinary re-entry. They preserve the authored Command, resolved Effects and the check's target and checkpoint anchors. Independent tests corrupt the movement, checkpoint and return witnesses. The blocked cases distinguish an absent child placement, an absent observation and a valid proposal for a different destination. [L1 dump](packages/focus/test/fixtures/concrete-compilation/L1.json) · [L2 dump](packages/focus/test/fixtures/concrete-compilation/L2.json) · [Blocked dispositions](packages/focus/test/fixtures/concrete-compilation/blocked.json) · [Acceptance tests](packages/focus/test/concrete-inspection.test.ts)

The output is an immutable inspection of expectations. Each active Journey occurrence still requires a recognized Surface, and an addressable movement destination requires a witness at its following stable checkpoint. No executor currently verifies scoped instances. Inspection preserves authored control-flow Effects, which ordinary execution does not yet verify.

The closure correction makes the shared compiler path private. Its concrete entry returns an inspection-marked result and requires a replay witness on every operation as it lowers it. Projection now verifies the witness carried by the operation. The runner rejects the serialized intermediate result and individually repackaged operations before preflight, acquisition or session creation. The host applies the same guard before starting services. Ordinary abstract compilation continues through the shared lowerer. [Compiler](packages/model-ujg/src/compile.ts) · [Inspection](packages/model-ujg/src/inspection.ts) · [Host](packages/host/src/compile.ts) · [Runner](packages/runner/src/run-journey.ts)

## Measured production changes

| Checkpoint | Net production lines |
|---|---:|
| B · Concrete binding | +205 |
| C · Resolution and replay | +52 |
| D · Inspection, including closure | +178 |
| **B–D total** | **+435** |

Reviewed D added 192 production lines and removed 22. Closure added 19 and removed 11 against `b2ad55b` (+8 net). Against accepted C, the final D diff adds 201 and removes 23 across 12 production files. The 35–70 estimate accounted for carrying witnesses through existing lowering. The implementation also grounds stay ancestry, checks independent checkpoint and invocation-return evidence, preserves control-flow Effects, and enforces the execution boundary. Counts use `git diff --shortstat <base> <head> -- 'packages/*/src/**'`.

At reviewed D, 116 focused tests, the repository build, typecheck, lint, 1,006 repository tests and 85 additional browser tests passed. Across eight alternating pairs on nine abstract workloads, witnesses and limit classifications matched C. Median paired time changes ranged from −0.86% to +1.13%. At depth 256 the median was 2618.89 ms on D and 2616.71 ms on C. The seven abstract equivalence frames matched byte for byte. These performance measurements apply to `b2ad55b`.

The closure regression first reproduced the defect at the runner's Effect preflight. After the correction, all 117 focused tests passed, including the runner rejection and both layout dumps. The build, typecheck, lint and all 1,007 repository tests passed. Run the first command for the inspection boundary and representative dumps, or the second for the broader focused regressions (Bash or Zsh).

```sh
node --import tsx --test packages/focus/test/concrete-inspection.test.ts
node --import tsx --test packages/focus/test/{concrete-inspection,concrete-resolution,invocations,search}.test.ts packages/model-ujg/test/{boundaries,concrete-binding,resolver,scenario-resolver}.test.ts packages/host/test/preflight.test.ts
```

## Handover for scoped physical execution

Preserve shared authored Graph definitions, immutable configurations and the five existing movement primitives. Keep authorization, replay and lifecycle verification independent. Reuse canonical edge interpretation and the existing concrete identities for addresses, stays, owners and returns. Extend the existing compiler, runner and executors in place. [Canonical edges](packages/model-ujg/src/model/local-edges.ts) · [Movement authorization](packages/model-ujg/src/semantics/movement.ts) · [Lifecycle](packages/model-ujg/src/semantics/lifecycle.ts) · [Replay](packages/model-ujg/src/planner/replay.ts) · [Scoped witnesses](packages/model-ujg/src/semantics/witness.ts)

Discovery belongs to preparation. Execution observations stay in execution evidence and never feed back into Graph resolution. Expected semantic identity alone cannot establish physical focus, actual arrival or continuity. Authored conformance tests what the declared interaction achieves. Discovered reachability records what preparation found reachable. Diagnostic continuation can collect later evidence while preserving the original interaction's verdict.

**Next checkpoint, pending maintainer approval.** Use a handwritten layout to compile File B→C and execute its authored keyboard materialization through the existing runner and Playwright executor. With B, C and another member all present, require observed arrival at the scoped C in the existing witness. A run that stays at B or reaches the other member must fail the same expectation. [Handwritten layouts](packages/model-ujg/test/support/concrete-browser.ts) · [Authored Graph](packages/model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld) · [Playwright materialization](packages/executor-playwright/src/materialization.ts) · [Focus observation](packages/executor-playwright/src/focus.ts)

During integration, identify which parts of `compileInspectionPath`, the inspection envelope and the inspection-only step projection can be removed once the ordinary execution contract carries and verifies those witnesses. Keep the independent witness checks and objective dispositions. Retire the inspection-only control-flow Effect projection only when ordinary execution preserves and verifies those Effects. Keep rejection in force for unsupported expectations.

After scoped execution, the remaining work is unified authored and prepared interaction alternatives, browser discovery and preparation, then a complete test from the list through the options menu and form to submission or cancellation.
