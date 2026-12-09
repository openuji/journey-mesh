# Working in this repository

Read [docs/architecture.md](docs/architecture.md) first. It holds the layers,
roles and invariants; the code is the reference for everything else.

Before you finish a change, run:

```sh
pnpm build && pnpm typecheck && pnpm lint && pnpm test
```

## Documentation

Keep the documentation to architecture and invariants. Do not add markdown that
restates APIs, options, file formats or CLI usage: that belongs in code (types,
the configuration schema, JSDoc, `--help`). When you change an invariant, change
`docs/architecture.md` and the check that enforces it in the same commit.

Architectural invariants must be single-sentence, implementation-independent boundary rules. Do not extend an invariant to describe a bug fix, algorithm, exceptional case or implementation detail; express those in code, types and regression tests instead.

## Code design & self-review

Keep fixes from eroding modularity or inflating complexity:

- **Lifecycle boundaries:** Prefer eliminating a lifecycle responsibility or
  delegating it to its infrastructure provider. Before adding persistent state,
  locks or recovery, identify the supported failure that requires them. Use
  explicit bindings and isolated allocations. Repeated lifecycle fixes warrant
  revisiting which component owns the guarantee.
- **One source for every name:** Never hand-maintain a list that restates names
  code already defines (an object's keys, a table's entries, another module's
  fields). Derive the set from the defining object (`Object.keys`,
  `Object.hasOwn`, `keyof`/`satisfies`), check it where its owner writes the
  data, and do not enumerate those names in comments either.
- **Structure over key conventions:** Keep data in the structure of the
  component that owns it (its segment, proposal or record). Never fold several
  owners' data into one map under prefixed keys (`<owner>.<key>`) that
  consumers must split again.
- **Loose coupling & boundary encapsulation:** Never leak internal wiring types
  (such as `LoadedPlugin` or raw config definitions) onto public exports, and
  avoid forcing callers to reach through nested fields (Law of Demeter). Expose
  cohesive domain operations on the boundary instead.
- **No single-caller pass-throughs in shared modules:** Do not add a
  construct-specific export or parameter to a shared module when the shared
  module does not interpret it and the caller can compose existing generic
  primitives instead. Keep shared exports construct-neutral and justified by
  shared lifecycle or invariant enforcement.
- **Scoped resource lifecycles:** Any resource with setup/teardown (temp
  workspaces, locks, sessions) should expose a scoped `withX` / `publishX`
  wrapper so callers do not write manual `try/finally` cleanup.
- **Composability over control flags:** Avoid boolean control-flag parameters
  or mode-overloaded arguments that branch a function into two unrelated
  behaviors; split into single-purpose composable functions. Legitimate domain
  boolean values (for example `setVisibility(element, false)`) are fine — this
  is review guidance, not a syntactic prohibition.
- **Low complexity & expressivity:** Keep cyclomatic complexity within the
  `pnpm lint` limit (`scripts/complexity.mjs`). Nesting depth and function
  length are advisory warnings (`node scripts/complexity.mjs --warnings`) — do
  not artificially split a cohesive resource lifecycle just to satisfy a
  line-count threshold. Avoid `try/catch` for ordinary validation control flow
  (explicit `try/catch` at filesystem, transaction, and cleanup boundaries is
  fine), and never take shortcuts that weaken invariants (e.g., treating
  shallow `Object.isFrozen` as deep immutability).
- **Reuse before copying:** Before writing a helper, search the package for one
  that already does the job. When a new construct parallels an existing one (a
  rule, mode, parser or test), share what they have in common instead of
  copying the nearest sibling.
- **Mandatory diff audit:** Before finishing a change, inspect `git diff` from
  the perspective of duplication (including with code outside the diff),
  cyclomatic complexity, expressivity, composability, and loose coupling. Refactor any violation before running the final verification
  gate. Only add or raise a `scripts/complexity-baseline.json` entry with an
  explicit architectural justification in its `reason` field, never merely to
  silence lint.

## Command-line contract

Third-party tools, such as agent skills, run these CLIs and rely on what they
print. The contract is the `--help` text, the exit codes, the first line of an
error, and the stdout lines the help documents (for example `PASS <id>` and
`Run record: <path>`).

| CLI                       | Declaration                                                                                                  | Contract                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `journey-mesh`            | [`packages/journey-cli/src/index.ts`](packages/journey-cli/src/index.ts)                                     | [`contract/journey-mesh.help.txt`](packages/journey-cli/contract/journey-mesh.help.txt)                                   |
| `journey-executor-appium` | [`packages/journey-executor-appium/src/runtime/cli.ts`](packages/journey-executor-appium/src/runtime/cli.ts) | [`contract/journey-executor-appium.help.txt`](packages/journey-executor-appium/contract/journey-executor-appium.help.txt) |
| `journey-service-android` | [`packages/journey-service-android/src/cli.ts`](packages/journey-service-android/src/cli.ts)                 | [`contract/journey-service-android.help.txt`](packages/journey-service-android/contract/journey-service-android.help.txt) |
| `journey-service-ios`     | [`packages/journey-service-ios/src/cli.ts`](packages/journey-service-ios/src/cli.ts)                         | [`contract/journey-service-ios.help.txt`](packages/journey-service-ios/contract/journey-service-ios.help.txt)             |
| report renderer scripts   | [`apps/report-renderer/cli/args.ts`](apps/report-renderer/cli/args.ts)                                       | [`contract/report-renderer.help.txt`](apps/report-renderer/contract/report-renderer.help.txt)                             |

Each CLI declares its commands once as a `CliDefinition` from
`@openuji/journey-plugin/cli`. Parsing, defaults, usage lines, help and argument
errors are derived from it. Do not parse arguments or write help text by hand,
and keep defaults the CLI owns in the declaration, not in code.

To change the contract:

1. Change the declaration and the behaviour together.
2. Run `UPDATE_CLI_CONTRACT=1 pnpm test` and review the diff of the contract
   files. A diff you did not intend is a bug to fix, not a snapshot to accept.
3. In the package's `test/contract.test.ts`, test every promise the help makes:
   defaults, printed lines and exit codes.
4. Name the contract change in the pull request description. Removing or
   renaming a command, option, printed line or exit code breaks third-party
   tools.

Never edit a contract file, or rerun `UPDATE_CLI_CONTRACT`, just to make a
failing test pass. A new bin needs a contract file and a test that checks it;
`pnpm lint` (rule 12) fails without them.
