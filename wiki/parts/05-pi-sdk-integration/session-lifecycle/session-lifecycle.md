# session-lifecycle

## Stance

The session manager is a coordinator, not the SDK. It owns the *shape* of a session — resource paths, extensions, tool selection, event router wiring, lock ownership — but delegates every actual agent operation to the SDK's `AgentSession`. Three invariants dominate: **the SDK is externalized**, so runtime imports use `await import('@earendil-works/pi-coding-agent')`; **every parent and child session receives the same canonical `ModelRuntime`**; and **the session lock is acquired before the SDK opens the session file**, so a concurrent VS Code window (or standalone desktop) cannot double-mount the same session.

## Role

[`PiSessionManager`](../../../../src/pi/session.ts#L68) is one class per tab. Its main methods form the user-facing contract:

- [`initialize()`](../../../../src/pi/session.ts#L178) — creates the resource loader, opens or creates the SDK session, activates the runtime.
- [`prompt(text, images?, files?, onStarted?)`](../../../../src/pi/session.ts) — SDK `session.prompt()`; marks turn started via `_turnLifecycleOpen = true`. Direct prompts and persistent goals signal their preview through `onStarted` only for the SDK's `preflightResult('started')`, before the first user message. A handled input does not own the next transcript entry.
- [`steer(text, images?, files?)`](../../../../src/pi/session.ts#L692) — mid-turn steering; distinct from `prompt` in that the SDK routes it as an intra-turn signal rather than a new user message.
- [`followUp(text, images?, files?)`](../../../../src/pi/session.ts#L698) — sequential prompt that shares the turn lifecycle with the previous one.
- [`compact(customInstructions?)`](../../../../src/pi/session.ts#L719) — SDK compaction; standalone compaction is session maintenance and deliberately does not write model-turn lifecycle markers.
- [`abort()`](../../../../src/pi/session.ts#L731) — cancels the current stream.
- [`newSession()`](../../../../src/pi/session.ts#L757) / [`initializeFromPath(sessionPath)`](../../../../src/pi/session.ts#L774) / [`loadSession(sessionPath)`](../../../../src/pi/session.ts#L810) — fresh, restore-by-path, and replace-active variants.
- [`forkSession(entryId?)`](../../../../src/pi/session.ts) — copies this session's branch into a new session file and returns its path. Unlike the three above it does not replace the active session: the SDK's `SessionManager.createBranchedSession()` writes a fresh JSONL whose header records this session as its `parentSession`, so the tab that owns the source keeps streaming while the copy opens elsewhere. Omitting `entryId` forks from the current leaf (a whole-chat clone); passing one forks the branch up to that entry. The fork is then reopened once to settle its trailing turn-lifecycle marker before any tab binds it. When restoring or loading the source session, pass its directory to `SessionManager.open` explicitly: since Pi 1.8 an omitted directory would place forks in the default store for the session's cwd rather than beside the original.
- [`setModel(provider, modelId)`](../../../../src/pi/session.ts#L736), [`setThinkingLevel(level)`](../../../../src/pi/session.ts#L747) — runtime model / thinking control. `getCurrentModel()` and `serializeState()` also project `AgentSession.getAvailableThinkingLevels()` so the client offers only levels the selected model accepts without clamping.
- [`applyToolSelection(disabled)`](../../../../src/pi/session.ts#L260) — per-tab tool denylist via `session.setActiveToolsByName()`.
- [`getSessions()`](../../../../src/pi/session.ts) — lists sessions on disk (long-running; hence the 120 s timeout floor documented in [Part II § protocol-runtime](../../02-shared-protocol-and-contracts/protocol-runtime/protocol-runtime.md)).
- [`getTranscriptPage(sessionId, beforeEntryId?, limit?)`](../../../../src/pi/session.ts) — projects a lazy UI page from `SessionManager.getBranch()` through the SDK's `sessionEntryToContextMessages`; this deliberately bypasses compact model context without parsing JSONL directly.
- [`getTranscriptUserTurnCount()`](../../../../src/pi/session.ts) / [`getFirstTranscriptUserMessage()`](../../../../src/pi/session.ts) — full-branch checkpoint ordinal and legacy title-migration helpers.
- [`getSessionCost()`](../../../../src/pi/session.ts) — projects the SDK's cumulative billed session cost for provider-specific turn accounting.

[Persistent goals](../../../../src/pi/persistent-goal.ts) are a Pi Code workflow for OpenAI and Codex GPT chats, not a provider reasoning level. Each parent session registers a normally inactive `complete_goal` tool. An explicit start or resume fixes model and thinking selection and activates that tool for the run. `agent_before_settle` can add a hidden reminder and request one continuation after ordinary SDK work, up to the selected budget per start or resume. Defaults are eight automatic continuations and 30 minutes. Neither limit has an application-defined maximum. Long waits are scheduled in chunks against the original deadline because Node converts timeout delays above 2,147,483,647 ms to 1 ms. Each limit can independently be disabled by entering a number below one, stored as zero. With no time limit the run still owns cleanup and preflight cancellation through `activeRun`, but has no timeout. A configured timer aborts even ongoing work. `pi-code.goal-limits` entries persist the budget on the current branch independently of clearing a goal. The one-shot switch is transient and resets on replay. Completion clears the goal; a reported blocker, Stop, Pause, terminal error or limit leaves it paused. Clear aborts a running goal and removes it. The tool is removed from the active set on settlement.

Turn-lifecycle bookkeeping uses `markTurnStarted() / markTurnCompleted()` in [session.ts](../../../../src/pi/session.ts); interruption detection consults `getLatestTurnLifecycleStatus` + `hasIncompleteTurnTail` from [interrupted-turn.ts](../../../../src/shared/interrupted-turn.ts).

The session exposes two distinct message projections. `AgentSession.state.messages` remains the compact context used for model operations, rollback, and token accounting. UI history comes from the complete selected branch (`SessionManager.getBranch()`), is converted with the SDK's public `sessionEntryToContextMessages`, filters hidden custom messages, and is paged backwards by stable session-entry id. Compaction entries become visible summary markers but never replace earlier user-visible turns.

SDK `session_info` is the durable chat-title source. Manual `/name` already writes it; unnamed legacy sessions are lazily migrated from the first user message on the complete branch. The compact tail is never consulted for title fallback, so reload or History open cannot rename a chat to a later prompt.

During initialization, the manager obtains the process-wide runtime from [`getModelRuntime()`](../../../../src/pi/auth.ts), applies the SecretStorage bridge, prepares custom providers/metadata, and passes `modelRuntime` to `createAgentSession()`. It does not construct per-tab auth or model registries. For a fresh chat, `SessionManager.create()` supplies the future session path but may leave its directory absent. Pi Code creates just that directory before [locking the session](../../07-safety-and-reversibility/writable-session-lock/writable-session-lock.md); the SDK still owns the first JSONL write. The runtime is also passed into the subagent factory, so child model lookup and credentials remain synchronized with the parent. Child sessions expose their cumulative SDK cost through `ChildSessionHandle.getSessionCost()`; `SubagentManager` reduces that to one invocation delta and `PiSessionManager.onSubagentUsage` forwards the neutral start/end events for host-specific provider accounting.

For fresh chats (`initial` and `new`), the manager resolves `pi-code.defaultModel` by ID or, when empty, looks up the last explicit provider and model ID together in `ModelRuntime.getAvailableSnapshot()`. Lookup runs after binding extensions so providers registered during startup are available. If there is no match or the switch fails, the SDK's initial model stays selected. `restore` and `load` leave model selection to the SDK's branch replay. Only a successful user `setModel` updates the host's `lastModel` preference. Do not pass `persist: true` to the SDK: that would also change defaults outside Pi Code.

Session settings remain SDK-owned. With Pi SDK 1.11.0, prompt cache warming defaults to `idle`, which can issue billable refreshes between runs for up to 30 minutes when the SDK expects them to pay for themselves; only an explicit global Pi `cacheWarming` setting overrides it (`streaming` preserves the pre-1.5.1 default, `off` disables warming). Project settings do not control this billable behavior. Pi Code's cache selector changes request retention, not the warming mode, and the extension does not write a global warming preference during the upgrade.

Pi SDK 1.5 and later validate tool arguments as JSON Schema through `pi-schema`. Pi Code's existing TypeBox-built JSON Schemas remain accepted without changing its direct TypeBox dependency, but TypeBox-only refinements or codecs would not be evaluated by SDK tool validation. Do not infer TypeBox validator behavior from the schema builder used by a tool.

Each parent session composes its SDK `Agent.onPayload` hook with [`createCacheRetentionPayloadHook`](../../../../src/pi/cache-retention-request.ts). `setCacheRetention()` changes only that session's future requests; `turn_start` snapshots the choice before asynchronous auth and the hook rewrites the final concrete Anthropic, Bedrock-Claude, or direct OpenAI payload immediately before dispatch, deriving the fixed TTL from that final object (including OpenAI's model-specific 30-minute versus 24-hour long mode). The request record is attached to its assistant `message_end`; an auth failure before payload construction carries no record and cannot cool an older valid observation. This avoids the process-global `PI_CACHE_RETENTION` fallback racing between concurrently active tabs while preserving the SDK's original `streamFunction` identity for compaction and branch-summary auth handling. The environment remains only as a compatibility fallback when no session override exists.

`_buildResourceLoader()` [session.ts:465](../../../../src/pi/session.ts#L465) is where a session's *world* is assembled. It dynamically imports `DefaultResourceLoader` from the SDK, then supplies:

- `additionalExtensionPaths` — bundled Pi packages resolved via [`getBundledPiPackagePaths`](../../../../src/pi/bundled-packages.ts) (see [bundled-pi-packages](../bundled-pi-packages/bundled-pi-packages.md)).
- `additionalSkillPaths` — Agent Skills paths from [`getStandardSkillPaths()`](../../../../src/pi/standard-resources.ts#L6).
- Extension factories — todo, LSP (opt-in), codex-monitor, raw-recorder, image-compat-guard, tool-selection-guard, subagent, claude-compat. Factories are functions the SDK invokes at extension activation; each factory has access to session state.

The resource loader and `createAgentSession` share a `SettingsManager` initialized from the host workspace's trust state. Without this, the SDK creates a second manager that trusts the project by default. After discovery, the VS Code host's `useWorkspaceTrustForMcp` opt-in sets `mcp-project-servers` to `allow` in the trusted parent session's extension runtime only if the bundled adapter registered the flag. This happens before `session_start`; no workspace root means no project trust. See [bundled-pi-packages](../bundled-pi-packages/bundled-pi-packages.md) for disabled entries and the separate script tool guard.

The tool-selection-guard [`createToolSelectionGuard`](../../../../src/pi/tool-selection-guard.ts#L27) closes a subtle hole: even when a tool is on the denylist, the Pi `mcp` gateway would still be able to reach it via proxy. The guard intercepts `mcp` gateway calls and blocks disabled targets. The controller and guard use `resolveStoredToolName` to match a full direct tool name to the MCP 7 adapter's shortened name when that name is registered and the original is not. Project allowlists remain exact.

The image-compat guard [`createImageCompatGuard`](../../../../src/pi/image-compat-guard.ts) keeps an image-bearing chat usable after the model changes. It reads the active model lazily through `() => this._session?.model` and, on the SDK `context` event, replaces image blocks with `OMITTED_IMAGE_PLACEHOLDER` text whenever the model's `input` lacks `image`. Only that one request is rewritten — the stored history keeps its images, so switching back to an image-capable model restores them. Without the guard, a provider with a mixed line-up (DeepSeek's Flash models take images while V4 Pro is text-only) rejects every later request in the chat: the chat panel blocks only *new* attachments, and the SDK request builder emits image blocks from user messages without consulting `model.input`. A model with no `input` metadata is treated as image-capable, matching the chat input's optimistic `supportsImages !== false` rule.

[`PiSessionRuntime`](../../../../src/pi/session-runtime.ts#L15) is the state-machine wrapper around a single `AgentSession`. It exposes `start<State>()`, `replace<State>()`, `clear()`, `dispose()`. `_install()` binds the listener and returns state; `_invalidateCurrent()` unbinds, disposes, and releases the session lock.

Process CWD is changed to the workspace root before resource discovery [session.ts:314](../../../../src/pi/session.ts#L314) so MCP adapters find `.mcp.json` files at the expected location.

## Keywords

**Types:**
- `PersistentGoals` — [persistent-goal.ts](../../../../src/pi/persistent-goal.ts); per-session continuation, timer and branch replay.
- `PiSessionManager` — class [session.ts:68](../../../../src/pi/session.ts#L68)
- `PiSessionRuntime` — class [session-runtime.ts:15](../../../../src/pi/session-runtime.ts#L15)
- `AgentSession` — SDK type; not our declaration, imported dynamically
- `DefaultResourceLoader` — SDK class; instance built by `_buildResourceLoader`
- `ModelRuntime` — one process-wide SDK runtime passed to parent and child sessions

**Methods — user-facing:**
- `initialize` — [session.ts:178](../../../../src/pi/session.ts#L178)
- `prompt`, `steer`, `followUp`, `compact`, `abort` — [session.ts:680–731](../../../../src/pi/session.ts#L680)
- `newSession`, `initializeFromPath`, `loadSession`, `getSessions` — [session.ts:757–810](../../../../src/pi/session.ts#L757)
- `forkSession` — branch-copy to a new session file; never replaces the active session [session.ts](../../../../src/pi/session.ts)
- `setModel`, `setThinkingLevel`, `setCacheRetention`, `getSessionCost`, `applyToolSelection`, `getRegisteredToolNames`, `getRegisteredToolsInfo` — [session.ts](../../../../src/pi/session.ts)
- `getTranscriptPage`, `getTranscriptUserTurnCount`, `getFirstTranscriptUserMessage` — full-current-branch UI projection and migration helpers [session.ts](../../../../src/pi/session.ts)
- `markTurnStarted`, `markTurnCompleted` — [session.ts:912](../../../../src/pi/session.ts#L912)

**Methods — internal:**
- `_buildResourceLoader` — [session.ts:465](../../../../src/pi/session.ts#L465)
- `_unresolvedToolCallNames` — tool calls on a branch that never receive their result [session.ts](../../../../src/pi/session.ts)
- `_sealForkedTurnLifecycle` — writes the closing turn-lifecycle marker into a freshly forked session file [session.ts](../../../../src/pi/session.ts)
- `_lastCompleteEntryId` — furthest branch point at which no tool call is still awaiting its result [session.ts](../../../../src/pi/session.ts)
- `_createSessionRuntime` — bootstrap path
- `_activateSessionRuntime` — post-bootstrap binding
- `_install`, `_invalidateCurrent` (runtime) — [session-runtime.ts:115](../../../../src/pi/session-runtime.ts#L115)
- `createCacheRetentionPayloadHook` — request-scoped provider payload composer [cache-retention-request.ts](../../../../src/pi/cache-retention-request.ts)

**Methods — guards:**
- `createToolSelectionGuard()` — [tool-selection-guard.ts:27](../../../../src/pi/tool-selection-guard.ts#L27)
- `createImageCompatGuard()` — [image-compat-guard.ts](../../../../src/pi/image-compat-guard.ts)

**Methods — resources:**
- `getStandardSkillPaths()` — [standard-resources.ts:6](../../../../src/pi/standard-resources.ts#L6)

**Attributes / markers:**
- `_turnLifecycleOpen` — internal flag toggled between prompt start and completion
- `additionalExtensionPaths` / `additionalSkillPaths` — resource loader options
- `sessionEntryToContextMessages` — dynamically imported SDK projector cached for synchronous transcript state assembly
- Process CWD change → happens before SDK session opens

**Namespaces:**
- [src/pi/session.ts](../../../../src/pi/session.ts) — `PiSessionManager`
- [src/pi/session-runtime.ts](../../../../src/pi/session-runtime.ts) — `PiSessionRuntime`
- [src/pi/standard-resources.ts](../../../../src/pi/standard-resources.ts) — Agent Skills paths
- [src/pi/tool-selection-guard.ts](../../../../src/pi/tool-selection-guard.ts) — MCP-proxy denylist guard
- [src/pi/image-compat-guard.ts](../../../../src/pi/image-compat-guard.ts) — per-request image stripping for text-only models
- [src/pi/cache-retention-request.ts](../../../../src/pi/cache-retention-request.ts) — per-session request-scoped cache-retention payload hook

## Lifecycle edges

**Depends on:**
- [event-router](../event-router/event-router.md) — the manager owns an `EventRouter` and binds it into the SDK session listener.
- [models-and-auth](../models-and-auth/models-and-auth.md) — canonical `ModelRuntime`, model resolution, and SecretStorage overrides.
- [bundled-pi-packages](../bundled-pi-packages/bundled-pi-packages.md) — `additionalExtensionPaths` is fed from this list.
- [claude-sdk-compat](../claude-sdk-compat/claude-sdk-compat.md) — claude-compat extension is one of the factories.
- [Part III § platform-ports](../../03-portable-chat-core/platform-ports/platform-ports.md) — session platform ports (workspace, settings, dialogs, lock, extensions, codex usage) come from this surface.
- [Part IV § vscode-session-platform](../../04-platform-adapters/vscode-session-platform/vscode-session-platform.md) — the concrete adapter that supplies those ports in the VS Code host.

**Used by:**
- [activation-and-registration](../../01-extension-host-substrate/activation-and-registration/activation-and-registration.md) — each new tab spawns a `PiSessionManager` whose bootstrap is documented there.
- [bundled-pi-packages](../bundled-pi-packages/bundled-pi-packages.md) — the resource loader that consumes the paths is built there.
- [chat-host-and-service](../../03-portable-chat-core/chat-host-and-service/chat-host-and-service.md) — every `dispatchDirectPrompt` bottoms out in a Pi session prompt.
- [checkpoint-rollback-redo](../../07-safety-and-reversibility/checkpoint-rollback-redo/checkpoint-rollback-redo.md) — `PiSessionManager` owns the `AgentSession` whose `SessionManager` branch leaf the history half of a rollback moves.
- [claude-sdk-compat](../claude-sdk-compat/claude-sdk-compat.md) — `createClaudeContextExtension` is registered as an ExtensionFactory during resource-loader construction.
- [desktop-host-lifecycle](../../10-standalone-desktop-host/desktop-host-lifecycle/desktop-host-lifecycle.md) — `PiSessionManager` instantiated per tab.
- [lsp-tools](../../11-auxiliary-systems/lsp-tools/lsp-tools.md) — the extension factory is one of the resource-loader factories.
- [models-and-auth](../models-and-auth/models-and-auth.md) — acquires the runtime during session initialization.
- [plan-mode-and-todos](../../08-message-flow-discipline/plan-mode-and-todos/plan-mode-and-todos.md) — the ToDo extension is one of the factories handed to the resource loader.
- [raw-mode](../../11-auxiliary-systems/raw-mode/raw-mode.md) — recorder is created / mounted / bound per session.
- [steering](../../08-message-flow-discipline/steering/steering.md) — `PiSessionManager` exposes the three SDK operations.
- [tab-registry-and-runtime](../../03-portable-chat-core/tab-registry-and-runtime/tab-registry-and-runtime.md) — `TabRuntime.session` is a `PiSessionManager` whose disposal semantics originate there.
- [writable-session-lock](../../07-safety-and-reversibility/writable-session-lock/writable-session-lock.md) — session acquisition / release call sites.

## See also

- **Rule — replay never starts billable work.** Restore the latest `pi-code.persistent-goal` custom entry on the selected branch as paused, including after rollback or redo. A null marker means cleared or completed. Only an explicit start or resume arms the timer. Do not send new prompts from `agent_end` to continue a goal: the SDK owns the pre-settlement boundary, and external queued messages still wait for final settlement.
- **Rule — cache retention is request-scoped for parent sessions.** Do not replace the payload hook with a process-global environment write: two tabs can prepare different modes while provider authentication or another pre-request await is in flight. Also do not wrap `Agent.streamFunction`: the SDK compares the default function by identity when choosing compaction and branch-summary authentication behavior.

- **Rule — a fork seals its own trailing turn.** A cut made mid-turn copies that turn's `started` marker while the matching `completed` stays behind the cut, and a branch ending on a user message reads as unanswered. Either one makes the fork open under the "previous turn was interrupted" warning, which is false: the branch was trimmed deliberately. `_sealForkedTurnLifecycle` reopens the new file and appends `completed` when the branch reads as unfinished, so the state is durable and a reload agrees with it. Do not suppress the warning at the UI layer instead — the detector reads persisted entries precisely so it survives reloads.
- **Rule — a fork point may not sever a tool call from its result.** `createBranchedSession()` copies a branch verbatim and reconciles nothing, so a branch cut between an assistant's `toolCall` block and the matching `toolResult` yields a context every provider rejects. `forkSession` walks the prospective branch through `_unresolvedToolCallNames` before writing anything. The two fork kinds then diverge: an explicitly chosen branch point is the user's decision and is refused with the offending tool named, while a clone means "this chat" and its leaf sits mid tool call whenever the agent is still streaming — so it silently backs up to `_lastCompleteEntryId` and only fails when no point on the branch is complete. Do not move this rule into the UI — what a provider accepts is not a webview concern.
- **Rule — SDK imports are dynamic.** `await import('@earendil-works/pi-coding-agent')` inside async methods; never top-level import. The package is externalized in [esbuild.js](../../../../esbuild.js) and resolved by VS Code's module loader at runtime.
- **Rule — one runtime across sessions.** Parent and child `createAgentSession()` calls receive the process-wide `modelRuntime`; creating a private runtime would split credentials and provider state.
- **Rule — session lock before session open.** The session-creation path acquires the sidecar lock before `SessionManager.open()` reads the session file. Reversing the order opens a race with another host / window. Acquisition goes through `_acquireSessionLock`, which reclaims a lock whose owner is provably gone — see [Part VII § writable-session-lock](../../07-safety-and-reversibility/writable-session-lock/writable-session-lock.md).
- **Pattern — resource loader is a description, not a build step.** Extension factories, skill paths, package paths are handed to the SDK; the SDK is responsible for validating and loading them.
- **Pattern — turn lifecycle is a marker on the session entry list.** Interrupted turns are detected by inspecting persisted entries (`getLatestTurnLifecycleStatus`) — not by looking at in-memory flags that reset on reload. Only model turns write these markers: standalone compaction does not, because the SDK emits `compaction_end` before `compact()` resolves and an intermediate `started` marker would falsely publish an interruption warning after every successful compact. Compaction inside a real turn remains covered by that turn's existing marker.
- **Pattern — one branch, two projections.** Model calls use the SDK's compact `state.messages`; the UI uses paged `getBranch()` output. Never replace model context with expanded history or derive user-visible history from compact context.
- **Pattern — auto titles become session metadata.** The first full-branch user message is sanitized once and appended as `session_info`; later compactions, restores, and prompts only read that persisted value.
- **Pitfall — `process.cwd()` change is load-bearing.** MCP adapters expect to find `.mcp.json` at the workspace root; if the CWD isn't set correctly, they silently miss the file. Do not remove the `chdir` in `_buildResourceLoader`.
- **Pitfall — `applyToolSelection` alone is not enough.** The MCP gateway can proxy to any registered tool; the `tool-selection-guard` extension enforces the denylist at gateway level.
- **Pattern — `PiSessionRuntime.replace<State>()` is atomic.** It invalidates the current session (unbind, dispose, release lock) *before* installing the new one. Callers can rely on "at most one session bound at a time".
