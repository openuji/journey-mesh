# Spike: minimal semantic state propagation

Branch `spike/semantic-state-propagation`, from `fee3f25`. Task: [spike.md](spike.md). Code:
[situation.ts](packages/model-ujg/test/spike/situation.ts), [propagation.test.ts](packages/model-ujg/test/spike/propagation.test.ts),
[moved-file.yamlld](packages/model-ujg/test/fixtures/ed/semantics/moved-file.yamlld). The "test N" references below are tests in
the second file.

## Answer

**Not in general.** An occurrence tree with the evidence held about it is enough to resolve the successor *structure*, but
nothing in it says whether that evidence still applies to the successor. The rule tried here, "evidence applies while the
Journey occurrence holding its scope survives", keeps a moved file selectable (test 10). This is the result of the
experiment; no second rule was built.

| Question | Result | Scope of the result |
| --- | --- | --- |
| 1. Can the kernel be derived instead of independently maintained? | **Yes.** | One small fixture. Production already creates one kernel per resolve ([compile.ts:119](packages/model-ujg/src/compile.ts#L119)) and keeps none between calls; the simplification is against the previous spike's adapter, which held `{configuration, representation, kernel}`. |
| 2. Can situations be propagated without reconstructing the preceding experience? | **Yes,** for the semantic successor. | One `Transition` path with a `fromExit` continuation and one `StateCollection`. Verification, lowering and recording were not propagated. |
| 3. Can the applicability of concrete evidence be determined from Graph relationships and occurrence identities? | **No,** as far as tested. | See below. Positive answers to 1 and 2 do not carry over. |

## What was run

```
open                       urn:j:files o3 at urn:s:list
establish {Report, Notes}  answer to the frontier of urn:t:select
select Report.pdf          o3 at urn:s:file, new stay o5          evidence kept
move                       o3 exited at urn:x:moved               evidence kept
return (fromExit)          o3 replaced by o8 at urn:s:list        evidence dropped, same frontier address asked again
establish {Notes}
select                     o8 at urn:s:file (Notes.txt)

contrast, from select:     move-in-place, back
                           o3 at urn:s:list, new stay o7          evidence kept: Report.pdf still offered, nothing asked
```

## 1. The limitation at `fee3f25`

`integrate` files what was recognized under `(collection, scope)`, and the structure derived from it under an address
of its own (for a movement, `(source position, transition)`). Neither names an occurrence.

- The subsequent occurrence still offers `select Report.pdf` and reports no frontier (test 1).
- The later listing is refused: "was recognized before, and is not the same now" (test 2).
- Replacing the earlier listing with the later one makes the earlier `select Report.pdf` not offered (test 3).
- One representation per path cannot say that a collection differed between two occurrences (test 4). Under the
  earlier listing, `replay` admits the path that happened and equally one that selects `Report.pdf` again; under the
  later one it rejects the step before the move. The verifier is doing what it should with the representation it is
  given. The limit is in that representation.

## 2. Propagation

A situation is `{configuration, representation}`. `establish` adds the answer to one of its own frontiers;
`resolve` takes one permitted candidate and returns the successor.

- `select` takes a new stay, and the recognition needed to locate `Report.pdf` is still there (test 5).
- Where `return` replaces the Journey occurrence, the successor holds no evidence, asks again, and after `{Notes}`
  enters `Notes.txt` uniquely (tests 6 and 7).
- Earlier situations are unchanged and resolve to the same successor again (test 8).

**Caller assumption.** A frontier address is timeless: the first and the subsequent occurrence produce identical ones
(test 6), and `movementFrontier` drops the stay from the source ([frontier.ts:73](packages/model-ujg/src/planner/frontier.ts#L73)).
`establish` can only check that the information is needed now. It accepts the first listing, answered late, at the
subsequent occurrence (test 9). The experiment assumes the caller recognizes after a situation is resolved and before
its successor is.

## 3. What each operation consumes and produces

| Operation | Consumes | Produces |
| --- | --- | --- |
| Graph `evaluate` / `perform` | model, configuration, concrete **structure**; never recognition | candidates, with `unknown` where information is missing; the successor configuration with fresh identities |
| `movementFrontier` | a candidate's `unknown`, `ObservableCondition` locators, requirements | a frontier: collection, scope, source position, transition; no occurrence |
| `integrate` | frontier, the page's answer, prior representation, reading order | for members, a recognition entry **and** structure derived from it; for a selection, structure |
| `createKernel` | model, representation | the validated representation; evaluations of configurations |
| `establish` (experiment) | situation, one of its frontiers, answer | same configuration, larger representation |
| `resolve` (experiment) | situation, the relationship to take | successor configuration, retained representation, the candidate taken |
| `retained` (experiment) | representation, configurations before and after | the facts whose scope is held by the same Journey occurrence |

## 4. Who owns what

| Information | At `fee3f25` | In the experiment |
| --- | --- | --- |
| Occurrence tree | rebuilt from the opening on each resolve; the host carries `history` to check the continuation | carried in the situation |
| Recognition and derived structure | one `representation` per journey item, accumulated by the host, keyed by address | carried in the situation, filtered for each successor |
| Occurrence identity | the Graph | the Graph |
| Whether evidence still applies | nobody: it applies for the whole path | `retained` guesses it from the scope's holder; nothing declares it |
| Kernel | derived per resolve | derived per call |
| Recorded path | `RecordedPath.representation` and the resolution digest | not addressed |

### Why neither identity decides applicability

- **Journey occurrence:** survives `move-in-place` and `back`, so stale evidence survives with it (test 10).
- **Stay:** `select` takes a new one, so keying on the stay discards the listing, and with it the member's locator, as
  soon as the member is entered. Checked by temporarily keying `retained` on the holder's stay: test 5 then fails, and
  so does test 10, because the stale listing is gone too.
- **Graph relationships** (argument, not a test): a return after moving a file and a return after only viewing it can
  have the same transitions and identities while the listing differs in one and not the other. The Graph declares
  nothing that separates them. UJG `Effect` declares produced and consumed resources on a transition, but nothing in
  the model ties a resource to a `StateCollection`; this was not examined further.

The tried rule also errs the other way, by construction and untested: it drops evidence whenever the occurrence is
replaced, even if nothing changed, and it drops facts about scopes no occurrence holds yet, including expected structure
supplied up front.

## 5. Code and what could disappear

No change under `packages/*/src`.

| Added | Lines | Code lines |
| --- | ---: | ---: |
| `test/spike/situation.ts` | 61 | 42 |
| `test/spike/propagation.test.ts` | 161 | 121 |
| `test/fixtures/ed/semantics/moved-file.yamlld` | 37 | 37 |

**Demonstrated**, inside the test-local code only:

- No kernel is stored or kept in step with anything.
- No histories are compared: a successor is not obtained by resolving the path again.
- No successor is checked against a preservation list: it comes from `kernel.apply`, and evidence is only added by
  `integrate` or filtered out.

Cost not measured: each derived kernel validates the whole representation again and evaluates without a shared cache;
`establish` validates it twice.

**Might disappear only after an integration redesign** that was neither built nor tested (code lines at `fee3f25`):

- `planner/history.ts` (55): prefix reconciliation, if continuation were carried across `plugin` and `host`.
- The representation captured for a kernel's lifetime, and the host's accumulation of it.

**Would still be required:**

- Whole-path verification runs one kernel: `replay.ts` (66), `verify.ts` (191), `verify-scenario.ts` (185),
  `emit.ts` (156), `finalize.ts` (123), `realization.ts` (122).
- `compile.ts` re-compiles from `RecordedPath.representation`, and the host checks its digest.
- If a recorded path has to express a collection that changed (test 4), both of the above need evidence per situation.
  That is added structure, not removed.

**Still duplicated:** one observation is stored as recognition and as derived structure; the member of a stay is held on
the occurrence and cross-checked against structure by `verifyLifecycle`.

Not exercised: invocations, nested collections, `EntrySelector`, `Condition`, Scenario progress, several sessions,
lowering and execution.

## 6. Conclusion

The experiment does not show a simpler foundation. Carrying configuration and evidence together is small and removes
synchronization that an incremental adapter would otherwise need. It does not remove the hard part: the existing
semantics have no statement of when evidence stops applying, and the experiment's substitute for one is wrong in a
basic case. In the contrasting case it behaves as `fee3f25` does, believing the earlier listing and refusing the later
one. It does better where the Graph happens to replace the occurrence, which says nothing about whether the collection
changed.

The open question, for whoever takes this further: **what declares when concrete evidence stops applying?**

## Verification

`pnpm build`, `pnpm typecheck` and `pnpm lint` pass. `@journey-mesh/model-ujg`: 492 of 492 tests, the 10 above
included. The workspace run has one failure, in `examples/nextcloud-filesharing`: the outdated
`ios-recipient-sharing` materialisation, which this branch does not touch.
