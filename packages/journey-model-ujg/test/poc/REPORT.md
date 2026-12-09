# Graph lifecycle as one SemanticDelta: proof of concept

## Review (main session, after the run)

I re-checked the run myself in the worktree:

- `node --import tsx --test test/poc/*.test.ts` gives 65 pass, 0 fail, 1 todo.
- `typecheck:test` is clean.
- `pnpm lint` passes.
- `measure.ts` reproduces every number below.
- `git diff` of `src`, `package.json` and the lockfile is empty.

These claims hold:

- **Parity:** the PoC matches the kernel on all 9797 candidates, including 1293 unsupported, 81 required and 4 constraint denials.
- **Mutation:** all 46 mutants are killed.
- **Grounding:** the validator rejects an internally consistent delta that has no grounding ("removal of an unrelated occurrence" fails with `ungroundedDeparture`).
- **Escape:** Escape derives Cancel's delta.
- **Sign out:** Sign out derives cancellation without a return.
- **Spec citations:** the cited spec lines say what the report claims (`specs/ed/graph/index.md` 219, 341–371, 405).

**The verdict needs one correction.** The structural criterion compared unequal scope. The gate asked for a dependency structure "smaller than the current code". But the current 465 lines implement only Stage 9. They have no cancellation, no propagation, no deferred-continuation discard, and no grounded validator. Both PoC forms implement all of these. So the "fail" in that row says nothing about adding Stage 9a to the current rules. That flaw is in the gate as I wrote it, not in the agent's work.

What remains robust:

- **The declarative runtime is rejected.** Against the typed form it is +111 lines, has 4 more invocation-origin readers and a larger graph, and runs about 13× slower, for the same semantics.
- **The typed lifecycle delta is the better shape for Stage 9a.** In the current code, cancellation would have to be taught to six places that must agree:
  - `outgoing.ts` `unsupportedReason`, `enclosing`, `departingJourneys` and `apply`;
  - `kernel.ts` `invocationBreach`;
  - `protectSuspended`.

  `protectSuspended` currently marks unsupported every movement whose footprint writes a suspended source, including the legitimate departures spec 365 and 405 require. In the typed form, one closure derives those consequences, and one validator grounds them.

**Recommendation:** implement Stage 9a as the typed lifecycle delta in `semantics/`, replacing `protectSuspended`, the D10 check and `departingJourneys`. Keep this corpus parity harness as its regression oracle.

**Invariant break, confirmed:** during an invocation, the kernel denies a sibling child Journey's supported local Transition as `constraint`. Spec 343 keeps siblings available. Moving other occurrences during an invocation is out of scope in `plan.md`, so the limitation is legitimate, but it must fail as `unsupported`, not as a model constraint ("Supported subset", docs/architecture.md). `findings.test.ts` holds the reproduction as a todo.

---

*The agent's report follows, unchanged.*

## Verdict

**Recommendation: keep the current rules.**

Both forms describe Graph lifecycle once:
- Construct rules state direct movement intent.
- One shared closure derives an atomic SemanticDelta.

Both forms match the kernel on every candidate of the corpus. Both allow Stage 9a cancellation without a construct exception.

The declarative form fails the gate on structure:
- It is not materially simpler than the typed form. It is larger and slower.
- Its dependency structure is larger than the current code's.

The typed form, the fallback, fails the same structural criterion. Neither form is adopted, and Phase B was not run.

## Gate

The corpus has 23 fixtures, 135 openings, 3767 configurations and 9797 candidates. 0 openings were skipped. The kernel's verdicts:
- permitted 8419
- unsupported 1293
- constraint 4
- required 81

