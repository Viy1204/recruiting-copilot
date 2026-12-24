---
name: verify
description: "Offline verification skill for recruiting-copilot: read-only doctor, repo guardrails, full check suite (including shell tests), three-host relative-path skill parity and drift detection, synthetic workspace ledger/lock/budget journeys, fault-injection negatives with recovery, durable redacted evidence, and sandbox cleanup. Use when verifying recruiting-copilot changes offline without real accounts, candidate data, or production extensions."
---

# Verify recruiting-copilot (Offline)

Lightweight, repo-local offline verification entry for `recruiting-copilot`. Run all commands from the repository root (`recruiting-copilot`). For live HTTP/browser workbench flows use `.claude/skills/verify-recruit-board/SKILL.md`; for formal TLA+ state-machine checks use `.claude/skills/verify-recruit-<subsystem>/SKILL.md`.

## Safety Boundaries

- **Offline & synthetic only.** Use only local offline dependencies, disposable synthetic workspaces, and a unique temp sandbox outside the repo (`os.tmpdir()`).
- **Forbidden.** Never read `.env`/keys/credentials, download packages or network resources, touch real Boss/Liepin accounts or candidate data, publish online, touch production locks, reference OneDrive, launch persistent browsers, modify global dependencies, or leave background processes/scheduled tasks.
- **Process & env isolation (NO bare `npm run check`).** `tests/mirror.test.mjs` writes/deletes `~/.recruit-browser/__test_busy__.busy.json` inside `os.homedir()`. Never run bare `npm run check`. Always use `verify-offline.mjs check` / `node-check` / `run`, which builds a strict allowlist env redirecting `HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`/`APPDATA`/`LOCALAPPDATA`/`XDG_*`/`TMP*` into a disposable sandbox, asserts a fake-HOME sentinel before tests run, and confirms `~/.recruit-browser` stays untouched while the fake HOME receives it.
- **Evidence directory safety.** `--evidence-dir <new-outside-dir>` must not already exist (prevents overwriting old evidence), walks every existing ancestor with `lstat` (rejecting symlinks/junctions), verifies `realpath` stays outside the repo, sandbox, OneDrive, and sensitive user folders (`Desktop`/`Documents`/`Downloads`/`.ssh`/`.recruit-browser`), and creates a brand-new exclusive directory (`mkdir` `{ recursive: false }`). Validation runs before creating any sandbox, and cleanup always runs inside `finally`.
- **Do not trust `--dry-run` by name.** Always observe disk side effects (CSV bytes unchanged and no `runtime/` dir created).
- **Unbundled production extensions.** `cycle_guard.py` and OneDrive-based scheduled-cycle extensions are **not shipped** in this repository (only referenced as synthetic placeholders in `verification/deploy-ui.test.mjs`). Never borrow them from OneDrive or fake a passing budget check. `--cycle-guard-fixture <external-file>` (or `cycle-guard-check --file <external-file>`) performs a **static Python AST check only** (`python3 -B` `ast.parse`, zero execution), requiring real `def begin`/`def finish` definitions and a non-docstring `recruit-cycle.lock` string constant; comments, docstrings, placeholders, and syntax errors exit `1`, and passing still reports `budgetCoverageVerified: false`. When omitted, the step is honestly recorded as `skipped`.

## Surface & Feature Map

