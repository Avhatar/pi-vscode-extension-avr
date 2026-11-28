# AGENTS.md

## Project Overview

Pi Code is a VS Code extension providing editor-tab chat panels (with an activity-bar launcher sidebar) for the Pi coding agent SDK (`@earendil-works/pi-coding-agent`). It supports multi-tab sessions, cross-provider named and ad-hoc subagents, inline diffs, checkpoints/rollback, a dedicated settings page, message queuing during streaming, mid-stream steering, slash-command skills, per-chat ToDo, Plan Mode, and opt-in LSP tools.

## Language

**English only.** Every artefact that lives in the repository must be written in English: source code, identifiers, comments, commit messages, CHANGELOG entries, READMEs, design docs, agent skills (`.agents/skills/**`), issue templates, configuration files, UI strings — without exception. This applies even when the conversation with the user is in another language.

The chat with the user can be in any language they prefer; the moment something is being written to a file or commit message in this repo, switch to English.

```bash
npm install          # install dependencies
npm run compile      # build extension + webview bundles (esbuild)
npm run watch        # watch mode
npm run test:unit    # vitest unit tests
npm run test:all     # unit + integration tests
```

Press F5 in VS Code to launch an Extension Development Host for manual testing.

## Packaging (VSIX)

```bash
npm prune --omit=dev    # strip devDeps from node_modules
npm run package         # vsce produces pi-code-<version>.vsix
npm install             # restore devDeps for further development
```

The prune step is required because `vsce` packages everything in
`node_modules/` that isn't ignored, and the hoisted layout makes it
non-trivial to walk only production dependencies. Pruning first
guarantees the VSIX contains exactly the runtime tree. With the current
bundled SDK, provider integrations, web tooling, and native helper binaries,
the compressed VSIX is roughly 90 MB; dependency updates can change this.

Install the resulting `.vsix` with `code --install-extension <file>
--force` or via the **Extensions: Install from VSIX...** command.

`.vscodeignore` keeps `src/**` out of the package but unignores
`src/webview/styles/**`, because `chat-panel.ts`, `launcher-view.ts`,
and `settings-panel.ts` load CSS via `vscode.Uri.joinPath(extensionUri,
'src', 'webview', 'styles', ...)` at runtime. Do not add a
`node_modules/**` ignore rule
with a `!node_modules/@earendil-works/**` exception -- that strips the
hoisted transitive deps (`proper-lockfile`, `undici`, `glob`, ...) and
breaks activation with `Cannot find package 'proper-lockfile'`.

The Pi SDK once shipped its own `npm-shrinkwrap.json`, which pinned a nested
`brace-expansion` older than the root's. The root declares 5.0.12 explicitly,
and `npm install` runs `scripts/ensure-safe-brace-expansion.js --repair`, which
removes a nested copy only while it is older than the floor in that script, so
Pi's `minimatch` resolves the root package.
`npm run package` repairs once more after `npm prune` and then verifies the
physical resolution before creating a VSIX.

As of Pi SDK 1.0.1 the shrinkwrap is no longer published at all, so there is no
nested copy to repair: the repair is a no-op and the verifier confirms the root
`brace-expansion` that Pi's `minimatch` now resolves directly. Keep both steps:
they guard the resolution that actually ships, and a future SDK release can
start pinning transitive dependencies again. Do not suppress the package-time
verifier or remove the direct fallback.

**Dependency-change approval boundary.** Never add, remove, upgrade, downgrade,
pin, override, deduplicate, or introduce repair logic for any production or
development dependency without the user's explicit approval for that separate
dependency change. This applies during release preparation, audit review,
build/package troubleshooting, and unrelated feature work. Report advisories,
proposed versions, compatibility risk, and test scope, then stop before editing
`package.json`, lockfiles, dependency repair scripts, or the resolved dependency
graph. Routine install/prune/restore commands that preserve the already-approved
dependency graph remain part of the documented build pipeline. Existing approved
workarounds, such as the `brace-expansion` repair above, are not blanket
permission for additional dependency changes.

**Security advisories are not a reason to change a dependency.** Decide every
dependency change on the functionality it buys this project, and nothing else.
Pi Code is a local developer tool: the input its dependencies parse comes from
the user's own workspace, their own configured MCP servers, and the models they
chose to talk to, so an `npm audit` finding is not a threat model here. Do not
propose, schedule, defer, or re-raise a dependency change whose justification is
an advisory. Do not report advisory counts in status updates, completion
reports, changelog entries, or release notes, and do not run `npm audit` as a
verification step. When a version bump happens to be wanted on functional
grounds, argue it on those grounds alone. A dependency that is behind but does
everything the project needs is not a problem to be fixed.

## Standalone Desktop (private submodule)