| Criterion | Declarative | Typed | Current rules | Result |
|---|---|---|---|---|
| Whole-corpus parity: denial, support, after-configuration, evidence | 0 mismatches | 0 mismatches | reference | pass |
| Determinism (each candidate derived twice, results deep-equal) | 0 differences | 0 differences | — | pass |
| Diagnostics: denial kind and scope, restriction category (8 categories) | 0 mismatches | 0 mismatches | reference | pass |
| Footprints and 12345 pairwise conflict verdicts | 0 mismatches, 4 characterized | 0 mismatches, 4 characterized | reference | pass |
| Agreement between the two forms on delta and verdict facts | 0 disagreements | (same) | — | pass |
| Stage 9a cancellation without a construct exception | Stage 9 minus one restriction rule; 0 construct reads in 35 shared rules | Stage 9 minus one verdict step; 0 construct reads in 11 closure steps | Sign out is unsupported (`cancelsInvocation`) | pass |
| Dependency structure smaller than current | 87 rules / 192 edges, plus 75 code units / 113 references | 87 units / 185 references | 49 units / 39 references | **fail (both)** |
| Code lines, whole implementation | 739 (rules 107, engine 150, relations 98, front 31, delta 353) | 628 (front 275, delta 353) | 465, plus 45 lines of candidate discovery that neither form re-implements | — |
| Places that read the invocation origin | 30 (9 shared, 3 scope, 3 restriction, 15 code) | 26 | 9 | — |
| Construct-class tests in shared code | 5 in delta.ts, 0 in shared rules | 5 in delta.ts, 0 in the closure | 1 in walk.ts, 0 in kernel and footprint | — |
| Corpus run time | 5.3 s (118019 fixpoint rounds, 428112 facts) | 0.4 s (21841 rounds, 89876 facts) | — | — |
| Materially simpler than typed | no: +111 lines, +4 origin readers, larger graph, about 13× slower | — | — | **fail** |

The 4 characterized footprint differences are the unsupported `urn:t:leave-page` candidates of `semantics/invocation.yamlld`. On these, the PoC writes a superset of what the kernel writes. The extra writes are the invoked subtree that source-side cancellation leaves.

Rule program:
- 87 rules: relation 6, construct 18, shared 35, scope 6, restriction 22.
- 39 derived relations in 4 strata.
- 4 recursive components: `within`, `cancel`+`leave`, `continues`+`reaches`, `lineage`.

## Sign out: M1 → SemanticDelta → M2

This is the Stage 9a reference experience (tmp/stage9a.md §5), in fixture `fixtures/stage9a.yamlld`.

**M1:**
- Account Journey occurrence `o1` is at State `urn:s:signed-in`, vertex occurrence `o2`, which is suspended.
- Settings Journey occurrence `o3` was invoked from `o2` through InvokingTransition `urn:inv:settings`. It is at State `urn:s:general`, vertex occurrence `o4`.

**Selection:** OutgoingTransition `urn:out:sign-out` from `o4`, toEntry `urn:e:signed-out`.

**Stage 9:** the kernel and both forms report the selection unsupported, category `cancelsInvocation`.

**Stage 9a** (Stage 9 without `restriction.cancels-invocation`) derives this delta:

```
leave(o4, from, urn:out:sign-out)                    construct outgoing: the Transition leaves its source (spec 219)
enterRoot(urn:e:signed-out, urn:out:sign-out, none)  construct outgoing: no return (spec 311)
leave(o3, orphaned, o4)                              departure.orphaned
cancel(o3, departed, o3)                             cancellation.departed: invoked-side departure without completion (spec 359–363)
leave(o2, cancelled, o3)                             cancellation.leaves-source: the suspended source is left, no inferred return (spec 367)
leave(o1, orphaned, o2)                              departure.orphaned
reads(o3)  writes(o1)  writes(o3)                    footprint
```

The delta has no `complete`, `return`, `resume` or `retain`. The validator finds 0 problems. The revised D10 outcome is "cancelled by departure".

**M2:** Account Journey occurrence `o5` is at State `urn:s:signed-out`, vertex occurrence `o6`. Both occurrences are new and nothing returns. Evidence: removed [o1, o3], entered [o5], retained [].

**Save, for contrast:** `urn:t:save` to JourneyExit `urn:x:saved` derives `complete`, then `return(o3, urn:inv:settings, o2, urn:x:saved)`, then `resume(o2)` and `retain(o2)` (spec 349).

**Escape, for contrast:** Escape is the TransitionMaterialization `urn:m:escape`, one ShortcutStep that performs `urn:t:cancel`. It derives exactly Cancel's delta: a JourneyExit completion followed by a return. Escape is not Graph cancellation.

## Collapse versus procedural responsibilities

**Collapsed into the one delta** (one derivation, checked by one validator):
- departure scope: contained, orphaned, enclosing
- cancellation from both sides, and its propagation (spec 359–367, 405)
- discard of a deferred parent continuation (spec 345)
- return evidence: complete, return, resume, retain
- the three D10 outcomes
- footprint reads, writes and scheduled continuations

