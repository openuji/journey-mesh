# Stage 3B — Incremental concrete preparation and scoped execution

## 1. Baseline and assignment

Repository: `openuji/journey-mesh`

Branch: `refactor/ujg-integration`

Accepted Stage 3A baseline:
`c322a123517e21bc7b9edb3934e9666a73fda0ec`

Pinned UJG specification:
`f5753905b1670fea667caded85dd304668841b4c`

Verify the current repository state.

Stage 3A architecture is accepted. Do not reopen its architectural consolidation.

The objective of Stage 3B is to integrate runtime-dependent concrete structures into the existing resolution, materialisation and execution architecture.

Prepare a focused implementation plan for review before modifying production code.

## 2. Reference use case

Create a small browser-based acceptance application and an authored UJG model supporting:

- A collection of files supplied by fixture configuration.
- Selection of a particular file.
- Opening that file's options menu.
- Menu options supplied by the application and not known before opening the menu.
- Selection of Rename through a Scenario ObservableCondition.
- Invocation of a rename dialog.
- Submission and cancellation.
- Escape-based cancellation through the applicable input modality.
- Return to the exact originating file member.

Use multiple files with repeated menu option identities in different enclosing member scopes.

The same authored Graph must support different application layouts and different fixture-provided file members.

Do not encode individual fixture files as separate authored Graph States or fixture-specific Scenarios.

Begin with Playwright. Native implementation is not an acceptance requirement for this stage.

## 3. Preserve existing domain responsibilities

Graph owns:

- Structural topology.
- Candidate movements and authorization.
- Concrete occurrence identity.
- Containment and lifecycle.
- Entry and exit relationships.

Representation owns validated concrete structure and recognition information.

Observability owns locator interpretation and recognition qualification.

Condition owns condition semantics.

The resolver owns experience objectives, proposes paths and identifies missing information.

The planner coordinates these domains and independently replays proposed movements.

Lowering translates resolved semantic instructions into execution requirements.

The host coordinates preparation and publication.

Executor-side providers acquire physical information and derive interactions.

Interaction policies determine intended physical behavior independently of observed success.

The runner executes completed operations and coordinates independent verification.

The existing CheckProvider and observer architecture remains authoritative for experience checks.

Do not create a second compiler, Graph kernel, resolver engine, execution model or runner.

## 4. Reuse the existing concrete architecture

Inspect and reuse:

- `model-ujg/src/representation.ts`
- `model-ujg/src/graph/concrete.ts`
- `model-ujg/src/graph/position.ts`
- `model-ujg/src/graph/arrivals.ts`
- `model-ujg/src/planner/kernel.ts`
- `model-ujg/src/planner/members.ts`
- `model-ujg/src/planner/recognition.ts`
- `model-ujg/src/planner/replay.ts`
- Existing Scenario and custom resolver implementations.

The current representation already distinguishes:

- Concrete members.
- Expected movements.
- Arrival members.
- Selected entries.
- Recognition and locator qualification.
- Disagreements between expected and observed structure.

Extend these existing concepts only where required.

Do not introduce a parallel concrete object graph, scope hierarchy or member identity scheme.

Graph must remain independent of Observability, locator matching, fixtures, policies and platform APIs.

## 5. Incremental semantic resolution

Extend the existing resolution boundary to distinguish:

- A resolved, independently authorized path segment.
- A requirement for missing concrete information.
- A completed experience path.
- An invalid, ambiguous, unsupported or unreachable experience.

The resolver must remain independent of physical discovery.

It may identify information required to continue resolution but must not call executors.

Missing information must be represented explicitly, not inferred by parsing exception messages.

Preserve a single authoritative resolution history.

The existing independent replay mechanism must authorize every proposed movement.

Do not execute hypothetical candidates that are merely structurally possible.

For incremental continuation, preserve the current configuration, lifecycle state, invocation ancestry, unresolved objectives and provenance.

The implementation plan must explain how incremental resolution reuses existing resolver, planner and replay logic rather than duplicating it.

Do not repeatedly resolve and physically execute the entire path from its beginning.

