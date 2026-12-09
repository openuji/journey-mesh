# UJG ED binding plan — historical implementation record (Stages 0–9)

Dec 7, 2026 · @Notyourbusiness

Revision: Dec 9, 2026 — Finalized as the historical implementation record for Stages 0–9 ahead of integration into `main` on `integrate/ujg-ed-semantic-binding`. Stage 9 (`OutgoingTransition`) was accepted at `6652ce4` (plan updated at `1a90f3d`), followed by targeted pre-merge integration corrections.

This document records the staged plan and decisions for the UJG editor's-draft (ED) binding of journey-mesh, consolidating maintainer amendments A1 and A2 (originally proposed after the Stage 5 review at `5aaeb42083389d3e5c44ec975bacfbb248c01276`, and implemented through Stages 5a–9). Earlier stage task lists and initial sketches remain below for historical traceability; where later stages or implementation reviews changed a detail, the superseding decision is explicitly marked.

## How to read it

- **Stage order:** 0, 1, 2, 3, 4a, 4b, 4c, 4d, 4e, 5, 5a, 6, 6a, 6b, 7, 7a, 8a, 8b, 9. Each stage was developed on its own branch stacked on the previous stage, then prepared for squashed integration on `integrate/ujg-ed-semantic-binding`.
- **Pins:** spec `openuji/spec-ujg` ED at commit `2a54cc532112a6953c473a17b128ed9458b3d735` (moved from `f75d49099c532f484f2a06f92fc4ebacbd6ae170` before Stage 9, as a separately verified synchronization step); journey-mesh work started from `main` at `c1d0ae20`. Main packages: `packages/journey-model-ujg` and `packages/journey-focus`.
- **Status column:** every stage 0–9 is complete; each stage section notes what the implementation decided where the original plan left a choice or was later superseded.
- **No spec change** was proposed anywhere in this plan.

