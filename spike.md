# Architectural Spike — Intent-driven Journey Resolution

## 1. Purpose

Investigate whether Journey Mesh can substantially simplify its semantic resolution architecture by replacing automatic progression of co-present Journeys with explicit, intention-driven progression.

The spike must establish whether existing architectural complexity originates from:

- Inherent UJG Graph semantics.
- Insufficient information about the intended experience.
- Artificial progression and scheduling obligations.
- Path-centric resolution and continuation.
- Unnecessary runtime representations.

This is an experimental investigation, not an approved production refactoring.

## 2. Background

The current Scenario resolver uses two default policies:

- `occurrenceOnce`: selects optional progression at individual State occurrences.
- `roundRobin`: orders selected progression across co-present Journey occurrences.

These policies introduce progression obligations that are not necessarily derived from user intention.

Consequently, the implementation must handle scheduling conflicts, movement footprints, previously decided occurrences, immediate reverse crossings, cycle detection and quiescent completion.

The architectural concern is that these mechanisms may solve problems introduced by the resolution policy itself rather than problems inherent to UJG.

### Fundamental distinction

- Co-presence is not intention.
- Availability is not obligation.
- Eligibility is not selection.
- A Transition represents possible progression, not work that must be performed.
- Completion of an experience is not necessarily exhaustion of available Graph movements.

## 3. References and baseline

Use Journey Mesh commit `21d869e` as the comparison baseline.

