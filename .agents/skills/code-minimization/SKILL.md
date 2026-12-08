---
name: code-minimization
description: Assess a stage, branch or package for duplicated or unnecessary code and, after approval, remove it without changing behaviour. Use only when the user explicitly asks for code minimization.
argument-hint: "[base-ref | path | --full]"
disable-model-invocation: true
---

# Code minimization

Find the smallest coherent implementation of behaviour that already exists. Remove mechanisms, not just lines. Judge code by what the behaviour and tests require, not by why it was added. "Nothing worth removing" is a valid result.

## Scope

The arguments set the scope:

- A path: all code under it.
- `--full`: the whole repository.
- A base ref, or no argument: the files changed since that base, uncommitted changes included. With no base, use the previous stage. That is the nearest commit below `HEAD` that another local branch points to, else the merge base with `main`.

## 1. Assess

Read each file in scope whole, not just its diff hunks. For each function, type, rule and test helper in scope, search its package and sibling modules for code of the same shape: the same filter/map chain, object spread, guard, parse loop, error mapping or test setup. A diff does not show a copy of code that already existed.

Look for:

- a construct written by copying its nearest sibling (a rule, mode, parser, observer or test) instead of sharing what they have in common;
- a private re-implementation of a helper the package already has;
- one rule, validation or piece of information implemented or represented twice within one boundary;
- state, flags, options, branches, fallbacks or wrappers that no requirement or test needs;
- test setup and assertion sequences repeated across cases.

## 2. Judge

Keep a candidate only if the change removes a mechanism and the result is no harder to follow. Drop it if it:

- only moves code, or makes the shared version switch between the copies' behaviours with a flag or mode (AGENTS.md: composability over control flags);
- couples packages to save a few lines, or removes validation at a trust boundary;
- changes a public export, a CLI contract or a test assertion.

Two copies that would change for different reasons are not duplication.

## 3. Propose and stop

Report one row per candidate: what disappears, where, estimated lines removed (source / tests) and risk. Then list what you examined and kept, with the reason. Report bugs you noticed separately; do not fix them here. Do not edit anything until the user approves.

## 4. Apply

Make only the approved, behaviour-preserving changes, kept apart from functional fixes. Tests may lose duplicated setup, never cases or assertions. Run the verification gate from AGENTS.md and the `test:browser` script of every touched package that has one. Report `git diff --shortstat` for source and tests separately, and every check that failed or was not run.