If semantic replay of an already established prefix is necessary, it must be pure and must not redispatch physical input. Measure its cost.

## 6. Acquisition at a concrete frontier

Concrete information must be acquired only when required to continue the selected experience.

For example:

1. Fixture information establishes the available file members.
2. The resolver identifies the required file.
3. The existing preparation mechanism derives and performs the authorized movement opening its options menu.
4. The provider recognizes the menu's concrete members in the current enclosing file scope.
5. The model binding validates the returned information.
6. The resolver identifies the uniquely qualifying Rename member.
7. Resolution and preparation continue.

A distinction is required between:

- A collection not yet encountered.
- An encountered but unrecognized collection.
- An incompletely recognized collection.
- A recognized empty collection.
- A recognized collection with no qualifying member.
- A recognized collection with multiple qualifying members.

Missing information is not equivalent to absence.

If an authorized entry exposes a previously unknown collection, recognize the actual arrival before any dependent movement is executed.

Where an entry or movement cannot be authorized without knowing its concrete destination, do not bypass authorization. The plan must explicitly describe how such a dependency can be resolved, or report it as unsupported.

Do not introduce hidden bootstrap, login, menu-opening or exploratory navigation mechanisms.

Do not perform arbitrary UI traversal to discover the application.

## 7. Fixture information and resolver configuration

Keep fixture-provided structure separate from recognized application structure.

Fixture providers establish expected members and other concrete information known from fixture preparation.

The resolver configuration identifies which concrete member the experience requires.

Use the established Journey-specific resolver options:

```yaml
resolver:
  use: scenario
  options:
    members:
      "urn:collection:files": "urn:locator:notes-file"
```

The example illustrates the existing StateCollection IRI to locator IRI mapping.

Custom resolvers must be able to consume the same representation and member-requirement capabilities.

Do not pass executor policy configuration into resolvers.

Do not introduce fixture-specific Scenario variants.

An expected fixture member that is absent from actual recognition is a disagreement requiring an explicit diagnostic, not permission to change the fixture expectation.

Keep structure-relevant fixture inputs within the existing compatibility mechanism.

## 8. Application-provided concrete structure

Extend the existing executor-side materialisation provider mechanism to acquire required concrete structure.

Use existing recognition and locator interpretation wherever possible.

The acquisition result must carry enough information to establish:

- Collection identity.
- Enclosing concrete scope.
- Stable member keys.
- Required locator qualification.
- Concrete member locator representation.
- Recognition completeness where it can be established.

Provider results are information about the application, not authoritative Graph relationships.

The model binding validates their relationship to the authored Graph and Observability model.

A provider must not create new Graph transitions, authorize movements or select the experience objective.

Do not introduce a generic discovery framework.

Reuse the existing Playwright recognition implementation and plugin configuration.

## 9. ObservableCondition and EntrySelector

Use the existing ObservableCondition semantics to select a qualifying member according to Scenario intent.

For the Rename use case, the Scenario identifies the desired semantic option through its existing Condition reference.

Recognition determines which actual menu member satisfies that condition.

Do not add another Scenario selection property.

EntrySelector resolution must distinguish structurally permitted entries from established destinations.

The resolver selects an established destination using validated concrete information.

Graph independently authorizes the selection.

A successful physical interaction must not be used retrospectively to authorize an otherwise unresolved EntrySelector destination.

Preserve existing behavior for unknown, empty and ambiguous entry choices.

## 10. Concrete identity and scoped return

Preserve the distinction between:

- Authored State identity.
- Concrete member identity.
- Concrete member scope.
- Runtime State occurrence identity.

A member key is not globally unique.

For example, Rename in the menu of file A and Rename in the menu of file B are different concrete members, even when both use the same local member key.

Use the existing concrete scope and Graph lifecycle mechanisms.

The return from an invocation must reach the exact suspended occurrence, including its enclosing member context.

Do not reconstruct return identity from a matching label, global locator or State IRI.

Handle repeated invocation, cancellation, reopening and independent openings without leaking stale occurrence identity.

Concrete identity must survive serialization, preparation, independent compilation, replay, lowering and verification.