Repository: [Journey Mesh — UJG integration](https://github.com/openuji/journey-mesh/tree/refactor/ujg-integration)

The relevant UJG specification revision is `f5753905b1670fea667caded85dd304668841b4c`.

Normative references:

- [UJG Graph](https://github.com/openuji/spec-ujg/blob/f5753905b1670fea667caded85dd304668841b4c/specs/ed/graph/index.md)
- [UJG Scenario](https://github.com/openuji/spec-ujg/blob/f5753905b1670fea667caded85dd304668841b4c/specs/ed/modules/scenario/index.md)
- [UJG Conditions](https://github.com/openuji/spec-ujg/blob/f5753905b1670fea667caded85dd304668841b4c/specs/ed/modules/condition/index.md)

Verify the current repository state before beginning. Do not modify or interfere with ongoing Stage 3B implementation.

## 4. Hypotheses

### H1 — Co-presence does not require scheduling

An intended experience can progress through explicitly selected semantic relationships without scheduling all co-present Journeys.

### H2 — Selection substantially simplifies resolution

Resolving one intended progression requires less machinery than selecting and coordinating work across all active State occurrences.

### H3 — Completion is independent of quiescence

An intended experience can complete successfully while unrelated, authorized outgoing Transitions remain available.

### H4 — Acquisition is deferred resolution

Missing concrete information can be obtained as part of establishing a selected semantic relationship, rather than through an exceptional path-level acquisition mechanism.

### H5 — Existing Graph semantics may be sufficient

Much of the desired simplification may be achievable without replacing the existing Graph configuration and lifecycle implementation.

Each hypothesis must be independently assessed. Failure to demonstrate one hypothesis must not invalidate the investigation of the others.

## 5. Scope and constraints

The spike SHALL:

- Reuse the current Graph implementation initially.
- Introduce the smallest experimental resolver necessary to investigate the hypotheses.
- Use existing UJG definitions and terminology.
- Preserve independent semantic authorization and validation.
- Use existing fixtures where possible and introduce small synthetic fixtures where necessary.
- Distinguish normative UJG requirements from Journey Mesh implementation policies.

The spike SHALL NOT:

- Redesign the entire Graph kernel.
- Introduce a new production Node–Reference–Frame engine.
- Introduce a general-purpose intention language.
- Introduce an AI-based planner or natural-language interpreter.
- Implement a comprehensive graph-search engine.
- Change the UJG specification.
- Modify the runner, host or executor architecture.
- Change existing production behavior merely to make the experiment pass.
- Remove existing production modules before their responsibilities have been evaluated.

Use an isolated branch or worktree. Prefer test-local experimental code and minimal adapters over production changes.

## 6. Semantic selection

Investigate whether existing UJG concepts provide sufficient information for meaningful progression.

In particular, examine:

| Concept         | Role                                  |
| --------------- | ------------------------------------- |
| Scenario        | Intended sequence of experiences      |
| Step            | Intended subject and circumstances    |
| Command         | Identity of an intentional invocation |
| Condition       | Transition eligibility                |
| StateCollection | Concrete subject selection            |
| Effect          | Expected consequence                  |

A Command may identify an intentional invocation, but it does not necessarily describe a complete higher-level objective.

Do not assume that Scenario Conditions, Command availability or a uniquely available Transition automatically establish an obligation to perform that Transition.

Where existing information is insufficient, supply the missing selection through a minimal experimental resolver input.

Do not introduce new standardized vocabulary during the spike.

## 7. Experimental resolution contract

Investigate the smallest possible contract equivalent to:

```typescript
resolve(model, configuration, selection);
```

The result should distinguish:

- A selected, authorized progression.
- Missing concrete information.
- Ambiguous selection.
- Invalid or impossible progression.
- Fulfillment of the intended experience.

These are conceptual outcomes, not mandated TypeScript types.

The experimental resolver should select one relevant progression at a time and allow the Graph to establish its consequences.

It should not manufacture obligations for unrelated State occurrences.

Distinguish between:

1. Intentional user actions.
2. Necessary semantic consequences of those actions.
3. Observations that establish missing concrete information.

Only the first requires user-action selection. Required Graph continuations must retain their existing semantic meaning.

## 8. Experimental cases

### Case A — Co-present Journeys without joint progression

Reuse the existing `schedule.yamlld` fixture.

Select progression in Journey A only.

Expected:

- A progresses as selected.
- B and C remain unaffected unless the selected movement has explicit consequences for them.
- No round-robin scheduling is necessary.
- Available movements in B do not constitute unfinished work.

Repeat with B selected instead.

### Case B — Leaving a composite experience

Use the existing scope-leaving transition in the scheduling fixture.

Select the action that leaves the page.

Expected:

- The selected transition and its required exit continuation are performed.
- The enclosing scope is left according to Graph semantics.
- Other child Journeys are not progressed before departure merely because they offer movements.
- No artificial scheduling conflict occurs.

### Case C — Cross-Journey composition

Select a CompositionTransition that changes a sibling Journey.

Expected:

- The source occurrence is retained.
- The destination Journey changes according to UJG.
- Other child Journeys remain unaffected.
- The destination does not independently progress unless selected.
- No scheduling between source and destination is necessary.

Also verify selection of an already-current destination.

### Case D — Experience without interaction

Establish a CompositeState containing several eligible outgoing Transitions.

Specify an observation-only experience.

Expected:

- The intended subject can be experienced and observed.
- No optional user action is performed.
- Completion is not dependent on the absence of available movements.

Required semantic obligations must not be silently ignored.

### Case E — File–menu–form

Reuse `rename-files.yamlld`.

Establish an intended experience involving a specific file, its Rename command and the intended form outcome.

Expected:

- Only relevant progression is selected.
- Concrete file and menu member identity is preserved.
- EntrySelector semantics remain valid.
- Invocation and return retain the correct occurrence.
- Unrelated commands are not performed.

Extend the fixture with additional legal but unrelated affordances, such as Preview, Download or Search.

The original, sufficiently specified rename experience must remain unchanged in its selected semantic progression.

### Case F — Intentional repetition

Express an experience that deliberately revisits a State or invokes the same Command more than once.

Expected:

- Repetition is permitted when required by the intended experience.
- Previously visited States do not automatically constitute an error.
- Resolution remains bounded and terminates according to the supplied objective.

Distinguish legitimate repetition from non-progressing resolution.

### Case G — Insufficient intention

Construct two materially different experiences with identical Graph structure, Scenario subject and Conditions.

Expected:

- The resolver does not invent a preference.
- Insufficient selection is reported explicitly.
- No arbitrary alphabetical, serialization-based or round-robin choice is used.

Determine the minimum additional information needed to distinguish the experiences.

### Case H — Conditional alternatives

Use a Command associated with alternative guarded Transitions.

Expected:

- The intended Command is distinguished from the circumstances determining its eligible Transition.
- Applicable ConditionalTransitionSet semantics remain preserved.
- An unrelated eligible Command is not selected merely because its Condition holds.
- Missing or contradictory relevant circumstances are reported.

### Case I — Deferred concrete realization

Investigate a selected relationship whose concrete destination cannot be established from the available information.

Use synthetic recognition evidence; physical executor integration is out of scope.

Expected:

- Missing information is associated with the selected relationship or its prerequisite.
- Evidence is obtained only where needed for the intended progression.
- Concrete identity and semantic authorization are independently validated.
- Unrelated unresolved relationships do not force acquisition.

Investigate whether the local operation can continue from its established context without reconstructing the preceding path.

If the current Graph or replay contracts prevent this, identify the exact dependency rather than introducing a replacement acquisition architecture.

### Case J — Nontrivial resolution

Demonstrate at least one experience where the input specifies an objective or Command but does not enumerate every intermediate Transition.

The resolver should establish necessary intermediate progression.

This case prevents the experiment from demonstrating only that an explicitly authored path can be replayed.

Where several materially different paths remain possible, report ambiguity rather than silently choosing the shortest path.

## 9. Architectural invariants

The experimental implementation must preserve:

- Authored Graph authority.
- Scoped concrete member identity.
- CompositeState entry and child Journey semantics.
- CompositionTransition source retention.
- Invocation suspension, completion and cancellation.
- Required exit continuations.
- Relevant Condition and ConditionalTransitionSet semantics.
- Separation of expected structure from observed evidence.
- Independent validation of resolver decisions.
- Separation of semantic resolution from physical interaction.

A selected movement may have consequences outside its originating State or Journey. The experiment must not confuse intention-driven selection with purely local effects.

## 10. Investigation of existing abstractions

Evaluate the following mechanisms against the experimental cases.

| Abstraction or mechanism       | Question                                                         |
| ------------------------------ | ---------------------------------------------------------------- |
| `occurrenceOnce`               | Is this necessary outside automatic exploration?                 |
| `roundRobin`                   | Does intention-driven progression require it?                    |
| `Progression` and `Scheduling` | Are two independent policy interfaces justified?                 |
| `Footprint`                    | Which remaining consumers genuinely require it?                  |
| Incoming-crossing history      | Is it necessary for selected progression?                        |
| Resolution cycle detection     | Which responsibilities remain with explicit completion criteria? |
| Quiescent endpoint             | Does it represent meaningful experience completion?              |
| `GraphCandidate`               | Can relationships be selected on demand?                         |
| `Evaluation`                   | Must every active occurrence be evaluated?                       |
| `Configuration`                | Does it already provide sufficient composition?                  |
| `Frontier`                     | Can it become a local evidence requirement?                      |
| `ResolutionHistory`            | Can validated continuation avoid prefix reconciliation?          |
| `PathProposal`                 | Is a complete path a necessary resolver output?                  |
| `SemanticKernel`               | Which responsibilities justify this additional abstraction?      |

Classify each mechanism as:

- Semantically necessary.
- Necessary for a particular exploration policy.
- Necessary because of the current integration contract.
- Potentially redundant.
- Inconclusive.

Do not recommend deletion solely because a mechanism is not used by a small experimental fixture. Inspect its actual consumers and invariants.

## 11. Experimental method

### Phase 1 — Baseline characterization

Run the relevant existing tests and document the current behavior.

Identify:

- Progression and scheduling dependencies.
- Candidate evaluation responsibilities.
- Completion criteria.
- Relevant replay restrictions.
- Existing acquisition and continuation contracts.

### Phase 2 — Intent-driven resolver

Implement the minimum experimental selection mechanism using the existing Graph.

Demonstrate Cases A–H and J.

The existing full-path proposal and replay contract may be retained temporarily. This phase isolates the effect of removing artificial progression obligations from the effect of changing the integration architecture.

### Phase 3 — Deferred realization investigation

Investigate Case I separately.

Determine whether incremental continuation can reuse an established Configuration or whether existing contracts require complete re-resolution.

Use a minimal experimental adapter if necessary. Do not rewrite the host or compiler.

### Phase 4 — Comparative assessment

Compare the existing and experimental approaches.

Identify which complexity disappeared, which remained necessary, which was merely moved elsewhere and which new complexity was introduced.

## 12. Measurement

Report the following where measurable:

| Metric                              | Baseline | Experimental |
| ----------------------------------- | -------- | ------------ |
| Optional movements performed        |          |              |
| Unrelated movements performed       |          |              |
| Candidate evaluations               |          |              |
| Lifecycle calculations              |          |              |
| Scheduling decisions                |          |              |
| Scheduling conflict checks          |          |              |
| Semantic replay operations          |          |              |
| Whole-path re-resolution operations |          |              |
| Runtime representations involved    |          |              |
| Resolver and supporting LOC         |          |              |

Distinguish actual measurements from projected simplifications.

Do not compare the LOC of a limited prototype directly with a complete production implementation without explaining the difference in supported functionality.

The objective is architectural simplification, not an arbitrary LOC reduction.

## 13. Acceptance criteria

The spike is successful as an investigation if it produces reproducible evidence for or against the hypotheses.

The proposed approach is supported if:

- Co-present Journeys can remain active without acquiring artificial progression obligations.
- Explicitly selected progression requires no generic scheduling.
- An intended experience can finish with unrelated movements still available.
- Adding unrelated affordances does not change an adequately specified experience.
- Existing Graph lifecycle semantics remain independently validated.
- At least one nontrivial experience can be resolved without manually listing every Transition.
- Deferred realization demonstrates a credible path toward incremental continuation.
- The approach reduces or eliminates responsibilities rather than hiding them in another abstraction.

A negative result is acceptable. The agent must not force the proposed architecture to succeed.

## 14. Deliverables

Produce:

1. Minimal experimental implementation and automated tests.
2. A documented comparison against the baseline.
3. Evidence supporting or rejecting each hypothesis.
4. An inventory of potentially removable or refactorable abstractions, including their remaining consumers.
5. A description of semantic gaps and limitations.
6. A recommendation for the next architectural step.

The final report should answer:

- Is the current complexity inherent to UJG or introduced by Journey Mesh's policies?
- Can the existing Graph support intention-driven resolution without fundamental restructuring?
- Is a new Node or Frame abstraction actually necessary?
- What minimum information must an intended experience provide?
- Can acquisition become local deferred realization?
- Which changes would deliver the greatest simplification at the lowest architectural cost?

## 15. Decision gate

Recommend one of the following outcomes, supported by experimental evidence:

**A. Retain Graph and simplify the resolver.**

The main complexity originates from artificial progression and scheduling.

**B. Retain Graph and replace path-centric integration.**

Intent-driven resolution is viable, but acquisition and continuation require a different integration contract.

**C. Investigate compositional Node and Frame representations.**

The existing Graph runtime representation itself demonstrably introduces unnecessary complexity.

**D. Retain the current architecture.**

The proposed approach fails to preserve necessary semantics or introduces equivalent or greater complexity elsewhere.

Do not initiate production refactoring as part of this spike.

## 16. Guiding principle

Model what the user intends to experience, not everything the application permits the user to experience.

The purpose of the spike is to determine how much architecture Journey Mesh actually needs once that distinction is respected.
