# chat-host-and-service

## Stance

`ChatHost` is the application; `ChatService` is the reducer. The host owns every tab, mediates every dispatched intent, and calls into effects (persistence, focus, emit) that whatever platform it runs on injects. The service is stateless in the sense that it holds no tabs itself — it operates on a single `TabRuntime` passed in per call. That separation is deliberate: hosts differ per platform (VS Code, Electron, dev harness), but the reduction of an agent event stream into a `SerializedAgentState` is the same everywhere.

Nothing here imports `vscode`. Do not add such an import.

## Role

[`ChatHost<TTab>`](../../../../src/core/chat/chat-host.ts#L131) receives `ChatHostOptions<TTab>` at construction: a `TabRegistry`, a `ChatService`, a `ChatCommandService`, a per-tab factory, callbacks, a `stateContext`, `preferences`, `effects`, `eventEffects`. Its lifecycle surface is:

- [`createTab()`](../../../../src/core/chat/chat-host.ts#L158) — invokes factory, registers, calls `bindTab / persistTabs / tabsChanged / openTab` effects.
- [`createTabFromSessionPath(sessionPath, options?)`](../../../../src/core/chat/chat-host.ts) — registers a tab for a session already on disk. It registers only by default, because the panel serializer and the launcher attach their own view afterwards. `reveal` additionally activates the tab and fires `tabsChanged / openTab / publishState`; `name` renames both the tab and the new session file through `setSessionName`, instead of letting `refreshTabName` adopt the inherited one.
- The `forkSession` intent composes the two: `tab.session.forkSession(entryId?)` writes the copy, then `createTabFromSessionPath(..., { reveal: true, name })` brings it to the front. The source tab is never replaced and keeps streaming. `_forkTabName` supplies the name, because a fork inherits the source's stored name and would otherwise present two identically labelled editor tabs.
- [`restoreTabs(persisted, bootstrapTabId?)`](../../../../src/core/chat/chat-host.ts#L190) — batch restoration from serialized state.
- [`dropTab`](../../../../src/core/chat/chat-host.ts#L227), [`closeTab`](../../../../src/core/chat/chat-host.ts#L235), [`detachTab`](../../../../src/core/chat/chat-host.ts#L252) — three variants of removal (with / without minimum-size enforcement).
- [`activateTab`](../../../../src/core/chat/chat-host.ts#L244), [`switchTab`](../../../../src/core/chat/chat-host.ts#L258) — activation with different semantics.
- Feature toggles: [`setActiveTodoEnabled`](../../../../src/core/chat/chat-host.ts#L269), `setActiveSubagentsEnabled`, `setActivePlanModeEnabled`, `setActiveFileUndoViewEnabled`, `setActiveToolDisabled`, `setActiveToolsBulk`, `applyActiveToolSelection` (through [chat-host.ts:305](../../../../src/core/chat/chat-host.ts#L305)).
- [`getState(tabId?)`](../../../../src/core/chat/chat-host.ts#L358) — delegates to `chat.buildState`.
- [`dispatch(message, sourceTabId?)`](../../../../src/core/chat/chat-host.ts#L369) — routes through `ChatCommandService`, executes the returned intent through `_executeIntent` (host-owned side effects: model change, session load, tab lifecycle).
- [`handleEvent(tab, event)`](../../../../src/core/chat/chat-host.ts#L401) — the agent event bus; reduces via `ChatService`, applies chat-event-policy, dispatches queue, publishes state (state sync for `message_end` is deferred one microtask, see the pitfall below). `ChatController._subscribeTab` feeds it through one Promise tail per tab: async `agent_end` provider accounting must finish before a synchronously emitted `agent_settled` can release queued work.

[`ChatService<TTab>`](../../../../src/core/chat/chat-service.ts#L164) is the reducer. Its main entry [`reduceEvent(tab, event)`](../../../../src/core/chat/chat-service.ts#L171) mutates the tab runtime on `agent_start`, `turn_start`, assistant `message_start`, `tool_execution_start / end`, `auto_retry_start / end`, `compaction_start / end`, `message_end`, `message_update`; streams thinking / text tokens; projects model waiting and retry backoff into `ProviderActivity`; and forwards to the turn-notification gate on `agent_end` / `agent_settled`. Provider stream errors are classified at `agent_end`, where `willRetry` is known, so a retryable intermediate failure does not flash as a terminal chat error.

Turn accounting is a three-step protocol: [`beginAgentEnd(tab, outcome)`](../../../../src/core/chat/chat-service.ts) records duration and arms the notification gate, [`completeAgentEnd(tab, projection, accounting?)`](../../../../src/core/chat/chat-service.ts) commits duration plus provider-specific Codex/DeepSeek message metadata and the per-tool timing snapshot, and [`settleAgent(tab)`](../../../../src/core/chat/chat-service.ts) resolves the turn via `turnNotificationGate.onAgentSettled()`. `ChatHostEventEffects.compactionStarted/compactionEnded` separately forward compaction boundaries to host-specific accounting: an outside-run DeepSeek compaction has no `agent_end`, while an in-turn one remains part of the normal session-cost delta. Tool wall-clock accounting starts from `pendingTools`, records each completed call by stable tool-call id, and groups the current turn by display name; MCP grouping includes the server and remote tool so unrelated MCP calls do not collapse into one row.

The turn snapshot carries three tool breakdowns, rendered as separately named sections so no total can be mistaken for another. `toolStats` is what the agent called itself, delegation wrapper included (*only orchestrator tools time*). `childToolStats` is what its delegated runs called, grouped by tool rather than by child (*only subagents tools time*). `combinedToolStats` is own calls **minus** the `subagent` wrapper plus `childToolStats` (*total with subagents tools time*); the wrapper is excluded because its wall clock *is* the child's run, so keeping it alongside the child rows would report the same seconds twice. The latter two are omitted when no child tool ran in the turn, since they would then repeat or duplicate `toolStats`. Non-tool time is reported too. `modelWaitMs` is the turn's provider round-trips plus agent-loop overhead, derived as turn duration minus `turnToolBusyMs` and minus in-turn compaction — a **union of tool-execution intervals**, not a sum, because Pi runs a message's tool calls in parallel by default and summed durations therefore exceed real elapsed time. `subagentStats` remains the per-run view (*subagents total time and status*), and it measures whole runs rather than tools: a delegated run's wall clock is mostly provider round-trips and child session startup, so `subagentNonToolTime` derives that remainder for display and the two subagent figures reconcile. The webview repeats that row under both the child tool breakdown and the per-run list, because either section read alone otherwise leaves the gap unexplained.

Turn metrics outlive the extension host. `_persistTurnMetrics` writes them into the session branch as a plain `custom` entry (`pi-code.turn-metrics`) — the SDK only turns `custom_message` entries into context messages, so this costs no tokens, stays out of the chat, and is destroyed with the session and by checkpoint rollback. `restoreTurnMetrics` replays them back into `messageMeta`, `toolDurations`, and the running `totalTurnDurationMs`. It also hands the persisted delegated-run rows back to the tab via `adoptSubagentStat` and re-fills `subagentTurnKey`, so the manager's next snapshot recognises those runs instead of minting fresh rows, and a child that settles after the reload restates the turn that owns it. A turn is re-written when a background child settles after it closed, and replay takes the newest write per key.

Delegated runs are accounted on a separate channel because child sessions never reach `reduceEvent`. [`recordSubagentToolEvent(tab, event)`](../../../../src/core/chat/chat-service.ts) consumes the subagent manager's namespaced child tool events and accumulates per-run tool time; [`syncSubagentRuns(tab, runs)`](../../../../src/core/chat/chat-service.ts) reconciles the manager's run list into per-run status and wall-clock duration, and decides turn attribution from each run's own `queuedAt` against `agentStartTime`. `completeAgentEnd` attaches the rows for runs spawned during that turn — by reference, so a background child that settles later updates the closed turn's summary in place. Failed and cancelled runs are reported like completed ones.

[`dispatchDirectPrompt(tab, request, callbacks)`](../../../../src/core/chat/chat-service.ts#L346) is the entry point for user prompts — parses `/compact` inline, increments `turnCounter`, arms the notification gate, invokes `_runUserPrompt`. Before any of that it consults `callbacks.isSessionBusy()`: a session that is compacting, or still wrapping up between `agent_end` and `agent_settled`, rejects a plain prompt outright, so the text is appended to the queue instead (`{ kind: 'queued' }`) and released by the normal dispatch gate. Attachments cannot ride the queue, which stores text only, so a busy prompt carrying them throws rather than silently dropping them. Streaming controls flow through [`dispatchStreamingCommand`](../../../../src/core/chat/chat-service.ts#L383) (abort / steer / follow-up). Queue lifecycle is [`applyQueueControl(tab, command)`](../../../../src/core/chat/chat-service.ts#L402), [`reserveQueuedDispatch()`](../../../../src/core/chat/chat-service.ts#L443), [`dispatchNextQueued()`](../../../../src/core/chat/chat-service.ts#L449).

[`buildState(tab, context)`](../../../../src/core/chat/chat-service.ts) is the projection layer. It produces `SerializedAgentState`: compact model-context messages, a latest-page full-transcript projection, model, tools, streaming / compacting flags, transient `ProviderActivity`, session metadata, context usage, file changes, cache mode plus the selected model's estimated prompt-cache lifetime, controls (todos, subagents, tool selection, feature toggles), pending tools, streaming buffers, queued messages. Its busy projection is `isStreamingLocal || AgentSession.isStreaming`, because the SDK remains authoritative between a retrying attempt's `agent_end` and the next `agent_start`; presenting that gap as idle would enable the wrong send/steer controls. Runtime timing, per-turn tool and delegated-run statistics, prompt-cache observations, and provider-cost metadata are keyed by message identity (`assistantMetaKey`) and stamped onto or restored alongside the compact context and transcript; per-call tool durations are matched the same way by `toolCallId`. Every UI surface that needs "what does this tab look like right now?" calls it.

[`buildTranscriptPage`](../../../../src/core/chat/transcript-pagination.ts) pages any root-to-leaf entry sequence backwards by stable entry id. It counts projected entries rather than generated messages, skips metadata-only entries, never splits one entry's generated messages across pages, and marks a missing cursor so the client resets after a branch change.

## Role — files under src/core/chat

- [chat-host.ts](../../../../src/core/chat/chat-host.ts) — orchestrator
- [chat-service.ts](../../../../src/core/chat/chat-service.ts) — reducer + projection
- [chat-event-policy.ts](../../../../src/core/chat/chat-event-policy.ts) — see [chat-event-policy](../chat-event-policy/chat-event-policy.md)
- [chat-command-service.ts](../../../../src/core/chat/chat-command-service.ts) — see [chat-command-service](../chat-command-service/chat-command-service.md)
- [tab-registry.ts](../../../../src/core/chat/tab-registry.ts), [tab-runtime.ts](../../../../src/core/chat/tab-runtime.ts) — see [tab-registry-and-runtime](../tab-registry-and-runtime/tab-registry-and-runtime.md)
- [chat-application.ts](../../../../src/core/chat/chat-application.ts) — thin container coupling `TabRegistry` with per-tab dispose semantics
- [turn-notification-gate.ts](../../../../src/core/chat/turn-notification-gate.ts) — arms / clears the "session is done, notify" latch
- [chat-preferences.ts](../../../../src/core/chat/chat-preferences.ts) — user-preference bookkeeping across sessions
- [launcher-projection.ts](../../../../src/core/chat/launcher-projection.ts) — projects host state into `LauncherState` for the launcher webview
- [transcript-pagination.ts](../../../../src/core/chat/transcript-pagination.ts) — backwards current-branch transcript paging with stable entry cursors

## Keywords

**Types — orchestrator:**
- `ChatHost<TTab>` — [chat-host.ts:131](../../../../src/core/chat/chat-host.ts#L131)
- `ChatHostOptions<TTab>` — same file; DI bundle
- `ChatHostEffects`, `ChatHostEventEffects`, `ChatHostPreferencePort` — extension points

**Types — reducer:**
- `ChatService<TTab>` — [chat-service.ts:164](../../../../src/core/chat/chat-service.ts#L164)
- `ChatServiceTab` — structural constraint on the tab shape the reducer expects
- `AgentEndAccounting` — optional Codex account-window and DeepSeek monetary deltas committed to the last assistant message
- `TurnCompletionInfo` — result of `settleAgent`
- `TurnCompletionOutcome` — `'completed' | 'stopped' | 'failed' | 'truncated'` from [chat-event-policy](../chat-event-policy/chat-event-policy.md)
- `TranscriptPageItem<TMessage>`, `TranscriptPageSlice<TMessage>` — portable page records from [transcript-pagination.ts](../../../../src/core/chat/transcript-pagination.ts)
- `ToolCallDuration` — one completed tool call's display name and wall-clock duration from [tool-timing.ts](../../../../src/shared/tool-timing.ts)
- `ToolStatEntry` — per-display-name call count and summed duration for one turn from [tool-timing.ts](../../../../src/shared/tool-timing.ts)
- `SubagentStatEntry` — one delegated run's status, wall-clock duration, and child tool time from [tool-timing.ts](../../../../src/shared/tool-timing.ts)
- `SubagentToolEvent`, `SubagentRunTiming` — structural views of the subagent manager's child tool events and run lifecycle, kept local to [chat-service.ts](../../../../src/core/chat/chat-service.ts) so the reducer stays free of `src/pi` imports

**Methods — dispatch:**
- `dispatch(message, sourceTabId?)` — [chat-host.ts:369](../../../../src/core/chat/chat-host.ts#L369)
- `handleEvent(tab, event)` — [chat-host.ts:401](../../../../src/core/chat/chat-host.ts#L401)
- `reduceEvent(tab, event)` — [chat-service.ts:171](../../../../src/core/chat/chat-service.ts#L171)
- `dispatchDirectPrompt(tab, request, cb)` — [chat-service.ts:346](../../../../src/core/chat/chat-service.ts#L346)
- `dispatchStreamingCommand(cmd, cb)` — [chat-service.ts:383](../../../../src/core/chat/chat-service.ts#L383)
- `applyQueueControl(tab, cmd)` — [chat-service.ts:402](../../../../src/core/chat/chat-service.ts#L402)
- `dispatchNextQueued()` — [chat-service.ts:449](../../../../src/core/chat/chat-service.ts#L449)
- `buildState(tab, ctx)` — [chat-service.ts](../../../../src/core/chat/chat-service.ts)
- `buildTranscriptPage(entries, project, options)` — [transcript-pagination.ts](../../../../src/core/chat/transcript-pagination.ts)
- `recordSubagentToolEvent(tab, event)`, `syncSubagentRuns(tab, runs)` — [chat-service.ts](../../../../src/core/chat/chat-service.ts)
- `assistantMetaKey(message)` — stable turn-metadata identity for one assistant message [chat-service.ts](../../../../src/core/chat/chat-service.ts)
- `restoreTurnMetrics(tab)`, `annotateTranscriptPage(tab, page)` — [chat-service.ts](../../../../src/core/chat/chat-service.ts)
- `TURN_METRICS_CUSTOM_TYPE`, `collectPersistedTurnMetrics`, `parsePersistedTurnMetrics` — [turn-metrics.ts](../../../../src/shared/turn-metrics.ts)
- `mergeToolStats(...breakdowns)`, `isDelegationToolName(name)` — [tool-timing.ts](../../../../src/shared/tool-timing.ts)
- `accumulateToolStat`, `toolStatEntries`, `toolStatDisplayName` — [tool-timing.ts](../../../../src/shared/tool-timing.ts)
- `subagentStatStatus`, `sortSubagentStats`, `totalSubagentStats`, `parseSubagentStatEntries` — [tool-timing.ts](../../../../src/shared/tool-timing.ts)

**Methods — tab lifecycle:**
- `createTab()`, `createTabFromSessionPath(sessionPath, options?)` — [chat-host.ts](../../../../src/core/chat/chat-host.ts)
- `_forkTabName(sourceName)` — first free `<name> (copy)` / `<name> (copy N)` across registered tabs [chat-host.ts](../../../../src/core/chat/chat-host.ts)

**Methods — feature toggles (host-side):**
- `setActiveTodoEnabled`, `setActiveSubagentsEnabled`, `setActivePlanModeEnabled`, `setActiveFileUndoViewEnabled` — [chat-host.ts:269](../../../../src/core/chat/chat-host.ts#L269)
- `setActiveToolDisabled`, `setActiveToolsBulk`, `applyActiveToolSelection` — [chat-host.ts:305](../../../../src/core/chat/chat-host.ts#L305)

**Attributes / markers:**
- `TurnNotificationGate` — arm/clear latch consumed by turn-lifecycle logic
- `stateContext` — DI bag passed to `buildState` so projections have host-provided data (tab list, session paths, favorites)

**Namespaces:**
- [src/core/chat/](../../../../src/core/chat/) — host-agnostic. No `vscode` imports allowed here.

## Lifecycle edges

**Depends on:**
- [chat-event-policy](../chat-event-policy/chat-event-policy.md) — reduce path applies classification (orphan sweeps, completion outcome).
- [chat-command-service](../chat-command-service/chat-command-service.md) — `dispatch` routes through the command service before executing intents.
- [tab-registry-and-runtime](../tab-registry-and-runtime/tab-registry-and-runtime.md) — the tab structures the host and service operate on.
- [platform-ports](../platform-ports/platform-ports.md) — the port surface `buildState` reads through and effects that persist / open / notify.
- [Part V § session-lifecycle](../../05-pi-sdk-integration/session-lifecycle/session-lifecycle.md) — every `dispatchDirectPrompt` bottoms out in a Pi session prompt.

**Used by:**
- [activation-and-registration](../../01-extension-host-substrate/activation-and-registration/activation-and-registration.md) — activation constructs the `ChatController` that owns the portable `ChatHost`.
- [chat-command-service](../chat-command-service/chat-command-service.md) — routes into `ChatService`; intents are then executed by `ChatHost._executeIntent`.
- [chat-panel-provider](../../06-ui-surfaces-webview/chat-panel-provider/chat-panel-provider.md) — the `ChatController` this panel registers with owns the tab / session state.
- [checkpoint-rollback-redo](../../07-safety-and-reversibility/checkpoint-rollback-redo/checkpoint-rollback-redo.md) — the `FileHistoryTarget` interface routes user-initiated restore / redo.
- [desktop-host-lifecycle](../../10-standalone-desktop-host/desktop-host-lifecycle/desktop-host-lifecycle.md) — the portable `ChatHost` this runtime wires up.
- [launcher-view](../../06-ui-surfaces-webview/launcher-view/launcher-view.md) — `LauncherState` is a projection of ChatHost tabs / TabRegistry.
- [message-queuing](../../08-message-flow-discipline/message-queuing/message-queuing.md) — the reducer that owns the queue.
- [tab-registry-and-runtime](../tab-registry-and-runtime/tab-registry-and-runtime.md) — the host constructs and manages the registry and per-tab runtimes; the service reads / mutates them per event.

## See also

- **Rule — host-agnostic means host-agnostic.** No `import * as vscode from 'vscode'`. If the reducer needs UI capability (dialog, open editor, secret storage), add a port to [platform-ports](../platform-ports/platform-ports.md) and inject the adapter.
- **Pattern — three-phase turn accounting.** `beginAgentEnd → completeAgentEnd → settleAgent`. Do not collapse these; each phase has separate side effects (duration recording, projection commit, notification gate resolution).
- **Rule — turn metadata is keyed by message identity, never by position.** `messageMeta` is keyed by `assistantMetaKey(message)` (the SDK-required `timestamp`), and `buildState` stamps the compact context and the transcript independently from that map. Position keying was the original design and it broke on compaction: the compact context is rewritten, so an ordinal recorded at turn end either stopped existing — dropping the turn footer, tok/s, and the tool breakdown — or came to name a different message and handed one card an unrelated older turn's numbers. Do not reintroduce ordinal keying or a "align the newest assistants from the end" pass.
- **Rule — restore strictly after `resetSessionProjection`.** That reset clears `messageMeta` and `toolDurations`, so calling `restoreTurnMetrics` before it silently wipes the history it just loaded. Both `newSession` and `loadSession` call it immediately after the reset, and `totalTurnDurationMs` is restored with it — otherwise the running total restarts at zero and a later turn reports a "turns total" smaller than the turn containing it.
- **Rule — every transcript delivery path annotates.** `buildState` ships the latest page, but a page fetched by scrolling back arrives through the `getTranscriptPage` command. Both go through `annotateTranscriptPage`; annotating only the first is how history lost its footers, breakdowns, and per-call timings.
- **Rule — pre-prompt compaction is charged for display but never subtracted.** Pi checks for context overflow both after an assistant message (inside the run) and before sending a prompt (outside it). `turnCompactionMs` covers the first and comes out of `modelWaitMs`; `pendingCompactionMs` covers the second, survives `agent_start`, and is reported with the turn it caused — but subtracting it would shrink the residual below the time that actually elapsed inside the turn.
- **Rule — non-tool time is measured, not subtracted from summed durations.** `turnToolBusyMs` accumulates only while `turnToolInFlight > 0`, so overlapping calls are counted once. Deriving the residual from `Σ toolStats.durationMs` would understate the wait whenever a message ran its tools in parallel, and could go negative. `completeAgentEnd` closes an interval left open by an abandoned tool at `turnEndAt` before computing the residual.
- **Rule — the delegation wrapper never appears in `combinedToolStats`.** `turnToolStats` accumulates every parent call; `turnDirectToolStats` accumulates the same minus `subagent`; `turnChildToolStats` accumulates the children's calls. The combined breakdown is built from the latter two, so the wrapper's seconds are represented once, by the child rows that actually did the work. Never build it by merging `turnToolStats` with child stats.
- **Rule — delegated-run timing must not force a state sync.** `recordSubagentToolEvent` and `syncSubagentRuns` only mutate the runtime. Publishing state per child tool event would re-project the whole transcript on every subagent keystroke; the rows are read live at the next natural sync (turn end, or the background-settle notification). Do not add a `publishState` call to these paths.
- **Pattern — dispatch is routing + intent execution.** `ChatCommandService` translates a message into an intent (loadSession, setModel, createTab, …). `ChatHost._executeIntent` performs the host-side side effect. The service does not touch host state directly.
- **Pitfall — queue dispatch requires `agent_settled`, not `agent_end`.** The SDK still reports the session as busy until settlement; auto-dispatching earlier will be rejected. Automatic provider retry is the clearest example: `agent_end` closes one failed attempt while the logical run stays busy, `auto_retry_start` exposes its bounded reason/backoff, and only settlement clears `ProviderActivity`. Event handling is serialized per tab because `agent_end` accounting awaits provider usage: without the Promise tail, a later `agent_settled` can overtake it, see `isStreamingLocal` still true, and leave the queue stranded after both handlers finish. This is one of the load-bearing invariants from [AGENTS.md](../../../../AGENTS.md).
- **Pitfall — the session branch lags one append behind `message_end` delivery.** The SDK invokes its listeners (`_emit`) and only then persists the finalized message (`sessionManager.appendMessage` runs synchronously right after `_emit` in `_handleAgentEvent`). Reading the transcript from `sessionManager.getBranch()` during the `message_end` handler therefore misses the just-appended message. `ChatHost.handleEvent` defers the `message_end` name refresh and state publish to a `queueMicrotask` so the append lands first — without this, the user's own prompt would not appear in the chat (and the auto-derived tab title would not set) until the next state sync, i.e. the agent's first response.
- **Pitfall — do not share tab state.** Each tab owns its own `PiSessionManager`, `DiffManager`, `CheckpointManager`. Never introduce a static shared cache; you will race across tabs.
- **Pattern — `buildState` is the single source of truth for UI.** Do not build ad-hoc partial projections in webviews. If a UI needs a value, add it to `SerializedAgentState`, thread it through `buildState`, and consume from there.
- **Rule — cache countdowns start from finalized usage, not request intent.** `message_end` is the first authoritative point where normalized `cacheRead` / `cacheWrite` exists. `ChatService` combines that usage with request metadata attached only after a concrete cache-bearing payload was built, marks the observation cold on compaction or an elapsed TTL, and suppresses it after a model switch. Fixed Anthropic / Bedrock observations persist with turn metrics; OpenAI observations deliberately wait for fresh live activity after reload because the untrusted persisted row cannot prove the model's 30-minute-versus-24-hour capability. Provider APIs generally do not expose an expiry endpoint, so the projection remains explicitly estimated.
- **Pattern — transcript cursors survive compaction.** Paging reads the full SDK branch, not `AgentSession.state.messages`; a compact only adds a summary entry and therefore does not invalidate earlier-message cursors. A cursor missing after a branch change returns a reset page instead of mixing sibling histories.
- **Pattern — persisted auto names come from the full branch.** `ChatService.updateTabName` migrates an unnamed session from its first full-transcript user message into SDK `session_info`; compact context is never a title source.