| Stage | Topic                                                       | Status                                                                                   |
| :---- | :---------------------------------------------------------- | :--------------------------------------------------------------------------------------- |
| 0     | RC4 golden corpus                                           | Done, `stage-0/rc4-golden-corpus` (PR #40, `7ac46b0`; retired in Stage 6)                |
| 1     | ED vocabulary, parsing, validation (YAML-LD first)          | Done, `stage-1/ed-vocabulary-validation` (`abf8cc5`)                                     |
| 2     | Typed model, resolvers, Scenario expansion                  | Done, `stage-2/model-expansion` (`a98f315`)                                              |
| 3     | Explicit entry opening                                      | Done, `stage-3/explicit-entry-opening` (`022d913`)                                       |
| 4a    | Occurrence tree and scope lifecycle                         | Done, `stage-4a/occurrence-tree` (`e688980`)                                             |
| 4b    | Candidates and local branch policy                          | Done, `stage-4b/candidates-local-policy` (`ecdbfc1`)                                     |
| 4c    | Scheduling and CompositionTransition                        | Done, `stage-4c/scheduling-composition` (`5499f1d`)                                      |
| 4d    | Walks, checkpoints, lowering, evidence                      | Done, `stage-4d/walk-lowering-evidence` (`fc7158f`)                                      |
| 4e    | Sessions, resolver interface, compile, migration            | Done, `stage-4e/sessions-compile-migration` (`c767704`)                                  |
| 5     | Journey map projection and materialization writer           | Done, `stage-5/projection-writer` (`5aaeb42`)                                            |
| 5a    | Simplify path resolution and enable resolver selection (A2) | Done, `stage-5a/simplify-resolution` (`33d059b`)                                         |
| 6     | Cut over to ED, delete RC4                                  | Done, `stage-6/ed-cutover` (`c14d77d`)                                                   |
| 6a    | Invocation paths                                            | Done, `stage-6a/invocation-paths` (`b092019`)                                            |
| 6b    | Plan checks, check-provider extension, check observers      | Done, `stage-6b/plan-checks` (`7115631`)                                                 |
| 7     | Scenario-scoped conditional branch resolution               | Done, `stage-7/condition-resolution` + `stage-7/consolidation` (`061b0a2`)               |
| 7a    | Bounded path search and invocation-return focus coverage    | Done, `stage-7a/path-search` (`c2ffeaa`)                                                 |
| 8a    | Transitions performed without Command activation            | Done, `stage-8a/materialization-only-transitions` (`7802d59`)                            |
| 8b    | AdjacentTransition                                          | Done, `stage-8b/adjanceny` (`0fb284e`)                                                   |
| 9     | OutgoingTransition                                          | Done, `stage-9/outgoing-transition` (`6652ce4`, `1a90f3d`)                               |

## Goal and approach

journey-mesh interprets UJG semantics inside the model binding, so a test can deterministically claim UI rules such as "focus returns to the control that opened a dialog". Everything outside the binding stays platform and model agnostic: the runner, executors and observers see only generic plan data.

### Why the RC4 compiler is replaced

- `src/versions/1.0-rc4/compiler.ts` (about 1000 lines) mixes four jobs: walk selection, actor assignment, lowering and feature gating. Every new Graph feature touches all four.
- It orders execution by `Phase.order` and `Step.order`, which RC4 itself says must not be read as traversal order.
- The ED replaces Phase with the **Scenario** module: an ordered sequence of intended experiences. `Step.subject` is a CompositeState or a Scenario, and order comes from `previous`. A Scenario still creates no traversal and selects no transitions, entries, exits or child Journeys.
- RC4 support is dropped in Stage 6. Until then RC4 survives as a frozen golden corpus the ED binding is checked against.

### Principle

**A resolver decides which path to compile. The Graph decides which moves are legal. The core replays the path, adds checkpoints and lowers it. Check providers declare what must also hold along the path. Observers verify those checks. The runner executes operations without model knowledge.**

The built-in resolver follows a Scenario: Scenario declares experiences and intended circumstances, the Graph determines legal movements and scope lifecycles, and the resolver determines a finite path using its own progression and scheduling policies. Progression covers selection of outstanding work and endpoint determination. The Scenario resolver owns its walk and history. A custom resolver may implement a different objective and expose different policies or none; it need not use a scheduler. Configuration selects a resolver, its subject and optionally its supported named policies; it never scripts Graph traversal. Scenario resolution interprets intended Conditions; structural exploration by an extension does not. A test composes journey items to establish preconditions and then investigate a Graph scope, with application state shared under the existing execution lifecycle. Structural path proposals are expectations to verify, not assertions that domain guards hold.

### Terminology (normative for A2)

| Term                                   | Meaning                                                                                                                                                                                                              |
| :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Configuration                          | Current active occurrence tree and its current vertices, entry contexts and statuses; not test YAML configuration.                                                                                                   |
| Candidate discovery                    | Enumerate structural movements offered by the Graph in a configuration, including unsupported ones.                                                                                                                  |
| Support                                | Whether this binding can implement a movement; not runtime eligibility or intent.                                                                                                                                    |
| Eligibility                            | Admissibility for the Scenario resolver under intended Conditions and explicit premises (Stage 7); not Graph permission or proof of actual domain satisfaction.                                                      |
| Selection                              | Decide which offered alternatives to pursue for the resolver's objective.                                                                                                                                            |
| Scheduling                             | Decide the execution order of selected movements from co-present occurrences; mandatory continuations take precedence. It does not choose the objective or determine completion.                                     |
| Endpoint determination                 | Decide whether the resolver has realized its objective, left its subject as intended, or has no remaining work under its declared policy. Not Graph terminality.                                                     |
| Path resolution                        | The overall compile-time process of deriving a finite concrete path for an objective, including arrival, selection, ordering and endpoint determination. Use resolution, not resolvement.                            |
| Resolver                               | The component that proposes one or more paths for a journey item. It may use policies or search but need not use the Scenario scheduler.                                                                             |
| Policy                                 | A named, replaceable decision strategy owned by a resolver, which may expose its selection in configuration. Not Graph semantics or an independent public extension contract.                                        |
| Progression policy (Scenario resolver) | Determines outstanding work, selects alternatives and establishes policy completion using resolution history. Selection and endpoint determination remain distinct responsibilities but share one coherent strategy. |
| Scheduling policy (Scenario resolver)  | Orders work selected by progression, without changing its objective or silently omitting selected work.                                                                                                              |
| Replay                                 | Independently validate the proposed path and derive entry openings, observations and instructions; not another path selection pass.                                                                                  |

Example: a Website CompositeState contains a Header at Navigation and a Content Journey at Overview. The kernel offers Open Category from Header; the resolver selects it; the kernel applies it to Content, retaining Header. At Category, Submit is offered by Content, while an independent footer action may also be offered. Selection chooses the respective work; scheduling orders independent selected movements reproducibly, or reports a structural conflict. Endpoint determination says when the intended work is done even if Navigation remains available. The resolved path is the ordered sequence of movements, not a YAML list of requested edges. A different resolver can deliberately choose a different category or revisit a retained Header without changing the Graph or runner.

### What the binding supports, by the end

- Co-present child Journeys in one CompositeState, sibling progression through CompositionTransition, and verification of retained occurrences (Stage 4); construct-neutral default resolution and custom resolver selection without edge-level configuration (Stage 5a).
- Paths through command-backed InvokingTransitions that return to their source (Stage 6a), and generic plan checks such as focus restore (Stage 6b).
- Scenario-scoped conditional outcomes (Stage 7), structural path search toward a point of interest and distinct invocation-return alternatives (Stage 7a), AdjacentTransition (Stage 8b, on the Stage 8a execution contract), and command-backed OutgoingTransition with explicit destination entries within the supported session and lifecycle subset (Stage 9).

A CompositeState has one or more co-present child Journeys. Co-presence is not independence: each child keeps its own topology, and a CompositionTransition can select a sibling's entry. Membership gives no ordering, dependency, synchronization or joint completion. Cardinality one is not a special algorithm.

Keep apart: structural candidates, implementation support, intended Conditions, expected eligibility and actual domain satisfaction. A supported-subset restriction is `unsupported-feature`, never invalid UJG. Never claim one schedule proves all interleavings. Never invent Graph edges, Commands, observations, runtime facts or entry targets.

## Architecture

The model binding owns everything that knows UJG; it hands the runner a plan of generic operations and checks. A resolver only proposes, the Graph rules decide legality, and one core replays, observes and lowers for every resolver.

Pipeline: `UJG document (YAML-LD / JSON-LD)` -> `model binding (parse -> model -> kernel/resolver/replay -> checks -> lowering)` -> `generic JourneyPlan` -> `runner` -> `executor + observers` -> `run record v6`.

### Components

| Component       | Responsibility                                                                                                    | Lives in                                          | Knows UJG | Knows a platform |
| :-------------- | :---------------------------------------------------------------------------------------------------------------- | :------------------------------------------------ | :-------- | :--------------- |
| Semantic kernel | Active occurrence tree; structural candidates and scope changes                                                   | binding (`semantics/`)                            | yes       | no               |
| Resolver        | Propose paths; own algorithm, history, progression, scheduling, completion and policy configuration as applicable | binding (`planner/resolvers/`) or model extension | yes       | no               |
| Core replay     | Replay proposals, enforce legality and continuations, checkpoints, opening                                        | binding (`planner/replay.ts`)                     | yes       | no               |
| Check provider  | Read a resolved path; declare checks tied to its moves                                                            | binding or model extension                        | yes       | no               |
| Lowering        | Turn resolved instructions into execution-model operations                                                        | binding (`lowering/`)                             | yes       | no               |
| Plan checks     | Generic records in the plan                                                                                       | execution model                                   | no        | no               |
| Runner          | Execute operations; capture actual results                                                                        | runner                                            | no        | no               |
| Check observer  | Executor observer that verifies the check kinds it claims, read-only                                              | executor observer                                 | no        | yes              |

### Three kinds of rules

The kernel loop knows no specific construct. It asks each Graph rule for candidates in the current configuration and lets the executable rule apply the chosen one. Rules declare their structural footprints, any mandatory constraints, and the instruction for an executable movement. Discovery-only rules expose unsupported candidates; relevant unsupported work fails with `unsupported-feature` and cannot be mistaken for completion. Rules share the configuration, so a new rule occasionally needs a small reviewed addition to it, such as `invokedFrom` for invocation.

**Semantic invariants and rule responsibilities.** The kernel centrally enforces movement permissions, active scope constraints, suspension protection and required continuation precedence. Each Graph rule is responsible for its declared movement effects, accurate structural footprints and correct use of shared occurrence lifecycle primitives. Movement and observation derive suspension from the same authoritative rule constraints; a temporarily deferred move is not necessarily unsupported.

Shared lifecycle invariants must be preserved across movement constructs. A movement being permitted before application does not establish that its resulting configuration is semantically correct. In particular, removing or replacing a scope must not silently discharge an outstanding semantic obligation. The current kernel's preconditions and footprint protection are not a general proof of rule postconditions. Graph rules are trusted internal implementations, not a public extension point.

Adding a Graph rule using existing semantic and execution capabilities must not require construct-specific adaptations in existing rules, resolvers, replay or lowering, apart from registration and necessary type declarations. Extend shared lifecycle primitives only when a concrete movement requires it, with behavioural tests. No speculative lifecycle framework or general postcondition protocol.

| Kind           | Decides                                                                               | Added by                                                             |
| :------------- | :------------------------------------------------------------------------------------ | :------------------------------------------------------------------- |
| Graph rule     | Which moves are legal, and what happens when one is taken                             | journey-model-ujg, one construct at a time; never an extension point |
| Resolver       | Which legal path to compile and which named decision strategies its algorithm accepts | Built in (Scenario) or a model extension                             |
| Check provider | What must also hold along that path                                                   | A model extension                                                    |

### Layer boundaries

- All path-selection algorithms and policy decisions belong to resolvers. The Scenario resolver owns its walk and history; policies are small functions, bound once from validated names. The host only forwards the generic resolver selection. No shared walking engine, policy lifecycle, universal policy interface or registry. Extract shared helpers only for demonstrated reuse.
- Only the vocabulary, model and document edge layers read raw JSON-LD or YAML-LD. Semantics, planner, lowering and projections never import `versions/`.
- Semantics does not import planner. Shared resolver contract and replay do not depend on a concrete resolver; resolver selection happens at the compile/plugin boundary. Scenario expansion does not import the kernel or rules. Planner and lowering do not import each other; they share `src/instruction.ts`. Enforce these boundaries in `test/boundaries.test.ts`.
- No universal IR, plugin framework or workflow language. Small pure functions, static rule composition, frozen outputs. (Historical note: the original "no new package" constraint was later amended to add the dedicated `@openuji/journey-focus` reference extension/observer package.)

### Final file shape

```text
packages/journey-model-ujg/src/
  index.ts, plugin.ts, extension.ts, document.ts, imports.ts, text.ts, instruction.ts, compile.ts
  versions/ed/{terms,vocabulary,graph,validation,materializations}.ts, versions/ed/rules/*.ts
  model/{model,build,scenario}.ts        typed resolved ED graph and shared pure Scenario expansion
  semantics/configuration.ts             occurrence tree and stable identity
  semantics/scope.ts                     activation, vertex replacement, subtree removal
  semantics/candidates.ts                shared candidate/rule types and entry-transition projection
  semantics/kernel.ts                    candidates, rule dispatch, application, KernelView
  semantics/rules/*.ts                   transition, exit-continuation, composition, invocation, adjacency, outgoing, discovery
  semantics/{assignment,footprint,walk}.ts
  planner/
    resolver.ts                          shared proposal contract
    authority.ts                         internal Scenario authority and provenance
    checks.ts                            check-provider contract and check lowering
    replay.ts                            shared validation and checkpoints
    conditions.ts                        internal Scenario eligibility and context
    evidence.ts, walk.ts                 shared replay and coverage evidence helpers
    resolvers/
      scenario/
        resolve.ts                       arrival, walk, history, policy binding
        progression.ts                   selection and completion functions
        scheduling.ts                    ordering functions
  lowering/{lower,refs}.ts, lowering/resolvers/{observability,operability,effect,l10n}.ts
  projections/journey-map.ts             compatibility view in the renderer's format

packages/journey-focus/src/
  index.ts, kind.ts                      shared check kind (`urn:openuji:check:focus-restore`)
  extension.ts, invocations.ts, search.ts, provider.ts
  observer.ts, focus-observer.ts         Playwright check observer
```

## Decisions

Two series apply together: execution decisions 1–10 and maintainer decisions D1–D19 (D9–D14 from A1; D15–D18 from proposed A2; D19 clarifies the Stage 7/7a boundary).

### Execution decisions

1. **Occurrence lifecycle.** Every active Journey has its own current vertex and occurrence identity; all children activate recursively. A local move changes its own occurrence. A CompositionTransition keeps the source and the destination Journey while selecting the destination vertex. Leaving a composite removes its whole subtree. Shared primitives, not per-rule copies. Distinguish ordinary scope departure from legitimate completion through a JourneyExit; neither direct nor indirect scope removal may silently discharge an outstanding semantic obligation.
2. **Local branch selection is not scheduling.** For the Scenario resolver, alternatives offered at one concrete source vertex occurrence are distinguished from independently offered work, irrespective of movement construct. Independent occurrences are not competing branches; structural conflicts between selected movements are separate. The default Scenario resolver retains its Step-subject source scope; a custom resolver may use the wider active experience frame when its objective requires it. Distinguish the targeted subject, permitted frame, source occurrence and affected occurrences. No priority from serialized `subjourneys` order.
3. **Required exit continuations are immediate.** A child exit without a matching parent continuation ends that child only. A matching `fromExit` continuation is taken before any other work. `toEntry` selects only the named child. A command-bearing continuation is never treated as actionless. Unsupported continuations fail. The Scenario resolver rejects ambiguity after Condition eligibility; a structural exploration resolver may propose distinct alternatives as separate paths, but each path takes one permitted required continuation immediately and cannot omit or abandon it.
4. **Arrival is per session.** Configurations are keyed by (Persona, Touchpoint) within a journey item. The Scenario resolver opens on first use; later Steps require a current, not-yet-experienced subject reached by Graph movement. No retained-occurrence re-arrival or re-entry fallback. Other resolvers may explicitly propose independent openings, including reopening a session under the shared replay contract in Stage 5a; opening does not reset application data.
5. **Explicit frame opening.** Local JourneyEntry and EntryBinding metadata stay separate from the physical opening instruction. A frame entry opens once on independent arrival, never on child activation, sibling switch, continuation, CompositionTransition or invocation. No arbitrary child binding. Without an opening binding the initial state is a declared environment precondition.
6. **Checkpoint verification.** All required observable current leaf States are observed at initial activation and after every move, including retained siblings, and source plus target after a CompositionTransition. Removed scopes are never observed. Sequential observations prove checkpoints, not continuous presence.
7. **Step endpoints.** The default Scenario resolver stops at structural exit or policy quiescence (no outstanding work under its declared progression policy). Neither means joint Graph completion. Custom resolvers may stop at their own finite objective; no resolver may leave required semantic continuations pending. Blocked or ambiguous relevant work is not quiescence. Moves and depth are bounded; unintentional cycles fail; finite intentional revisits are permitted.
8. **Provenance and Conditions.** Scenario operations carry the selected Scenario, leaf `scenarioId`, `scenarioPath`, `stepId`, `graphNodeId`, occurrence identity and effective Conditions. Conditions are a union along the reuse path, never propagated along `previous`, no override; absent means unspecified. Replay derives Condition provenance from validated Step identity and explicit premises, not a proposal name. Extension paths carry their own proposal and Graph movement provenance, including guard identifiers where applicable, without claiming Scenario intent or guard truth. No secrets in provenance.
9. **Candidate support.** Structural candidates are discovered in the active configuration, unsupported ones included. A resolver may omit movements irrelevant to its objective, with evidence; unsupported relevant work must not count as completion. Unrelated scopes with unsupported features do not block a walk. No construct is inherently optional merely because it retains its source.
10. **Next Step context.** A resolver may look at the next Step to check arrival. General goal-directed search toward the next Step is not part of this plan (Stage 7a searches toward a point an extension resolver chooses).

### Maintainer decisions

| Id  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| :-- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | With the default Scenario resolver, `select` in `mesh.yaml` and `options.journeyId` take a Scenario IRI. A Journey IRI gives `unsupported-feature: select a Scenario; <id> is a Journey`. A custom resolver defines and validates its own subject selection. The option keeps its name; the host passes it through unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                |
| D2  | No selection: exactly one root Scenario (no Step uses it as subject) is compiled. Several give `select a Scenario; root Scenarios have no defined order`; none give `document declares no Scenario`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| D3  | Temporary: operations also carry `phaseId` = `scenarioId`, because observers, the operability report and the renderer read it. Excluding a Scenario excludes only Steps it directly contains. Replacing `phaseId` with `scenarioPath` matching is a later cross-package change.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| D4  | Spec example 01 is valid UJG; this binding rejects it with an arrival error (decision 4). The spec stays unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| D5  | Explicit entry opening, with an optional separate opening target, so the first observed child entry can differ from the opened outer entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D6  | Default scheduling policy: reproducible round-robin among locally selected, structurally non-conflicting moves, stable ties by occurrence path. A test policy, not Graph order or proof of commutativity. Unresolved structural conflicts fail in the default resolver; a custom resolver may resolve them by its own strategy.                                                                                                                                                                                                                                                                                                                                                                                                              |
| D7  | Strict observation: changed and retained leaf States are observed at each checkpoint; missing required evidence is a verification limitation, never a pass.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D8  | Coverage separation: planned selection and omission evidence stay separate from actual results, with scope-exit reasons.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| D9  | Resolver interface. One resolver compiles each journey item; the Scenario resolver is built in and default. A resolver only proposes. The core replays every proposed move through the kernel and rejects any that is not a legal candidate, naming the resolver. Checkpoints (D7) and lowering are the same for every resolver.                                                                                                                                                                                                                                                                                                                                                                                                             |
| D10 | Invocation only as far as paths need it. The compiler keeps the invoking Transition, its source occurrence and the exit that returns to it. Nothing moves from the source while the invocation runs; only the invoked Journey's own exit returns. A path completes an invocation before moving anything else. An active invocation must remain intact across every supported movement until its own JourneyExit is reached; direct or indirect scope removal must not silently terminate it or restore its suspended source. Any newly supported movement capable of removing or replacing a Journey scope must demonstrate preservation of this invariant. Cancellation and nesting are `unsupported-feature` until explicitly implemented. |
| D11 | Plan checks are generic data: an opaque kind and operation references, no UJG nodes. Providers only declare, observers only read; a check never changes interaction state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D12 | Each check has exactly one responsible observer among the observers of its segment's executor; none or several fail preflight. That observer reports a result for every applicable execution, judged against the element the executor actually activated. Insufficient evidence never passes. The runner does not change.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| D13 | Model extensions are host-loaded plugins, matched by an extension contract id like executor observers. journey-model-ujg defines their interface, so no UJG type enters journey-plugin or journey-host.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D14 | Planned is not verified. Only an observer's result verifies a check; a missing result blocks a passing verdict like a failed one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D15 | No granular Graph traversal controls in test or model-plugin configuration. Remove `executionChoices` and any equivalent public API; no edge/Command allowlists, ordered moves, entry overrides, target selectors, per-Step choices or opaque resolver options that reintroduce them. `select` identifies the resolver's subject, not a disguised path or arbitrary edge target. Domain inputs and Condition premises remain distinct.                                                                                                                                                                                                                                                                                                       |
| D16 | All Graph movement constructs participate in resolution on equal terms. Relevance and completion are resolver decisions, never inferred solely from movement rule, source retention, configuration change or mere candidate availability. No blanket composition-only quiescence.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D17 | Resolver-owned, configurable policies. Each resolver owns its algorithm, history, supported named functions, defaults and validation. `mesh.yaml` selects policies under that resolver. The Scenario resolver uses progression and scheduling functions; other resolvers need not. No universal policy contracts, lifecycle, shared walk engine or separate policy extension point. Default ambiguity and unresolved conflict fail. D15 and mandatory semantics apply to every resolver.                                                                                                                                                                                                                                                     |
| D18 | Bring forward A1's resolver selection and resolver-only model-extension loading into Stage 5a. Core replay and lowering are shared. Stage 6b adds check providers to the same contract; Stage 7a adds resolver-side bounded search and the focus resolver.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D19 | Scenario Condition resolution is a Scenario-specific responsibility, independently validated by replay for Scenario paths. Extension resolvers pursue their own objectives using structural permissions, support and lifecycle rules; they may propose guarded alternatives separately without asserting guard truth. They do not consume Scenario contexts or Condition assumptions. Use composed journey items and fixtures for reproducible preconditions. No shared Condition-aware extension API, runtime branch selection or inference.                                                                                                                                                                                                |

## Ground rules for every stage

1. One stage (each of 4a to 4e too) is one branch and one pull request, stacked on the previous stage.
2. Historical, through Stage 6: the RC4 compiler does not change until Stage 6 deletes it. The RC4 goldens stay byte-identical through Stage 5a, error codes and messages included.
3. Historical, through Stage 6: never run `UPDATE_UJG_GOLDEN=1` to make a failing test pass. An unintended golden diff is a bug. An ED difference from an RC4 golden is allowed only when `migration.json` lists it with its reason and a person reviews it. Stage 6 removed golden testing, `migration.json` and `UPDATE_UJG_GOLDEN`.
4. Do not edit assertions of existing tests, except where a stage names the test to replace. Moving imports is allowed.
5. The public API of `@openuji/journey-model-ujg` keeps its names and signatures, except approved changes in Stage 5a (removal of ED-only `executionChoices`, additive resolver selection, resolver-owned named policy configuration and model-extension contract), the approved Stage 6a `KernelView` expansion (see Stage 6a), Stage 7 Scenario Condition premises and its additive generic `ModelCompileRequest.testId?: string` / `segment?: string` for case scoping, and A1 check additions in 6b. Stage 5a explicitly supersedes the earlier Stage 4c API exception. `JourneyMapDocument` is unchanged. Other packages change only where a stage says so. The runner stays model-independent; a generic, optional execution-contract change that keeps today's behaviour when absent is acceptable, with its own tests, named in the PR.
6. Historical (amended): originally "no new workspace packages, no new dependencies"; `yaml` (already in the workspace) was added to `journey-model-ujg` for YAML-LD in Stage 1, and `packages/journey-focus` was added in Stages 6b/7a for the reference focus extension and Playwright observer. No network access while compiling remains strictly enforced.
7. Before finishing a stage, run `pnpm build && pnpm typecheck && pnpm lint && pnpm test` at the root. The only accepted failures are the `journey-executor-playwright` tests that download Chromium when that host is unreachable.
8. Keep the package style: small pure functions, `invalid` and `unsupported` helpers, frozen outputs, cyclomatic complexity of at most 12 per function, no new complexity-baseline exemptions. No new markdown docs except where Stage 6 says.
9. From AGENTS.md: lint rule 14 keeps "profile" for InputModalityProfile only; the runner may have no runtime imports (`runner-portability.mjs`); no secrets in commits.
10. YAML-LD is the primary document form; JSON-LD stays accepted.
11. Tests assert behavioural and architectural contracts explicitly. No snapshots, golden files, compact golden formats, generated expectations, checksums of compiled plans or regression-testing infrastructure: a test states what must be correct, not what the implementation produces today.

## Stage 0: RC4 golden corpus (done)

Freeze today's output so the ED binding can be checked against it.

- Copy the seven example documents (moodle `usertour`, nextcloud `filesharing`, `filesharing.android`, `filesharing.ios`, `setup.web`, `setup.android`, `setup.ios`) and the serialized default `fixture()` into `test/fixtures/golden/rc4/inputs/`.
- Compile each input with no selection and with every Journey id. One canonical, key-sorted JSON file per input in `rc4/expected/`: each case's plan or `{ error: { code, message } }`, plus the journey map view.
- `test/golden.test.ts` compares; `UPDATE_UJG_GOLDEN=1` rewrites.

Result: 19 compiled cases and 6 failures from the examples (the two nested bob Journeys in each filesharing document have no persona/touchpoint assignment), plus 2 cases from the fixture.

## Stage 1: ED vocabulary, parsing and validation (done)

The binding recognizes, parses and validates ED documents; it does not compile them yet.

- `versions/ed/terms.ts` and `vocabulary.ts`: ED terms for core, graph, surface, scenario, l10n, observability, entry-binding, operability, effect, artifact and condition, vendored from the pinned commit, with the commit as a constant. Supports the frozen module contexts and the aggregate context, `id`/`type` aliases, embedded nodes, relative IRIs with one inline `@base`, and compact standard ids (`observability:keyboard`, `operability:*`).
- YAML-LD is read first: text starting with `{` or `[` is JSON, anything else YAML (core schema, unique keys, no aliases, must be a mapping).
- The registry accepts `https://ujg.specs.openuji.org/ed/ns/<module>.context.jsonld`; mixing RC4 and ED is `unsupported-version`.
- `versions/ed/validation.ts`: structural checks with ED names plus the Scenario rules: one `scenario` per Step; one root Step and a single acyclic `previous` chain per Scenario; `subject` is a CompositeState or a Scenario; no Scenario cycles; only Steps declare `conditions`; Condition and ConditionalTransitionSet structure; one or more unordered `subjourneys`; CompositionTransition ownership and a fixed `toEntry` in a distinct direct sibling; materialization and EntryBinding attachment rules.
- Tests: byte copies of Scenario examples 01, 04, 05, Graph examples 24 to 26 and condition example 02 (with SHA-256 records), and invalid variants each with its error.

Implementation note: materialization uniqueness is enforced per transition, direction, input modality and source State, where the pinned Operability rule 2 allows one per transition (see Deviations).

## Stage 2: Typed model, resolvers and Scenario expansion (done)

Everything lowering reads comes from `UjgModel`, and Scenarios expand. No walk yet.

- `model/model.ts`, `model/build.ts`: ED graph to typed tables (journeys, entries, vertices, transitions, entry transitions, Scenarios, Steps, Conditions, surfaces, bindings, materializations, effects, messages and more), with `nodeSources` provenance.
- `lowering/resolvers/*`: the RC4 `resolve*` functions ported to read `UjgModel` (observability, operability, effect, l10n). `lowering/lower.ts`: operation ids, ref helpers, `lowerStep`.
- `planner/scenario.ts` (moves to `planner/resolvers/scenario/scenario.ts` in 5a): walk the `previous` chain; expand a Scenario subject into its full sequence, extending `scenarioPath`; a reused Scenario expands again each time. Effective Conditions are the union of the leaf Step and the enclosing Scenario-reference Steps on that path.
- Tests: ED lowering of every RC4 golden operation equals the RC4 operation byte for byte (from translated documents). Example 04 gives shipping, billing and review with the right Conditions; example 01 gives `#shipping` twice; example 05 gives valid and invalid credentials. A test scans `src/model` and `src/lowering` and finds no RC4 `…Ref`/`…Refs` property.

## Stage 3: Explicit entry opening (done)

Entry opening is an explicit instruction, not a side effect of changing entry metadata. Behaviour without the instruction is unchanged.

```ts
opensEntry?: boolean;
entryOpening?: { entry: JourneyEntryRef; entryBinding: EntryBindingRef };

```

- `opensEntry: true` opens once before the operation, even when the previous key matches; the target is `entryOpening` if present, else the operation's own entry and binding. A missing target fails before any side effect.
- `opensEntry: false` never opens. `entryOpening` is valid only with `true`. Both absent keep the implicit behaviour.
- The operation keeps its own local entry and binding for observations, reporting and values. User and touchpoint values resolve without an entry binding.
- Changed: `journey-execution-model` (types, `entryOpeningOf`), `journey-runner` (local `entry-opening.ts`, preflight), `journey-plugin` (client binding helpers). Runner tests cover every combination.

## Stage 4: Multi-occurrence ED execution (done, five branches)

Supported in Stage 4: ordinary Command transitions, child exits with parent continuations, and CompositionTransition. Guarded required moves wait for Stage 7, adjacency for Stage 8b, invocation for Stage 6a. OutgoingTransition (deferred to Stage 9), StateCollection and EntrySelector are discovered and reported as unsupported in Stage 4. There is no single-child special case.

### Stage 4a: Occurrence tree and scope lifecycle

Pure configuration and lifecycle primitives (`semantics/configuration.ts`, `semantics/scope.ts`).

- When a CompositeState becomes current, all its children activate recursively. Each child entry is resolved on its own: a `toEntry` for its owner only, else `defaultEntry`, else the sole entry. Unresolved selection is unsupported; never by serialized position.
- Every Journey and vertex occurrence has a fresh, stable identity, also for repeated use of one Journey and for composite re-entry. Replacing a vertex keeps the Journey occurrence, removes nested scopes and activates new ones. A self-transition gets a fresh vertex identity; selecting an already-current CompositionTransition target keeps it and its descendants.
- A child JourneyExit marks the child exited; siblings stay. Recursion and depth (32 levels) fail explicitly.

### Stage 4b: Candidate discovery and local branch policy

- Rules (`semantics/rules/`): `transition` (Command-backed State to State or JourneyExit; a guard or missing Command makes the candidate unsupported); `exit-continuation` (a reached child exit with a matching parent `fromExit`, marked required); discovery of CompositionTransitions, Outgoing and Invoking transitions, adjacency in both directions and StateCollections, unsupported until their stage.
- `semantics/kernel.ts`: `candidates` returns a sorted, frozen list; `apply` checks the candidate is currently offered and supported.
- `planner/policy.ts` (superseded by 5a `progression.ts`): per source occurrence the decision is selected, quiescent, blocked or ambiguous. Required candidates are decided first. Two children with one candidate each are not a branch; two choices in one child are. Blocked is never quiescence. Excluded work is recorded.
- `semantics/assignment.ts`: persona and touchpoint from the actual occurrence ancestry, with conflict diagnostics.

### Stage 4c: Scheduling and CompositionTransition

Historical implementation through Stage 5; the traversal configuration and composition-only quiescence below are superseded by Stage 5a.

- The scheduler moves only work inside the Step subject (a Journey or a CompositeState occurrence) and recomputes candidates after every move. Order per round: required exit continuations, then the next explicit execution choice once its edge is offered, then round-robin by Journey path among the selected moves.
- Structural footprints (sources, replaced or removed subtrees, parent scopes left through continuations) detect conflicts. A conflict, an ambiguous branch, blocked work, an unused (stale) choice, a repeated configuration or an exhausted move budget (256) fails with `unsupported-feature`.
- Execution choices: an ordered list of `{ step, edge, journey? }`, each used once. They resolve a branch or a conflict and never introduce a move. Delivered as optional `executionChoices` in the compile options and in the model plugin options.
- CompositionTransition: the source keeps its vertex; the direct sibling's vertex is replaced with fresh nested scopes, or kept with its scopes when already current; the entry context is recorded without opening. Commandless, guarded, inactive-target and non-sibling compositions are unsupported. A source offering only CompositionTransitions is quiescent unless a choice selects one.

### Stage 4d: Walks, checkpoints, lowering and coverage evidence

- A walk is: initial checkpoint, then each move followed by a checkpoint of every current leaf, except when a required continuation follows at once. Observations say whether a leaf was entered or retained.
- Lowering never chooses moves. A CompositionTransition lowers to the existing transition operation with its actual source State, its target entry's State, and only the materializations for that source; no contract change was needed. A missing required observation is `unsupported-feature` naming occurrence and checkpoint.
- Evidence kept apart: planned, not selected, scope left (work of occurrences a move removed, with the causing edge), retention observed by presence only (unverified), not reached (no reachability claim). It reaches the plan as string provenance.

| Evidence                 | Meaning                                            |
| :----------------------- | :------------------------------------------------- |
| Planned selected         | Chosen, not yet executed                           |
| Exercised                | Execution record confirms it                       |
| Not selected             | Discovered alternative the policy left out         |
| Condition excluded       | Excluded by an expected premise (Stage 7)          |
| Scope left               | Became unavailable when its occurrence was removed |
| Unsupported / unverified | Binding or evidence gap, not a pass                |
| Not reached              | Elsewhere in the Graph; no reachability claim      |

### Stage 4e: Resolver interface, sessions, compile and migration

Scenario compilation goes through the A1 resolver interface (D9). The resolver proposes; the core replays. The interface below describes the completed Stage 4e; Stage 5a adds resolver-owned policy selection and validation.

```ts
interface Resolver {
  readonly name: string;
  resolve(input: ResolveInput): readonly PathProposal[];
}
type ResolveInput = {
  model: ModelView;
  kernel: KernelView;
  selection?: string;
};
type PathProposal = {
  name: string;
  steps: readonly ProposedStep[];
  evidence?: JourneySourceReferences;
};
type ProposedStep =
  | {
      open: { entry: Id; select?: Record<Id, Id>; session: SessionKey };
      provenance?;
    } // independent arrival
  | { arrive: { session: SessionKey; subject: Id }; provenance? } // continuation arrival
  | { move: CandidateRef; session: SessionKey; provenance? };
```

- **Scenario resolver** (`planner/resolve.ts`, moves to `planner/resolvers/scenario/resolve.ts` in 5a): D1/D2 selection, expansion, one session per (Persona, Touchpoint), local policy and scheduling. Independent arrival walks up the owning Journeys to a root JourneyEntry or a CompositeState that no Journey owns (how RC4 documents are built), selecting child entries on the way. A later Step must find its subject current and not yet experienced; otherwise the arrival or retained-occurrence error.
- **Core replay** (`planner/replay.ts`): starts from empty session configurations per journey item (5a clarifies reopening); every move must be a current supported candidate, else rejected naming the resolver; required continuations are enforced for every resolver; checkpoints are added; an arrival checkpoint belongs to the arriving Step. The frame to open is the outermost bound entry through single-child composites; several bound children with no bound frame fail, never chosen by order.
- **`compile.ts`**: build, resolve, replay, lower. Plans carry decision 8 provenance, D3 `phaseId`, explicit `opensEntry`/`entryOpening`, and plan-level evidence.
- **Migration corpus**: ED YAML-LD versions of every Stage 0 input with the same ids, Scenarios in place of Phases (a root Scenario where the RC4 no-selection case composed two). `migration.json` maps every RC4 case and Step and lists every allowed difference with its reason; unmapped cases assert their error.
- **Executable fixtures**: example 01 (arrival error, D4), example 04 (retained-occurrence error), example 04 used twice through a child exit (continuation to a new occurrence), a continuation into a non-default bound entry, two actors, Alice then Bob then Alice, a bound frame with two bound children, the sticky header with source-specific materialization and a footer, and a document without bindings.
- **Integration**: the runner with a simulated frontend asserts one opening per session and none on continuation; wrong destination and lost retention fail. A real Chromium test runs the sticky header composition (`journey-host` `test:browser`).

Acceptance (with A1): RC4 goldens unchanged; the migration test passes with only listed differences; a proposal with an illegal move is rejected with the resolver's name.

## Stage 5: Journey map projection and materialization writer (done)

- `projections/journey-map.ts`: the renderer's journey map from the typed model, with the field names `vendor/journey-path` reads (`stateRef`, `defaultEntryRef`, `toEntryRef`, `fromExitRef`, `commandRef`, `subjourney`, `phases`, `steps`, `phaseRef`, `compositeStateRef`, `order`), built explicitly. Phases are the Scenarios that directly contain Steps, in first appearance when root Scenarios expand in IRI order; Step order is the position in its Scenario.
- The projection is lossy and presentational: a root Journey is drawn inside a presentational CompositeState; a multi-child CompositeState is drawn as a plain State; CompositionTransitions are not drawn rather than drawn as local edges.
- `versions/ed/materializations.ts`: discovered paths are written as ED operability nodes (embedded nodes, aliases, relative IRIs under `@base`, Transition and CompositionTransition). The model plugin writes YAML-LD sources back as YAML-LD.
- ED golden corpus (`fixtures/golden/ed/expected/`) with plans and views. `migration.json` lists every view difference from the RC4 views. Both removed in Stage 6.

## Stage 5a: Simplify path resolution and enable custom resolvers (A2; done, `stage-5a/simplify-resolution`)

**Goal.** Consolidate path resolution inside each resolver before ED cutover. Resolve ordinary and composition-based experiences consistently without granular traversal configuration. Reduce shared abstractions, not merely move complexity into new interfaces. The website/form example is a regression, not the design of the default algorithm.

### 5a.1 Remove traversal workarounds and reorganize

- Start from Stage 5; verify the review commit against the branch tip. Audit all consumers of `executionChoices`, `StepChoice`, `ExecutionChoice`, `selectedEdges`, `excludedRules`, `schedulePolicyId` and `progresses`, including host/browser tests and examples. Remove the public traversal options, parsing, forwarding, stale-choice machinery and compatibility shims. Reject equivalent YAML controls (D15). Internal candidate/entry selection in resolver code and semantic tests remains legal.
- Move `planner/resolve.ts`, `scenario.ts`, `policy.ts` and `schedule.ts` into `planner/resolvers/scenario/` as `resolve.ts`, `scenario.ts`, `progression.ts` and `scheduling.ts`, respectively. Merge Scenario-specific walking, history, budgets, conflict checks and endpoint coordination into this resolver; remove obsolete helpers and old paths, not forwarding modules. Keep shared replay, proposal types, evidence and instruction derivation at planner level. Move only Scenario-specific code; preserve genuinely shared helpers. Fix the `Candidate.source` comment: it offers the movement, not necessarily receives its effects.
- Preserve the semantic kernel, occurrence lifecycle, replay, lowering, runner and executors. No new planning engine, policy registry, lifecycle protocol, universal policy interface, IR or extension point. No speculative reuse: extract a shared resolver helper only when a second actual consumer needs it.

### 5a.2 Simple Scenario resolver

`resolve.ts` owns arrival, resolution state and the bounded walk. `progression.ts` determines outstanding work, selects alternatives and establishes completion; `scheduling.ts` orders selected work. Bind named policy functions once before resolution. Prefer small functions over additional interfaces; the resolver owns history. Do not prescribe a universal algorithm, history representation or policy lifecycle.

- Treat all offered movement constructs equally. Remove composition-only quiescence without replacing it with another blanket exclusion based on source retention, configuration change or movement type. A uniquely determined relevant movement must not require additional configuration.
- Recompute offered work after each move. Mandatory continuations take precedence; relevant unsupported work, unresolved ambiguity and structural conflicts fail rather than count as completion. Scheduling cannot silently discard selected work. Retain deterministic round-robin as the default scheduling policy (D6).
- Determine completion from the declared experience and progression strategy, not from Graph terminality or mere availability. Persistent Commands need not be exhausted. Do not infer unspecified destinations or objectives, or silently omit unresolved relevant work. Retain the Step-subject source scope; custom resolvers may use the wider permitted frame. No general next-Step search in this stage.
- Keep resolution deterministic and bounded (existing 256-move default); unintended cycles and budget exhaustion fail. Do not confuse fresh occurrence IDs with progress. Finite intentional revisits by custom resolvers are legal; Scenario completion and cycle rules do not belong in replay.
- Record effective policy identities, endpoint and omission reasons in existing provenance. Distinguish planned from exercised work.

**Default progression is an implementation decision to review.** Evaluate a simple strategy against ordinary linear, co-present, composition-based and persistent-source experiences before adopting it. `occurrence-once` (one optional decision per live source vertex occurrence) is a candidate, not a requirement: it can omit meaningful repeated use of a retained source or consume a decision on an already-current target. Do not tailor the algorithm to the sticky header. Present the proposed rule, counterexamples and limitations for maintainer approval; if intent cannot be resolved, report the limitation or use a custom resolver rather than invent intent. No obligation to implement multiple progression strategies.

### 5a.3 Resolver selection and configuration

Bring forward only A1's resolver-related extension loading and selection. Reuse the planned `model-extension` kind, `model.extensions` and `@openuji/ujg-model-extension/v1` with `{ resolvers?: Record<string, Resolver> }`; Stage 6b adds checks. Extend the existing resolver contract only as needed for binding its own named functions. No new packages or dependencies.

```ts
type ResolverSelection = Readonly<{
  use: string;
  policies?: Readonly<Record<string, string>>;
}>;
// compile(source, selection, request?: { resolver?: ResolverSelection })
```

The host forwards this generic shape; the selected resolver validates and binds names/defaults before resolution. Unknown or duplicate extension IDs, contract mismatch, unknown resolvers, malformed maps, extra keys, unknown slots/values and unsupported combinations fail clearly. A resolver with no policies accepts omission or an empty map. No global policies, separate policy plugin kind, opaque options or edge/entry/waypoint selectors. Preserve a minimal direct UJG compile API for programmatic resolver injection. The default remains Scenario (D1/D2).

```yaml
# Journey-item configuration; unspecified policies use resolver defaults
select: urn:scenario:website
resolver:
  use: scenario
  policies:
    scheduling: round-robin
```

Ship only policies justified by an actual use case. Test named overrides through the real host using a small custom test resolver with generic policy alternatives. Test function binding without adding production hooks or a second Scenario strategy merely to demonstrate interchangeability. Record effective values; partial overrides preserve other defaults. No resolver is required to implement Scenario policy slots.

```yaml
model:
  use: "@openuji/journey-model-ujg/plugin"
  extensions:
    - id: website
      use: "./resolvers/website.extension.js"
tests:
  category-form:
    journeys:
      - id: submit-category-form
        source: ujg/website.yamlld
        select: urn:journey:website
        resolver:
          use: website/category-form
        executor: web
```

The extension path is illustrative. The custom resolver defines the objective and proposes legal movements in code through `KernelView`; it cannot produce execution operations or bypass replay. No search algorithm is needed yet.

### 5a.4 Shared replay contract

- Replay starts with empty sessions per journey item; explicit `open` establishes or replaces that session's configuration, including between proposals. Flush pending checkpoints before replacement; reject opening, moving or finishing while an incompatible mandatory continuation is pending. Stage 6a extends this to active invocations. No implicit re-entry, no opening on composition, no application-data reset. `arrive` requires a current subject; stricter Scenario arrival rules remain local.
- Validate actual offered supported candidates, session/entry references, continuations and existing checkpoint/opening rules for every resolver. Keep replay finite with a single internal cap on total proposals and steps (count both, document the value in the PR); no shared cycle detector or resource framework. This caps returned work, not the runtime of extension code.

### 5a.5 Acceptance

Write failing regressions first. Preserve existing semantic, materialization, opening and replay assertions; replace only tests affected by removed choices or changed default policy (notably `schedule.test.ts` lines 72–81 at the review commit, `composition.test.ts`, `executable.test.ts`, host/browser and migration fixtures).

1. Default Scenario compiles and executes Overview → Category → Submit Form via the host, observing retained Header at each checkpoint; exactly one initial opening, actual submit, and wrong destination, missing Header or wrong submitted outcome fail. Cover simulated frontend and the existing Chromium route.
2. Ordinary and composition movements use the same progression logic. Cover linear and co-present progression, sequential compositions, already-current targets, persistent availability, ambiguity, unsupported relevant work, cycles and budget exhaustion. Document the default’s behavior and limitations, with explicit omission reasons; no unearned pass. A custom resolver handles competing navigation, repeated retained-source use, intentional revisits and a sibling source outside the target subject but inside the active frame.
3. Round-robin is stable under shuffled serialization and progresses independent selected work. Cover a scheduling-dependent conflict: A progresses to a move that would exit the enclosing composite while B still has selected work. Assert unresolved conflict rather than silent omission, and verify that a legal order progressing B first can succeed. No second Scenario scheduling policy or injection hook required; use existing semantic primitives and fixtures. Mandatory continuations take precedence.
4. Host and direct API select custom resolvers; omitted/explicit Scenario defaults give the same effective path. Test named overrides and provenance with the custom test resolver, including partial overrides, unknown or invalid values, no-policy resolvers and rejected traversal controls (including removed `executionChoices`). Bind functions before walking; no policy bypasses replay.
5. Replay rejects illegal or unsupported moves, bad session/entry references, pending continuations and over-limit proposals. Explicit reopening at a valid boundary succeeds without a domain reset; composition never opens. Custom finite revisits pass independently of Scenario cycle checks.
6. Enforce the target directory layout and dependency boundaries: no shared walk engine or old Scenario planning modules/forwarders. List removed code and changed public contracts in the PR; justify any additional abstraction with a concrete need. No runner, executor, execution-model, Graph vocabulary, occurrence lifecycle or projection changes unless a separate defect is reviewed.
7. RC4 goldens remain byte-identical; review ED differences in `migration.json`. Run root build/typecheck/lint/tests and host browser suite under the existing environmental exception. Restack Stage 6 after approval.

**Exit criterion:** ordinary composition/form paths work by design; specialized intent uses a custom resolver; all resolution decisions are resolver-local, with named functions and no new planning framework.

## Stage 6: Cut over to ED, delete RC4 (done, `stage-6/ed-cutover`, `c14d77d`)

The examples run on ED and RC4 is gone.

What the implementation decided (two parts: consumers on ED while RC4 still compiled, then RC4 deleted):

- **Report journey maps** are selected from the States a segment's plan observes, never from `segment.journeyId`, so map selection is independent of the resolver and its selection. A planned State in no indexed root journey, or in several, and a segment without a planned State are explicit report errors. No plugin, host or run-record change.
- **No version layer.** `compilerRegistry`, `UjgVersionCompiler`, `versions/index.ts`, `versions/ed/index.ts`, the materialization dispatcher and `src/journey-map.ts` are gone; `index.ts` and `imports.ts` call the ED reader, validation, compiler and projection directly. Any frozen-release context (`…/tr/<version>/ns/…`) gives `unsupported-version: UJG <version> is no longer supported; migrate to the ED`, imports included.
- **Relative imports** resolve against the importing document's source location, as ED Core requires; the ED reader had resolved them against `@base` and rejected them without one. Found while porting `imports.test.ts`.
- **Invariants** are condensed to seven single-sentence rules under `### Model binding` in `docs/architecture.md` (`Resolution`, `Conditions`, `Supported subset`, `Co-presence`, `Coverage`, `Document edge`, `Model independence`, with `Conditions` added in Stage 7).
- **Replaced assertions:** `ed.test.ts` mixed-version and RC4-with-inline-`@base` checks became the no-longer-supported check; an import-only root has `nodes: []` (the ED reader always returns the array); the ported compiler document's CompositeState has the `label` ED requires.
- **Real runs before RC4 deletion:** Nextcloud `browser-sharing` passed in both input modes, and the Moodle fix run passed; both reports draw their maps without `JourneyMapError`.
- **Golden testing removed** (maintainer decision, superseding "the ED corpus stays as the golden test" below). `test/golden-ed.test.ts` and `test/fixtures/golden/` (41,874 lines of expected plans and views, plus byte copies of the example documents) are deleted, with no replacement snapshot or generated expectation. Tests read example documents from `examples/` directly; the one unique corpus input is the minimal fixture `fixtures/ed/executable/minimal.yamlld`. Where only the goldens had asserted a value that a consumer reads or a decision promises, an explicit assertion replaces it: effect and artifact lowering and locator detail (`lowering.test.ts`), effect and continuation references, phases and Step order in the journey map, and every example document read by the renderer's `Registry` (`projection.test.ts`), D3/decision 8 provenance and continuation refs (`executable.test.ts`).

The original task list:

- Replace `examples/*/ujg/*.ujg.jsonld` with the ED YAML-LD documents, including the `nc34` comparison document; the reporter's `collective-own` fixture moves to ED too.
- `examples/*/mesh.yaml`: every `select` becomes its Scenario IRI; `excludedPhaseIds` lists the setup Scenarios that replace `urn:phase:setup` (D3). Example tests, `journey-host/test/ujg-compilation.test.ts` and the renderer's browser tests change where they name RC4 ids.
- Delete `src/versions/1.0-rc4/`, `test/rc4.test.ts`, the RC4 writer test and the RC4 golden corpus. RC4 contexts give `unsupported-version: UJG 1.0-rc4 is no longer supported; migrate to the ED`. The ED corpus stays as the golden test (superseded: golden testing is removed, see above). Version-independent tests that used RC4 documents (compiler, imports) are ported to ED inputs.
- CLI contracts must not change; if one does, stop and ask.
- `docs/architecture.md`, Invariants, Execution, in the same commit as their checks:
  - **Scenarios declare, resolvers propose, the Graph permits.** The Scenario resolver follows declared experiences in their order; custom resolvers realize their own objectives. Every lowered movement is a current supported Graph candidate validated by replay; entry opens only for independent arrival. Configuration selects a resolver, subject and optionally its declared named policies, never a path. Policy ownership and validation belong to the resolver. Checks: migration, resolver, entry-opening and Stage 5a configuration tests.
  - **Supported subset is not semantics.** Binding limitations fail as unsupported and never reject a document as invalid or redefine what the Graph permits. Check: policy tests.
  - **Co-presence and composition.** All children activate; local alternatives and scheduling are separate; membership implies no order; CompositionTransition keeps source and destination occurrences. Tests: 4a to 4c.
  - **Verification and coverage are distinct.** Checkpoints include retained States; scope-left work is reported; one schedule is not all interleavings. Tests: 4d, 4e.
  - **Vocabulary stays at the edge.** Only vocabulary and model layers read JSON-LD. Check: `boundaries.test.ts`.
  - **Explicit execution instructions.** Plans state what to execute, such as `opensEntry`; the runner stays model-independent. Check: Stage 3 runner tests.

Acceptance: full repository checks green; examples pass as before apart from the environmental exception and listed differences. Wire the host browser suite into CI and run the real Nextcloud reference journey before RC4 deletion; record results. Review the documented Operability materialization deviation separately from Stage 5a before cutover.

## Stage 6a: Invocation paths (A1; done, `stage-6a/invocation-paths`, `b092019`)

Resolved paths pass through command-backed InvokingTransitions and return to the source when the invoked Journey exits. No runner changes.

```ts
// on the invoked Journey occurrence
invokedFrom?: { edge: Id; source: OccurrenceId }; // the InvokingTransition and its source vertex occurrence

```

A source is suspended exactly when a current occurrence names it in `invokedFrom`; there is no separate registry or status machine.

- **Rule** `semantics/rules/invocation.ts`, using the shared scope primitives. **Invoke:** from a current State's InvokingTransition, create the invoked Journey occurrence at its selected entry (resolved as in 4a) with `invokedFrom` set; the source stays and offers no candidates. **Return:** when the invoked occurrence reaches one of its own JourneyExits, remove it and make the source current again, with no entry entered and no Transition taken. The move records the invoking edge, the source occurrence and the exit reached.
- **Not supported yet** (`unsupported-feature`, naming edge and occurrence): leaving the invoked Journey another way, leaving the source first, invoking from inside an invoked Journey, a Step ending inside an invocation, a commandless InvokingTransition. Exits of children inside a nested composite of the invoked Journey do not return to the source.
- **Path constraint:** a path completes an invocation before moving any other occurrence, reopening a session or ending. The kernel enforces within-configuration movement permissions; replay enforces the path and cross-session restrictions for every resolver. These are not configurable scheduling policies.
- **Lifecycle invariant (D10):** only reaching the invoked occurrence's own JourneyExit may complete an invocation and restore the original source. Shared occurrence lifecycle operations must distinguish legitimate exit completion from ordinary departure or subtree removal. Do not silently drop an invocation constraint by removing its scope. OutgoingTransition is still discovery-only in Stage 6a; the direct and indirect departure regression is a mandatory acceptance criterion for Stage 9 and for any earlier movement that introduces this capability. No speculative lifecycle protocol is introduced here.
- **Lowering:** invoke lowers to the InvokingTransition's Command and its materialization (source-specific where it applies); return lowers to the transition that reaches the invoked exit, such as Close, followed by a checkpoint. The source is not observed while the invocation runs and is observed again after the return. The invoked entry is never opened (`opensEntry: false`), even with an EntryBinding.

Example path: open page entry; click Share (`#open-share`, invocation starts); observe dialog; click Close (returns to the source of `#open-share`); observe page.

**Implementation clarification (reviewed at `8eeb02e`).** Rules distinguish executable and discovery-only movements, declare footprints and optional constraints, and executable rules project movements into existing instruction kinds. The kernel derives offered and permitted candidates, denials and completion blockers from one authoritative, stateless semantic evaluation; observation derives suspension from the same rule constraints. Invocation and composition share the `entry-transition` instruction. The public `KernelView` supplied to resolvers exposes `open`, `candidates`, `permittedMoves`, `completionBlocker`, `footprint` and `apply`; `CompletionBlocker` and `Footprint` are exported with the resolver contract. This approved expansion preserves existing consuming resolvers but requires external hand-written implementations or mocks to supply the new methods. The internal `SemanticKernel` also exposes `denialFor`, `instruction` and `observableLeaves`. Scenario and custom resolvers consume the same authoritative kernel; no separate default-rule fallback.

The test-only extensibility rules exercise movement permissions, generic suspension and observation, resolution, replay and reuse of existing lowering instructions. They do not constitute production OutgoingTransition or AdjacentTransition support and do not prove that arbitrary future rules preserve every lifecycle invariant. In particular, a future executable outgoing movement inside an invocation could satisfy current preconditions yet abandon the invocation if it misuses scope removal. This is a future lifecycle requirement, not a reachable Stage 6a production defect. Keep the claim limited to the tested guarantees.

Tests: open and close a dialog (source current again, return records edge, source and exit, source observed after); the source offers nothing during the invocation; each unsupported case; a nested composite's child exit does not return; a bound invoked entry is not opened; replay rejects a move elsewhere during an invocation; a real local frontend with a modal dialog. Acceptance: existing compiler assertions unchanged; no runner or executor changes.

## Stage 6b: Plan checks, check-provider extension and check observers (A1; done, `stage-6b/plan-checks`, `7115631`)

A check provider derives checks from a resolved path; an executor observer verifies them. First use: focus returns to the invoking control after a dialog closes.

**Plan check** (`journey-execution-model`, generic):

```ts
type PlanCheck = Readonly<{
  id: string;
  kind: string; // opaque, owned by the extension that declares it
  at: string; // a state operation; checked when that state is asserted
  target?: string; // an operation whose observation target the check refers to
  label?: string;
  source?: JourneyOperationSource;
}>;
// JourneyPlan gains: readonly checks?: readonly PlanCheck[]
```

`at` is a state operation: lowering uses the first checkpoint after the proposed move. When the host composes items into one plan it prefixes `at`, `target` and `id` like operation ids. In the dialog example, the provider sees that the Close move returns from the invocation started by Share and proposes a check at the state after Close, targeting the Share transition.

**Check provider** (journey-model-ujg):

```ts
interface CheckProvider {
  checks(path: ResolvedPathView, model: ModelView): readonly ProposedCheck[];
}
type ProposedCheck = {
  kind: string;
  after: MoveRef;
  target?: MoveRef;
  label?: string;
};
```

Providers read move provenance, cannot change the path, and are pure (no I/O, no clock). The core rejects a check whose move does not exist, naming the provider.

**Model extensions** (journey-plugin and journey-host, generic): reuse the resolver-only model-extension mechanism introduced in Stage 5a. Add optional `checks` to `@openuji/ujg-model-extension/v1`, whose value becomes `{ resolvers?: Record<string, Resolver>; checks?: Record<string, CheckProvider> }`. A journey item gains optional `checks: [<extension id>/<name>]`, extending the compile request to `{ resolver?: ResolverSelection; checks?: readonly string[] }`. Do not reimplement extension loading or resolver selection. Stage 7 subsequently adds generic optional `testId` and `segment` to the compile request for Scenario premise scoping; the Stage 6b contract above describes its original additions.

```yaml
model:
  use: "@openuji/journey-model-ujg/plugin"
  extensions:
    - id: focus
      use: "@acme/ujg-focus/extension" # compile side
tests:
  page-add:
    journeys:
      - id: pages
        source: ujg/page-add.ujg.yamlld
        select: urn:scenario:page-add:pages
        checks: [focus/restore] # focus returns to the invoking control
        executor: web
executors:
  web:
    use: "@openuji/journey-executor-playwright/plugin"
    observers:
      - use: "@acme/ujg-focus/observer" # run side, claims the focus check kind
```

**Check observer** (generic): `ExecutorObserverPlugin` gains `verifiedChecks?(settings): Iterable<string>`. Preflight resolves exactly one responsible observer per plan check among the observers of its segment's executor; none or several fail before services start; the record stores it. The observer reads `execution.plan.checks` in its existing per-operation hooks; the runner does not change.

- **Target identity:** a check is about the element that actually performed the target operation, not another element matching the locator or one in the same DOM position. The Playwright executor keeps a reference to that element for every check target until the execution ends, and its observation contract gains one read-only capability: is the focused object that element. Unknown (element gone, or a shortcut performed it) gives failed with its reason, never passed. (Pre-merge integration cleanup removed unused public exports of the internal focus DOM helpers; observers inspect focus exclusively through `observation.targetFocus`.)
- **Results:** `JourneyObserverOutput` gains `checks?: { checkId; executionId; status: "passed" | "failed"; message? }[]`, one result per check per execution that ran its `at` operation.
- **Verdict:** `testPassed` also requires, for every plan check and every passed execution, exactly one passed result from its responsible observer; a missing result blocks a pass. The run record version increases.
- **Reference implementation:** a focus-restore check provider and a Playwright observer that finds the target control with `toPlaywrightObservationLocator`.

Tests: provider (one check for open and close, none without invocations); core (unknown move rejected, path identical with and without providers); host (ids prefixed, unclaimed or doubly claimed kinds fail preflight, one claim passes); runner unchanged; observer (focus inside passes, elsewhere and unresolvable fail); real frontend (restoring dialog passes, focus left on body fails); identity (two elements match the locator, focus on the wrong one fails; re-rendered control and shortcut give failed with reason); a missing result blocks a pass and writer and reader agree; items without checks give byte-identical plans. Acceptance: every contract change in journey-execution-model, journey-plugin, journey-host, journey-core and journey-run-record is listed with its consumers; no UJG terms in generic types.

## Stage 7: Scenario-scoped conditional branches (done, `stage-7/condition-resolution` + `stage-7/consolidation`, `061b0a2`)

Verify successful and unsuccessful intended experiences over the same Graph using native `Step.conditions`, Condition and ConditionalTransitionSet. No runtime branching, new Scenario vocabulary or spec change. Condition resolution belongs to the built-in Scenario resolver, with independent validation in core replay; extension resolvers do not consume Scenario Conditions or assumptions (D19).

- **Context.** Each expanded Step has its own effective intended Conditions. They describe intended circumstances, not truth; absent is unspecified. Optional explicit boolean assumptions may supplement them, scoped by case and expanded Step path. A positive intended Condition paired with explicit false is a configuration conflict. No expression language, inference or runtime evaluator. Reuse the existing pure Scenario expansion for both resolution and replay; extract it to the model layer when needed rather than implementing a second expansion algorithm.
- **Conditional eligibility.** Candidates keep their guard and set membership; the kernel remains structural. The Scenario resolver and Scenario replay use one internal pure eligibility implementation over structurally permitted candidates (whole source-vertex groups), independent of implementation support. Explicit false excludes; missing stays unknown. Within a set, one uniquely expected member identifies the expected alternative without claiming that the other guards are false. Several intended members, competing expected-true members, conflicting premises, unresolved required guards and all-false required sets fail with diagnostics. Outside a set, a positive guard is a premise but does not disambiguate. Never fall back from an unsupported expected member to an excluded alternative. Required continuations are immediate; ambiguous eligible required continuations, or no eligible required continuation (including a standalone explicitly false continuation), fail closed. Optional unresolved work blocks when relevant to the Scenario progression; omitted irrelevant work is not a guard exclusion. Eligibility cannot be bypassed by progression or scheduling: canonicalize selected candidates, validate policy output, and do not silently drop nonempty selected work.
- **Structural support.** Remove the blanket guard rejection from supported Transition, CompositionTransition and exit-continuation rules only after Scenario replay enforcement is in place. (Historical note: at Stage 7's earlier spec pin `f75d490`, ED did not permit `condition` directly on `InvokingTransition`; the Stage 9 spec sync to `2a54cc5` enabled `condition` and `effect` on `InvokingTransition` in ED syntax, while `invocation.ts` continues rejecting guarded and Effect-bearing invocations as `supported: false`.) Compute conservative, order-independent structural footprints over all matching exit continuations, not Condition-dependent footprints. Preserve invocation suspension, legitimate own-exit return and source restoration.
- **Replay.** The compiler supplies the validated selected Scenario and its ordered expanded Steps. On Scenario arrival, independently validate the next Step path, its actual current fresh subject occurrence and effective Conditions; bind the context until the next validated arrival. Moves cannot change Step authority or borrow another Step's Conditions. Require all expanded Steps to be visited in order for Scenario compilation and preserve all mandatory semantic obligations. Never authorize Scenario intent from `proposal.name`. Non-Scenario resolvers have no Step authority, no Scenario completion rule and no Condition-premise context; they may propose structurally permitted and supported guarded alternatives as expectations (D19), without claiming their guards are true. Replay still rejects illegal moves, missing support, abandoned invocations and skipped mandatory continuations for every resolver. Keep the existing shared replay/checkpoint/lowering pipeline; no new public resolver modes, Scenario-aware extension API or Condition-aware kernel wrapper.
- **Configuration.** Keep assumptions internal to Scenario compilation. `model.options.conditionAssumptions` may contain entries with `test`, `segment`, `select`, optional `stepPath`, and a nonempty `conditions` mapping of absolute Condition IRIs to strict booleans. Require at least `test` or `select`; `segment` requires `test`. Selectors match conjunctively; merge matching premises without overriding conflicting values. Validate matched Conditions and expanded paths against the model; reject matching assumptions on non-Scenario items rather than silently treating them as extension inputs. Entries not matching an individually compiled case are not applied (including when running a subset of tests); an unused selector typo may remain undetected. The generic compile request gains optional `testId?: string` and `segment?: string`, forwarded by the host from the test and journey-item identity. The host does not interpret UJG options. No edge lists, path controls or new resolver policy options. The additive request change is named in the PR and covered by compatibility tests.

```yaml
model:
  use: "@openuji/journey-model-ujg/plugin"
  options:
    conditionAssumptions:
      - test: checkout-express
        segment: checkout
        select: https://example.com/ujg/scenario/reuse#checkout
        stepPath:
          - https://example.com/ujg/scenario/reuse#shipping-address
          - https://example.com/ujg/scenario/reuse#enter-address
        conditions:
          "https://example.com/ujg/scenario/reuse#express": true
```

- **Execution and evidence.** Lower the actual edge, Command, materialization, inputs, effects and expected observations; never force a destination. An expected failure state passes if observed; the opposite outcome fails. Replay owns authoritative Condition provenance and conditional coverage for Scenario paths; check providers read the same replayed move references as lowering. Record explicit premises, intended Conditions, selected edges and exclusions without asserting runtime truth or including secrets. Reject forged derived provenance. Keep structural discovery, current permission, support, conditional exclusion, scope-left and not-reached evidence distinct. Classify permitted candidates once per relevant context, not deferred work as executable; capture exclusions before occurrence/context removal and at quiescence. Attribute by occurrence and Step identity, not checkpoint bookkeeping. Deduplicate using canonical candidate identity and proposal/session/Step context. Extension paths record Graph guards and selected alternatives but no Scenario Condition provenance or conditional exclusions inferred from missing premises.
- **Tests.** Executable variants of Scenario example 05 (same submit in both branches): both Scenarios compile and run; the opposite outcome fails in each direction. Diagnostics for every failure above; example 04 inheritance and reuse with different scoped premises; a multi-child fixture where a guarded scope exit removes sibling work with accurate coverage; shuffled sets give the same schedule. Replay rejects missing, borrowed or forged Step contexts (including same-subject reuse); policy output cannot bypass eligibility or drop selected work. Verify selector isolation and premise conflicts, unsupported expected members, and checkpoint-independent evidence. Guarded paths into/inside an invoked Journey preserve Stage 6a lifecycle and Stage 6b focus-restore checks, including wrong focus and missing check results. A structurally valid guarded non-Scenario proposal can replay without Condition assumptions; it cannot claim Scenario intent. Existing unconditioned operations and behavioural assertions remain unchanged.

Acceptance: success and expected failure run end to end; opposite outcomes fail; existing compiler assertions unchanged except reviewed corrections. Run the root gate and applicable Chromium tests. No extension Condition-resolution API, new packages, runtime branching or runner changes. Any implementation detail not needed for this outcome is deferred.

## Stage 7a: Bounded path search and reference invocation-return focus resolver (A1, revised; done, `stage-7a/path-search`, `c2ffeaa`)

An extension resolver can reach a point of interest without a Scenario. Implement bounded `findPath` on the resolver side, using the existing structural `KernelView`; do not add path selection to the kernel. The reference focus resolver explores distinct reachable invocation-return alternatives in a Journey, not just one shortest path per invocation. Keep search local to its resolver until another actual consumer needs a shared helper. Resolver selection and extension loading already exist from Stage 5a. No Condition-aware extension interface is introduced.

```ts
// Initial design sketch (superseded by the shipped `findPath({ model, kernel }, ...)` / `ResolvedMove` signature below):
findPath(kernel: KernelView, start: SessionStart, isTarget: (step: ReplayedStep) => boolean, limits: SearchLimits): PathResult;
type PathResult =
  | { found: readonly ProposedStep[] }
  | { blocked: readonly BlockedCandidate[] };   // each with its reason
```

- `ReplayedStep` is the move just applied, with provenance and the resulting configuration; the predicate is the resolver's own.
- Breadth-first over configurations with the same structural kernel rules, scope permissions, support and lifecycle primitives as Scenario compilation, but without the Scenario progression policy or its Condition eligibility. Where Scenario resolution rejects ambiguous intended work, structural search may explore the alternatives. All supported movements in the experience frame count, including CompositionTransitions from siblings (a sticky header selecting a body category is a legitimate route).
- Guarded movements remain visible as Graph metadata. A permitted and supported guarded alternative may be proposed as a separate path without asserting its Condition is true. Do not evaluate Conditions, consume Scenario assumptions, infer domain state from names or configure individual edges. Required inputs and actual Commands, materializations and observations come from the model. A path is a finite expectation; it is not proof of runtime reachability. Required continuations and active invocation constraints must still be obeyed in each proposal.
- Choose a shortest witness path by move count for each target alternative; ties by edge IRI, then occurrence path (a recorded test policy). Bound depth and explored configurations; use configuration signatures rather than raw occurrence IDs for visited-state tracking, preserving target/invocation identity so distinct return alternatives are not merged. Report unsupported, structurally denied, missing-input, objective-excluded and budget-exhausted candidates with reasons. Budget exhaustion or blocked coverage must not be presented as complete coverage.

**Reference resolver.** With `select` naming a Journey, discover reachable command-backed InvokingTransitions and the distinct structurally reachable ways to return through the invoked Journey's own JourneyExit. Generate a separate proposal for each covered return alternative: a path from a valid entry to that invocation, then a path through its child Journey to a legitimate exit and restoration of the suspended source. Use the actual invocation and exit-taking movement identity (including distinct exit-taking edges to the same exit) as the coverage target, not merely the restored parent vertex. Choose a deterministic witness per target; do not enumerate every cyclic path or interleaving. The focus check provider adds checks independently, as for a Scenario.

For example, Open → Cancel → Exit, Open → Save → Exit and Open → Discard → Exit are separate test paths when structurally reachable. Even when two exit alternatives share a Command and differ only by a guard, they are distinct expected paths, not two asserted domain facts. A witness for one exit does not establish coverage of another.

- Each proposal starts with `open` on an entry that has an EntryBinding and reaches the invocation for an assigned actor; several candidate entries give `unsupported-feature`. Its first operation has `opensEntry: true`. Validate the exact restoration of the invoking occurrence, not merely arrival at a State with the same IRI. No invocation cancellation or nesting is introduced.
- **Composition and preconditions.** Opening an entry does not reset domain state. Proposals in one item share the session and application data; preconditions come from fixtures or are established explicitly. Earlier Scenario-resolved items may log in, establish inputs or navigate to the scope of interest. The extension item still needs a valid entry/opening contract of its own; shared application state does not imply shared planner configuration or inherited Step Conditions. For a conditional experience that needs different setup, use a separately prepared test or dedicated Scenario-resolved item. Do not invent automatic per-proposal resets, fixture switching or runtime branch selection.
- **Execution boundary.** If the application takes an opposite guarded outcome, the expected path observation fails under existing execution semantics. Such a failure is a path/setup/observation failure, not evidence of a focus defect or a passing focus check. A focus verdict is based on the applicable observer result at the verified return, and missing evidence never passes. Separate conditional alternatives may need separate prepared cases to execute reproducibly; structural exploration alone cannot establish their circumstances.
- Use the existing journey-item `resolver: { use: <extension id>/<name> }` and generic compile request `{ resolver?: ResolverSelection; checks?: readonly string[]; testId?: string; segment?: string }` (the last two optional fields are added by Stage 7 for case identity). Without `resolver` the Scenario resolver is used. The focus resolver defines its own algorithm and any policy slots; it need not consume Scenario progression, scheduling or Condition assumptions. Unsupported overrides fail. Resolver objective, path and checks remain independent.

```yaml
# Within one test, in execution order; both items use the same compatible executor.
- id: login
  source: ujg/login.ujg.yamlld
  select: urn:scenario:login:successful
  executor: web
- id: page-dialogs
  source: ujg/page-add.ujg.yamlld
  select: urn:journey:page-add:pages # Journey to inspect
  resolver:
    use: focus/invocations # invocation-return alternatives
  checks: [focus/restore]
  executor: web
```

Failures: unreachable invocations or return targets are `unsupported-feature` with blockers; a failed move stops the input mode as today; a failed check is an observer error and does not stop later proposals. Each proposal's name is in operation provenance. A pass establishes verification of that executed path only, not every path to or from the dialog. Do not claim that later proposals ran after an earlier path failed if execution stopped.

Tests: `findPath` reaches a State, a Transition and an invocation return; shortest witness per target and stability under shuffling; sibling CompositionTransition reaches a target with other siblings retained; distinct guarded alternatives are enumerated without assumptions (including shared Command/different outcomes), no forged Scenario provenance; required continuation and invocation lifecycle enforcement; excluded/unsupported candidates and budget exhaustion; replay rejects illegal proposals. Multiple exits and distinct exit-taking edges to one exit produce distinct proposals and focus checks; cycles are bounded. Real frontend: two dialogs and multiple return routes, one restoring focus and one not; verify actual observer results and distinguish an opposite guarded outcome from a focus defect. A preceding login Scenario establishes application state for the extension item, without passing Condition context. Several candidate entries fail; a target behind a branch the Scenario resolver rejects is found. Acceptance: Scenario resolver assertions unchanged, existing runner and check contracts retained, full root gate and applicable browser tests pass.

What the implementation decided:

- **Placement.** The search (`journey-focus/src/search.ts`) and the resolver (`journey-focus/src/invocations.ts`, registered as `focus/invocations`) live in the focus extension; the kernel, `KernelView`, replay, lowering, the runner, the Scenario resolver and the `focus/restore` provider are unchanged. `findPath` takes `{ model, kernel }`, and its predicate reads `resolveMove`'s description of the move (`ResolvedMove`), the same reading replay uses for invocation returns.
- **Coverage contract.** Scope is the selected Journey's States and, recursively, those of its CompositeStates' child Journeys; invoked Journeys are not walked. A target is (InvokingTransition, exit-taking edge of the invoked Journey), deduplicated across offering States and ordered by IRI; `fromExit` continuations count. Exactly one bound entry of the selected Journey opens every proposal. No invocation in scope, an EntrySelector, an invoked Journey without exit-taking edges, an unreachable or truncated target, zero or several bound entries, and a `select` that is not a Journey all fail with `unsupported-feature`; there is no partial coverage. The opening session comes from `assignmentFor` over every opened Journey, which a test shows equal to replay's assignment over the observable leaves. An exhausted search reports that the target has no supported structural witness, not that UJG cannot reach it. The witness is the shortest structural one, not necessarily the shortest compilable one: when replay or lowering rejects it (for example a conflicting session assignment or a missing observation), the compile fails and no longer route is tried; their validation is not copied into the resolver.
- **Planned versus verified.** Proposals are planned coverage; the resolver evaluates no Condition and claims nothing about runtime distinguishability. Guarded alternatives are separate proposals with replay's `guardCondition` and no Scenario provenance. A run that takes the other alternative fails at the transition's declared Effect (verified by the environment) and yields no focus result. Every target is always proposed and execution stops at the first failure, so one prepared case cannot pass both alternatives of a guarded pair; no target selector, per-proposal reset or continuation after failure was added.
- **Search.** Breadth-first over the supported moves the kernel permits, ordered by edge IRI, then the offering occurrence's Journey path, direction and exited child; the goal is a matched target with no completion blocker, so witnesses end with continuations taken and invocations completed. The visited key is a JSON tuple of Journey paths, vertices, entries, statuses, invoking edges and composites, plus whether the target was taken; it holds no occurrence identity, and duplicate Journey paths are refused. `kernel.apply` and evaluation of its result run inside one narrow boundary: `unsupported-feature` there becomes a blocker for that candidate, every other error propagates. Limits are `maxDepth` (applied moves) and `maxConfigurations` (distinct visited keys, start included), 256 and 4096 per target. A limit is recorded in `truncated` only when it keeps out a configuration not yet visited, so an empty `truncated` means the supported structural space was exhausted. The target predicate must be invariant under renaming occurrence identities, since the visited key ignores them.
- **Blocker deviations.** Blockers are `unsupported` (the kernel's reason or the `apply` error) and `denied` (offered and supported but not permitted, compared by `candidateKey`, with the pending completion blocker as context, not cause). No `missing-input` (the typed model has no required-input concept) or `objective-excluded` (this objective excludes nothing); budget is reported as `truncated` rather than as a candidate kind.
- **Additive exports** from `@openuji/journey-model-ujg/extension` (ground rule 5): types `Candidate`, `Configuration`, `ResolvedMove`, and the existing functions `resolveMove`, `journeyPath`, `assignmentFor` and `candidateKey`. No existing name or signature changed.

## Stage 8a: Separating Graph movement, interaction, observation, and selection (done, `stage-8a/materialization-only-transitions`, `7802d59`)

**Step 1 answer.** `TransitionPlanOperation` previously conflated Graph movement, user interaction, and Command Surface observation inside a Command-centric `activation` payload, and an initial attempt (`af84186`) propagated that coupling across the stack as two globally distinguished Transition shapes. Stage 8a replaces that Command-centric coupling with one coherent `TransitionPlanOperation` that separates Graph movement, interaction, input modality constraints, optional observation, selection, and captured evidence. Stage 8b builds directly on this generic abstraction without adding Transition variants.

**Contract** (`journey-execution-model`, ground rule 5's generic execution-contract change):

- **One `TransitionPlanOperation`:** Graph movement (`transition`, `from`, `to`, `effects`) is derived from the Graph independently of Command activation, Observability, and Operability. User input requirements live in `interaction: TransitionInteraction` (`{ kind: "none" }` or `{ kind: "input", requiredInputModalityProfiles, materializations }`, where empty `requiredInputModalityProfiles` means unconstrained and at least one of the two arrays must be non-empty, enforced at the runtime plan boundary). Command Surface metadata is decoupled into optional `observation?: ResolvedTransitionObservation` (`surface`, `event`, `bindings`).
- **One `InputModalityDecision`:** `{ inputModeId, modality, inputModalityProfile?, materialization? }`, with canonical authorization and operability evidence production/reading enforcing that at least one of `inputModalityProfile` or `materialization` is present, without duplicating movement or activation metadata.
- **Interaction vs. observation:** The runner decides whether input is required solely from `operation.interaction.kind === "input"`. A declared materialization requires input even when no `InputModalityProfile` constrains it; nothing synthesizes a Surface, event, binding, or `InputModalityProfile`.

**What the implementation decided:**

- **Runner portability and shape validation.** `planTransitionProblem` remains in `journey-runner` with zero external runtime imports, preserving the runner portability invariant (`packages/journey-runner/test/runner-portability.mjs` unchanged in its import rule). It validates `interaction` (`kind: "none"` or valid input constraints and distinct declared materializations) and optional `observation` (`surface`, `event`, `bindings`) across the runner, host compile boundary, and run-record writer/reader.
- **Selection independent of the immutable plan.** `operationAsSelected` and synthetic plan copies are removed. `JourneyExecutor` exposes `validateTransitionDecision(operation, decision)` and `ExecutorPlugin.validateOperations(settings, context, { client, selections })` so each executor reuses one authoritative capability validator on the original immutable operation. Host preflight validates preflight selections before services start, kept distinct from runner runtime validation immediately before physical input (preserving `WeakMap` routing identity in `routedExecutor` while respecting immutable snapshots in `JourneyPluginContext`).
- **UJG lowering and supported subset.** `journey-model-ujg` derives movement endpoints (`from`, `to`) directly from Graph vertices (`lowerMovement`) and resolves Command observation separately (`resolveCommandObservation`). Intentional lowering correction: when a Command's `ObservationEvent` declares no `requiredInputModalityProfiles` but the Transition declares `TransitionMaterialization`s, lowering produces `interaction: { kind: "input", requiredInputModalityProfiles: [], materializations }` alongside `observation`, preserving event-level profile semantics and provenance when present; when neither profiles nor materializations exist, it lowers to `interaction: { kind: "none" }`. The supported UJG subset is unchanged in Stage 8a: commandless `Transition`, `EntryTransition`, and `AdjacentTransition` remain `unsupported-feature`.
- **Executors.** Playwright unifies `performTransition` (removing the forked `performWithoutActivation` path), performs keyboard and pointer materializations with or without `operation.observation`, refuses text entry and rediscovery when `operation.observation` is absent (while preserving normal discovery and rediscovery when present), emits `transition-ready` with `locator` and `expectedMatchCount: 1` only when `operation.observation` exists (Playwright observation contract v2), and keeps physical `ActivationStep` target capture distinct from Command observation. Appium Android and iOS bump observation contracts to v2, permit generic no-input transitions without `observation`, and keep interactive transitions without an observable native target unsupported.
- **Observers and versions.** Axe marks transitions without `operation.observation` as `not-applicable` (`transitionAuditInapplicability`) and checks `observation.locator` directly; the destination State is audited as before. Operability evidence writes version 2 and reads versions 1 and 2; UX probes read `operation.observation?.bindings`. Run-record version is 6 (replacing the unaccepted and unpublished `af84186` format); only version 6 is read, with no migration.
- **Replaced test (ground rule 4).** `packages/journey-run-record/test/run-record.test.ts`, "readers reject other formats and unsupported or mixed run-record versions": its version lists and expected version follow the bump to 6.

Tests: shape validation across valid and invalid `interaction`/`observation` combinations; runner portability with zero external imports; selector invocation for `interaction.kind === "input"` and skip for `kind: "none"`; rejected decisions and canonical declaration selection; runtime `validateTransitionDecision` guard before input and routed executor identity; effect verification; modality selector preference and tie-breaking; intentional UJG lowering of empty-profile Command transitions with materializations to `interaction.kind === "input"`, and rejection of commandless `Transition` and `AdjacentTransition`; host preflight `selections` validation before services start; Playwright unified `performTransition`, discovery/rediscovery, absence of locator without `observation`, and physical activation capture in Chromium; Appium Android/iOS refusal of interactive unobserved transitions and acceptance of unobserved no-input transitions; run-record v6 round-trip; operability v2 round-trip and v1 compatibility; axe applicability and path report; UX probe target resolution.

## Stage 8b: AdjacentTransition (done, `stage-8b/adjanceny`, `0fb284e`)

Extend the proof to commandless movement: `AdjacentTransition` (for example, distinct adjacent States with non-Command content regions crossed via movement-only operability materializations with `direction`, while intra-State navigation between Commands remains materialization-level steps creating no Graph movement) lowered into the Stage 8a generic `TransitionPlanOperation` with `interaction: { kind: "input", requiredInputModalityProfiles: [], materializations }` and no `observation`. Stage 8b enables `AdjacentTransition` only; commandless `Transition` and other commandless movement constructs stay unsupported.

**Step 1** is answered in Stage 8a.

**Step 2:** a kernel rule for both directions with `direction`; the operability resolver picks the materialization whose `direction` matches; a **non-backtracking adjacency decision** within the default Scenario progression policy, not a kernel legality restriction or a global policy slot. This is a deliberate history-based selection rule for reversal of the same bidirectional movement, not an inherent classification of adjacency as non-progression. Custom resolvers may intentionally reverse where legal:

- only the reverse crossing of the AdjacentTransition that this Journey occurrence just crossed is excluded;
- sibling scheduling does not reset that history; replacement or re-entry starts fresh;
- every other candidate counts, including other edges back to visited vertices;
- this is not cycle resolution: a revisit by another route still fails with `Cycle: ...`, and more than one remaining candidate still fails with `Unresolved branch at ...`. A vertex whose only remaining move is the immediate reverse is a policy endpoint, not Graph terminality. Stage 7 Scenario guard eligibility still applies; extension search remains structural (D19).

**What the implementation decided:**

- **Localization and execution contract.** All production changes live in `packages/journey-model-ujg/src/` (zero production changes in runner, execution-model, modality-selectors, executors, observers, focus, host, run-record, or reporters). No new operation kinds, no new `Instruction` kinds, no new public exports, no complexity-baseline additions, and no Operability validation or spec changes.
- **Fail-closed shared materialization matching.** `matchingMaterializations(model, transition, query)` in `src/model/model.ts` is the single source of truth shared by `semantics/rules/adjacency.ts`, `lowering/resolvers/operability.ts`, and `lowering/lower.ts` (including `lowerEntryTransition`). It matches `item.direction === query.direction` strictly and fails closed on `item.sourceState`: absent `sourceStates` never authorizes source-specific materializations.
- **Executable `adjacencyRule` (`semantics/rules/adjacency.ts`).** Replaces the discovery-only stub in `discovery.ts`, wired into `semantics/kernel.ts`. Reuses `localFootprint`, `enterTarget` (`replaceVertex` / `removeNested` / `openComposite` / `childEntry`), central `protectSuspended`, `ScopeConstraint`, and `replay` unchanged. For `CompositeState` departures, active nested leaf `State`s are derived from the authoritative pre-crossing configuration (excluding exited, composite, and non-State occurrences) identically for support and lowering, preserving modality ambiguity handling when multiple active children contribute materializations in one modality. `StateCollection` member adjacency remains discovery-only (`stateCollectionRule`).
- **Direction-aware fail-closed lowering (`instruction.ts`, `lowering/lower.ts`).** Extends the existing `"transition"` instruction with optional `direction?: ModelMaterialization["direction"]` and `sourceStates?: readonly Id[]`. `lowerAdjacentTransition` requires explicit `"operability:forward"` or `"operability:backward"` (never falling through to backward), requires `sourceStates` when leaving a `CompositeState`, resolves actual crossing `from`/`to` endpoints, and lowers via unified `lowerMovement` without a Command (producing `effects: []`, `interaction: { kind: "input", requiredInputModalityProfiles: [], materializations }`, and omitted `observation`). Ordinary `Transition` lowering keeps its existing `from.kind === "state"` and Command Surface requirements and rejects adjacency fields.
- **Scenario-local non-backtracking and cycle detection (`progression.ts`, `resolve.ts`).** One Scenario-local helper `incomingCrossings(configuration, history)` derives each live vertex occurrence's incoming `(edge, direction)` from the contiguous move chain without changing `TakenMove` or branching on `Candidate.rule`. `occurrenceOnce` excludes only the opposite-direction crossing of the same edge on that exact vertex occurrence (recording omitted reversals; an unmaterialized immediate reverse may be omitted under this policy while remaining `supported: false` outside it). `resolutionState` retains all existing fields (including last-moved Journey path) and adds only the bounded per-Journey incoming `(edge, direction)` summary, avoiding raw occurrence IDs while distinguishing fresh re-entries from repeated incoming crossings.
- **Replaced test (ground rule 4).** `packages/journey-model-ujg/test/compiler.test.ts`: the Stage 8a subset test now asserts that commandless ordinary `Transition` and an unmaterialized `AdjacentTransition` direction remain rejected (`unsupported-feature`), while a materialized `AdjacentTransition` compiles to the Stage 8a `TransitionPlanOperation` without `observation`.
- **Verification results.** `pnpm build && pnpm typecheck && pnpm lint` passed (0 complexity violations, 0 new advisory warnings); `pnpm test` passed across all 41 tested workspace packages (including `adjacency.test.ts`, updated `compiler.test.ts`, `boundaries.test.ts`, `search.test.ts`, and `ujg-ed-execution.test.ts`); `pnpm --filter @openuji/journey-host run test:browser` passed in real Chromium (21/21). The `adjacent-pages.yamlld` Chromium tests exercise direct-runner execution (`runJourney` with `playwrightExecutor`, `keyboardOnlyModalitySelector`, and `operabilityObserver` for forward crossing, deliberate `A -> B -> A` round-trip, and negative destination-verification failure after completed `Tab` movement); full host-managed `runSuite` execution is not exercised for `adjacent-pages.yamlld`.

Tests: forward and backward crossings with their materializations; A ⇄ B with B → C walks A, B, C; an adjacent neighbour plus a forward Transition is ambiguous; a ring of three is ambiguous at the start; A ⇄ B, B → C, C → A ends in `Cycle: ...`; history is occurrence-local across sibling moves; crossing out of a composite removes its subtree; a crossing without a matching materialization is `unsupported-feature`. Acceptance: an ED fixture with an adjacent pair runs end to end; the changed files match the list given in step 1.

## Stage 9: OutgoingTransition (done on `stage-9/outgoing-transition`, stacked on `stage-8b/adjanceny` at `0fb284e`; accepted at `6652ce4`)

Extend the supported Graph subset to command-backed OutgoingTransitions with explicit destination entries. Derive source departure, affected scopes and destination activation from the pinned ED Graph semantics (`openuji/spec-ujg` at the pin above). The pin moved to `2a54cc5` in a separate, independently verified synchronization step before Stage 9 code; no spec change is proposed. This stage is separate from Stage 6a and follows Stage 8b; bring it forward as a separate stage only if a concrete outgoing experience requires it.

**Step 1, before code:** review the pinned Graph specification and examples to establish the exact departure and destination semantics, including nested source and target scopes, retained occurrences, existing active destinations, and assignment to a session. Identify the shared lifecycle operations that can implement them and the required test cases. Do not infer the real semantics from the synthetic Stage 6a test rule. Keep the supported subset explicit: unsupported entry selection, commandless variants, unsupported session changes and other unimplemented cases fail as `unsupported-feature`, not invalid UJG.

**Step 2, implementation:**

- **Rule:** `semantics/rules/outgoing.ts`. Discover supported and unsupported variants, declare accurate structural footprints, apply the movement using shared scope lifecycle primitives and reuse the existing `entry-transition` instruction where applicable. Replace the corresponding discovery-only rule for the supported subset.
- **Lifecycle:** distinguish ordinary Journey departure from completion through a JourneyExit. Preserve all retained occurrences and remove exactly the scopes required by Graph semantics. Extend shared lifecycle primitives only where needed. Candidate discovery and application must agree on support; a denied departure must not appear executable merely because its source is inside the permitted scope.
- **Invocation invariant (D10):** an outgoing movement must not abandon an active invocation, directly or indirectly, or restore its suspended source without reaching the invoked Journey's own exit. Reject unsupported departures with diagnostics naming the edge and occurrence. Cancellation and nesting remain unsupported. Put the lifecycle invariant in shared semantic operations or the smallest demonstrated shared enforcement boundary, not invocation-specific branches in each movement consumer. An accurate footprint alone is not proof of legitimate constraint completion.
- **Execution:** lower the actual Command, source State, destination entry State, source-specific materializations and effects. A destination reached through Graph movement is not an independent arrival and must not trigger physical entry opening. Preserve session assignment consistency; do not infer a new session or executor transfer.
- **Resolution:** outgoing movements participate on equal terms with other Graph movements. Preserve Scenario-scoped conditional eligibility, required continuations, scope restrictions and resolver-owned progression. Both the Scenario resolver and custom path search use the same structural semantic kernel; extension paths do not interpret Conditions (D19).
- **Architecture:** no outgoing-specific branches in existing rules, Scenario resolution, path search, replay or lowering where existing capabilities suffice. Review and justify any required shared lifecycle additions. No new lifecycle protocol, general postcondition framework, rule extension mechanism or runner redesign.

**Tests:** ordinary outgoing movement using a real ED document; correct destination activation and occurrence removal; retained scopes where applicable; no independent entry opening even with an EntryBinding; assignment consistency and unsupported variants; guarded movement eligibility; outgoing departure from the invoked Journey and indirect removal of an active invocation rejected at the semantic boundary and through replay; normal internal movement and legitimate own-exit return remain unchanged, including exact source identity and exit provenance; no spurious invocation-return record or focus-restore check after an illegal departure; Scenario and custom resolver paths; actual execution of an outgoing Command through the existing runner. Test the actual new rule, not a synthetic stand-in, including its own lowered operation.

**Acceptance:** a real ED outgoing experience compiles and executes end to end. Existing invocation invariants remain intact across every newly supported movement. Existing behavioural assertions remain unchanged. Review the diff against the rule encapsulation and lifecycle requirements above. Run the full repository verification gate and applicable browser tests. No runner or executor changes unless a separately reviewed execution-contract requirement is demonstrated.

**Specification synchronization (before Stage 9, verified on its own):**

- `terms.ts` is pinned to `2a54cc5`. Between the pins no `*.context.jsonld` changed. The only ontology deltas are `condition`/`conditionTransitions` (now also on OutgoingTransition and InvokingTransition) and `effect` (now also on InvokingTransition), and `terms.ts` mirrors exactly these. `rules/condition.ts` derives the common source of a ConditionalTransitionSet from `toEntryTransitions` for all three entry-transition classes.
- The Graph prose was reorganized (`2568869`). Structural requirements now live in the unchanged `graph.shape.ttl`. The OutgoingTransition, InvokingTransition-cancellation, CompositionTransition and CompositeState semantics this binding relies on are unchanged in substance.
- Validity stays separate from support. A guarded or Effect-bearing InvokingTransition is valid UJG and stays `supported: false`; a guarded one stays unsupported even under a true premise.
- Vendored examples: `graph-example-26` was removed upstream and deleted here; `condition-example-06` and `condition-example-07` were added. Every vendored file is a byte copy of the pinned source.
- Tests: `ed.test.ts` covers common-source validation and an Effect-bearing InvokingTransition. A new `invocation.test.ts` test covers validity versus support.
- One existing assertion contradicted the new pin: the first block of the `conditions.test.ts` Stage 6a/6b interaction test expected `invalid-document` for `condition` on an InvokingTransition. It was replaced, keeping its intent: the document is now valid, and the guarded invocation still compiles to `unsupported-feature`. It was not named in advance (ground rule 4); the maintainer approved it with the Stage 9 acceptance.
- Gate on the synchronization tree alone: `pnpm build && pnpm typecheck && pnpm lint && pnpm test` passed. That was 851 tests in 41 packages, 0 complexity violations and 32 advisory warnings, the existing baseline.

**What the implementation decided:**

- **Binding restriction, not a general reading of Graph.** A supported OutgoingTransition does two things:
  - It leaves the whole enclosing root scope of its source: the root Journey occurrence, or the unowned root CompositeState occurrence.
  - It activates `toEntry` as a fresh root Journey occurrence, with recursive child activation, through `activateRoot`, as InvokingTransition does.

  Unrelated root occurrences are preserved. Sibling work removed with the scope is recorded as `scopeLeft` by the existing replay evidence. Re-entering the departed root Journey (same State, other State or its CompositeState) is explicit re-entry with fresh identities (`continuity: "entered"`).
- **Supported:**
  - Command-backed with `toEntry`, from a root Journey or from inside an owned or unowned root CompositeState (one or several children).
  - Guarded, alone or in a ConditionalTransitionSet with a Transition from the same State. Scenario-scoped eligibility comes from Stage 7; extension search stays structural (D19).
  - With an Effect.
- **Unsupported (`supported: false`, visible as a candidate, reason names the edge and occurrence):**
  - EntrySelector.
  - Commandless.
  - A source inside an active invoked Journey, which would be cancellation.
  - A destination Journey that already has any occurrence other than the departing root Journey occurrence: a nested child, a sibling, another root or an invoked occurrence.
- **Denied:** a departure that would remove a suspended invocation source is denied by the invocation's `ScopeConstraint` and marked unsupported by `protectSuspended`.
- **Rejected at replay:** a destination with a different `(Persona, Touchpoint)`, or none, by the existing `assertSessionAssignment` / `assignmentFor`.
- **D10:**
  - **Before application:** the rule refuses departures from inside an invocation. Its footprint names the whole root scope plus the invocation subtree, so `protectSuspended` and the scope constraint catch indirect removal.
  - **After application:** `kernel.apply` runs a central `assertInvocationsPreserved` for every movement. For each active invocation it checks:
    - Its identity, Journey, origin and `active` status are kept, or it was legitimately completed. That means the movement took a declared local Transition of the invoked Journey from the invoked occurrence's current vertex to one of that Journey's own exits, directly or as a parent exit continuation, as `walk.ts` `returnedInvocation` defines (exported, so there is one definition). The candidate's claimed target alone is not enough, so an OutgoingTransition never completes an invocation.
    - Its retained source keeps its occurrence id, Journey, vertex occurrence and `active` status.
    - Violations fail as `unsupported-feature`.
  - **No fixpoint closure:** a configuration holds at most one active invocation, because invoking from inside one is unsupported and its constraint denies everything outside it. So the invocation subtree is the complete closure, and no recursive cancellation machinery exists.
- **Execution:**
  - The shared `entry-transition` instruction and `lowerEntryTransition` lower the actual Command, its source State, the destination entry State, the source-specific materialization (per actual source) and the effects.
  - A destination reached by movement is never opened, even when its entry is bound.
  - The discovered-materialization writer still excludes OutgoingTransition: discovery has no source-State provenance, and declared materializations are enough.
- **Files:** all production changes are in `packages/journey-model-ujg/src/`:
  - `semantics/rules/outgoing.ts` is new.
  - `kernel.ts` registers the rule and adds the D10 check.
  - `rules/discovery.ts` loses the OutgoingTransition stub.
  - The diff audit found two duplications, each fixed by sharing one source:
    - `candidates.ts` gains `entryCandidates`, shared by the outgoing and invocation rules instead of a copied candidate builder;
    - `walk.ts` exports `returnedInvocation`, which the review correction below strengthened.

  `CandidateRule` keeps `"entry-transition"`. No package outside `journey-model-ujg` changed in production, and no new public export, instruction kind or complexity-baseline entry was added.
- **Replaced tests (ground rule 4, as named; approved with the Stage 9 acceptance):**
  - `invocation.test.ts`: the `urn:out:escape` reason and walk error now name invocation cancellation.
  - `journey-focus/test/invocations.test.ts`: `urn:out:leave` is commandless, so it stays an unrelated unsupported move.
- **Tests:**
  - **`outgoing.test.ts`**, on the `outgoing-navigation.yamlld` fixture and the Stage 6a invocation fixture, using in-test edits only:
    - supported topologies with exact before/after configurations;
    - re-entry;
    - unowned root scope and `scopeLeft`;
    - unsupported variants (EntrySelector; commandless; a destination already present as a nested child, an unowned-frame sibling or another root): each through its candidate (`supported: false`, reason naming edge and occurrence), `denialFor` and `kernel.apply`. Of these, only the commandless variant is also refused through replay;
    - required-continuation precedence;
    - the guarded branch;
    - lowering with source-specific materializations, Command observation, Effect, and no destination opening;
    - session assignment, through replay only (the kernel has no session knowledge);
    - D10 before application: the four departures from inside an invocation (to another Journey, to the invoked Journey, to the same State, and from a nested CompositeState) through candidate and `kernel.apply`, and the departure beside a suspended source through its `constraint` denial. Replay refusal is tested for one of each kind, `urn:out:escape` and `urn:out:footer-leave`;
    - D10 after application, as kernel checks (replay accepts only current supported candidates, so it cannot reach them). This uses a deliberately faulty rule with forced support and a source-only footprint. Its `apply` demonstrably runs, and the central invariant rejects it, including when its OutgoingTransition candidate claims the invoked Journey's own exit as target. Positive controls: the real Transition and exit-continuation returns, which keep the exact retained source.
  - **`journey-focus/test/search.test.ts`:** structural `findPath` across supported, guarded and unsupported OutgoingTransitions.
  - **`ujg-ed-execution.test.ts`:** simulated frontend, one opening, wrong destination fails.
  - **`ujg-ed-browser.test.mts`:** host-managed `runSuite` in real Chromium. `catalog.html` really navigates to `checkout.html` by keyboard activation of the link. There is exactly one `resolveEntry` (`site.catalog`), the checkout State is verified, and a link that stays fails at `urn:state:checkout-page`. The Operability observer's evidence shows the source-specific keyboard materialization `urn:material:checkout` running its declared Tab `MoveStep` and Enter `ActivationStep` on the Checkout transition; both complete in the broken run too, so it fails only at the destination check. The focus suite test and this one share one local `runHostSuite` helper; the focus test's assertions are unchanged.
- **Measured LOC (`git diff --numstat` plus `wc -l` for new files):**

  | Part | Production | Test | Fixtures |
  | :-- | :-- | :-- | :-- |
  | Spec sync | +10/−7 | +53/−9 | +150/−89 |
  | Stage 9 | +116/−37 (net +79) | +488/−36 | +115 |

  The Stage 9 production additions break down as:
  - `outgoing.ts` +52;
  - `kernel.ts` +36/−3;
  - `candidates.ts` +20/−1;
  - `invocation.ts` refactor +5/−18;
  - `walk.ts` +2/−1;
  - `discovery.ts` +1/−14.
- **Verification:**
  - `node scripts/complexity.mjs --warnings`: 0 violations, 32 advisory warnings (unchanged; none in changed files).
  - `pnpm build && pnpm typecheck && pnpm lint && pnpm test`: passed (863 tests in 41 packages).
  - `pnpm --filter @openuji/journey-host run test:browser`: passed in real Chromium (22/22).
- **Review correction (`6652ce4`, after the architectural acceptance of `b112331`):**
  - **Defect:** `returnedInvocation` accepted a completion on the candidate's claimed target alone. A faulty OutgoingTransition candidate retargeted to the invoked Journey's own exit (`urn:x:dialog-closed`) therefore passed the central D10 check.
  - **Fix:** completion now also requires the candidate's edge to be a declared local Transition of the invoked Journey, from the invoked occurrence's current vertex to one of that Journey's exits, with the claimed target equal to that exit. The one shared predicate serves both `resolveMove` and the kernel check; no new validation code. The D10 message names the requirement: `would end invocation … without a declared Transition to one of its own JourneyExits`.
  - **Tests:** the retargeted faulty candidate is now rejected by the central invariant after its `apply` runs; the real Transition and exit-continuation returns still pass. The Chromium acceptance test asserts the Operability decision and action evidence. The coverage statements above now separate candidate and `apply` checks from replay.
  - **Measured LOC (`git diff --numstat` against `b112331`):** production +18/−6 (`walk.ts` +16/−4, `kernel.ts` +2/−2); test +29/−15 (`outgoing.test.ts` +6/−9, `ujg-ed-browser.test.mts` +23/−6); fixtures 0; documentation: this entry and eight corrected statements in this section.
  - **Verification:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test` passed (863 tests in 41 packages, as before); complexity 0 violations and the same 32 advisory warnings; `test:browser` passed in real Chromium (22/22).

- **Acceptance:** the maintainer accepted Stage 9 architecturally at `b112331` and the review correction at `6652ce4`. Approved with it:
  - the implementation deviations: the OutgoingTransition departure restriction (see Deviations), and the production files touched beyond the implementation plan's unchanged list (`candidates.ts` `entryCandidates`, the `invocation.ts` refactor onto it, the `walk.ts` `returnedInvocation` export);
  - all three test replacements: `conditions.test.ts` (spec synchronization), `invocation.test.ts` and `journey-focus/test/invocations.test.ts`.

  Final CI on `6652ce4` passed every step, including build, typecheck, lint, test and the browser suites of the report renderer, the Playwright executor, the UX observer and the host UJG ED execution ([run 48307836803](https://github.com/openuji/journey-mesh/actions/runs/48307836803)). Stage 9 is complete.

## Deviations and implementation notes

These are choices the implementation made where the plan was open, or where it departs from the spec draft. Each is in the code and its tests.

| Topic                                                   | What the implementation does                                                                             | Why                                                                                                                                                                     |
| :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Materialization uniqueness                              | One per transition, direction, input modality and source State                                           | Pinned Operability rule 2 allows one per transition; the execution model selects by modality, and a CompositionTransition listed by several States needs one per source |
| Focus after a dialog closes                             | Planned as a plan check (6b)                                                                             | Pinned Operability rule 8 already defines focus after a keyboard materialization of an invocation return; the spec is an editor's draft and can change                  |
| Unowned root CompositeStates                            | Independent arrival can open a CompositeState that no Journey owns                                       | Every RC4 document is built this way, so the migration needs it                                                                                                         |
| `arrive` proposal step                                  | Added to A1's `ProposedStep`                                                                             | A continuation Step's arrival checkpoint must belong to that Step for RC4 parity                                                                                        |
| Frame opening for nested bob Steps                      | Opens the outer `urn:entry:bob-remote-share` with `entryOpening`                                         | The outermost bound frame is the physical opening; listed in `migration.json` (removed in Stage 6)                                                                      |
| Composition-only sources (historical, superseded in 5a) | Quiescent unless a choice selects a CompositionTransition                                                | Original persistent-header workaround; remove it and `executionChoices` under A2                                                                                        |
| Presence event                                          | State observations use journey-mesh's presence-event IRIs                                                | The pinned ED defines no standard presence event                                                                                                                        |
| Scenario IRIs in fixtures                               | The `collective-own` and compiler test Scenarios keep their Phase IRIs (`urn:phase:setup`)               | Each Phase held exactly one Step, so the one-to-one rename keeps `excludedPhaseIds` meaning the same                                                                    |
| Generator scripts                                       | The scripts that produced `terms.ts`, the migration corpus and the executable fixtures are not committed | Their outputs are committed and reviewed as files                                                                                                                       |
| OutgoingTransition departure | Leaves the whole enclosing root scope and activates the destination entry as a fresh root occurrence | Stage 9 binding restriction, not a general reading of Graph: it keeps the occurrence tree consistent where Graph leaves retention of an existing destination open |

## Out of scope

- New Scenario vocabulary or any UJG specification change.
- General goal-directed search toward the next Scenario Step, search at run time, exhaustive interleavings, runtime alternatives and domain-effect inference.
- Granular traversal control via configuration, including explicit path scripts, edge selection/exclusion and entry overrides. No independent public policy extension point, global policy registry, universal walk engine, policy lifecycle or arbitrary resolver options. Named resolver-owned policy functions are in scope.
- Dynamic condition evaluation or an expression language; Condition-aware extension resolution or cross-item Condition-context transfer (deferred until a concrete objective cannot be served by structural exploration and journey composition).
- StateCollection, EntrySelector and retained-occurrence arrival. OutgoingTransition is in scope only as Stage 9 describes; its remaining variants stay deferred, and the discovered-materialization writer does not write OutgoingTransitions (discovery has no source-State provenance). Guarded and Effect-bearing InvokingTransitions are valid ED but not executed. InvokingTransition is in scope only as Stage 6a describes; cancellation and nesting wait for a concrete path.
- Proving a check for every path or interleaving; moving other occurrences while an invocation runs; resetting application data between proposals.
- Changes to existing observers; check kinds beyond the reference focus check; following a person through the model in manual mode.
- A Scenario spanning touchpoints that need different executors in one journey item; renaming `phaseId`; replacing the renderer; a full coverage interpreter.

## Open questions

Resolved during implementation:
- **Reference focus extension placement:** shipped as a dedicated workspace package `@openuji/journey-focus` (`./extension` and `./observer` entries, with layer and runtime rules enforced by `scripts/lint.mjs`).
- **Default Scenario progression strategy:** shipped as `occurrence-once` (with occurrence-local non-backtracking for `AdjacentTransition` added in Stage 8b).

Remaining post-merge questions:
- How should reports show check results: through the observer's evidence and a report interpreter, or a generic check section?
- Can the Appium executors report focus reliably? Each executor's observation contract needs its own check observer.
- How do executors activate Commands in keyboard mode? That is executor configuration.
- Can journey-mesh follow a person through the model in manual mode and apply checks?

## What comes after

1. Bounded resolution toward the next Step; alternative resolver strategies without transition selection in Scenarios or configuration.
2. OutgoingTransition variants beyond Stage 9 and discovered OutgoingTransition materializations with source-State provenance, retained-occurrence arrival, invocation cancellation and nesting, guarded and Effect-bearing InvokingTransition execution, StateCollection and EntrySelector.
3. Runtime alternatives and actual condition evaluation; deterministic replay of recorded choices. Consider Condition-aware extension resolution only if a concrete use case demonstrates the limits of structural path enumeration and composed Scenario setup.
4. `phaseId` replaced by Scenario-path matching; richer observation evidence.
5. A coverage interpreter over actual execution evidence; authoring-time Scenario suggestions reviewed by a person.
