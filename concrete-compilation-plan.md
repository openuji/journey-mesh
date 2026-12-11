# Concrete instance binding and compilation

Journey Mesh prepares a test from an authored UJG, a realization of its concrete experience and a resolver's testing objective. Materialization resolution and lowering produce an immutable execution plan. The runner performs and verifies that plan. Authority flows from preparation to execution. A physical navigation attempt supplies evidence about what happened.

| Checkpoint | Review status | Boundary |
|---|---|---|
| A · Canonical local edges | Accepted through `e544971` | One oriented reading of local declarations and one shared candidate discovery pass per evaluation. |
| B · Concrete semantic binding | Accepted at `7e51d10` | Handwritten realizations, scoped stay bindings and authorized movement in the production kernel. |
| C · Resolution | Implemented, awaiting maintainer review | Concrete candidate references, independent replay, bounded search and Scenario progression. |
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

The tests exercise directed B→S and B→T choices, known boundaries, re-entry and sibling retention. They follow a child exit through a required member movement into an alternate child entry, and follow invocation through return or cancellation. Separate tests corrupt claims and postconditions, remove recognized destinations and child placements, and vary the physical attempt independently. [Authored Graph](packages/model-ujg/test/fixtures/ed/semantics/concrete-browser.yamlld) · [Handwritten layouts](packages/model-ujg/test/support/concrete-browser.ts) · [Kernel tests](packages/model-ujg/test/concrete-binding.test.ts)

## C · Resolution and replay

The resolver selects its testing objectives. On the fixture, the same File C objective produces a forward crossing from B on L1 and a backward crossing from B on L2. An objective for Shortcut S can be checked against the replayed destination even though the same edge also permits T. Collection membership alone creates no traversal obligation. [Resolver and replay tests](packages/focus/test/concrete-resolution.test.ts)

The semantic opener pins the typed Graph, validated layout and root. Each logical arrival includes that pin, the entry and child selections, the Graph-assigned Persona and Touchpoint, and the ordinal of its proposal and open. Replay obtains those ordinals from the proposal stream. It regenerates offers, requires one matching candidate identity, checks permission and support, and applies the canonical candidate through the production kernel. Resolvers and replay share the same candidate and configuration types.

Bounded search compares each current Journey path and its scoped address, including retained owners and invokers. Re-entering the same member with a fresh stay yields the same search state. A reference to the old stay expires. Scenario progression uses the incoming endpoints to recognize an immediate reverse crossing. A missing nested placement records a blocked movement with its endpoints and lets search continue. Authorization and postcondition defects propagate.

The concrete opener requires a Graph-assigned session and a recognized Surface address for every active Journey occurrence. Failure to bind the initial configuration prevents that open. The representative use case fits these restrictions. Root selection and layout preparation remain internal. Concrete replay establishes semantic movements, with executable witness lowering reserved for a later checkpoint.

## D · Inspection proposal

An internal or experimental compiler path would use the same validated model, resolver, replay, materialization resolution and lowering as ordinary compilation. The resolver supplies the selected testing objectives. Inspection would preserve each chosen movement's scoped source and destination and derive the following checkpoint's witnesses independently from the applied configuration. Missing witnesses or unsupported movements would carry a blocking reason for the affected objective.

An inspection result must stay outside the runnable plan boundary until an executor can verify concrete witnesses. Downstream execution must never feed observations back into resolution. D awaits maintainer approval after review of C.

## Remaining estimate

The original estimate was 140–285 net production lines for B through D. B added 205 net lines against `e544971`. C added 119 production lines and removed 67 against `7e51d10`, for a net increase of 52. That is 13 below the 65–120 estimate. Reusing the existing candidate key, permission checks, bounded search and unsupported-movement handling kept the integration smaller, and the typed contracts replaced the B casts and accessors.

| Remaining work | Estimated net production lines | Basis |
|---|---:|---|
| D · Inspection | 35–70 | Carry witnesses through the existing replay instructions and lowering pipeline, and expose an internal inspection result. |

The remaining estimate is **35–70 net production lines** for D, giving a projected B–D total of **292–327**. Counts exclude tests, fixtures, benchmarks and documentation.
