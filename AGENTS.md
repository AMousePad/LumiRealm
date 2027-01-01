# Agent instructions for LumiRealm

Instructions for AI coding agents working in this repository. You must also follow[CONTRIBUTING.md](CONTRIBUTING.md).

All changes must be run through YAGNI+SOLID+DRY+KISS principles and only what passes should be kept. Enforce this before every commit. Most commits, you'll find you built too much shit and have to delete most of it.

Do not scope creep at any cost.

## What this project is

A Lumiverse extension that runs RisuAI character cards and modules (CBS macros, Lua triggers, display regex, lorebooks) inside the Lumiverse host. **RisuAI's behavior is the oracle.** Correctness means that it matches what RisuAI does.

## Commands

```bash
bun install             # setup
bun run build           # typecheck + bundles into dist/ + sandbox patches + safety check
bun run test            # fast suite; must pass before any commit
bun run test:slow       # corpus sweeps; no-op without tests/local_library data
bun run typecheck:all   # whole-tree typecheck including tests
bun run check:dead-code # unused files, exports and dependencies
```

`dist/` is committed. Any change to `src/` must be followed by `bun run build` and the rebuilt `dist/` included in the same commit.

## Branches

`main` is the only development branch. Branch from it and target it with PRs. `staging` is a read-only mirror of `main`, kept for users who installed from it, and a workflow fast-forwards it on every push to `main`. Never commit to `staging`.

## Rules

1. **Single scope.** One change per branch/PR: a single fix or one narrowly-scoped feature. Do not bundle large refactors, formatting, or unrelated improvements with a fix. Large multi-scope changes are rejected on the spot. Minimize lines changed and blast radius.
2. **RisuAI parity.** Never change core pipeline behavior (CBS evaluation, trigger dispatch, Lua runtime, display regex, lorebook activation) without reading the corresponding RisuAI source and matching it. Reference the Risu function you matched (`Risu's processScriptFull`) in the commit/PR text. Deliberate divergences must be flagged as such where they occur and well-motivated. Ask the user to clone the RisuAI repo if it doesn't exist.
3. **Tests are mandatory.** Every change ships with a test. Bug-fix tests must fail without the fix and pass with it. Place tests under `tests/<area>/` mirroring `src/<area>/`. Tests must run on a clean clone: any card-data dependency goes through `tests/helpers/local-library.ts` and must no-op when `tests/local_library/` is empty.
4. **Benchmarks for performance work.** Every performance change needs before/after numbers with methodology. Multiple performance changes in one PR each need their own benchmark.
5. **Consider the failure modes.** For fixes and performance changes, reason explicitly about edge cases, trade-offs, and regressions before finishing, and record the conclusions in the PR description.
6. **Linear history, clear commits.** Rebase; never merge-commit inside a branch. Single-line conventional commit messages (`fix(display): ...`). No reverts. Each commit should contain an individually reviewable portion and should NOT be stretched across multiple commits.
7. **No private references.** Comments, test names, and log strings must never contain absolute machine paths, private documentation references, or names of specific third-party character cards. Comments are 1-2 sentences, state the why (constraint, invariant, gotcha), and default to absent. No em dashes in comments or log strings. No explaining the code below.
8. **Loud failures.** Unsupported surfaces throw typed errors. Never add silent fallbacks, `return ""` stubs, or warn-and-continue paths for failures. Silent errors are the bane of tracability.
9. **Never commit card data.** `tests/local_library/` contents and any `.charx`/`.risum` files stay out. Do not write new tests that depend on this path.
10. **Rigorously review.** You must spawn a context-ablated subagent to review before you declare it ready for PR or make the PR. If the subagent finds any issues, you must address them before the PR, then run another round. This must be done on loop until no significant blocking issue is found. The prompt to give to the context-ablated subagent is as follows:

```### Notes for AI-assisted review

Act as a senior engineer doing a production PR review. Goal: find defects and risky assumptions, not style nitpicks.

Focus only on critical issues: potential bugs, correctness, security (including PHI exposure), reliability, and performance.

Rules:
- Do not invent problems to seem thorough.
- Do not comment on style, formatting, or naming unless it causes a bug.
- Skip anything a formatter, linter, or CI should enforce.
- If you're unsure, ask a targeted question instead of guessing.

Output:
- BLOCKING: issues that must be fixed before merge, each with the
  exact line and a concrete fix.
- If there are none, give a simple approval: "✅ lgtm"

Sources:
- https://www.josecasanova.com/blog/claude-code-review-prompt
- https://dev.to/nongdyz_d9c3069b1acb2a08c/10-ai-prompts-that-make-code-review-actually-useful-430i
- https://dev.to/novaelvaris/a-code-review-prompt-that-finds-bugs-not-nitpicks-2apc```


## Layout

One package ships three bundles: the worker (`src/host-backend.ts`), the browser frontend (`src/host-frontend.ts`) and the regex subprocess (`src/regex-runner.ts`).

- `src/backend.ts` composes the worker's services. Its helpers live in `src/backend/` and frontend message handlers in `src/handlers/`. `src/backend/stores.ts` binds the host stores they share.
- `src/state/<feature>/` holds worker services by feature: `characters`, `chat`, `display`, `images`, `lorebook`, `maintenance`, `modules`, `regex`, `settings`, `variables`, `viewer`.
- `src/interceptors/` has one file per host hook · `src/events/` host lifecycle events · `src/migrations/` stored-data upgrades · `src/payload/` import pipeline · `src/lumiagent/` LumiAgent bridge.
- `src/interpreter/` CBS evaluator, trigger and Lua runtime · `src/risu-compat/` CBS macro handlers · `src/frontend-lua/` Lua execution in the browser.
- `src/display/` display resolver · `src/bghtml/` background HTML · `src/ui/` drawer panels · `src/host-guard/` host version check.
- `src/core/` (card translation, regex engine, import formats, schemas), `src/util/` and `src/log/` sit at the bottom and never import from the folders above. The one exception is the trigger mapper, which reads the interpreter's opcode table.

Import rules checked by `bun run check:architecture` during the build and the fast suite:

- No import cycles, type imports included. Put shared contracts in a light `types.ts`, not in the implementation file.
- Worker-only code never reaches the browser bundle, and UI code never reaches the worker. Files in `src/state/` that the browser also runs are listed in the script.

Import rules for review:

- Import from the defining file. Do not add new barrel files.
- When you pass a service to a factory, forward every argument its dependency type declares. A wrapper with fewer parameters still typechecks and silently drops them.

- Discipline gates: `bun test tests/risu-compat/registry.test.ts` (handler/catalog alignment), `RISUAI_DIR=<risu checkout> bun tools/audit-handler-parity.ts` (stub detection; requires the RisuAI checkout path).
