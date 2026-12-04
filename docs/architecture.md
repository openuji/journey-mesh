# Architecture

This document holds only the structure of Journey Mesh and the invariants that
keep it in shape. APIs, options and file formats are documented by their code
(see [Where the details are](#where-the-details-are)).

Running journeys and reporting on them are separate layers. They meet at one
boundary, the **run record** on disk.

```mermaid
flowchart LR
  subgraph execution["Execution (packages)"]
    host["host: config, plugins, services, runner"]
  end
  record[("Run record")]
  subgraph reporting["Reporting (packages)"]
    reporter["reporter + interpreters"]
  end
  subgraph rendering["Rendering (apps)"]
    renderer["viewer, static site, Markdown"]
  end
  host -->|writes| record -->|read by| reporter -->|report model| renderer
  cli["journey-cli (composition root)"] -.-> host
  cli -.-> reporter
```

| Layer       | Packages                                                                                                                                                                                                          | Knows about                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Execution   | `journey-core`, `-execution-model`, `-runner`, `-plugin`, `-run-record`, `-modality-selectors`, `-model-*`, `-host`, `-platform-*`, `-vendor-*`, `-executor-*`, `-toolkit-*`, `-service-*`, `-observer-*`, `-environment-*` | Plans, executions, evidence. Never reports.       |
| Reporting   | `journey-reporter`, `journey-report-*`                                                                                                                                                                            | Run records and evidence formats. Never runtimes. |
| Rendering   | `apps/*`                                                                                                                                                                                                          | The report model. Never run records.              |
| Composition | `journey-cli`, `apps/*`, `examples/*`                                                                                                                                                                             | Both sides; they wire them together.              |

`journey-run-record` is classified as execution, but its types and readers are
the boundary contract that reporting reads.

## Roles

| Role               | Responsibility                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Model binding      | Turns a journey description (UJG JSON-LD) into a `JourneyPlan`                                           |
| Runner             | Decides what runs and when: input modes, operation order, failure propagation                               |
| Modality selector  | Selects the input modality that performs each transition                                                 |
| Platform           | Defines the client contract that connects clients and executors of one platform; executes nothing        |
| Vendor             | Groups one ecosystem's clients, environments and services; a distribution boundary                       |
| Client             | Resolves an application's entry targets and transition values for one platform; holds no session         |
| Executor           | Performs operations with one automation technology, owns its sessions, publishes an observation contract |
| Toolkit            | Reusable infrastructure operations for a platform; no plugins                                            |
| Service            | Provisions and releases infrastructure, and records what it provided                                     |
| Environment        | Sets up a test's fixtures and verifies modeled effects                                                   |
| Journey observer   | Observes the runner's run and execution lifecycle                                                        |
| Executor observer  | Collects evidence through an executor's observation contract                                             |
| Runtime observer   | Collects infrastructure diagnostics, and reports live progress, from typed lifecycle topics              |
| Report interpreter | Turns one observer's recorded evidence into report data                                                  |

## Invariants

### Vocabulary

“Profile” is UJG’s InputModalityProfile only; a test runs in input modes, and each
input mode assigns a modality selector per journey. Android hardware uses `deviceProfile`.
Rule 14 of `pnpm lint` enforces this vocabulary in package and app source.

### Dependencies

Enforced by `pnpm lint` ([`scripts/lint.mjs`](../scripts/lint.mjs)) on every
manifest and import, dev dependencies and tests included.

1. Execution packages never depend on, or import, a reporting package.
2. Reporting packages never depend on the host, the CLI, platforms, toolkits,
   vendors, executors, environments, services, or observer capture code. From an
   observer they import only its `./evidence` entry.
3. Only composition roots depend on both sides.
4. Nothing under `packages/` renders: no `.tsx`, no React, no HTML.
5. An observer's `./evidence` entry loads no browser or device runtime.
6. Platforms depend on no toolkit, service, executor, vendor or observer.
7. Vendors depend on no executor or observer.
8. Executors depend on no vendor.
9. Observers import an executor only through its `./observation` entry, which
   loads no browser or device runtime.
10. `journey-runner` depends on no platform, vendor or executor.
11. Toolkits depend on no vendor, executor or observer.

Consequence: a second vendor's client composes with an existing executor
through the platform's client contract alone, without changing the runner or
the executor ([`second-vendor.test.ts`](../packages/journey-host/test/second-vendor.test.ts)).

### Execution

- **Preflight before effects.** Every selected test is loaded, compiled and
  prepared into an immutable recipe before any service starts: plugin kinds,
  options, timeouts, client contracts, observation contracts, service input
  references, declared operation checks and input mode selections are validated
  first. Runtime components that consume service outputs are constructed once
  services are ready, before any test fixture or session starts. `validate`
  never starts a service. A broken test leaves no fixtures or services behind.
- **Pure preparation and pure modality selectors.** Plugin `parse` and `create`
  allocate no automation resources and mutate no services. Each run gets fresh
  runtime instances and evidence stores; nothing runtime is shared across runs.
  Modality selectors must be pure and deterministic, and the host constructs a
  fresh selector instance per input mode journey assignment so custom selectors
  cannot leak state across input modes.
- **Sequential runner.** Input modes and operations run in order. A failed
  operation stops its input mode; executor cleanup and environment teardown still
  run, and their failures are kept next to the original one.
- **Portable runner.** The runner never sees services, and its main entry loads
  no Node built-in or automation runtime
  ([`runner-portability.mjs`](../packages/journey-runner/test/runner-portability.mjs)).
- **The model is the script.** A model binding lowers into the runner's existing
  operation kinds; unsupported source features fail explicitly. Executors
  perform what the model declares and never invent a path, step or locator.
  A modality selector chooses among declared alternatives and never defines
  them: preflight and the runner take the InputModalityProfile, modality and
  TransitionMaterialization of every choice from the operation by `id`, and
  reject a choice the operation does not declare.
  Native locator polls only inspect the device. Application prompts that require
  interaction belong in the journey. Device and browser fixtures are prepared
  before modeled interaction. A native executor rechecks functional cancellation
  between observer delivery, session preparation and device commands.
- **Observers only observe.** They own no session and start no interaction;
  native observation handles are read-only and all observation handles are
  scoped and revocable per invocation. Playwright exposes explicit inspection
  facades, including guarded asynchronous locator results; browser/context,
  input devices and action methods are not observation capabilities. Inspection
  evaluation callbacks must not mutate or interact with the application. Trusted
  integrations such as axe explicitly borrow native handles for an entire audit,
  including instrumentation restoration; the audit remains tracked until it
  settles, even after revocation. Capture failures, unexpected observer
  hook throws, and hook/output timeouts are isolated from functional execution
  and never suppress later observers, affecting verdicts through
  `observerErrors` and `errors` in observer output via `testPassed`. An
  observer instance whose invocation is abandoned while running (timeout or
  cancellation), or leaves automation commands active, is revoked and
  quarantined for its lifetime, the test's run: no later hook of any input mode
  invokes it, so an abandoned callback never overlaps another. Its output is
  read only once every abandoned invocation has settled, within the output
  deadline; otherwise it is withheld as an observer error. Every
  invocation revokes its handles and checks pending automation commands,
  after success, failure, cancellation or timeout. If a command remains active,
  execution stops with a session-integrity failure before the shared session is
  used again; the original failure or cancellation remains in recorded diagnostics.
- **Separate lifecycle clocks.** Functional execution (`timeoutMs`) is tracked
  separately from observer hooks/outputs (`observerTimeoutMs`), disposal
  (`cleanupTimeoutMs`), runtime observer lifecycle/delivery
  (`runtimeObserverTimeoutMs`), and best-effort progress sinks (which disable on
  timeout). Awaited diagnostic delivery pauses the clock of the work that
  publishes, either the functional budget or a disposal step's cleanup window.
  The functional budget is measured on a monotonic clock, and the
  runner rejects any deadline that is not a positive timer interval (at most
  2³¹−1 ms) before execution starts. External cancellation interrupts
  functional work, never disposal or evidence draining.
- **One resource scope per input mode execution**
  ([`resource-scope.ts`](../packages/journey-runner/src/resource-scope.ts)) owns
  its environment fixtures, executor session and routed children, and each
  browser, page or device session an executor acquires. Environments register
  their fixtures with the scope. Acquisition re-checks scope openness and
  cancellation immediately before invoking allocation. Disposal is
  registered before acquisition starts and runs once, in reverse, after any body
  failure (synchronous throws included), each step in
  its own `cleanupTimeoutMs` window; environment teardown runs last. Ownership
  passes out of an acquisition scope only when no acquisition is pending and the
  scope was not cancelled. Cancellation
  abandons setup, startup and operations without terminating them. A disposal
  failure or timeout, abandoned work, an acquisition that rejects after its wait
  was abandoned, unconfirmed observer session work, or a
  sent HTTP fixture whose cleanup cannot confirm disposal (HTTP fixture cleanup
  waits for an in-flight setup request to settle within its cleanup window before
  compensating, reconciles late if the request outlives the window, and marks
  disposal unconfirmed whenever captures are missing or the request fails via
  client-side abort/timeout without a server response)
  makes resource disposition unknown, which prevents an overall passing verdict
  and quarantines subsequent input modes and tests across the suite; a resource
  that arrives late is still disposed, failures of late compensation are surfaced
  through an explicit diagnostic callback without mutating the settled result,
  and late settlement never clears quarantine. A scope reports its disposition
  after a failed body too, so no caller can take unconfirmed disposal for a
  release.
- **Every modeled effect is verified by the test's environment**, never by
  observers, and effect checks never mutate the application. Environment plugins
  declare `verifiedEffects`, and the host rejects any plan effect outside that
  declaration in preflight (omitting `verifiedEffects` fails closed). A test
  whose plan declares effects without an environment, or with effects its
  environment cannot verify, fails preflight; the runner refuses to start a plan
  whose effects no environment verifies. An effect is never skipped.
- **Services own their effects.** Effects start at `start()`, which returns
  outputs, provenance and a release handle. A resource scope around the whole
  suite owns each handle from the moment its start begins, before outputs are
  validated, and releases independent services best-effort in reverse order, each
  in its own `cleanupTimeoutMs` window, also after failure or cancellation. A
  dependency service is not released while a dependent service is still starting
  or releasing; its release is marked unconfirmed and reconciled once active
  dependents settle. Cancellation
  stops waiting for a start; a start that settles later is still released, and
  one that outlives its window fails the run. `services up` releases only after
  a failed start. `services down` stops what each selected service persisted
  under the same policy: dependents first, each stop in its own
  `cleanupTimeoutMs` window, and a dependency deferred and reported unconfirmed
  while a dependent's stop still runs. Automatic release frees only what was
  started, never a reused resource.
  Every device pool or server whose resource outlives a run follows one
  ownership protocol ([`ownership.ts`](../packages/journey-plugin/src/ownership.ts)).
  Its record is in one of three states: `starting`, written before anything
  starts and updated as each part starts or a file is published, so it always
  names everything that may run; `ready`, once the start finished, the only
  state a run may reuse; and `unconfirmed`, after a stop failed. A stop removes
  the record only after what it names is confirmed stopped. A failed stop,
  including the stop of a failed start, keeps the record as `unconfirmed`; it is
  never reused, and the next start or `services down` stops it first. One run
  at a time uses a resource: a start or a reuse holds the record's use lock
  until its release ends, every change to the record happens under that lock,
  and another live process, `services down` included, fails as in use; a lock
  whose process is gone is taken over, by one process at a time. A `ready`
  record is reused only when it was started with an equal configuration and
  every part runs. A probe that cannot tell whether a part runs fails the
  start, and so does a changed configuration; any other `ready` record is
  stopped and started fresh. A release that finds the record gone or naming
  another start fails instead of skipping. Each physical device (an AVD, a
  simulator) has one owner: a device pool claims it machine-wide before it
  starts anything, another configuration's start fails and names the record
  that holds it, and the claim is removed only with that record. Compose keeps
  its own rule: it refuses an existing project instead of reusing it, claims
  the Docker engine and project rather than the configuration, records the
  engine identity, keeps its record when `down` fails, and its release also
  re-verifies the engine identity and the project's containers, failing on a
  different engine.
- **Diagnostics never decide.** Runtime observer creation, startup, delivery,
  and shutdown failures and timeouts are recorded as diagnostics; late-created
  or late-started observers are compensated rather than leaked, and failed
  observers have their subscriptions revoked by the host immediately. Calls to
  one runtime observer's `close()` never overlap, compensation included, and
  compensation still pending when diagnostics are written is recorded as
  unconfirmed disposal. They
  cannot change a verdict or hold back execution or disposal longer than the
  suite's `runtimeObserverTimeoutMs`. Awaited delivery pauses the clock of the
  work that publishes — either the functional budget or a disposal step's
  cleanup window. Each subscription
  has at most one active callback; concurrent events share that delivery, and
  failures or timeouts disable it. Revocation aborts active delivery and releases
  its publisher without waiting for uncooperative callbacks. Accepted evidence
  I/O belongs to the workspace's separate cleanup deadline; a storage-integrity
  failure prevents publication without rewriting computed test verdicts.
- **Lightweight runtime boundaries and strict JSON snapshots.** `Contract<T>`
  matches plugins by `id` at preflight and may optionally supply `parse()` to
  validate values or capabilities at runtime (as `sourceIdentityContract` does).
  Plugin loading performs lightweight shape checks, and `journey-runner`
  validates the `JourneyExecutorSession` protocol returned by `createSession()`.
  Every cross-boundary data snapshot (`immutableSnapshot` / `jsonSnapshot`)
  enforces the strict JSON-value domain: plain objects omit `undefined`-valued
  own keys, and non-JSON values (`BigInt`, non-finite numbers, `undefined` in
  arrays or at top level, `Map`, `Set`, `Date`, `RegExp`, typed arrays,
  non-plain class instances, accessors, symbol keys, functions, and circular
  references) are rejected.
- **No secrets on disk.** Provenance and the run record carry no credentials,
  and no runtime paths or connection metadata. Subprocess failures keep raw
  captured output on `OwnedProcessError.output` rather than `Error.message`, and
  run-record publication strips `stack` traces from persisted errors.

### Run record

- Each configured test component has its own evidence store. Plugin-provided
  filenames are local to the component. The test manifest combines their
  run-relative references after sealing. Native accessibility observers record
  their executor's assigned operation IDs so measurements and offline reports
  can distinguish two configured executors of the same kind.
- The host stages live evidence in a private workspace, seals every workspace
  evidence store before publication and cleanup. Sealing immediately closes
  store creation and I/O admission, drains accepted I/O, then captures final
  evidence manifests. Rejected reads settle normally; failed content writes
  invalidate publication. A failed or timed-out barrier retains the private
  workspace and preserves the previous publication rather than racing removal
  against unresolved I/O. Detached callbacks using managed stores cannot mutate
  or recreate a successfully sealed workspace. The host publishes the run record
  once per run — JSON plus
  the evidence files components registered — so pre-publication failures leave
  an existing run untouched, and refuses to replace unowned non-empty
  directories (publications carry a format-independent ownership marker).
  Explicit service management writes its diagnostics outside the run output
  directory so it never alters or blocks run publication. No presentation data,
  size policy or chunking. (Directory replacement uses two renames, so it is
  not crash-atomic across the swap or safe for concurrent publishers.)
- **One verdict rule**, `testPassed` in
  [`verdict.ts`](../packages/journey-run-record/src/verdict.ts): execution
  passed, resource disposition is `released`, no invalid observer output, no
  observer errors. Execution passed is derived from the executions themselves
  by the runner's `runResultPassed` (no error, confirmed disposal, at least one
  execution, each passed), never taken from a stored `ok`. A suite passes by
  `suitePassed`: no suite error (cancellation is one), the same test IDs
  selected and recorded, each once, and every recorded test passed; the run
  record keeps the selected test IDs so a reader can tell. The writer and the
  reader check a record with the same two functions, `checkTestVerdict` and
  `checkRunVerdict`, so neither accepts what the other refuses: a stored
  `result.ok`, `ok` or `run.ok` that contradicts its derivation, or a test ID
  selected or recorded twice. Nothing downstream changes either verdict.
- Every `href` is a relative path inside the run directory; readers reject
  references that escape it, including through symlinks. A run directory can be
  moved or published as is.
- Readers and writers validate format, version, relative `href` containment, and
  verdict agreement (`result.ok === runResultPassed(result)`,
  `test.ok === testPassed(test)`, the `run.json` index match, unique test IDs,
  and `run.ok === suitePassed(run)`) on both `run.json` and individual test
  records, accepting only the current
  version and rejecting older, newer, or mixed-version records without silent
  compatibility normalization.

### Reporting and rendering

- Reporting reads a run record and nothing else, and executes nothing. A
  failing interpreter or broken journey map is a report error and never changes
  a verdict.
- `compare` is reporting over two run directories: it executes nothing and
  pairs executions by test and input mode ID unless pairings are given. Numeric
  deltas require the same metric identity, method, unit and aggregation.
- Rendering reads the report model and evidence files, never run records.
  `loadReportModel` validates format, version, relative `href`s, and verdict
  agreement at the load boundary. Publication concerns (static sites, file-size
  limits, splitting) belong to the app; run directories are never split.

### Command-line contract

Third-party tools, such as agent skills, run the CLIs and rely on what they
print: help text, exit codes, the first line of an error, and the stdout lines
the help documents.

- Each CLI declares its commands once, with `@openuji/journey-plugin/cli`.
  Parsing, defaults, usage lines, help and argument errors derive from that
  declaration, so a CLI cannot accept what its help does not say, or the
  reverse.
- Each CLI's `--help` is committed as `contract/<cli>.help.txt`, and a test in
  `test/contract.test.ts` compares the two and checks the help's promises.
  Rule 12 of `pnpm lint` requires both for every bin.
- Every CLI exits 0 on success, 1 on failure and 2 on invalid arguments.
  `journey-mesh` also exits 2 on invalid configuration, and 3 when tests passed
  but the report could not be built.

## Where the details are

| Topic                      | Source of truth                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLIs                       | `--help`, committed as `contract/*.help.txt` in [`journey-cli`](../packages/journey-cli/contract), [`journey-executor-appium`](../packages/journey-executor-appium/contract), [`journey-service-android`](../packages/journey-service-android/contract), [`journey-service-ios`](../packages/journey-service-ios/contract), [`report-renderer`](../apps/report-renderer/contract) |
| Suite configuration        | [`journey-host/src/config/schema.ts`](../packages/journey-host/src/config/schema.ts)                                                                                                                                                                                                                                                                                              |
| Plugin kinds and contracts | [`journey-plugin/src/plugins.ts`](../packages/journey-plugin/src/plugins.ts)                                                                                                                                                                                                                                                                                                      |
| Run record format          | [`journey-run-record/src/types.ts`](../packages/journey-run-record/src/types.ts), [`paths.ts`](../packages/journey-run-record/src/paths.ts)                                                                                                                                                                                                                                       |
| Report model               | [`report-model.schema.json`](../packages/journey-reporter/schema/report-model.schema.json) (generated; a test fails when stale)                                                                                                                                                                                                                                                   |
| Working compositions       | [`examples/`](../examples)                                                                                                                                                                                                                                                                                                                                                        |
