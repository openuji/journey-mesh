# Concrete instance binding and compilation

Journey Mesh prepares a test from an authored UJG, a realization of its concrete experience and a resolver's testing objective. Materialization resolution and lowering produce an immutable execution plan. The runner performs and verifies that plan. Authority flows from preparation to execution. A physical navigation attempt supplies evidence about what happened.

| Checkpoint | Review status | Boundary |
|---|---|---|
| A · Canonical local edges | Accepted through `e544971` | One oriented reading of local declarations and one shared candidate discovery pass per evaluation. |
| B · Concrete semantic binding | Direction accepted, correction ready for closure review | Handwritten realizations, scoped stay bindings and authorized movement in the production kernel. |
| C · Resolution | Pending approval | Concrete candidate references, replay, search equivalence and Scenario progression. |
| D · Inspection | Pending approval | Internal or experimental inspection through the existing compilation and lowering pipeline. |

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

The tests exercise directed B→S and B→T choices, known boundaries, re-entry and sibling retention. They follow a child exit through a required member movement into an alternate child entry, and follow invocation through return or cancellation. Separate tests corrupt claims and postconditions, remove recognized destinations and child placements, and vary the physical attempt independently. [Authored Graph](packages/model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld) · [Realizations and kernel tests](packages/model-ujg/test/concrete-binding.test.ts)

## C · Resolution and replay proposal

The resolver owns testing objectives, coverage selection and the distinction between reached, omitted and blocked objectives. A collection creates no exhaustive traversal obligation. Replay would regenerate concrete offers from the pinned realization and use the kernel's candidate identity to match and authorize the selected movement.

- B uses casts between `Candidate` and `Offer` and between `Configuration` and `Bound`. C should express those relationships in shared typed contracts so the resolver and replay can use the same semantic representation without further casts.
- B accepts revision and arrival labels from the caller. Replay must independently establish the realization context from the pinned inputs and the arrival context from the open, session and proposal position.
- A supported movement can still fail when a newly activated child binds. Resolution should report the unresolved region against the affected objective, continue with independent objectives and surface semantic defects as errors.
- B requires a recognized Surface address for every active Journey occurrence. Keep this supported-subset restriction until the representative use case shows whether structural or context-only bindings are needed.

Search needs its own equivalence relation over current scoped instances and invoking or owning contexts. It may discard allocation numbers and visit ordinals so self-re-entry terminates. The identity of an individual candidate still distinguishes stale stays and different permitted destinations. Existing condition authority and required precedence keep their responsibilities.

## D · Inspection proposal

An internal or experimental compiler path would use the same validated model, resolver, replay, materialization resolution and lowering as ordinary compilation. The resolver supplies the selected testing objectives. Inspection would preserve each chosen movement's scoped source and destination and derive the following checkpoint's witnesses independently from the applied configuration. Missing witnesses or unsupported movements would carry a blocking reason for the affected objective.

An inspection result must stay outside the runnable plan boundary until an executor can verify concrete witnesses. Downstream execution must never feed observations back into resolution. C and D each require maintainer review before implementation.

## Remaining estimate

The original estimate was 140–285 net production lines for B through D. B added 204 net lines at `904b900` and one more for the validation correction, for a measured total of 205 against `e544971`.

| Remaining work | Estimated net production lines | Basis |
|---|---:|---|
| C · Resolution and replay | 65–120 | Reuse B's scoped addresses and authorized offers. Integrate typed references, independently grounded replay context, search equivalence and handling of unresolved objectives. |
| D · Inspection | 35–70 | Carry witnesses through the existing replay instructions and lowering pipeline, and expose an internal inspection result. |

This puts the remaining estimate at **100–190 net production lines** and the projected B–D total at **305–395**. The estimate assumes the representative use case fits the current Surface-binding restriction. Revisit it at C review if that assumption changes. Counts exclude tests and fixtures.
