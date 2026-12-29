# webview-architecture

## Stance

Three invariants govern every webview in Pi Code. **No framework.** The DOM is built manually with an `el()` helper; state is mutated in place; there is no virtual DOM, no JSX, no reactive store. This trades verbosity for zero framework overhead and a tiny bundle. **One transport.** All webviews reach the extension host through `AgentConnectionClient` — request/response with timeouts, subscribe for events, epoch-aware recovery. Do not `postMessage` directly. **Theme through CSS variables.** Every color, border, spacing lookup goes through a `--vscode-*` variable with a hardcoded fallback. Never hardcode a color literal.

## Role

Four IIFE bundles, each with its own entry, share the same architecture:

- [src/webview/main.ts](../../../../src/webview/main.ts) — chat panel
- [src/webview/launcher.ts](../../../../src/webview/launcher.ts) — activity-bar launcher
- [src/webview/settings.ts](../../../../src/webview/settings.ts) — settings panel
- [src/webview/raw.ts](../../../../src/webview/raw.ts) — RawMode panel

Plus helper modules imported by the chat panel:

- [src/webview/vscode-agent-connection.ts](../../../../src/webview/vscode-agent-connection.ts) — transport adapter
- [src/webview/user-message-content.ts](../../../../src/webview/user-message-content.ts) — user-message parsing helper
- [src/webview/file-undo-view.ts](../../../../src/webview/file-undo-view.ts) — file-undo visibility rules
- [src/webview/interrupted-turn-notice.ts](../../../../src/webview/interrupted-turn-notice.ts) — interrupted-turn state reconciliation
- [src/webview/transcript-state.ts](../../../../src/webview/transcript-state.ts) — stable-id merge/prepend state for lazy full-history pages
- [src/webview/transcript-autoload.ts](../../../../src/webview/transcript-autoload.ts) — visibility and viewport guard for automatic lazy-page fill
- [src/webview/display-order.ts](../../../../src/webview/display-order.ts) — chronological placement of entries the transcript appends out of order
- [src/webview/turn-activity-indicator.ts](../../../../src/webview/turn-activity-indicator.ts) — precedence and elapsed labels for model waits, retry backoff, compaction, tools, and foreground subagents
- [src/webview/turn-outcome-notice.ts](../../../../src/webview/turn-outcome-notice.ts) — durable neutral explanation for an empty intentionally stopped response

**The `el()` helper.** `el(tag, className?, text?)` creates a DOM element with optional class and text. It's the only construction primitive; everything else appends children, sets `textContent`, listens for events with `.addEventListener`. Around 4900 lines of chat UI use this pattern. Every bundle declares its own copy because the bundles share no runtime, and all four copies must keep the same arity — see the rule in See also.