The standalone desktop app lives in a separate **private** repository at
<https://github.com/Avhatar/pi-code-standalone> and is attached to this repo
as a git submodule at [`standalone/`](standalone/). Public contributors can
develop the VS Code extension without initializing the submodule — a plain
clone leaves `standalone/` empty and `npm install`, `npm run compile`,
`npm run test:*`, `npm run package` all work without it.

Everything about the standalone app — its language, layout, dependencies,
assets, roadmap, and development notes — lives inside the private submodule.
The public extension repository intentionally documents none of that; the
public/private split is the whole point of the submodule and duplicating
internals here would leak private context and require constant re-syncing.
Maintainers working on the standalone app should read the docs inside
`standalone/` after initializing the submodule.

The Electron `standalone/desktop/` sub-app was **retired on 2026-07-22**.
The pi-vscode-extension git history preserves the Electron sources for
reference, and the wiki articles under
[`wiki/parts/10-standalone-desktop-host/`](wiki/parts/10-standalone-desktop-host/)
are marked *(retired)* and kept as a historical snapshot.

**Explicit policy inside the private submodule.** It exists precisely so
the standalone desktop application can use whatever code and assets it needs
without polluting the public extension repository or per-file license gating.
Any file inside `standalone/` may be freely referenced from renderer code
and bundled into any desktop artifact the Rust host produces. Do not add
exclusion filters, "must not appear" assertions, or license annotations for
files that already exist inside the submodule. The single project invariant
is the **public/private split**, not per-asset gating.

Consequences for day-to-day work:

- Public contributors work on the VS Code extension without initializing the
  submodule — `standalone/` is empty on a plain clone.
- Maintainers with access: clone with
  `git clone --recurse-submodules <main-repo>`, or on an existing checkout
  run `git submodule update --init standalone`.
- Pull upstream standalone changes with
  `git submodule update --remote standalone`; the extension repo then shows
  a modified `standalone` gitlink that you commit when you want a specific
  extension release to pair with a specific standalone commit.
- When you edit files inside the submodule, commit and push from **inside**
  `standalone/` (that lands on `pi-code-standalone`). Then, in the extension
  repo, commit the resulting `standalone` gitlink bump so the pairing is
  recorded.
- Never copy files out of the private submodule into the public extension
  repo. Files must never appear in the VS Code extension VSIX or any other
  public artifact — `standalone/**` is already excluded from the VSIX by
  `.vscodeignore`, and that exclusion is the enforcement point.
- The private submodule is scoped to the standalone desktop app. Public
  assets that legitimately belong to the extension (for example
  [media/icons/](media/icons/)) stay in the public repository and follow
  normal open-source hygiene.

## Architecture

There are two separate bundle targets (configured in `esbuild.js`):

1. **Extension host** (Node.js, CJS) -- `src/extension.ts` entry point, output to `out/extension.js`. Has access to the `vscode` API and the Pi SDK (both externalized, not bundled).
2. **Webview bundles** (browser, IIFE) -- `src/webview/main.ts` and `src/webview/settings.ts`, output to `out/webview/`. These run inside VS Code webview iframes with no Node.js or vscode API access. They communicate with the extension host via `postMessage`.

The Pi SDK packages (`@earendil-works/pi-coding-agent`, `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`) are externalized in esbuild and loaded at runtime by the extension host.

## Key Conventions

- **Typed message protocol**: All communication between extension host and webviews goes through typed message unions defined in `src/shared/protocol.ts`. Add new message types there before implementing handlers.
- **Tab isolation**: Each chat tab has its own `PiSessionManager`, `DiffManager`, and `CheckpointManager`. State is never shared between tabs.
- **No direct DOM libraries**: The webview UI is built with vanilla TypeScript and DOM APIs. No React, no framework. Rendering uses an `el()` helper for element creation and manual DOM updates.
- **CSS variables**: Webview styles use VS Code's CSS custom properties (e.g. `--vscode-editor-background`) for theme compatibility. Never hardcode colors.
- **SecretStorage for secrets**: API keys are stored via `vscode.SecretStorage`, never in `settings.json` or plaintext.
- **Message queuing**: While streaming, user messages are queued in the tab runtime and auto-dispatched as new prompts on `agent_settled`. Do not dispatch from `agent_end`: the SDK still reports the session as busy until settlement, so a normal prompt will be rejected and lost. Compaction counts as busy for the same reason and on both sides: anything typed then is queued rather than prompted (`DirectPromptCallbacks.isSessionBusy()` is the authoritative check, since published state lags the session), and a compaction that ran *outside* a run releases the queue on `compaction_end`, because no `agent_settled` follows it. Steering (mid-stream injection) is a separate path via `AgentSession.steer()`.
- **Skills / slash commands**: Skills are loaded from the Pi SDK and surfaced in the webview via a `getSkills` message. The webview renders a slash-command menu triggered by `/` in the input.
- **RawMode**: Opt-in per-chat developer view of every event and provider payload the agent exchanges with the model, gated globally by `pi-code.rawMode.enabled` (default off). Disabling the setting stops all capture channels immediately and hides the chat-panel Raw View icon; existing recordings remain available for explicit deletion. Storage is keyed by Pi `sessionPath` (the stable identity used across window reloads), not by tabId. Data lives in append-only JSONL under `context.globalStorageUri.fsPath/raw/<sha256>.jsonl`, and cleanup piggy-backs on `deleteHistorySession` (same call site as `_subagentStore.deleteByParentSessionPath`). Enabled recording is unbounded — no redaction and no retention policy; only user-initiated Clear removes data. Two capture channels feed the recorder: the inline Pi extension (`pi.on(...)` for harness-level events including `before_provider_request`, `after_provider_response`, `context`, and streamed `message_update` events) and `EventRouter.onAll(...)` for `AgentSession`-only events (`entry_appended`, `queue_update`, `compaction_*`, `auto_retry_*`, `thinking_level_changed`). The channels are recorded verbatim without dedup — the collated view groups them visually.

