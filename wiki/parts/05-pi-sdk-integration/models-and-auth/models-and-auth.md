# models-and-auth

## Stance

One canonical runtime, one secret bridge. [`getModelRuntime()`](../../../../src/pi/auth.ts) lazily creates a single process-wide Pi SDK `ModelRuntime`; concurrent first callers share the same initialization promise. Parent sessions, persistent child sessions, the model picker, metadata refresh, Codex usage, and DeepSeek balance checks all use that object. Manual keys never enter Pi's persistent auth files: `applySecretsToRuntime()` copies them from VS Code `SecretStorage` into non-persistent runtime overrides.

Pi Code creates the runtime with model-catalog networking disabled. This keeps SDK catalog refreshes — including the refresh performed when a runtime key is removed — from causing unrelated network or OAuth activity. The SDK can still restore a previously saved pi.dev catalog overlay when it is newer than the bundled data: offline means no fresh download, not necessarily bundled-only. Explicit provider login and the account-scoped Codex metadata request remain separate, intentional network operations.

## Role

[src/pi/auth.ts](../../../../src/pi/auth.ts) owns runtime and credential state:

- `KNOWN_PROVIDERS` lists provider ids whose manual keys are synchronized from `pi-code.apiKey.<id>` secrets.
- `getModelRuntime(secrets?)` dynamically imports the externalized SDK, coalesces initialization, prepares the Astra catalog fallback, caches the runtime, and optionally queues SecretStorage synchronization.
- `reloadCredentials()` serially re-reads all known keys. Changed values call `setRuntimeApiKey()`; removed values call `removeRuntimeApiKey()`. Neither takes a network flag: the SDK synchronizes only the affected provider and hardcodes `allowNetwork: false`.
- The pass reads every `KNOWN_PROVIDERS` secret up front with `Promise.all`, then applies them sequentially. Each read is an IPC round-trip to the host credential store, so reading them one at a time made the chain the dominant cost of session bring-up; applying stays sequential so one provider cannot disturb another.
- Each provider in that pass is isolated by a `try`/`catch` that logs and continues, because the credential operations reject (`CredentialSynchronizationError`) on composition, catalog, and availability errors that earlier SDK releases only collected into a result map. A single unusable key would otherwise abort the loop, strand every provider behind it in `KNOWN_PROVIDERS`, and fail session bring-up. `appliedRuntimeKeys` records a provider only after success, so the next synchronization retries the failed one.
- Both calls carry an `AbortSignal.timeout(CREDENTIAL_SYNC_TIMEOUT_MS)`. The SDK substitutes a never-firing `new AbortController().signal` when the caller passes none, and the availability half of the credential sync (`checkAuth`, `getAvailable`) is not covered by the `allowNetwork: false` the SDK applies to the catalog refresh — so an unbounded call can stall indefinitely on the network. A timeout surfaces as an ordinary rejection and is handled by the same per-provider `catch`.
- `getProviderAccessToken(providerId)` resolves the current credential through `ModelRuntime.getAuth()`. This allows SDK-managed OAuth refresh and is used by account-scoped Codex and DeepSeek consumers.
- `notifyAuthChanged(providerId?)` fires `onAuthChanged`; subscribers then refresh their own projections.
- `disposeModelRuntime()` clears the process cache for global shutdown and tests.

[src/pi/models.ts](../../../../src/pi/models.ts) projects model state:

- `prepareModelRuntime(runtime, log?)` synchronizes custom providers and applies metadata.
- `syncCustomProviders(runtime)` conditionally registers or unregisters `qwen` and `qwen-cn` according to Pi Code's applied SecretStorage override map (`hasRuntimeSecretOverride()`). Registration state is tracked per runtime with a `WeakMap`, so disposal/recreation is safe.
- `refreshModelRuntime(log?)` refreshes the SDK snapshot without catalog networking, then re-runs custom-provider and metadata preparation.
- `getAvailableModels(runtime)` converts `getAvailableSnapshot()` entries into shared `ModelInfo` values, including the thinking levels each concrete model accepts without SDK clamping.
- `findModel(runtime, provider, modelId)` delegates to `runtime.getModel()`.

