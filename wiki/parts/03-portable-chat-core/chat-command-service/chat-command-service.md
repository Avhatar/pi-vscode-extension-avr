# chat-command-service

## Stance

Two things happen when a client message hits the chat core. First, `ChatCommandService.dispatch` decides whether the message is *directly executable* (queue add, file mentions search, undo) or whether it needs to become an *intent* (change model, load session, create tab) that the host resolves. Second, it does slash-command parsing on prompts before they cross into `dispatchDirectPrompt`, catching `/name` and reserving `/compact` for the reducer to expand. The pattern is deliberate: the reducer would rather receive one uniform `dispatchDirectPrompt(text)` than have to sniff slash prefixes; the host would rather receive typed intents than raw messages.

## Role

[`ChatCommandService`](../../../../src/core/chat/chat-command-service.ts#L71) wraps a `ChatService`. Its main method [`dispatch(tab, message, callbacks)`](../../../../src/core/chat/chat-command-service.ts#L74) routes messages by `type`:

- **Prompt commands** (`prompt`, `steer`, `followUp`, `abort`) — first call [`parseNameCommand(text)`](../../../../src/core/chat/chat-command-service.ts#L62) to catch `/name`, then delegate to `chat.dispatchDirectPrompt` or `chat.dispatchStreamingCommand`.
- **Persistent goals** — arm the next ordinary direct prompt from the sidebar or use `/persistent <goal>` or `/goal <goal>` in an idle GPT chat via OpenAI or Codex. Slash commands, queue dispatch and steering never become implicit goals. Recheck that the switch is still armed after asynchronous prompt preparation. `persistentGoalControl` handles arming, disarming, limits, pause and clear locally; resume submits the paused goal through the same direct prompt pipeline as start. Recheck queue reservations and session ownership after file mention expansion. The command itself is never queued or steered, but ordinary messages during the run retain their usual behavior. Goal preflight reserves the session through input hooks and authentication. Only a handled or rejected preflight with no SDK run releases its queue via the `onNoRun` callback; real runs wait for the host's serialized `agent_settled` handling.
- **Queue controls** (`queueMessage`, `editQueuedMessage`, `removeQueuedMessage`, `cancelQueue`) — call `chat.applyQueueControl`, then `callbacks.publishState()` so the webview sees the new queue.
- **Model / thinking / favorites** (`getModels`, `setModel`, `toggleFavorite`, `setThinkingLevel`) — emit through `callbacks.emit` for read requests, return an intent for writes.
- **Session lifecycle** (`newSession`, `loadSession`, `getSessions`) — return an intent or emit sessions via `callbacks.emit`.
- **Tool toggles** (`setTodoEnabled`, `setSubagentsEnabled`, `setPlanModeEnabled`, `setFileUndoViewEnabled`, `setToolDisabled`, `setToolsBulk`) — return an intent.
- **State queries** (`getState`, `getTranscriptPage`) — publish the current snapshot or return an older full-branch transcript page through the correlated request result.
- **Tab naming** (`renameTab`) — translate the typed toolbar action into the same `/name` path used by prompt commands, then call `callbacks.handleName` without dispatching a model prompt.
- **File mentions** (`searchWorkspaceFiles`) — call `fileMentions.ensureIndexed`, then emit `workspaceFileSuggestions`.
- **File history** (`undoFileChange`, `restoreCheckpoint`, `redoCheckpoint`) — await the corresponding `chat` method, call `callbacks.notifyFileHistory`, publish state.
- **Tab lifecycle** (`createTab`, `forkChat`, `closeTab`, `switchTab`) — return an intent. `forkChat` carries an optional `entryId`: absent it copies the whole chat, present it copies the branch up to that session entry.

The intent taxonomy in [chat-command-service.ts:26](../../../../src/core/chat/chat-command-service.ts#L26) is a discriminated union: `setCacheMode`, `setContextWindowMode`, `setModel`, `setThinkingLevel`, `toggleFavorite`, `newSession`, `loadSession`, `createTab`, `forkSession`, `closeTab`, `switchTab`, and the tool-toggle variants. `ChatHost._executeIntent` is the sole matching switch.

`ChatCommandTab` is a structural type constraint: the tab must satisfy `ChatServiceTab & FileHistoryTarget & session compliance`. That means the service can be reused for hosts with different concrete tab types, as long as they carry the fields the service reads.

`ChatCommandOutcome` may carry either a host-owned `intent` or a correlated `result`; `getTranscriptPage` uses the latter so large history pages do not enter the event stream. `ChatHost.dispatch` and `ChatController.handleMessage` preserve that result through `ChatPanelConnection`.

The callback surface (`directPrompt`, `streaming`, `fileMentions`, `getFavorites`, `handleName`, `publishState`, `emit`, `notifyFileHistory`) is the host-injection seam. VS Code, Electron, and dev harnesses all wire different implementations of these callbacks.

## Keywords

**Types — service:**
- `ChatCommandService` — class [chat-command-service.ts:71](../../../../src/core/chat/chat-command-service.ts#L71)
- `ChatCommandTab` — [chat-command-service.ts:58](../../../../src/core/chat/chat-command-service.ts#L58); tab structural constraint
- `ChatCommandCallbacks` — [chat-command-service.ts](../../../../src/core/chat/chat-command-service.ts)
- `ChatCommandOutcome` — optional `intent` / correlated `result` returned by the router

**Types — intents:**
- `ChatCommandIntent` — discriminated union [chat-command-service.ts:26](../../../../src/core/chat/chat-command-service.ts#L26)
  - `setCacheMode`, `setContextWindowMode`, `setModel`, `setThinkingLevel`, `toggleFavorite`
  - `newSession`, `loadSession`
  - `createTab`, `forkSession`, `closeTab`, `switchTab`
  - `setTodoEnabled`, `setSubagentsEnabled`, `setPlanModeEnabled`, `setFileUndoViewEnabled`, `setToolDisabled`, `setToolsBulk`

**Methods:**
- `dispatch(tab, message, callbacks)` — [chat-command-service.ts:74](../../../../src/core/chat/chat-command-service.ts#L74)
- `parsePersistentGoal(text)` — [persistent-goal.ts](../../../../src/shared/persistent-goal.ts); undefined for ordinary text, empty string for a missing goal.
- `parseNameCommand(text)` — static [chat-command-service.ts:62](../../../../src/core/chat/chat-command-service.ts#L62); returns trimmed name (60 char max) or undefined

**Attributes / markers:**
- Slash prefix `/name` — reserved for tab renaming; parsed before prompt dispatch
- Client message `renameTab` — toolbar-native rename intent routed through the same `handleName` callback as `/name`
- Client message `getTranscriptPage` — backwards full-history request keyed by session id and entry cursor
- Slash prefix `/compact` — reserved; parsed inside `ChatService.dispatchDirectPrompt`

**Namespaces:**
- [src/core/chat/chat-command-service.ts](../../../../src/core/chat/chat-command-service.ts) — the router
- Consumers: [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md), tab controllers in Parts IV / V

## Lifecycle edges

**Depends on:**
- [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md) — routes into `ChatService`; intents are then executed by `ChatHost._executeIntent`.
- [platform-ports](../platform-ports/platform-ports.md) — the `fileMentions` callback surface bottoms out in the `FileMentionsPort`.

**Used by:**
- [chat-host-and-service](../chat-host-and-service/chat-host-and-service.md) — `dispatch` routes through the command service before executing intents.
- [message-queuing](../../08-message-flow-discipline/message-queuing/message-queuing.md) — routes user messages into queue commands.
- [slash-commands-and-skills-menu](../../06-ui-surfaces-webview/slash-commands-and-skills-menu/slash-commands-and-skills-menu.md) — `/name` and `/compact` are parsed there when the prompt actually dispatches.
- [steering](../../08-message-flow-discipline/steering/steering.md) — the router that picks which operation to invoke.

## See also

- **Rule — new message types add either a callback branch or an intent variant, not both.** If the host reacts to it, it's an intent. If the reducer handles it end-to-end, it's a callback dispatch.
- **Rule — slash-command parsing lives here.** Do not sniff prefixes in webviews before sending the message; the service is the single point of parsing so the same rule holds across every transport.
- **Pattern — intents are host-agnostic.** `ChatCommandIntent` carries no `vscode.TextEditor` or Electron `WebContents`. The host resolves the intent by looking at its own state and doing the platform-specific side effect (open a panel, execute a VS Code command, focus a window).
- **Pitfall — do not call `publishState()` inside `applyQueueControl`.** The reducer returns; the service publishes. Mixing the two adds a hidden double publish for queue writes.
- **Pattern — `handleName` callback exists because renaming has visual side effects on the host.** The service tells the host "the user wants the tab called X"; the host decides whether that also focuses the tab, updates the launcher, and so on.
- **Pitfall — `getModels` emits from the *service*, not returns.** Model lists can be large; asynchronous emission avoids a `Promise<ModelInfo[]>` return type that would push the caller into `await` semantics.
- **Pattern — transcript pages use request results, not server events.** Each page belongs to one scroll request and one panel-bound session identity; correlation prevents a late response from being treated as a broadcast state update.