## Cross-Harness Agent Resources

Keep repository guidance portable across Pi Code, Codex, Cursor, Gemini CLI, GitHub Copilot, Claude Code, Hermes, and other compatible harnesses.

- **Always-on instructions:** This root [`AGENTS.md`](https://agents.md) is the canonical source of project policy. It must remain self-contained because import syntax is not universal. Add nested `AGENTS.md` files only for directory-scoped overrides; the closest applicable file wins.
- **Reusable workflows:** Store project skills in `.agents/skills/<skill-name>/SKILL.md` following the [Agent Skills](https://agentskills.io) specification. `.agents/skills` is the cross-client discovery convention; do not make `.pi/skills`, `.claude/skills`, `.cursor/skills`, or another vendor directory the source of truth.
- **Named implementation agents:** Store neutral definitions in `.agents/agents/*.md`. There is not yet a mature cross-harness subagent-definition standard: Claude/Cursor use Markdown with differing fields, Codex uses TOML, and `.agents/agents` remains an emerging draft convention. Therefore `AGENTS.md` must also describe each project agent's routing boundary so a harness can reproduce the role even when it cannot parse the definition natively.
- **Compatibility shims:** Vendor files may only bridge to canonical resources. `CLAUDE.md` intentionally contains `@AGENTS.md`; it must not accumulate independent policy. Do not duplicate skill bodies or agent instructions across vendor directories because copies drift.
- **Runtime capability remains local:** Instructions never grant tools, permissions, models, trust, or isolation. A harness must map canonical intent onto capabilities it actually provides and report unsupported constraints rather than silently weakening them.

### Skill discovery and routing

Harnesses with native `.agents/skills` discovery use the standard metadata automatically. Other harnesses must use the catalogs below for routing. Before entering a matching workflow, read its canonical `SKILL.md` completely and follow supporting files only when that skill directs it.

- Match both the trigger and the target scope; a useful-sounding skill from another domain is not automatically applicable.
- Load only the skills needed for the current phase. Do not turn every task into the longest possible workflow.
- When several skills apply, follow the composition rules below rather than running them as unrelated checklists.
- Skills refine the workflow but never override this `AGENTS.md`, grant tools or agents, relax isolation, or transfer parent-owned review and verification to a child.
- Do not re-run a completed gate without cause: for example, an approved design proceeds to planning or execution rather than returning to brainstorming.

#### Pi Code project workflows

These skills apply to work on this TypeScript VS Code extension. The `pi-code-` prefix avoids collisions with user-level skills loaded alongside project resources.

| Skill | Invoke when | Canonical file |
|---|---|---|
| `pi-code-brainstorming` | A feature or technical problem has unresolved requirements, meaningful design choices, or cross-boundary architecture trade-offs. Skip it for exact, approved, read-only, or repository-answerable work. | `.agents/skills/pi-code-brainstorming/SKILL.md` |
| `pi-code-writing-plans` | An approved design must become an ordered, file-specific, verifiable implementation plan. Do not use it to reopen design or begin implementation unless execution was also requested. | `.agents/skills/pi-code-writing-plans/SKILL.md` |
| `pi-code-executing-plans` | Executing an approved Pi Code implementation, migration, documentation, or investigation plan while preserving order, scope, and verification gates. | `.agents/skills/pi-code-executing-plans/SKILL.md` |
| `pi-code-systematic-debugging` | Investigating a bug, unexpected behavior, flaky test, performance regression, activation/build/package failure, or F5-versus-installed-VSIX difference. Establish root cause before fixing. | `.agents/skills/pi-code-systematic-debugging/SKILL.md` |
| `pi-code-test-driven-development` | Implementing testable behavior or a regression fix where an automated test or deterministic guard can fail before production code changes. | `.agents/skills/pi-code-test-driven-development/SKILL.md` |
| `pi-code-dispatching-parallel-agents` | A task has at least two independently understandable, verifiable, non-overlapping slices. Use it as an independence gate, not a reason to manufacture parallel work. | `.agents/skills/pi-code-dispatching-parallel-agents/SKILL.md` |
| `pi-code-requesting-code-review` | A meaningful or risky change is ready for independent review before merge, release, or handoff. | `.agents/skills/pi-code-requesting-code-review/SKILL.md` |
| `pi-code-code-reviewer` | Performing an independent review: requirement compliance first, then Pi Code implementation quality and production readiness. | `.agents/skills/pi-code-code-reviewer/SKILL.md` |
| `pi-code-receiving-code-review` | Evaluating or implementing review feedback; verify each technical claim and push back with evidence when needed. | `.agents/skills/pi-code-receiving-code-review/SKILL.md` |
| `pi-code-verification-before-completion` | Before claiming work is fixed, complete, passing, performant, merge-ready, package-ready, or release-ready. Unavailable checks remain explicitly unverified. | `.agents/skills/pi-code-verification-before-completion/SKILL.md` |
| `build-deploy` | The user asks to build, compile, package, deploy, install, create a VSIX, bump/release a version, publish, hand a build to users, write or update release notes, or supplies the documented standalone test-deploy shortcut. Owns both `CHANGELOG.md` and `RELEASES.md`. | `.agents/skills/build-deploy/SKILL.md` |
| `commit` | The user asks to inspect/finalize uncommitted work, draft a commit message, or commit changes. | `.agents/skills/commit/SKILL.md` |
| `wiki-read` | Orienting on any system, tool, or pipeline in this repo before greping code or planning changes touching it. Read the wiki before the code so reasoning starts from real context. Skip when the wiki is empty (no `wiki/parts/**` content), when reading a specific file you already know, or when the task is a small localized edit inside a file you just touched. | `.agents/skills/wiki-read/SKILL.md` |
| `wiki-maintain` | After every repository change, check whether existing wiki facts are affected and update the relevant articles in the same work. Also use it for explicit sync requests and drift audits. Escalate only before creating a new article, chapter, or appendix entry, or when the correct documentation cannot be determined from the approved change. | `.agents/skills/wiki-maintain/SKILL.md` |

#### Workflow composition

- **Unclear feature:** `pi-code-brainstorming` -> user approval -> `pi-code-writing-plans` when a standalone plan is requested or needed -> `pi-code-executing-plans` when executing that approved plan.
- **Exact or already-approved feature:** skip brainstorming. Use `pi-code-test-driven-development` for each testable behavior and execute directly, or use the planning/execution pair when scope warrants an explicit plan.
- **Defect or failing check:** start with `pi-code-systematic-debugging`; after identifying the cause, use `pi-code-test-driven-development` or the nearest deterministic regression guard before the focused fix.
- **Parallel work:** apply `pi-code-dispatching-parallel-agents` only after decomposition proves independence; all root subagent isolation and parent-ownership rules still apply.
- **Review:** for meaningful or risky changes, use `pi-code-requesting-code-review`; the reviewer follows `pi-code-code-reviewer`. Process findings with `pi-code-receiving-code-review`, then re-review materially changed areas.
- **Completion:** apply `pi-code-verification-before-completion` before final status claims. Verification is proportional to the claim; compile, unit, integration, manual F5, and installed-VSIX checks prove different boundaries.
- **Deployment and commit:** `build-deploy` and `commit` are explicit user-intent workflows, not automatic final steps. Never package, install, bump a version, or commit merely because implementation finished. Which build reaches users is the user's decision and cannot be inferred from the repository; but once they name that version, everything the release owes is part of that same work — `CHANGELOG.md` entries, the version bump, the `RELEASES.md` entry, and the rebuild that puts it inside the VSIX — and none of it waits for a further request.
- **Repo orientation (soft):** When working with an unfamiliar system, tool, or pipeline in this repo, consult the wiki at [`wiki/`](wiki/) via `wiki-read` before greping code — the wiki is hypothesis-priming, not authoritative. If the wiki is still empty (no `wiki/parts/**` content), skip this step and fall back to source-first investigation; report the gap so it can be filled later. This is guidance, not a gate — trivial local edits and tasks in files you just touched don't need it.
- **Wiki sync (required):** After every repository change, assess whether the behavior, architecture, configuration, workflow, rule, pitfall, identifier, path, or user-visible fact described by the existing wiki has changed. When it has, invoke `wiki-maintain` automatically and update the affected existing articles plus `wiki/changelog.md` in the same work and commit as the source change; do not wait for a separate user request. Run the wiki validators before completion. Changes with no documented impact still require the assessment but no wiki edit. Escalate only when a new article / chapter / appendix entry may be needed, when an approved source change leaves the correct documentation genuinely ambiguous, or when the source change itself appears to violate an unresolved project invariant.

The parent agent always retains integration, final diff review, fresh verification, package/release acceptance, and user-facing reporting.

Keep the skill catalog above synchronized when project skills or workflow bundles are added, renamed, or removed.

## Subagent Orchestration

Subagents are implementation hands owned by the parent agent. The user defines reusable agent types in Markdown and gives goals to the parent; the parent proactively chooses, delegates to, reviews, and integrates child work. Do not ask the user to select agents or manage child lifecycle operations unless they explicitly requested a particular named agent.

### Discovery and routing

- Treat an active `subagent` tool as the user's opt-in to autonomous delegation; do not ask for per-child permission when delegation is useful.
- Treat each loaded agent definition's `description` as its routing contract. Select a matching named agent automatically when the delegated task fits that description.
- If no named definition fits, synthesize a temporary ad-hoc role with focused instructions instead of asking the user to define or select an agent.
- Honor an explicitly requested named agent when it is available and policy-allowed.
- Do not hardcode assumptions that `scout`, `planner`, `reviewer`, or any other profile must exist. Definitions may come from trusted `.agents/agents/**/*.md`, legacy or user agent files, adapted harness resources, packages, or ad-hoc invocation instructions.
- Run independent children concurrently through sibling tool calls in one response; keep dependent work sequential and keep fan-out to the minimum useful number.
- Use exact `provider/id` model references or explicit parent-model inheritance. Never silently fall back when a named definition or invocation selected an unavailable model.
- Keep delegation depth at one: child agents never receive the `subagent` tool.

### Current project agents

This repository currently ships **no** project-scoped named-agent definitions in `.agents/agents/`. The parent therefore routes to user-level definitions, adapted harness resources, bundled package agents, or synthesizes an ad-hoc role, following the discovery rules above.

When a project-scoped agent is added, document it here in a table with columns `Agent | Use when | Do not use when | Canonical file`, stating a precise routing boundary. Keep the agent file's `description` and that table consistent.

### Delegation contract

Before spawning a child, the parent must provide:

- one self-contained outcome;
- relevant file or directory paths;
- invariants and behavior that must remain unchanged;
- explicit acceptance criteria;
- the expected report or artifact;
- a narrow tool allowlist whenever the full agent tool set is unnecessary.

Prefer delegating at least one suitable implementation slice during non-trivial code work so the subagent path remains continuously exercised. Do not manufacture busywork merely to invoke an agent, and do not delegate tasks the parent cannot review.

### Execution and integration

- Use foreground execution when the parent needs the result before continuing. Use background execution only for genuinely independent work.
- A parent must not finish while any background child remains active. Pi Code holds `agent_end` behind a background-lifecycle barrier, batches every settled result into a mandatory follow-up turn, and reaches final `agent_settled` only after the parent has had that review turn. An explicit user Stop is the escape hatch and cancels the owned background runs.
- Child progress is supervised from completed tool sequences rather than wall-clock silence: three identical consecutive sequences trigger a bounded steering nudge to change approach or finalize partial findings. Provider waits, retries, permission waits, and materially different arguments are not loops; timeout and `maxTurns` remain the hard stops.
- Narrow read-only investigations to `read`, `grep`, `find`, and `ls`, plus the read-only Language Server query tools when they are enabled.
- Leave the child turn budget alone unless the work genuinely needs more than the default. One turn is one child response including its tool calls, so budgets sized like conversation turns strand the child mid-task. An agent definition's own `maxTurns` is a floor a per-call value cannot lower.
- Write-capable background runs require `isolation: worktree`. Worktree isolation is also the preferred default for substantial child edits. Parallel/background writes must be rejected in non-Git workspaces until an equivalent isolation strategy exists.
- The parent owns all child lifecycle decisions. Inspect results, steer or stop when needed, review isolated diffs, apply accepted patches, run verification, and clean preserved worktrees without asking the user to manage these steps.
- Never apply a worktree patch before reviewing it. Never treat a child's claim that tests pass as evidence; children do not have `bash`, and the parent must run the relevant commands.
- Shared-workspace child writes must remain foreground, use the writer lease, and flow through the parent Diff/Checkpoint pipeline.
- After integration, report delegation transparently in chat: what task was sent, what the child returned, what the parent accepted or rejected, and which verification the parent ran. The launcher is an observation surface with expandable Task/Result rows and Dismiss only, not a lifecycle control panel.

### Parent-only responsibilities

Do not delegate final ownership of:

- architecture and product behavior;
- security, trust, permission, model-fallback, or isolation policy;
- cross-subsystem integration decisions;
- final diff review and conflict resolution;
- compilation, tests, packaging, deployment, or release acceptance;
- changelog/version decisions unless the delegated task names a purely mechanical edit and the parent reviews it afterward.

## Bundled Pi extensions

Pi extensions (npm packages keyed `pi-package`, e.g. `pi-web-access`) ship **inside the VSIX** and are surfaced to Pi via `DefaultResourceLoader.additionalExtensionPaths`. Pi Code itself never invokes `pi install` at activation and never writes to the user's `~/.pi/settings.json`.

**One bundled package does write there, deliberately.** `pi-mcp-adapter` 5.0.0 and later add `-builtin:mcp` to the `extensions` array in the user's global Pi settings, once per adapter version, so Pi's built-in MCP extension stops running beside the adapter that replaces it. The adapter skips this when it is handed a config path, but that channel is `createMcpAdapter({ configPath })` or a `--mcp-config` argument, and neither is reachable for a bundled package loaded through `additionalExtensionPaths`: the adapter's main entry is TypeScript that only Pi's own loader executes, and the argv belongs to VS Code. The write is accepted because MCP is central to this project's pipeline, it is bounded (once per version, skipped entirely when the user already has an explicit `builtin:mcp` entry, and reversible under Built-in extensions in `pi config`), and it only turns off a component the adapter supersedes in-session anyway. Do not extend this to other packages, and do not treat it as permission for Pi Code's own code to touch that file.

**Why this approach:** the VSIX must be self-contained. `pi install npm:<pkg>` writes into `~/.pi/settings.json` and `~/.pi/npm/node_modules/`, neither of which is owned by us, bundled in the VSIX, or guaranteed to survive a marketplace install. Feeding paths directly to the resource loader keeps the install fully offline, deterministic, and removable when the user uninstalls the extension.

**Tradeoff:** Pi extension versions are pinned to the VSIX release. Bumping `pi-web-access` (or any other Pi extension) requires cutting a new extension version. The upside is that an upstream regression in a Pi extension cannot break the plugin between our releases.

### How to add a new Pi extension

1. `npm install <package> --save` — it MUST be a production dependency. `devDependencies` are stripped by `npm prune --omit=dev` before packaging and will not appear in the VSIX.
2. Append the package name to `BUNDLED_PI_PACKAGES` in `src/pi/bundled-packages.ts`. Extension activation resolves that list from `ExtensionContext.extensionUri.fsPath` with `getBundledPiPackagePaths(...)`, injects the absolute package directories through the session resource paths, and `_buildResourceLoader` passes them to `DefaultResourceLoader` via `additionalExtensionPaths`. Pi's package manager treats each directory as a local pi-package and auto-discovers `pi.extensions` and `pi.skills` from the package's own `package.json` manifest — no separate skills wiring needed.
3. Confirm `.vscodeignore` does not exclude `node_modules/<pkg>/**`. The current rules leave `node_modules/` alone, so most packages ship without changes.
4. Smoke-test the produced VSIX in a clean VS Code window: open a chat, confirm the new tools appear in the active tool list, and any new skills show up in the slash-command menu (`/`).

### Don't

- Don't call `pi install npm:<pkg>` from extension code, activation, or a `postinstall` script. It pollutes user-global state, requires network on first run, and the package lands outside the VSIX.
- Don't rely on a transitive dependency to bring the package in — declare it explicitly in our root `package.json` so `npm prune --omit=dev` cannot drop it.
- Don't write registration files into `~/.pi/` or `<workspace>/.pi/` to make Pi see the package. The resource loader picks bundled extensions up directly from `node_modules/` via `additionalExtensionPaths` — no settings round-trip needed. What a bundled package does to its own user-global state once loaded is a property of that package, assessed when it is added or upgraded; see the `pi-mcp-adapter` note above.

## File Layout

| Path | Purpose |
|---|---|
| `src/extension.ts` | Activation, command/provider registration |
| `src/shared/protocol.ts` | Typed message interfaces (ClientMessage, ServerMessage, etc.) |
| `src/pi/session.ts` | Wraps Pi SDK AgentSession lifecycle |
| `src/pi/bundled-packages.ts` | List of Pi extensions shipped in the VSIX (see "Bundled Pi extensions") |
| `src/pi/models.ts` | Model registry helpers |
| `src/pi/auth.ts` | Auth storage singleton |
| `src/pi/events.ts` | EventRouter for agent session events |
| `src/controllers/chat-controller.ts` | VS Code chat orchestration, transport, host effects, and command routing |
| `src/core/chat/chat-service.ts` | Portable Pi event-derived tab projection, prompt, streaming-command, and queue lifecycle, and serialized chat state assembly |
| `src/core/chat/tab-registry.ts` | Portable tab membership, insertion order, lookup, and active-tab selection |
| `src/providers/launcher-view.ts` | Activity-bar `WebviewViewProvider` (launcher: new chat, settings, history, Plan Mode toggle, per-tab ToDo) |
| `src/providers/chat-panel.ts` | Editor-area `WebviewPanel` per chat |
| `src/providers/chat-panel-serializer.ts` | Restores chat panels across `Reload Window` |
| `src/providers/settings-panel.ts` | WebviewPanel for the settings page |
| `src/providers/raw-panel.ts` | WebviewPanel + serializer for RawMode; opens Beside via `pi-code.openRawView` and survives Reload Window keyed by `sessionPath` |
| `src/core/raw/` | Portable RawMode ring buffer, recorder, and process-wide registry |
| `src/core/ports/raw-storage.ts` | Portable RawMode storage port (append JSONL, readRange, list, deleteSession, clearAll) |
| `src/adapters/vscode/raw-storage.ts` | Node adapter — writes `globalStorageUri/raw/<sha256(sessionPath).jsonl>` plus a small manifest.json and per-file meta sidecars |
| `src/pi/raw-recorder-extension.ts` | Inline Pi extension that mirrors every `pi.on(...)` event into the recorder |
| `src/webview/raw.ts` | RawMode webview UI (Timeline / Firehose views) |
| `src/webview/styles/raw.css` | RawMode webview styles |
| `src/core/files/` | Portable file-change tracking and checkpoint rollback/redo state machines |
| `src/core/ports/file-state.ts` | Portable synchronous filesystem and diff-presentation contracts |
| `src/adapters/vscode/workspace-file-state.ts` | VS Code workspace path and Node filesystem adapter |
| `src/adapters/vscode/diff-presenter.ts` | VS Code diff editor and virtual before-content presentation |
| `src/providers/diff.ts` | Compatibility exports for file-change tracking and diff presentation |
| `src/providers/checkpoint.ts` | Compatibility export for portable checkpoint management |
| `src/providers/status-bar.ts` | Status bar item |
| `src/pi/todo/` | Per-chat persistent ToDo (reducer, replay, store, tool schema) |
| `src/pi/subagents/` | Agent registry/resolution, child runtime, persistence, lifecycle, worktree isolation, compatibility sources, and smoke scenarios |
| `.agents/skills/` | Cross-harness project workflows using the Agent Skills `SKILL.md` standard |
| `.agents/agents/` | Neutral project-scoped named-agent definitions; Pi loads these natively and other harnesses use the routing contract above or adapters |
| `src/pi/lsp/` | Opt-in Language Server tools (find_references, hover, …) gated by `pi-code.lsp.enabled` |
| `src/utils/diff.ts` | Myers diff algorithm |
| `src/webview/main.ts` | Chat UI (runs in webview) |
| `src/webview/launcher.ts` | Launcher sidebar UI (runs in webview) |
| `src/webview/settings.ts` | Settings UI (runs in webview) |
| `src/webview/styles/main.css` | Chat styles |
| `src/webview/styles/launcher.css` | Launcher styles |
| `src/webview/styles/settings.css` | Settings page styles |
| `media/icons/` | UI icons (36x36 grayscale PNGs) |

## Versioning & Changelog

The project uses [Semantic Versioning](https://semver.org/) and maintains
`CHANGELOG.md` in [Keep a Changelog](https://keepachangelog.com/) format.

**Every time you make code changes**, you must add entries to `CHANGELOG.md`
under `## [Unreleased]` using the appropriate subsections: `Added`, `Changed`,
`Deprecated`, `Removed`, `Fixed`, `Security`.

Rules:
- Write entries from the user's perspective, not implementation details.
- Each entry is one line starting with `- `.
- Group by type (Added, Changed, Fixed, etc.).
- Never leave `[Unreleased]` empty before a deploy — the bump script will refuse to run.

### Two changelogs: per-build and per-release

`CHANGELOG.md` records **every build**, including the many versions that are
only ever installed locally. It is a contributor artefact and is excluded from
the VSIX by `.vscodeignore`.

`RELEASES.md` is the **user-facing** history. `npm run package` passes it
through `vsce --changelog-path RELEASES.md`, which installs it into the VSIX as
`changelog.md`; that file is what the Marketplace renders on its Changelog tab
and what the in-chat `/changelog` command opens. Keeping the two apart is
deliberate: the per-build history is noise to a user who receives one version
in ten.

**Shape of the file.** Newest entry on top. Each entry consolidates everything
that arrived since the entry directly below it, so a user reads exactly one
entry — the one for the version they are upgrading to. Versions that were only
ever built locally never get an entry of their own; their changes are folded
into the entry above them, and their numbers are not mentioned.

**The top entry is the newest build, not a release.** It is an accumulator: the
bump retitles it to the version just built, and user-facing changes keep being
added to it build after build until the maintainer hands that build out. So a
top entry naming a version nobody received is correct, not a mistake — extend
it, never delete it.

**Which version users actually have is recorded in `release-state.json`**
(`lastPublishedVersion`). Nothing else in the repository knows it: git tags are
incomplete, the root `.vsix` files include local-only builds, `CHANGELOG.md`
stamps every bump, and the newest `RELEASES.md` entry is a build rather than a
handout. Read that file instead of asking the user what they last shipped.

The pipeline:

- `npm run version:*` and `deploy:*` stamp `CHANGELOG.md` and roll
  `RELEASES.md` forward — retitling the top entry to the new version and
  today's date while it is still unpublished, or opening a fresh entry above it
  once the top one is the published version. The bump never writes bullets:
  deciding what a user can observe is a judgement call.
- **After a bump that changed anything user-visible, write those bullets into
  the top entry as part of the same work.** That is the point of the rolling
  entry — the notes accumulate as the builds happen instead of being
  reconstructed from twenty `CHANGELOG.md` sections at publish time.
- `npm run package` runs `verify:release-notes`, which fails the build when the
  top entry's version does not match `package.json`, when an entry's
  "Everything new since X" line does not name the entry below it, or when
  `release-state.json` points at a version with no entry. An unfilled
  placeholder or an entry with no bullets is a warning, because nothing there
  can tell a local build from a release.
- When the user says a version went to users, run
  `npm run mark-released -- <version>`. It refuses any version that is not the
  newest entry and refuses an entry that is still a stub. From then on the next
  bump opens a new entry instead of extending that one.

Rules:
- **Never record a handout on your own initiative.** Which build reaches users
  is the user's decision and only theirs: bumping, packaging, `npm run deploy`
  and installing locally all happen constantly for versions that never leave
  the maintainer's machine. Never infer a release from a commit message, a
  built `.vsix`, or a finished release-looking task.
- Write bullets from the user's perspective, grouped as `Added` / `Changed` /
  `Fixed` / `Security`, one theme per bullet rather than one build per bullet.
  Drop pure refactors, port extractions, internal diagnostics, packaging
  plumbing, test coverage, and work on the private standalone app.
- The `-` test-deploy shortcut still never edits `RELEASES.md`;
  `verify:release-notes` only reads it.

When the user names the version that goes to users, run the whole procedure
without further prompting — mark it, make sure its entry is complete, rebuild
so the entry is inside the VSIX, verify the packaged `changelog.md`, and
report. Ask only what the repository genuinely cannot answer:

- **Which artefact**, if the named version is not the one in `package.json` —
  for example when an older `.vsix` from the repo root is being handed out.
- **Whether to rebuild**, if the working tree has changes that are not inside
  the already-built VSIX. The artefact and the source disagree, and only the
  user knows which one ships. Note that the notes themselves ship *inside* the
  package, so an entry completed after packaging requires a rebuild regardless.
- **What was last published**, only if `release-state.json` has no version
  recorded yet.

When deploying, use one of:
```bash
npm run deploy:patch   # bug fixes, small tweaks
npm run deploy:minor   # new features, backward-compatible
npm run deploy:major   # breaking changes
```

These commands automatically:
1. Validate that `[Unreleased]` has content
2. Bump version in `package.json`
3. Stamp `[Unreleased]` → `[x.y.z] - YYYY-MM-DD`
4. Add a fresh empty `[Unreleased]` section on top
5. Retitle the top `RELEASES.md` entry to the new version, or open a new one
6. Compile, prune, verify, package VSIX, restore deps, install into VS Code

## Common Pitfalls

- The webview bundles (`src/webview/`) cannot import `vscode` or Node.js modules. They are browser-only IIFE bundles.
- `tsconfig.json` excludes `src/webview/**/*` from the main TypeScript compilation. The webview files are compiled by esbuild only.
- The Pi SDK is dynamically imported (`await import(...)`) in `session.ts` because it is externalized and must be resolved at runtime by VS Code's module loader.
- When adding new settings, update both `package.json` (`contributes.configuration`) and `src/shared/protocol.ts` (`SettingsData` interface), then wire them in `settings-panel.ts` and `settings.ts`.
- API keys saved via the settings panel are bridged into Pi's canonical `ModelRuntime` by `src/pi/auth.ts` as non-persistent runtime overrides. `extension.ts` subscribes to `secrets.onDidChange` so a newly saved key takes effect without a window reload. Adding support for a new provider means appending its id to the `KNOWN_PROVIDERS` list in `auth.ts`.
- Verify the build by installing the produced VSIX into a real VS Code instance (`code --install-extension ... --force`) and reloading the window. The dev host (F5) resolves the full `node_modules` tree and will hide packaging bugs that only surface after install.
