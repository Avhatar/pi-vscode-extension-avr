# tab-registry-and-runtime

## Stance

`TabRegistry` is a two-column table: an ordered map of `id → tab` plus a nullable pointer to the active id. It does not own tab instances, does not enforce a minimum size, and does not construct or dispose anything — its whole surface is CRUD + activation. `TabRuntime` is the opposite: it owns everything a tab needs while alive (the session, the diff / checkpoint managers, timers, queues, subscriptions) and knows how to dispose them in the right order. Splitting the two lets the host reason about "the tab list" without touching per-tab plumbing, and lets tests instantiate a runtime without needing a registry at all.

## Role

[`TabRegistry<T>`](../../../../src/core/chat/tab-registry.ts#L13) exports:

- Read: `size`, `activeId`, `active`, `has(id)`, `get(id)`, `keys()`, `values()`, `entries()`, `list()`, `find(pred)` — insertion order preserved via `Map`.
- Write: `register(tab)` (does not activate), `activate(id)` (returns success bool; no-op if already active), `remove(id)` (returns `TabRemovalResult`: `{ tab, wasActive, activeId }` where `activeId` becomes the first remaining tab if the removed tab was active, else the pointer stays).

Invariants: **deterministic insertion order**; **at most one active tab**; **no ownership**. The last point matters: removing a tab from the registry does *not* dispose the underlying resources — the host is expected to do that (typically through `ChatApplication.remove`, see below).

[`TabRuntime<TSession, TDiff, TCheckpoint>`](../../../../src/core/chat/tab-runtime.ts#L38) is the per-tab state bag:

- Identity: `id`, `name`.
- Managers: `session`, `diffManager`, `checkpointManager`.
- Turn accounting: `turnCounter`, `suspendedMessages`, `suspendedLeafId` (the branch leaf a rollback left behind, for redo), `streamingText`, `streamingThinking`, `isThinking`, `thinkingStartTime`, `streamingThinkingDuration`.
- Timing: `agentStartTime`, `totalTurnDurationMs`, `lastTurnEndAt`, `maxIdleGapMs`, bounded `toolDurations: Map<callId, durationMs>`, and three current-turn accumulators keyed by display name: `turnToolStats` (every own call), `turnDirectToolStats` (own calls minus the delegation wrapper), `turnChildToolStats` (calls made inside delegated runs). Non-tool time comes from `turnToolBusyMs` plus its `turnToolInFlight` / `turnToolBusySince` interval-union bookkeeping. Compaction is timed via `compactionStartedAt` into `turnCompactionMs` (inside the turn) or `pendingCompactionMs` (the pre-prompt overflow check, charged to the next turn).
- Delegated-run timing: bounded `subagentStats: Map<agentId, SubagentStatEntry>` (rows mutated in place), `turnSubagentIds: Set<agentId>` (runs first seen during the current turn), `subagentTurnKey: Map<agentId, metaKey>` (which turn to re-persist when a run settles late), `pendingSubagentTools: Map<namespacedCallId, { startTime, name }>` (the name is resolved at tool start, where MCP-qualifying arguments are present).
- Queue: `queuedMessages[]`, `queuedRetryHead`, `queuedRetryAttempts`.
- Streaming flags: `isStreamingLocal`, `isCompacting`, transient `providerActivity` (`waiting | retrying` until response activity or settlement), `errorReportedThisRun`, `hasNotification`.
- Metadata: bounded `messageMeta: Map<assistantMetaKey, TabMessageMeta>` (including the optional completed-turn `toolStats` snapshot and the live `subagentStats` references), `turnNotificationGate`, `pendingTools: Map<callId, PendingToolInfo>`, Codex account-window baselines, the DeepSeek session-cost baseline, `deepSeekAccountGeneration`, `deepSeekStandaloneCompaction` (credential fingerprint, auth generation, and rate captured for an outside-run compaction), `deepSeekSubagentAccounting: Map<agentId, context>` (the same guard per live child invocation), `projectToolDefault`.
- Cache: `cacheEffective` and the provider/model-scoped `promptCacheObservation` reconstructed from finalized cache usage and persisted turn metrics; the concrete session owns request-scoped retention capture.

Two lifecycle methods matter. [`addSubscription(unsub)`](../../../../src/core/chat/tab-runtime.ts#L107) collects callbacks (session listeners, diff listeners); [`unsubscribe()`](../../../../src/core/chat/tab-runtime.ts#L111) runs all of them and rethrows the first error so a single bad listener doesn't silently skip its peers. [`disposeResources()`](../../../../src/core/chat/tab-runtime.ts#L157) is the top-level teardown: unsubscribe, then dispose `session`, `diffManager`, `checkpointManager` in that order; each disposal is guarded so a failure in one doesn't skip the next.

`resetSessionProjection(projectToolDefault?, initialTurnCounter?)` at [tab-runtime.ts:131](../../../../src/core/chat/tab-runtime.ts#L131) clears streaming buffers, pending tools, message meta, and pending standalone-compaction or subagent accounting markers — used when the tab loads a different session without a full rebuild.

[`ChatApplication<TTab>`](../../../../src/core/chat/chat-application.ts#L22) is the thin coupling glue:

- `register(tab, options?)` — delegates to `tabs.register`; activates if requested.
- `activate(tabId, options?)` — delegates to `tabs.activate`; optionally clears the `hasNotification` flag.
- `remove(tabId)` — calls `tab.disposeResources()` first, then `tabs.remove`. This is the important ordering: dispose *before* dropping from the registry, so anything that needs to observe the disposal sees the tab still present.
- `isBusy(tab)` — `isStreamingLocal || isCompacting || providerActivity !== undefined`; retry backoff remains busy even after one attempt's `agent_end`.
- `getTabInfos()` — projects registered tabs to `TabInfo[]` for `SerializedAgentState.tabs`.

The `ApplicationTab` interface at [chat-application.ts:4](../../../../src/core/chat/chat-application.ts#L4) is the structural minimum: `id`, `name`, `hasNotification`, `isStreamingLocal`, `isCompacting`, optional `providerActivity`, `disposeResources(): Promise<void>`. Any concrete tab type must satisfy it.

## Keywords

**Types — registry:**
- `TabRegistry<T>` — [tab-registry.ts:13](../../../../src/core/chat/tab-registry.ts#L13)
- `TabRemovalResult<T>` — same file

**Types — runtime:**
- `TabRuntime<TSession, TDiff, TCheckpoint>` — [tab-runtime.ts:38](../../../../src/core/chat/tab-runtime.ts#L38)
- `TabMessageMeta` — same file; `thinkingDurationSec`, `messageEndTime`, `codexTurn?`, `deepSeekTurn?`, `turnDurationMs?`, `totalTurnDurationMs?`, `toolStats?`, `modelWaitMs?`, `compactionMs?`, `childToolStats?`, `combinedToolStats?`, `subagentStats?`
- `ToolStatEntry` — [src/shared/tool-timing.ts](../../../../src/shared/tool-timing.ts); grouped call count and wall-clock duration
- `SubagentStatEntry` — same file; per-run `status`, `durationMs`, `queueWaitMs`, `toolDurationMs`, `toolCalls`. Fields other than `agentId` are mutable by design
- `PendingToolInfo` — [src/shared/agent-protocol.ts:107](../../../../src/shared/agent-protocol.ts#L107)
- `TurnNotificationGate` — [chat/turn-notification-gate.ts](../../../../src/core/chat/turn-notification-gate.ts)

**Types — application:**
- `ChatApplication<TTab>` — [chat-application.ts:22](../../../../src/core/chat/chat-application.ts#L22)
- `ApplicationTab` — [chat-application.ts:4](../../../../src/core/chat/chat-application.ts#L4)

**Methods — registry:**
- `register`, `activate`, `remove`, `has`, `get`, `keys`, `values`, `entries`, `list`, `find` — [tab-registry.ts](../../../../src/core/chat/tab-registry.ts)

**Methods — runtime:**
- `addSubscription(unsub)` — [tab-runtime.ts:107](../../../../src/core/chat/tab-runtime.ts#L107)
- `unsubscribe()` — [tab-runtime.ts:111](../../../../src/core/chat/tab-runtime.ts#L111)
- `resetSessionProjection(projectToolDefault?, initialTurnCounter?)` — [tab-runtime.ts:131](../../../../src/core/chat/tab-runtime.ts#L131)
- `disposeResources()` — [tab-runtime.ts:157](../../../../src/core/chat/tab-runtime.ts#L157)
- `recordMessageMeta(key, meta)` — stores one assistant message's turn metadata and evicts the oldest entry above `MESSAGE_META_HISTORY_LIMIT`
- `recordToolDuration(toolCallId, durationMs)` — records one completed call and evicts the oldest entry above `TOOL_DURATION_HISTORY_LIMIT`
- `subagentStat(agentId, name?)` — upserts a delegated-run row without attributing it to any turn
- `adoptSubagentStat(entry)` — takes ownership of an existing row object (rows rebuilt from persisted metrics keep their stored identity) and evicts the oldest entry above `SUBAGENT_STAT_HISTORY_LIMIT`
- `chargeSubagentToTurn(agentId)` — attributes a run to the open turn; a no-op unless `isStreamingLocal`

**Methods — application:**
- `register(tab, options?)`, `activate(tabId, options?)`, `remove(tabId)`, `isBusy(tab)`, `getTabInfos()` — [chat-application.ts:22](../../../../src/core/chat/chat-application.ts#L22)

**Attributes / markers:**
- Insertion order preserved by `Map`; do NOT switch to `Set` or an unordered structure.
- `activeId` may legally be `undefined` when the last tab is closed.

**Namespaces:**
- [src/core/chat/tab-registry.ts](../../../../src/core/chat/tab-registry.ts)
- [src/core/chat/tab-runtime.ts](../../../../src/core/chat/tab-runtime.ts)
- [src/core/chat/chat-application.ts](../../../../src/core/chat/chat-application.ts)

## Lifecycle edges

**Depends on:**
- [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md) — the host constructs and manages the registry and per-tab runtimes; the service reads / mutates them per event.
- [Part V § session-lifecycle](../../05-pi-sdk-integration/session-lifecycle/session-lifecycle.md) — `TabRuntime.session` is a `PiSessionManager` whose disposal semantics originate there.
- [Part VII § file-change-tracking](../../07-safety-and-reversibility/file-change-tracking/file-change-tracking.md) — `TabRuntime.diffManager` and `TabRuntime.checkpointManager` are declared there.

**Used by:**
- [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md) — the tab structures the host and service operate on.

## See also

- **Rule — dispose before drop.** `ChatApplication.remove` calls `disposeResources()` *before* `tabs.remove`. Reversing the order means anything that iterates the registry during disposal (a listener listing sibling tabs, say) sees the tab already gone. Do not restructure.
- **Rule — `unsubscribe()` rethrows the first error.** Do not swallow. If one subscription's disposal fails, subsequent ones still run, but the caller learns about it. Swallowing masks resource leaks.
- **Pattern — insertion order is the canonical presentation order.** UI code that renders tabs (launcher, tab bar) should iterate `entries()` and trust the ordering. Do not re-sort at the UI layer.
- **Pattern — `resetSessionProjection` is not `disposeResources`.** It clears transient state, including `providerActivity`, so the same tab can host a different session (e.g. `loadSession` from history). The managers (`session`, `diffManager`, `checkpointManager`) are recreated externally by the host after this call; the runtime does not.
- **Pitfall — do not race active-tab pointer changes with UI updates.** The active pointer may transiently become `undefined` between `remove` and the next `activate`. UI code must handle the null case.
- **Pattern — every `Map`-backed field starts empty and grows only within one tab.** No cross-tab sharing. Never introduce a static map indexed by session path.
- **Rule — cache lifetime is per tab and per model.** Each `PiSessionManager` snapshots retention at `turn_start` and applies it through its provider payload hook, so a later steer, mode change, or another tab's preparation cannot relabel finalized usage; `promptCacheObservation` is cleared on session projection reset, invalidated by compaction, and projected only when its provider/model still matches the selected model. Do not derive an old cache's TTL from the current global selector value.
- **Note — `messageMeta` and `toolDurations` are no longer empty at start.** They are rehydrated from the session branch by `ChatService.restoreTurnMetrics`; see [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md).
- **Rule — `messageMeta` keys are message identities, not positions.** Keyed by `assistantMetaKey` so compaction cannot orphan or misattribute a turn summary; because the map therefore no longer shrinks with the compact context, it carries its own `MESSAGE_META_HISTORY_LIMIT` ceiling. See [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md).
- **Rule — completed tool history is bounded.** `toolDurations` keeps at most `TOOL_DURATION_HISTORY_LIMIT` entries and evicts insertion-order oldest calls; all three turn accumulators are cleared at each agent start and after their snapshots are attached to the closing assistant message.
- **Rule — delegated-run rows are mutable and shared.** `subagentStats` entries are handed to `TabMessageMeta.subagentStats` **by reference**, not copied, because a background child settles long after its spawning turn closed and that turn's summary must show the final numbers. Never freeze these rows, never replace an entry object with a fresh one, and never clear `subagentStats` at turn boundaries — only `resetSessionProjection` clears it. Copies are made once, at serialization time in `ChatService.buildState`.
- **Rule — a run is charged to the turn that spawned it, once.** Attribution is the run's own `queuedAt` (`startedAt` only as a fallback) compared against `agentStartTime`, decided in `ChatService.syncSubagentRuns` and applied through `chargeSubagentToTurn`. `queuedAt` and not `startedAt`, because a run that waited for a concurrency slot still belongs to the turn that delegated it. Restored history and runs observed while the tab is idle land in no turn at all.
- **Pitfall — first sight of an agent id is not evidence of a spawn.** `SubagentManager.onDidChange` replays the full snapshot to every new subscriber, and `retainTerminalRun` re-emits it whenever a terminal run ages out, so the entire retained history reaches `syncSubagentRuns` at arbitrary moments — including mid-turn, ten minutes after a reload. Charging on row creation therefore billed every restored run to whichever turn was streaming; that is why the decision moved to the timestamp. The one place first sight is still trusted is `recordSubagentToolEvent`, where an unknown id is already executing tools and restored runs come back terminal.
- **Rule — `turnChildToolStats` follows `turnSubagentIds`.** Child tool time is accumulated only for runs charged to the open turn, so `ONLY SUBAGENTS TOOLS TIME` and `SUBAGENTS TOTAL TIME AND STATUS` always describe the same set of runs. A background child from an earlier turn still updates its own row's `toolDurationMs`.
