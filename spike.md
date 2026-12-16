# Minimal semantic state propagation experiment

Start from `refactor/individual-semantic-relationship` at `fee3f255b08f7b7ad3c3de629d3f0f77d2508b10`.

Read AGENTS.md, the architectural invariants, the existing Graph implementation and the findings of `spike/intent-driven-resolution`.

Do not repeat the previous spike. It demonstrated incremental resolution feasibility but failed to demonstrate sufficient architectural simplification.

## Fundamental question

Can one established semantic situation contain sufficient information to resolve its successor, without coordinating multiple authoritative representations?

Investigate the relationship between:

- Configuration;
- concrete structure and recognition;
- Graph evaluation;
- movement application.

Determine what information is essential, what is derivable, and what is currently duplicated.

Do not assume Configuration must remain unchanged. Do not assume it should absorb the entire representation either.

## One executable case

Use the smallest faithful Graph fixture:

1. Experience a file collection containing Report.pdf and Notes.txt.
2. Select Report.pdf.
3. Move it away.
4. Return through a declared Graph relationship to a subsequent occurrence of the collection.
5. Establish that the collection now contains only Notes.txt.
6. Resolve a subsequent relationship using that evidence.

The earlier selection must remain valid. Later evidence must not reinterpret the earlier situation.

Conceptually:

```typescript
A = establish(initial, initialEvidence)

B = resolve(model, A, relationship)

C = establish(B, subsequentEvidence)

D = resolve(model, C, nextRelationship)
```

These are illustrative operations, not prescribed APIs.

Use actual Graph operations wherever possible.

## Constraints

Do not implement:

- a planner or materialisation loop;
- a continuation protocol;
- Scenario or Focus adapters;
- instruction emission;
- host or plugin integration;
- observation scheduling;
- historical evidence management;
- a new Graph engine.

Do not create a comprehensive architecture draft.

Do not simulate the desired result with an unrelated toy implementation.

Work in test-local experimental code where practical. Small isolated changes to the existing semantic functions are permitted if necessary.

If the solution requires substantial reconciliation, duplicated state, or new coordination infrastructure, stop and explain why.

## Required result

Provide:

1. An executable reproduction of the existing concrete evidence limitation.
2. The smallest working semantic propagation example, if one is possible.
3. An explanation of exactly what information each operation consumes and produces.
4. A comparison of authoritative information ownership before and after.
5. Actual code changes and LOC, including the mechanisms that could disappear.
6. A conclusion: does the experiment expose a genuinely simpler foundation, or merely relocate complexity?

Do not proceed to experience-level integration.

Stop after answering the fundamental question.

A negative result is an acceptable outcome. Complexity introduced to make the experiment work is evidence against the hypothesis, not a reason to expand its scope.