**Still procedural or owned by the binding:**
- candidate discovery
- materialization on the existing allocator
- the integrity validator
- denial precedence (prohibited → constraint → unsupported → required) and support naming
- the D10 binding scope and the Stage 9 restrictions, which are binding data, not semantics

The current code computes the affected occurrences in 5 places that must agree:
- `outgoing.ts`: `unsupportedReason` and `enclosing`
- the footprint's `departingJourneys`
- root removal in `apply`
- `kernel.ts`: `invocationBreach`
- `walk.ts`: `returnedInvocation`

Corpus parity shows these 5 places agree today, but nothing in their construction forces them to agree (stage9a.md §8). Removing that duplication is the one structural gain both forms share. It does not outweigh the larger dependency structure.

## Invariant breaks

**Supported subset** (docs/architecture.md:88): "Binding limitations fail as unsupported and never redefine what the model permits."
- Configuration: in `semantics/invocation.yamlld`, dialog `o7` is invoked from body's `o4`. Footer `o5` stays active in the same CompositeState.
- What the kernel does: its D10 scope constraint denies the footer's own supported local Transition `urn:t:footer-step` as `{"kind":"constraint","scope":"o7"}`.
- What the spec says: spec 343 keeps siblings available.

The corpus walk does not reach this configuration. `findings.test.ts` reproduces it as a `todo` test that asserts the spec behaviour, so it reports the break without failing the run. The PoC reproduces the kernel's answer for parity.

The corpus's 4 `constraint` denials are a different case and are correct: a retained CompositeState takes no parent Transition (spec 341).

**Observations that are not breaks:**
- `ancestry()` mixes structural lineage with invocation lineage. Only D10 and `outgoing.ts` `enclosing` read the mix.
- The reason text "leaving suspended source" is inaccurate for `urn:ct:keep-body`. The category is still unsupported.
- `departingJourneys` recomputes the departure scope separately from `apply` and D10.

## Mutation

I made 46 mutants by dropping, one at a time, each of the 35 declarative shared rules and each of the 11 typed closure steps. **All 46 were killed. None survived.**

| Killed by | Declarative | Typed |
|---|---|---|
| Stage 9a suite (exact deltas for Save, Cancel, Escape, Sign out) | 12 | 6 |
| Nested suite (propagation, source-side replace, discard) | 9 | 4 |
| Negatives (9 fabricated or ungrounded deltas) | 5 | 1 |
| PoC corpus parity (`stage9a.yamlld` openings, two-level continuation chain) | 9 | 0 |

**Defect found during the build:** the typed closure read completion from `return` facts, so a fabricated return passed. The negatives caught it. Completion is now grounded in the declared JourneyExit Transition. The declarative form's separate `completed` relation excluded this defect by construction.

## Skipped, and why

- **Phase B** (EYE oracle, benchmark matrix, annex): the gate failed, so it was not run and no Phase B artifacts exist. Nothing was installed in poc-oracle.
- **Nested invocation, source-side cancellation, discard and the sibling case:** the kernel cannot reach these (Stage 9 reports them unsupported or never reaches them). They are hand-built configurations whose exact deltas I checked by hand. They are not compared against the kernel.
- **Candidate discovery:** not re-implemented. Both forms take the kernel's candidates.
- **Complexity:** `pnpm lint` scans only `src/`, so I ran `scripts/complexity.mjs` on a scratchpad copy of the PoC. Limits were complexity 12, depth 3 and 60 lines; there were 0 offenders. A canary with complexity 14 was flagged, which proves the scanner ran.

## Files

All under `packages/journey-model-ujg/test/poc/`:
- `delta.ts`, `relations.ts`
- `declarative/{engine,rules,front}.ts`, `typed/front.ts`
- `harness.ts`, `scenarios.ts`, `suites.ts`, `measure.ts`
- `fixtures/stage9a.yamlld`
- `lifecycle.test.ts`, `parity.test.ts`, `mutation.test.ts`, `structure.test.ts`, `findings.test.ts`

To reproduce, run these from `packages/journey-model-ujg`:
- `node --import tsx --test test/poc/*.test.ts`
- `node --import tsx test/poc/measure.ts`