**Transport.** [`VsCodeAgentConnection`](../../../../src/webview/vscode-agent-connection.ts#L32) extends `AgentConnectionClient`; construction wraps `acquireVsCodeApi().postMessage` as `send` and `window.addEventListener('message', ...)` as `subscribe`. Requests are timed out per [Part II § protocol-runtime](../../02-shared-protocol-and-contracts/protocol-runtime/protocol-runtime.md); events flow via `connection.subscribe(listener)`.

**Transcript history.** The host state carries only the latest page of the complete current branch; `transcript-state.ts` annotates stable item ids, merges refreshed tails, and prepends older pages without duplicates. Scrolling near the top sends a correlated `getTranscriptPage` request, then restores the viewport by the change in scroll height. A stale session or branch cursor resets the accumulator instead of mixing histories. Compact SDK `messages` remain separate and are never rendered when transcript pages are available.

**Direct prompt previews.** After validation, the composer inserts a local “Sending…” card before the streaming region and scrolls to it without rebuilding history. The card shows the typed text and attachment chips, not model instructions. It has no transcript identity or checkpoint. `reconcilePromptPreviews` replaces only cards marked `started` by the SDK when the latest page's `totalUserMessages` grows. A stale sync or a normal older page cannot acknowledge a new prompt. A history reset returns a fresh tail, so it follows the same confirmation path as a state sync. A later submission can start before one still preparing file mentions. A session change clears previews. A rejected request or a matching `promptPreview` event with phase `ended` removes an outstanding card even when no entry was written. Queue submissions, steering, `/name` and `/compact` do not create cards.

**Display order.** [`orderDisplayMessages`](../../../../src/webview/display-order.ts) is the single ordering pass behind `getDisplayMessageItems`. Transcript order is kept for everything except two kinds of entry that are appended later than the moment they describe: compaction summaries, and background subagent notifications, which are buffered while the parent turn streams and flushed at `agent_end`. Each is re-inserted before the first item that is chronologically later — notifications by `details.finishedAt`, compactions by their own timestamp. A notification with no `finishedAt` (transcripts written before that field existed) keeps its append position rather than being guessed into the wrong place. Repositioning is display-only; `sourceIndex` still points at the transcript entry, and the file on disk keeps an append order that remains a valid provider context.

**Live provider activity.** The terminal timeline indicator consumes the host's transient `ProviderActivity`: `turn_start` displays the selected model and a ticking elapsed wait, retry backoff displays attempt/max plus a bounded reason in its tooltip, and `agent_settled` removes the phase. Retry remains visually busy even between SDK agent runs, so Stop stays available, Enter queues, and Ctrl/Cmd+Enter does not steer into a backoff with no active turn. The visible timer is `aria-hidden` so the polite status announces phase changes rather than every second. An assistant message aborted before producing text, thinking, tools, or stats renders a durable neutral “Stopped before a response was received” row instead of disappearing between two user cards.

**Context-window selector.** The context chip's action picker offers `Compact` plus, when the host reports `contextUsage.contextWindowChoice`, exactly one window action — take the ceiling, or come back down. `contextWindowToggle()` in `context-usage-chip.ts` derives its label and tooltip from the choice and the applied `contextWindowMode`, including the warning that coming back down will compact a conversation that no longer fits. Selecting it posts `setContextWindowMode`; the number in the chip changes only when the host republishes, because the window belongs to the shared model catalog rather than the webview.

**Prompt-cache lifetime.** The cache selector consumes the host's model-scoped `PromptCacheStatus`. For fixed Anthropic / Bedrock-Claude windows and direct OpenAI's selected 24-hour retention it renders a color-coded clock and updates only that label and tooltip once per second; it never rebuilds the composer footer. The tooltip says the expiry is locally estimated from provider-reported cache activity, shows the read/write counts, and omits a countdown for variable or provider-managed caches.

**State persistence.** Panel webviews call `vscode.setState({ tabId, sessionPath })` on every state change; the [`ChatPanelSerializer`](../../../../src/providers/chat-panel-serializer.ts) uses that stored `state` to restore the correct tab on `Reload Window`. Launcher and settings do not persist state — they always ask the host on connect.

**Drafts.** The chat webview keeps three per-tab maps (`draftTexts`, `draftImages`, `draftFiles`) keyed by `tabId`. Switching tabs saves the current input, restores the target tab's draft. Not persisted across window reload; they live only in the webview's in-memory state.

**Chat-wide file drop.** When VS Code delivers a native file drag to the webview, the chat panel shows a visible drop cue and accepts the drop anywhere over the panel. Supported files and images use the existing attachment processing and per-tab draft previews. The composer shows attachment progress and errors, and rejects an attempted send while files are still being read; dropping never sends the draft. The wider drop target does not change the message protocol or expand PDF or other binary processing.

**Theming.** [src/webview/styles/main.css](../../../../src/webview/styles/main.css) declares a top-level CSS custom property block that maps `--vscode-*` tokens to semantic names (`--bg`, `--fg`, `--border`, `--focus-border`, `--btn-bg`, `--error-fg`, `--link`). Every subsequent rule uses those semantic names. Fallbacks in `var(...)` handle the rare case where a theme omits a `--vscode-*` token.

**Markdown.** The chat webview vendors `marked.js` and installs a custom renderer for code blocks (adds a copy button + language label) and code spans (HTML-escapes to prevent injection). No other webview uses `marked`.

## Keywords

**Types — transport:**
- `VsCodeAgentConnection` — class [vscode-agent-connection.ts:32](../../../../src/webview/vscode-agent-connection.ts#L32); extends `AgentConnectionClient`
- `VsCodePostMessageApi`, `MessageEventSource`, `ConnectionMessageListener` — same file
- `createVsCodeTransport(api, source)` — [vscode-agent-connection.ts:46](../../../../src/webview/vscode-agent-connection.ts#L46)

**Types — helpers:**
- `prepareUserMessageContent(text, images, files)` — [user-message-content.ts](../../../../src/webview/user-message-content.ts); formats the user message payload for the API
- `shouldShowFileUndoView(state)` — [file-undo-view.ts](../../../../src/webview/file-undo-view.ts); visibility predicate
- `mergeStateMessages(...)` — from [interrupted-turn-notice.ts](../../../../src/webview/interrupted-turn-notice.ts); recovers durable turn-lifecycle status into the visible message list
- `ClientTranscriptState`, `createTranscriptState`, `mergeTranscriptTail`, `prependTranscriptPage` — lazy transcript accumulator [transcript-state.ts](../../../../src/webview/transcript-state.ts)

**Methods — DOM:**
- `el(tag, className?, text?)` — the sole construction helper; declared inline per bundle in [main.ts](../../../../src/webview/main.ts), [launcher.ts](../../../../src/webview/launcher.ts), [raw.ts](../../../../src/webview/raw.ts), [settings.ts](../../../../src/webview/settings.ts)
- `vscode.setState({ tabId, sessionPath })` — panel-mode persistence [main.ts:399](../../../../src/webview/main.ts#L399)

**Methods — transport:**
- `connection.request(message, options?)` — request/response
- `connection.subscribe(listener)` — event stream
- `send(message)` — small wrapper around `connection.request` handling `confirmAction` timeouts
- `loadOlderTranscript()` — panel-local upwards-scroll loader using correlated `getTranscriptPage` responses

**Attributes / markers:**
- `data-mode="panel" | "sidebar"` — set on `#app` by the panel provider; toggles panel-only vs. sidebar-only UI regions
- `data-tab-id="<tabId>"` — set on `#app` for panel-mode chat; used for state restoration
- CSS variables: `--bg`, `--fg`, `--input-bg`, `--focus-border`, `--btn-bg`, `--btn-fg`, `--error-fg`, `--link`, `--border` — semantic aliases layered over `--vscode-*` tokens

**Namespaces:**
- [src/webview/](../../../../src/webview/) — no `vscode` imports, no Node modules
- [src/webview/styles/](../../../../src/webview/styles/) — CSS shipped as loose files in the VSIX (unignored)

## Lifecycle edges

**Depends on:**
- [Part I § bundle-targets-and-esbuild](../../01-extension-host-substrate/bundle-targets-and-esbuild/bundle-targets-and-esbuild.md) — every webview is one IIFE bundle produced by esbuild.
- [Part II § agent-connection-client](../../02-shared-protocol-and-contracts/agent-connection-client/agent-connection-client.md) — the transport client all webviews wrap.
- [Part II § message-protocol](../../02-shared-protocol-and-contracts/message-protocol/message-protocol.md) — everything on the wire is a typed union member.

**Used by:**
- [chat-panel-provider](../chat-panel-provider/chat-panel-provider.md) — the panel loads the chat webview bundle described there.
- [launcher-view](../launcher-view/launcher-view.md) — the launcher webview uses the shared transport / DOM pattern.
- [settings-panel](../settings-panel/settings-panel.md) — the settings webview shares the transport / DOM pattern.
- [slash-commands-and-skills-menu](../slash-commands-and-skills-menu/slash-commands-and-skills-menu.md) — transport + DOM patterns.

## See also

- **Rule — every `el()` copy keeps the same arity.** The four bundles share no runtime, so each declares its own helper. A copy that omits the `text?` parameter silently turns every `el(tag, class, text)` call in that bundle into an empty element: esbuild does not typecheck the webview and `tsconfig.json` excludes `src/webview/**`, so nothing fails at build time. This is how the Todo tool result card shipped with blank rows. `src/test/unit/webview/element-helper.test.ts` guards the arity; do not narrow a helper to satisfy a lint.

- **Rule — no framework, no ambient DOM helpers.** Use `el()`. Do not introduce jQuery-style shortcuts; do not import React.
- **Rule — always route through `AgentConnectionClient`.** A raw `vscode.postMessage(...)` bypasses timeouts, deduplication, and recovery. If a new webview needs a transport, wrap it in a `createXTransport(api, source)` factory that mirrors [`createVsCodeTransport`](../../../../src/webview/vscode-agent-connection.ts#L46).
- **Rule — CSS variables all the way down.** Every color, spacing, radius goes through a `--vscode-*` variable with a fallback. Do not hardcode `#1e1e1e` or `#333`.
- **Pattern — `vscode.setState` is a pointer, not a snapshot.** Store `{ tabId, sessionPath }`, not the whole state. The serializer looks up the actual state from the host on restore; chat titles live in SDK `session_info`, not webview state.
- **Pattern — history grows upward without moving the reader.** Measure `scrollHeight` before prepending, rebuild the message DOM, then add the height delta to `scrollTop`. Do not rely on browser scroll anchoring across a full DOM rebuild.
- **Rule — never auto-page a hidden transcript.** Retained webviews can report a zero-sized viewport while their editor tab is hidden; treating `scrollHeight <= clientHeight` as an underfilled visible panel drains the complete session into the DOM and can consume gigabytes. Automatic fill requires a visible document and a positive `clientHeight`, then retries on `visibilitychange` when the tab is revealed.
- **Pitfall — do not "fix" out-of-order notifications by appending them earlier.** A subagent notification is a custom message that participates in the LLM context. Appending it when the child settles would drop it between an assistant message carrying tool calls and its tool results, which providers reject. Buffering to `agent_end` is required; the ordering is corrected at display time only.
- **Pitfall — never merge pages by array position.** State syncs slide the latest page forward as turns arrive. Stable transcript item ids identify overlap; session mismatch or missing branch cursor means reset.
- **Pattern — provider wait is host state, not a webview-only timer.** `ProviderActivity` crosses in every state snapshot so a newly attached panel reconstructs the current wait/retry phase; the webview only formats elapsed time. Writing the status into transcript/model context or relying only on one-shot events would respectively pollute prompts or lose the state on reload.
- **Pattern — ticking labels update in place.** The prompt-cache clock shares the existing one-second UI loop and mutates only `.footer-cache-lifetime` plus the selector tooltip. Calling `updateInputArea()` every second would repeatedly destroy picker DOM and keyboard focus.
- **Pattern — drafts are session-lifetime, not persistent.** Users expect that closing and reopening the window forgets drafts (they can retype); switching tabs preserves them (they were typing right there). Match this expectation.
- **Pitfall — a drag from a file source is not necessarily a native file drop.** This path requires VS Code to expose native `File` objects to the webview; do not assume every host and OS combination does so. VS Code Explorer drops that provide only URIs are not handled.
- **Pitfall — `data-mode` and `data-tab-id` are load-bearing.** The panel provider sets them on `#app`. If you introduce a new mode, wire the CSS switches at the same time.
- **Pitfall — bundle size matters.** Webview code loads on every panel open. Every new dependency (a markdown library, a syntax highlighter, an icon set) inflates every load. The `marked.js` inclusion is deliberate and scoped to the chat webview alone.