## 11. Concrete lowering and verification

Remove the current lowering limitation that rejects concrete member execution.

Use the existing scoped semantic instructions to derive concrete execution requirements.

Lowering must not perform recognition, choose a member or invent a new Graph relationship.

Resolve concrete State observations and Command targets through the appropriate scoped member representation.

Use existing locator context semantics where applicable.

Materialisation matching must distinguish relevant concrete source and destination contexts using the existing UJG endpoint locator properties.

The canonical materialisation and its fallbacks must correspond to the same resolved movement context.

Verify concrete source, physical starting requirements, interaction steps, destination and lifecycle consequences independently.

A globally matching locator or a uniquely visible object is insufficient when scoped occurrence identity is required.

Reuse existing executor observation and CheckProvider mechanisms. Do not create a second scoped verification subsystem.

## 12. Canonical and fallback materialisation

Preserve all Stage 3A behavior.

Canonical interactions are derived from recognized structure and intended interaction policy, independently of whether they work.

Expected physical starting contexts remain independent of actual observed focus.

Fallbacks may support preparation continuation only through the existing authorization boundary.

A fallback must lead to the same intended concrete destination and must not conceal canonical failure.

Unknown or ambiguous structure, unsafe continuation or unresolved interaction intent must stop preparation with an explicit diagnostic.

No preparation-only physical interaction may bypass the existing operation completion and execution boundary.

The existing RequiredMovement type remains distinct from executable operations.

## 13. Form interaction and specification dependency

The reference use case requires form editing.

First determine whether the existing supported producer text-entry mechanism is sufficient for the required interaction.

Do not treat an InputModalityProfile as a complete interaction implementation.

Do not silently expand UJG Operability step semantics to support clearing fields, replacing values, selection, editing or other value-changing interactions.

If the use case requires semantics not currently provided by UJG, document the exact gap and propose a minimal separate specification amendment.

Specification changes require separate approval.

Proceed with the concrete resolution and scoped execution work independently of that amendment.

Submission and cancellation must remain ordinary authored experience movements.

Do not introduce a special form execution mechanism.

## 14. Generated preparation artifact

Retain the existing public workflow:

```sh
journey-mesh materialise mesh.yaml
journey-mesh test mesh.yaml
```

The first command incrementally resolves and prepares the selected experience.

The generated Operability document remains separate from authored UJG.

Populate the existing representation metadata with the validated concrete information needed to reconstruct the prepared experience.

Persist:

- Concrete scoped identities and required locator representations.
- Validated structural and recognition information needed for resolution.
- Resolved path selections, including selected entry destinations.
- Canonical and fallback materialisation associations.
- Existing compatibility and provenance metadata.

Do not persist raw DOM snapshots, credentials or unnecessary runtime observations.

Representation storage is model-binding-owned data, opaque to the host except for generic compatibility and publication responsibilities.

Account for input-mode differences explicitly. Do not silently merge contradictory representations.

The published artifact must be sufficient to reconstruct and independently replay the selected experience without live discovery.

Preserve test-specific ownership, deterministic generation and interrupted-publication safety.

Incomplete preparation must not replace the previous valid generation.

## 15. Normal regression execution

During `journey-mesh test`:

1. Load and validate the generated document and metadata.
2. Supply recorded concrete information to the model binding.
3. Reconstruct the prepared semantic path.
4. Independently replay its movements.
5. Lower to a complete immutable execution plan.
6. Verify compatibility and prepared path identity.
7. Execute and independently verify actual application behavior.

Normal testing must not:

- Invoke materialisation providers.
- Discover additional members to select a different path.
- Adapt resolution to observed behavior.
- Regenerate expectations.
- Substitute an unexpected concrete member.
- Treat the recorded representation as proof that the application actually reached it.

If the application no longer provides the expected member or destination, the test must fail rather than discover an alternative.

Application behavior corrections must remain testable with the identical generated artifact.

## 16. Required acceptance tests

### A. Independent domain tests

Graph tests:

- Concrete member identity.
- Nested scopes with repeated member keys.
- Entry and exit authorization.
- Exact invocation return.
- Repeated and independent openings.

Representation and Observability tests:

- Expected versus recognized members.
- Incomplete, empty and ambiguous recognition.
- Scoped locator qualification.
- Contradictory information.
- Stable concrete identity.

Resolver and planner tests:

- Fixture member objectives.
- ObservableCondition member selection.
- Missing-information requirements.
- Incremental continuation.
- EntrySelector destination establishment.
- Independent replay.
- Custom resolver reuse.

These tests must run without a browser or complete application fixture.

### B. Preparation integration tests

- A long fixed structural prefix before the first unknown collection.
- A fixture-provided file collection.
- An application-provided menu recognized only after opening.
- Nested member contexts.
- Distinct input modes.
- Failure to resolve missing or ambiguous intent.
- Safe handling of failed canonical interaction.
- No repeated physical execution of completed prefixes.
- Failure without publishing incomplete preparation artifacts.

### C. End-to-end acceptance

Using the reference application:

- Select one fixture-provided file.
- Open its options menu.
- Select Rename through ObservableCondition.
- Invoke the dialog.
- Submit a rename using supported text-entry semantics.
- Independently verify the result.
- Cancel in a separate experience.
- Verify Escape behavior where supported.
- Verify exact scoped return.
- Repeat with a different fixture file.
- Repeat with a different supported UI layout without changing the authored Graph.
- Verify identical local member keys in different enclosing scopes do not collide.

### D. Regression integrity

Prepare against a deliberately broken interaction where an authorized fallback permits continuation.

Verify that canonical failure remains recorded.

Fix the application and execute the identical generated artifact.

Verify successful execution without regeneration.

Also change the application so that an expected concrete member is absent or ambiguous.

Verify that regression execution fails rather than resolving a different member.

## 17. Implementation checkpoints

### Checkpoint 1 — Incremental semantic resolution

Implement missing-information reporting and continuation using existing domains.

Demonstrate independent replay and pure domain tests.

No physical discovery framework.

### Checkpoint 2 — Concrete preparation and persistence

Integrate the existing Playwright provider, recognize the required file/menu structures, validate acquired information and persist the concrete representation.

Demonstrate preparation of a nested concrete experience and reconstruction without live discovery.

### Checkpoint 3 — Scoped execution

Complete concrete lowering and endpoint verification.

Demonstrate ordinary invocation, cancellation and exact return using the existing runner and verification architecture.

Complete form editing only within approved interaction semantics.

### Checkpoint 4 — End-to-end acceptance and consolidation

Complete the reference application acceptance tests.

Remove temporary implementation scaffolding.

Verify Stage 3A regression behavior remains intact.

Do not start native executor extension or further application migrations without review.

## 18. Architectural and complexity requirements

Use the accepted Stage 3A implementation as the baseline.

Production LOC at `c322a12`: 29,972 across the existing recursive package source scope.

Report actual changes by package and domain.

Explain why each new production responsibility is needed.

Preserve all existing boundary tests.

Extend them to protect the incremental preparation and concrete execution boundaries.

No generic frameworks, speculative abstractions, application-specific compiler branches or duplicate execution infrastructure.

Do not initiate unrelated consolidation work.

The separately identified ED vocabulary conformance issue and native environment verification blockers are tracked outside this assignment.

## 19. Verification and deliverables

Provide:

- Proposed architecture and responsibility boundaries.
- Concrete acquisition and continuation contracts.
- Explanation of how existing domains and resolver logic are reused.
- Expected production LOC changes and removed responsibilities.
- Independently runnable domain tests.
- Browser-based reference acceptance tests.
- Generated document and metadata examples.
- Measured resolution and replay performance.
- Explicit unsupported cases and environmental blockers.

Run the existing repository gate:

```sh
pnpm build && pnpm typecheck && pnpm lint && pnpm test
```

Run the relevant browser suites and Stage 3A regression tests.

Validate generated Operability documents against the applicable pinned UJG specification.

Stop at each implementation checkpoint for review.

Do not extend the scope merely because additional improvements become apparent.