| Surface / Path | Entry Command (repo root) | Observable Pass Condition | Notes / Scope |
|---|---|---|---|
| Read-only doctor | `node .claude/skills/verify/scripts/verify-offline.mjs doctor` | Exit `0`, `ok: true`, Node `>=22`, version sync, clean root, guardrails `0` violations, `cycle_guard` reported as not bundled | Never mutates repo; warns if `sh` is missing from `PATH` |
| Static / equivalent build & type check | `npm run lint:guardrails` | Exit `0`, `PASS: repo guardrails (0 violations)` | Repo is plain ESM JS (no build/tsc step); `types/index.d.ts` has no `tsc` script in `package.json` |
| Full isolated check suite (Windows Node + WSL ext4 shell) | `node .claude/skills/verify/scripts/verify-offline.mjs check --evidence-dir <new-outside-dir>` | Exit `0`, `allChecksPassed: true`: steps 1/5–4/5 pass inside fake `HOME`/`TEMP` with strict parsed counts (0 fail/skip/todo/cancelled, no missing stats) AND both `.sh` tests pass in WSL ext4 `/tmp` (`wslWorkDirRemoved === true`, both `PASS` lines + exit `0`) | **Never run bare `npm run check`** (writes real `~/.recruit-browser/__test_busy__.busy.json`) |
| Three-host skill parity & drift | `node .claude/skills/verify/scripts/verify-offline.mjs parity` | Exit `0`, `ok: true`, `.agents/skills`, `.claude/skills`, `.qoder/skills` match `../../skills/<name>` (symlink or Windows `core.symlinks=false` relfile) and `commands/` | Detects missing entries, target drift, and cross-host mismatch |
| Ledger CLI + lock/budget + fault injections | `node .claude/skills/verify/scripts/verify-offline.mjs run --evidence-dir <outside-dir> [--with-wsl]` | Exit `0`, `ok: true`, `counts.fail === 0`, `sandboxRemoved: true`, `<outside-dir>/summary.json` survives cleanup | Pure synthetic workspace; covers positive journey + 9 fault-injection negatives (incl. `cycle_guard` contract verifier rejection) + optional WSL ext4 shell tests |
| Optional external `cycle_guard` contract | `node .claude/skills/verify/scripts/verify-offline.mjs cycle-guard-check --file <external-file>` | Exit `0` only if valid Python AST and contains `begin`/`finish`/`recruit-cycle.lock`; always reports `budgetCoverageVerified: false` | Static check only; rejects placeholders & syntax errors; never reads OneDrive or executes the script |
| Live web workbench (optional) | `node .claude/skills/verify-recruit-board/scripts/control-board.mjs ...` | See `.claude/skills/verify-recruit-board/SKILL.md` | Uses ephemeral port & synthetic workspace; do not drive shared/real workspaces |

## Doctor (Read-Only First Check)

```bash
node .claude/skills/verify/scripts/verify-offline.mjs doctor
```

Checks Node `>=22`, Git, POSIX `sh` availability, `package.json` / `package-lock.json` / `.claude-plugin/plugin.json` version sync, template root cleanliness (no `CONTEXT.md`, `01-jd`, `02-sourcing`, `03-interview`, `_shared`, `runtime`), `checkRepoGuardrails()`, three-host relative-path parity, and reports `cycle_guard.py` as `bundledInRepo: false`.

## Standard Verification Run

1. **Read-only doctor:**
   ```bash
   node .claude/skills/verify/scripts/verify-offline.mjs doctor
   ```
2. **Guardrails (equivalent static check; no build/typecheck script exists in `package.json`):**
   ```bash
   npm run lint:guardrails
   ```
3. **Full offline suite (positive + lock/budget/duplicate + fault-injection negatives + recovery + evidence + cleanup):**
   ```bash
   node .claude/skills/verify/scripts/verify-offline.mjs run --evidence-dir <external-evidence-dir>
   ```
   Optional synthetic fixture check (never OneDrive, never inside repo):
   ```bash
   node .claude/skills/verify/scripts/verify-offline.mjs run --evidence-dir <external-evidence-dir> --cycle-guard-fixture <external-synthetic-file>
   ```
4. **Full isolated check (DO NOT run bare `npm run check`):**
   ```bash
   node .claude/skills/verify/scripts/verify-offline.mjs check --evidence-dir <new-outside-dir>
   ```
   - Runs `scripts/check-all.mjs --skip-shell` strictly inside a disposable fake `HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`/`APPDATA`/`LOCALAPPDATA`/`XDG_*`/`TMP*` allowlist env, verifies the fake-HOME sentinel and that `mirror.test.mjs` creates `.recruit-browser` inside the fake HOME (real user directory untouched), and requires strict parsed stats (`tests > 0`, `pass === tests`, `0` fail/cancelled/skipped/todo) for steps 2/5, 3/5, and 4/5.
   - Then runs `wsl-shell`: verifies `/tmp` inside WSL is a real Linux filesystem (e.g. `ext4`/`tmpfs`, refusing `/mnt/*`), packs only the explicit 7-entry minimal allowlist from the **current working tree** (reflecting uncommitted modifications and deletions; rejecting symlinks, traversal, and credential-like filenames; never reading `HEAD` via `git archive`), streams the tar directly into an isolated `mktemp -d /tmp/rc-verify-wsl.XXXXXX`, verifies `ln -s` works, runs both `tests/install-dependencies.test.sh` and `tests/register-workspace-skills.test.sh` capturing individual exit codes and `PASS:` lines, removes the WSL sandbox via `trap`, verifies `wslWorkDirRemoved === true`, and writes redacted logs to `<new-outside-dir>`.
   - `node-check` alone always reports `allChecksPassed: false` because step 5/5 shell tests were not executed; only `check` (with both passing) reports `allChecksPassed: true`.

## Covered Fault-Injection Negatives (All in Disposable Copies)

`verify-offline.mjs run` never mutates real repository files. Inside `<sandbox>` it proves each failure triggers and then recovers:

1. `04a-neg-invalid-status`: free-text status `已排除-学历不符` → `LEDGER_STATUS_INVALID` (exit `1`), CSV unchanged.
2. `04b-neg-terminal-protection`: overwriting terminal row `已排除` without `--force-update` → `LEDGER_TERMINAL_BLOCKED` (exit `3`); explicit `--force-update` on synthetic row recovers (exit `0`).
3. `04c-neg-duplicate-rows`: duplicate `(name, role)` rows → `LEDGER_DUPLICATE_EXISTS` (exit `2`); restore single row → recovers (exit `0`).
4. `04d-neg-ledger-lock`: holds real `withWorkspaceLock(..., WORKSPACE_LOCK_FILES.ledger)` while spawning `ledger.mjs upsert` → `LEDGER_LOCKED` (exit `1`) with CSV unchanged; after release, recovery exits `0`.
5. `04e-neg-budget-limits`: oversized synthetic `CONTEXT.md` & `_internal` → real `workspace.mjs validate` emits `CONTEXT_OVERSIZED`, `CONTEXT_LINE_BUDGET`, `INTERNAL_OVERSIZED`; restore compact files → zero budget warnings. (In-repo file-size budget only; external `cycle_guard.py` daily channel budgets are not shipped here.)
6. `04f-neg-dangling-pointer`: broken JD path in synthetic `CONTEXT.md` → `workspace.mjs validate` exits `1` (`DANGLING_POINTER`); restore → exits `0`.
7. `04g-neg-host-parity-drift`: synthetic copy drift in `.agents/skills/ask-viy` (`../../skills/DRIFTED`) → `HOST_RELFILE_DRIFT` + `HOST_SET_DRIFT`; restore → `ok: true`.
8. `04h-neg-formal-sha256-drift`: mutated byte in disposable copy tracked by `verification/formal/coverage.json` → `formal-coverage-sha256-sync`; restore → `ok: true`.
9. `04i-neg-cycle-guard-contract`: verifies `cycle-guard-check` rejects broken Python syntax (`CONTRACT_SYNTAX_ERROR`), placeholders, comment-only (`# begin finish recruit-cycle.lock`), and docstring-only strings (`CONTRACT_DEFINITIONS_MISSING`), and only accepts real AST `def begin`/`def finish` + non-docstring `recruit-cycle.lock` string constants with `budgetCoverageVerified: false`.
10. `04j-neg-wsl-evaluator-guards`: verifies `evaluateWslShellOutcome` rejects early `exit 0` missing `PASS: install-dependencies` or `PASS: register-workspace-skills`, `wslWorkDirRemoved === null/false`, and missing workdir.
11. `06b-wsl-working-tree-fault-proof` (with `--with-wsl`): copies the 7-entry working-tree allowlist into a disposable `<sandbox>` copy, deliberately corrupts `register-workspace-skills.sh` → WSL fails; restores → WSL passes (`wslWorkDirRemoved === true`); deletes `tests/register-workspace-skills.test.sh` → WSL fails with `omittedDeleted`; replaces `tests/install-dependencies.test.sh` with bare `exit 0` → WSL check rejects (`ok: false`, `installDependenciesPassed: false`).

## Evidence & Cleanup

- `<external-evidence-dir>` must be outside both the repo and `<sandbox>` (and never OneDrive). If omitted, `verify-offline.mjs run` creates a unique directory under `os.tmpdir()` (`rc-verify-evidence-*`) and prints its path.
- Paths matching `<repo>`, `<sandbox>`, and `<evidence>` are redacted inside `summary.json` and `*.log`.
- Teardown runs in `finally` and deletes `<sandbox>` only (never `<external-evidence-dir>`), then verifies `sandboxRemoved: true` and that `summary.json` remains intact.
- After any manual or failed run, confirm no stray temp sandbox directories or verification processes remain, and keep the redacted evidence directory for inspection.

## Helper Reference

```bash
node .claude/skills/verify/scripts/verify-offline.mjs doctor [--root <dir>]
node .claude/skills/verify/scripts/verify-offline.mjs parity [--root <dir>]
node .claude/skills/verify/scripts/verify-offline.mjs check [--evidence-dir <new-dir>]
node .claude/skills/verify/scripts/verify-offline.mjs node-check [--evidence-dir <new-dir>]
node .claude/skills/verify/scripts/verify-offline.mjs wsl-shell [--evidence-dir <new-dir>]
node .claude/skills/verify/scripts/verify-offline.mjs cycle-guard-check --file <external-script>
node .claude/skills/verify/scripts/verify-offline.mjs run [--evidence-dir <new-dir>] [--with-wsl] [--cycle-guard-fixture <external-file>]
```