[src/pi/model-metadata.ts](../../../../src/pi/model-metadata.ts) applies documented direct-API context windows, the windows your Codex account reports, and the [long-context pricing exemption for Codex with ChatGPT sign-in](https://help.openai.com/en/articles/20001415-chatgpt-rate-card-enterprise-token-based-pricing). Codex credentials come from `runtime.getAuth('openai-codex')`. The direct-API overrides include GPT-6.1 Terra, GPT-6.2 Astra/Sol, and GPT-6.3 Astra: the conservative 272K window is paired with the documented 1.05M ceiling, but only while the original catalog value still matches. An explicit or newer different value is left alone. The direct-API overrides never change Codex windows, and the Codex pricing exemption never changes direct-API rates.

Several models publish two windows — a conservative one and a larger ceiling reachable only at a pricier rate — and only one of them can live on `model.contextWindow`. `contextWindowRegistry` keeps the pair per `provider/id` so the choice stays reversible, while [src/shared/context-window.ts](../../../../src/shared/context-window.ts) owns the derivation both the host and the webview read: `contextWindowChoice()` decides whether there is a choice worth offering and `selectContextWindow()` resolves the active `ContextWindowMode`. `applyContextWindowMode(runtime, mode)` re-applies a selection across the whole catalog; `setActiveContextWindowMode(mode)` records one before a runtime exists. The persistent catalog is account-scoped and stored together with the `CODEX_MODELS_CLIENT_VERSION` it was fetched for; it is fresh for 24 hours and stale-while-revalidate, while an entry fetched for a different client version is unusable rather than stale — the endpoint filters its model list by that version — so it waits for one fresh request instead of replaying the previous shape.

[src/pi/deepseek-usage-store.ts](../../../../src/pi/deepseek-usage-store.ts) uses the same runtime credential to refresh DeepSeek's authoritative account balance after turns and when a chat opens. It keeps key-fingerprinted, local-calendar-day ledgers of estimated Pi Code-attributable cost in global state; API-key changes bracket credential synchronization with `beginCredentialChange()` / `endCredentialChange()`, advance an auth generation at both boundaries, invalidate in-flight balance requests, reject accounting while the runtime key is ambiguous, and clear the old account projection without discarding that day's other-account totals. Turn and standalone-compaction accounting capture both the visible fingerprint (when available) and the generation, so even an initial refresh gap or an A-to-B-to-A key change cannot book old work against the current credential. Normal turns record the SDK's session-cost delta times the DeepSeek rate multiplier in force when the turn started, which is `1` at peak and `0.5` off peak because the catalog quotes the peak rate. A compaction inside a turn is already part of that delta; a manual or pre-prompt compaction outside a run has no `agent_end`, so `ChatHost` forwards its boundaries and `computeDeepSeekStandaloneCompactionCost()` records `compaction_end.result.usage.cost.total` with the multiplier captured at compaction start. Child sessions are separate SDK sessions and never enter the parent session total: `SubagentManager` emits each invocation's cumulative-cost delta through `PiSessionManager.onSubagentUsage`, and `ChatController` records it with credential and rate context captured at child start. A resumed child subtracts its historical baseline, while failed and cancelled children still report the cost accumulated before disposal. See the peak/off-peak and account-daily-total pitfalls below.

[src/pi/providers/qwen.ts](../../../../src/pi/providers/qwen.ts) registers DashScope's international and China endpoints directly on the runtime. Their models use Qwen-specific flags such as `supportsDeveloperRole: false`, `supportsStore: false`, `supportsLongCacheRetention: false`, and `thinkingFormat: 'qwen'`.

Pi Code pins all four direct Pi SDK dependencies to 1.7.0. Its bundled catalog supplies GPT-6.2 Astra/Sol and GPT-6.1 Terra on OpenAI and Codex, and Claude Fable 5.2 on Anthropic; no local model-ID allowlist or provider shim is needed. Models appear only in the runtime's authenticated available snapshot, so a missing credential or account entitlement is distinct from a missing catalog entry. GPT-6.2 and Fable 5.2 cannot disable thinking; the SDK maps their supported levels and the picker projects those capabilities rather than forcing `off`.

[src/pi/providers/astra.ts](../../../../src/pi/providers/astra.ts) temporarily appends the physical `gpt-6.3-astra` entry to the native OpenAI and Codex providers at runtime creation. It clones the GPT-6.2 Astra transport metadata, then sets the published rates, image support, 128K output limit, and thinking levels (Low through Max). The decorator delegates auth, transport, and catalog refresh to the SDK; a built-in or restored upstream Astra entry takes precedence. Pi Code only decorates base providers whose object identity survives the first SDK refresh. In Pi 1.7, `models.json` overrides are recomposed as different objects, so the guard never freezes a proxy or credential configuration into the native base. Existing extension registrations also take precedence. During runtime startup only, Pi Code coalesces the registrations' offline refreshes and awaits the result before exposing the auth and catalog snapshots. Remove the fallback when the bundled SDK supplies the model.

The Pi SDK catalog carries `deepseek-flash` (DeepSeek V4.1 Flash) itself as of SDK 1.3.0 and later, with image input, the 1M-token context window, the 384K output ceiling, and the `compat` quirks Pi Code used to clone — `supportsDeveloperRole: false`, `requiresReasoningContentOnAssistantMessages: true`, and the `deepseek` thinking format. That inherited thinking-level map supports `off`, `low`, `high`, and `max`, but not `minimal`, `medium`, or `xhigh`. Pi Code projects this concrete set to the chat picker instead of letting an unsupported `xhigh` request be clamped upward to `max`. Pi Code carried a catalog shim at `src/pi/providers/deepseek.ts` from the 2026-09-10 V4.1 release until SDK 1.3.0 shipped the entry; the shim was written to retire itself once `runtime.getModel()` resolved `deepseek-flash`, and it was deleted with the upgrade. Its price corrections went with it: the 1.3.0 catalog dropped the retired `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` ids altogether and reprices `deepseek-v4-pro`, so there is nothing left to correct.

[src/providers/settings-panel.ts](../../../../src/providers/settings-panel.ts) projects OAuth-capable providers from `runtime.getProviders()`, checks sign-in state with `runtime.checkAuth()`, and invokes `runtime.login(providerId, 'oauth', interaction)` or `runtime.logout(providerId)`. [`OAuthLoginFlow`](../../../../src/pi/oauth-login-flow.ts) implements the SDK `AuthInteraction` contract with prompt, selection, browser, device-code, notification, and cancellation UI states.

## Keywords

**Types:**
- `ModelRuntime` — canonical SDK model/auth/provider runtime
- `AuthInteraction` — SDK OAuth UI callback contract
- `SecretStore` — portable secret port implemented with VS Code `SecretStorage`
- `ModelInfo`, `OAuthProviderInfo` — shared protocol projections
- `DeepSeekUsageStore`, `PersistedDeepSeekUsage`, `DeepSeekDailyLedger` — account balance plus key/date-scoped local spend state

**Methods — runtime/auth:**
- `getModelRuntime(secrets?)`, `getInitializedModelRuntime()`, `reloadCredentials()`, `getProviderAccessToken()`, `notifyAuthChanged()`, `disposeModelRuntime()`

**Methods — models:**
- `prepareModelRuntime()`, `syncCustomProviders()`, `refreshModelRuntime()`, `getAvailableModels()`, `findModel()`, `resetModelRuntimeState()`
- `registerAstraCatalogFallback()` — temporary native-provider decorator for GPT-6.3 Astra

**Methods — metadata:**
- `refreshModelMetadata()`, `applyDocumentedApiMetadata()`, `applyCodexCatalogMetadata()`, `applyCodexLongContextExemptions()`, `parseCodexModelCatalog()`

**Methods — context limits:**
- `higherRateAboveTokens()`
- `contextWindowTiersFor()`, `applyContextWindowMode()`, `setActiveContextWindowMode()`, `getActiveContextWindowMode()`, `resetContextWindowRegistry()`
- `contextWindowChoice()`, `selectContextWindow()`, `normalizeContextWindowMode()` — [context-window.ts](../../../../src/shared/context-window.ts)

**Methods — DeepSeek account usage:**
- `getDeepSeekUsageStore()`, `refresh()`, `recordTurnCost()`, `clear()`, `getGeneration()`, `beginCredentialChange()`, `endCredentialChange()`, `computeDeepSeekStandaloneCompactionCost()`, `deepSeekRateMultiplier()`, `isDeepSeekPeakHour()`

**Methods — Qwen:**
- `registerQwenProvider(runtime, baseUrl?)`, `registerQwenCnProvider(runtime, baseUrl?)`

**Markers:**
- SecretStorage prefix: `pi-code.apiKey.`
- Codex catalog freshness: 24 hours per account, with stale-while-revalidate behavior; a different `CODEX_MODELS_CLIENT_VERSION` counts as unusable
- `DOCUMENTED_API_OVERRIDES`, `PRICE_CORRECTIONS`
- `higherRateAboveTokens` — `ContextUsageInfo` field carrying the model's pricier-tier threshold
- `contextWindowRegistry` — per-`provider/id` conservative window and ceiling, the only surviving record of the window not currently applied
- `ContextWindowMode` (`standard` | `max`), `ContextWindowTiers`, `ContextWindowChoice`
- `contextWindowChoice` — `ContextUsageInfo` field carrying the two selectable windows
- Global preference key: `pi-code.contextWindowMode`
- `DEEPSEEK_FLASH_MODEL_ID`, `DEEPSEEK_FLASH_MODEL_NAME`, `ROUTED_MODEL_IDS`

## Lifecycle edges

**Depends on:**
- [configuration-and-secrets](../../01-extension-host-substrate/configuration-and-secrets/configuration-and-secrets.md) — owns persistence and the secret-change subscription.
- [session-lifecycle](../session-lifecycle/session-lifecycle.md) — acquires the runtime during session initialization.

**Used by:**
- [configuration-and-secrets](../../01-extension-host-substrate/configuration-and-secrets/configuration-and-secrets.md) — canonical runtime and model/provider projection.
- [session-lifecycle](../session-lifecycle/session-lifecycle.md) — canonical `ModelRuntime`, model resolution, and SecretStorage overrides.
- [settings-panel](../../06-ui-surfaces-webview/settings-panel/settings-panel.md) — providers dropdown source.

## See also

- **Rule — one prefix, three places.** `pi-code.apiKey.` appears in `auth.ts`, the settings-panel key handler, and the activation secret-change filter. Grep the literal when changing it.
- **Rule — add manual-key providers to both surfaces when needed.** `KNOWN_PROVIDERS` gives a provider hot reload; `API_KEY_PROVIDERS` in `src/shared/providers.ts` gives it a settings dropdown entry.
- **Pattern — custom providers are runtime-scoped.** Never track registration in one process-global provider set; recreated runtimes must register independently.
- **Pitfall — opening the picker does not update the bundled catalog.** Pi Code projects the existing authenticated snapshot and refreshes catalog state offline. A newer saved pi.dev overlay may add entries, but the account-scoped Codex metadata fetch only corrects matching models already in that catalog; it never discovers missing model IDs.
- **Pattern — consumers receive the runtime.** Do not create private `ModelRuntime` instances in tabs or subagents; otherwise credential changes and provider projection diverge.
- **Pitfall — `getModelRuntime()` is asynchronous.** The SDK remains dynamically imported because it is externalized from the extension-host bundle.
- **Pattern — `onAuthChanged` is the public event.** Downstream consumers re-query the runtime instead of subscribing directly to VS Code SecretStorage.
- **Pattern — catalog shims clone, never re-declare.** An extension layer replaces a provider's model list wholesale and does not merge `compat`, so a shim that hand-copies existing entries silently drops provider quirks and drifts from the SDK. Clone the runtime's own models and add only the new entry.
- **Rule — every SDK credential call needs an explicit `signal`.** `operationSignal()` falls back to `new AbortController().signal`, which never fires, so an omitted signal means no timeout and no cancellation. Because `queueSecretSync` runs all synchronization on one process-wide promise chain, a single unbounded call does not merely stall its own provider — it blocks every later `getModelRuntime()`, and with it the creation of every new chat tab, with no error and no way to cancel from the UI.
- **Rule — documented context-window corrections apply to the direct `openai` provider only.** Bundled Codex defaults vary by model (GPT-6.2 Sol starts at 500K in the SDK), and `applyCodexCatalogMetadata()` supplies the account-specific limits when available. Adding a direct-API value for a Codex entry would overwrite the account's limits, so `DOCUMENTED_API_OVERRIDES` entries must name `openai`.
- **Rule — the Codex catalog request's client version decides which models exist.** Older versions can omit newly released models, leaving `applyCodexCatalogMetadata()` nothing to correct. Pi Code requests `0.177.1`, the [documented Codex CLI version for GPT-6.3 Astra with ChatGPT sign-in](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex). Persisted per-account entries record the client version they were fetched for and are invalidated when it changes.
- **Rule — Codex windows are account-specific; the 272K API surcharge does not apply to ChatGPT sign-in.** `context_window` is the account's default and `max_context_window` is its ceiling. `applyCodexCatalogMetadata()` records the pair in `contextWindowRegistry`. `applyCodexLongContextExemptions()` removes only the catalog tier matching the direct API's 272K threshold and 2x input, 2x cache read and write, and 1.5x output rates, and only for `openai-codex`. Base rates, unrelated tiers, and direct `openai` models are untouched. The cost table drives both SDK estimates and the footer warning; higher token volume can still consume more of a Codex plan's allowance.
- **Rule — the registry, not `model.contextWindow`, is the source of truth for a window correction.** Applying either window overwrites the shared catalog's `contextWindow`, destroying the other number, so every correction pass records its pair through `registerContextWindow()` before writing. `applyDocumentedApiMetadata()` remembers the original window per model object because the live field may hold the user's selection. A catalog entry that replaces an object under the same ID is checked against its own original window instead. The same reasoning covers the stale-while-revalidate Codex refresh, which re-applies a catalog long after a selection was made.
- **Rule — a larger window is only offered when reaching it costs more.** `contextWindowChoice()` returns a pair only when the ceiling exceeds the conservative window *and* `higherRateAboveTokens` falls below that ceiling; otherwise `selectContextWindow()` applies the ceiling in either mode. Codex models exempt from the only higher tier use their account ceiling regardless of the preference, since a smaller window would cost headroom without avoiding a surcharge. Because the threshold is read live from the model's cost table, `applyCodexLongContextExemptions()` re-resolves the window after stripping a tier instead of depending on correction-pass ordering.
- **Rule — the applied window is process-wide, so the preference must be too.** `ModelRuntime` is a singleton and every tab reads the same model objects, so a per-chat window is not expressible without cloning the catalog. `pi-code.contextWindowMode` is therefore global state, `ChatHost` republishes every tab when it changes, and each open session copies the new number off the catalog via `refreshCurrentModelMetadata()`. `setActiveContextWindowMode()` exists for the window before the runtime is up: it records the choice so models registered by the first catalog load come up on the right one.
- **Pitfall — the window is local accounting, not a request parameter.** Nothing is sent upstream; `model.contextWindow` feeds the SDK's `shouldCompact(contextTokens, contextWindow, settings)`, which triggers at `contextWindow - reserveTokens` (16384 by default). That is what makes the cheaper window actually cheaper — a 272K window compacts around 255.6K, before the request can cross the pricier tier — and it is also why switching down mid-conversation compacts on the next prompt.
- **Rule — a "this now costs more" threshold must come from the model's cost table.** `cost.tiers[].inputTokensAbove` is the only place a provider states that its rates change above a token count, and the highest matching tier prices the whole request, so `higherRateAboveTokens()` reports the lowest threshold, `PiSession` puts it on `ContextUsageInfo`, and the footer chip turns yellow once the token count passes it. Never hardcode the threshold: reading it from the model makes it follow catalog updates and the Codex exemption automatically.
- **Pitfall — DeepSeek's published prices are peak and off-peak, and the catalog carries only one triple.** DeepSeek doubles its rates during its weekday peak windows (01:00-04:00 and 06:00-10:00 UTC, Monday through Friday) while a model's `cost` expresses a single set of rates. The bundled catalog quotes the peak figures, so Pi Code applies `deepSeekRateMultiplier()` where it accounts spend — `1` inside a peak window and `0.5` outside one — and the estimate follows the published schedule; a turn that straddles a boundary is booked at the rate it started in, because a turn spans several provider requests that DeepSeek prices on arrival.
- **Pitfall — DeepSeek's public balance API has no account-wide daily-spend field.** `GET /user/balance` supplies the authoritative current balances only, so Pi Code reconstructs its daily estimate from every billed SDK session it owns. Hockey-stick gaps usually mean an owned session was omitted: parent turns, child-agent invocation deltas, and standalone compactions are three separate accounting paths. Standalone compactions have no `agent_end`; child costs live in a different `AgentSession`; and in-turn compactions must not be recorded separately because the closing parent session-cost delta already includes them.
- **Rule — a catalog shim must retire itself.** Gate it on `runtime.getModel()` so an SDK release that ships the model wins automatically; otherwise the temporary entry outlives its reason and freezes stale metadata.
- **Pitfall — a retired model id keeps answering under new metadata.** When a provider reroutes an old id to a successor, nothing fails: requests still succeed, and the catalog silently describes a model that is no longer being served. DeepSeek retired V4 Flash and V4 Flash Vision Exp with the 2026-09-10 V4.1 release and routed both names to V4.1 Flash, so bundled entries generated before that release understated the model's capability (`input: ['text']` on a multimodal model) and its price. SDK 1.3.0 dropped both ids, which ends this particular case, but the shape recurs on every provider reroute: correct capability whenever it is missing, and correct a price only when it matches the exact superseded value — a catalog quoting something else is fresher than the constant.
- **Pitfall — thinking levels are model capabilities, not one universal scale.** The SDK excludes `xhigh` and `max` unless a model maps them explicitly, and clamps an unavailable request by searching upward before downward. DeepSeek V4.1 Flash therefore turns an unsupported `xhigh` request into its supported `max`; project `ModelInfo.supportedThinkingLevels` and filter the picker instead of treating the clamp as the user's selection.
- **Pitfall — `input` is the only image-capability signal.** `getAvailableModels()` derives `ModelInfo.supportsImages` from `model.input`, and the chat input refuses attachments on that basis, so a vision model missing from the catalog is unusable for images no matter what the provider API accepts. Mixed line-ups also need the [session-lifecycle](../session-lifecycle/session-lifecycle.md) image-compat guard.
