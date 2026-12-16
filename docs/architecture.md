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
  cli["cli (composition root)"] -.-> host
  cli -.-> reporter
```

| Layer       | Packages                                                                                                                                                                                                          | Knows about                                       |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Execution   | `core`, `execution-model`, `runner`, `plugin`, `run-record`, `modality-selectors`, `model-*`, `focus`, `host`, `platform-*`, `vendor-*`, `executor-*`, `toolkit-*`, `service-*`, `observer-*`, `environment-*` | Plans, executions, evidence. Never reports.       |
| Reporting   | `reporter`, `report-*`                                                                                                                                                                                             | Run records and evidence formats. Never runtimes. |
| Rendering   | `apps/*`                                                                                                                                                                                                           | The report model. Never run records.              |
| Composition | `cli`, `apps/*`, `examples/*`                                                                                                                                                                                      | Both sides; they wire them together.              |

`run-record` is classified as execution, but its types and readers are
the boundary contract that reporting reads.

## Roles

| Role               | Responsibility                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Model binding      | Turns a UJG document (YAML-LD or JSON-LD) into a `JourneyPlan`                                           |
| Model extension    | Supplies resolvers and check providers to a model binding through the binding's extension contract       |
| Runner             | Decides what runs and when: input modes, operation order, failure propagation                               |
| Modality selector  | Selects the input modalities for materialisation and execution                                           |
| Platform           | Defines the client contract that connects clients and executors of one platform; executes nothing        |
| Vendor             | Groups one ecosystem's clients, environments and services; a distribution boundary                       |
| Client             | Resolves an application's entry targets and transition values for one platform; holds no session         |
| Executor           | Performs operations with one automation technology, owns its sessions and materialisation policies, and publishes an observation contract |
| Toolkit            | Reusable infrastructure operations for a platform; no plugins                                            |
| Service            | Resolves a binding or acquires infrastructure for the current invocation                                     |
| Environment        | Sets up a test's fixtures and verifies modeled effects                                                   |
| Journey observer   | Observes the runner's run and execution lifecycle                                                        |
| Executor observer  | Collects evidence and verifies declared checks through an executor's observation contract                |
| Runtime observer   | Collects infrastructure diagnostics, and reports live progress, from typed lifecycle topics              |
| Report interpreter | Turns one observer's recorded evidence into report data                                                  |

## Invariants

### Boundaries

- **Layers:** Execution produces records, reporting interprets records, rendering presents reports.
- **Composition:** Only composition roots connect otherwise independent components.
- **Portability:** The runner knows nothing about platforms, vendors, infrastructure or automation technologies.
- **Coupling:** Components communicate through declared contracts, never through implementation details.
- **Vocabulary:** Domain terminology follows UJG.

### Execution

- **Preflight:** Validate before causing side effects.
- **Preparation:** Plugin construction and modality selection are pure.
- **Model authority:** The model declares, the selector chooses, the executor performs.
- **Preparation boundary:** Unresolved interaction requirements stay separate from complete execution plans and never enter normal execution.
- **Derived materialisation:** Interactive tests perform only generated Operability documents owned per test, never authored materialisations or implicit execution-time derivation.
- **Continuation safety:** Canonical interaction intent is independent of observed success, and fallback continuation proceeds only under confirmed source state, explicit modality permission and executor-established starting requirements.
- **Sequencing:** The runner controls execution order and failure propagation.
- **Verification:** Environments verify every modeled effect without mutating the application.
- **Observation:** Observers observe; they never drive interaction.
- **Diagnostics:** Diagnostics neither determine verdicts nor consume functional execution budgets.
- **Composition:** Infrastructure dependencies are explicit, typed and declarative.
- **Ownership:** Release only what you acquire; never destroy what you borrow.
- **Isolation:** Never share mutable resources without exclusive ownership.
- **Lifecycle:** Acquired resources are scoped, and cancellation never cancels cleanup.
- **Uncertainty:** Unconfirmed disposal prevents success and further use of affected resources.
- **Reproducibility:** Bound artifact identities remain stable throughout their use.
- **Manual execution:** Humans and executors use the same fixture preparation.

### Model binding

- **Resolution:** Selection proposes semantic relationships, the Graph permits each movement, and configuration selects a selector or resolver and its declared selection inputs without bypassing Graph authority.
- **Single semantic ownership:** Established occurrence state and validated concrete evidence are the only semantic authority, and nothing derived from them carries its own.
- **Separated continuation concerns:** Semantic state, selection progress and the experience trace stay distinct records, even where one continuation carries them together.
- **Authorization before interaction:** Every movement, observation and recognition request is authorized against the Graph and any applicable Scenario authority before it can reach a physical interaction.
- **Explicit completion:** An intended experience completes only when its declared completion condition holds and no un-deferred required continuation or unresolved obligation remains across its participating sessions.
- **Conditions:** Scenario resolution interprets intended Conditions and explicit premises within its own Scenario scope, while model extensions propose relationships over the structural Graph without consuming Scenario circumstances or asserting guard truth.
- **Supported subset:** Binding limitations fail as unsupported and never redefine what the model permits.
- **Co-presence:** Co-present Journeys imply no order, and composition retains both its source and its destination.
- **Coverage:** Planned, verified and omitted work stay distinct, and one schedule never stands for all interleavings.
- **Document edge:** Only the binding's document edge reads UJG documents; every layer beyond it works on the typed model.
- **Domains:** Each specification domain depends only on the domains its specification depends on.
- **Representation:** Structural expectations, recognition evidence and entry selections remain independent of authored definitions.
- **Concrete identity:** Concrete members are scoped identities established only at authorized arrivals and movements.
- **Acquisition:** Concrete information is acquired only at a frontier that resolution reports, and normal execution never acquires it.
- **Execution support:** Structural reachability never establishes executable test-plan success.
- **Model independence:** The runner executes plans without knowledge of the model that produced them.

### Records and reporting

- **Evidence:** Evidence belongs to its producing component.
- **Publication:** Publish only sealed, complete and validated records.
- **Verdicts:** Verdicts are derived from recorded facts and never changed downstream.
- **Portability:** Published records are self-contained and relocatable.
- **Confidentiality:** Credentials and private runtime bindings never enter publications.
- **Comparison:** Compare only equivalent executions and measurements.
- **Contracts:** Public data and CLI behaviour have one authoritative, validated definition.

These invariants are enforced by types, tests and lint rules; implementation details belong in the code.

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


## Where the details are

| Topic                      | Source of truth                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLIs                       | `--help`, committed as `contract/*.help.txt` in [`cli`](../packages/cli/contract), [`executor-appium`](../packages/executor-appium/contract), [`service-android`](../packages/service-android/contract), [`service-ios`](../packages/service-ios/contract), [`report-renderer`](../apps/report-renderer/contract) |
| Suite configuration        | [`host/src/config/schema.ts`](../packages/host/src/config/schema.ts)                                                                                                                                                                                                                                                                                              |
| Plugin kinds and contracts | [`plugin/src/plugins.ts`](../packages/plugin/src/plugins.ts)                                                                                                                                                                                                                                                                                                      |
| Run record format          | [`run-record/src/types.ts`](../packages/run-record/src/types.ts), [`paths.ts`](../packages/run-record/src/paths.ts)                                                                                                                                                                                                                                       |
| Report model               | [`report-model.schema.json`](../packages/reporter/schema/report-model.schema.json) (generated; a test fails when stale)                                                                                                                                                                                                                                                   |
| Working compositions       | [`examples/`](../examples)                                                                                                                                                                                                                                                                                                                                                        |
