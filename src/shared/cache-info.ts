/**
 * Provider classification for prompt cache retention behaviour.
 *
 * Every model in Pi flows through one of a handful of API protocols
 * (anthropic-messages, openai-completions, openai-responses, bedrock-converse,
 * google-*, mistral-conversations). The `cacheRetention` option Pi exposes maps
 * to very different on-the-wire mechanics depending on which protocol and
 * which concrete backend is used. This helper distils that matrix into a
 * shape both the UI and the controller's auto-mode heuristic can read off
 * the model's `provider` field — without needing to import the full Pi model
 * registry just to look up cache support.
 *
 * Used by:
 * - the webview to render an informative tooltip on the cache chip
 * - `_computeEffectiveCache` to bias toward `long` for providers where the
 *   write surcharge is zero (so `long` strictly dominates `short`).
 */

export type CacheFamily =
    /** Anthropic-style explicit cache_control markers; `long` = 1h with ~2× write cost. */
    | 'anthropic'
    /** OpenAI-style prompt caching; `long` = model-specific 30m or 24h, writes effectively free. */
    | 'openai'
    /** Backend caches automatically by prefix; cacheRetention option is largely cosmetic, but writes are free. */
    | 'auto'
    /** Provider has cache support, but the upstream API exposes only a fixed short retention. */
    | 'fixed-short'
    /** Provider manages prompt caching automatically and exposes no selectable retention. */
    | 'provider-managed'
    /** Provider has no caching wired in Pi (or in the upstream API). The chip is informational. */
    | 'unsupported'
    /** Unknown/heterogeneous (e.g. OpenRouter — depends on the routed backend). */
    | 'mixed';

export interface CacheCapability {
    family: CacheFamily;
    /** Human label for the "short" retention's TTL (e.g. "5 min", "auto"). */
    shortLabel: string;
    /** Human label for the "long" retention's TTL (e.g. "1 h", "24 h", "n/a"). */
    longLabel: string;
    /** True when cache writes carry no surcharge — `long` is then always at least as cheap as `short`. */
    writeFree: boolean;
    /** True when the chip currently has a real on-the-wire effect for this provider. */
    chipActive: boolean;
    /** Fixed effective retention when the upstream API does not allow this to be selected. */
    forcedEffective?: 'short' | 'long';
    /** Optional chip label for forced/provider-managed cache modes. */
    chipLabel?: string;
    /** Short note shown in the tooltip. */
    note: string;
}

const ANTHROPIC_PROVIDERS = new Set([
    'anthropic',
    'kimi-coding', // api.kimi.com/coding speaks anthropic-messages
]);

const OPENAI_PROVIDERS = new Set([
    'openai',
]);

const OPENAI_PROVIDER_MANAGED_CACHE_PROVIDERS = new Set([
    'azure-openai-responses',
    'openai-codex',
]);

const QWEN_PROVIDERS = new Set([
    'qwen',
    'qwen-cn',
]);

const PROVIDER_MANAGED_CACHE_PROVIDERS = new Set([
    'deepseek',
]);

// Backends that auto-cache by prefix on their own; sending Pi's prompt_cache_*
// fields is harmless but rarely changes behaviour. Writes are typically free.
const AUTO_CACHE_PROVIDERS = new Set([
    'zai',
    'cerebras',
    'opencode',
    'opencode-go',
    'kimi-coding-zen', // hypothetical; opencode-zen lives under opencode
    'minimax',
    'minimax-cn',
    'google-antigravity',
]);

// Routed/aggregator backends — caching depends on the resolved upstream.
const MIXED_PROVIDERS = new Set([
    'openrouter',
    'vercel-ai-gateway',
    'huggingface',
    'fireworks',
    'github-copilot',
]);

const UNSUPPORTED_PROVIDERS = new Set([
    'mistral',
    'google',
    'google-vertex',
    'google-gemini-cli',
    'groq', // no prompt cache
    'xai',
]);

export function getCacheCapability(provider: string | undefined, modelId?: string): CacheCapability {
    if (!provider) {
        return {
            family: 'mixed',
            shortLabel: 'auto',
            longLabel: 'n/a',
            writeFree: false,
            chipActive: false,
            note: 'No model selected.',
        };
    }

    // Bedrock is split: Claude models go through the Anthropic cache_point path;
    // everything else (Llama, Qwen, Mistral on Bedrock) gets no cache markers.
    if (provider === 'amazon-bedrock') {
        const isClaude = !!modelId && modelId.toLowerCase().includes('claude');
        return isClaude
            ? {
                family: 'anthropic',
                shortLabel: '5 min',
                longLabel: '1 h',
                writeFree: false,
                chipActive: true,
                note: 'Bedrock + Claude: explicit cachePoint blocks. Long extends TTL to 1 h with a write surcharge.',
            }
            : {
                family: 'unsupported',
                shortLabel: 'n/a',
                longLabel: 'n/a',
                writeFree: false,
                chipActive: false,
                note: 'Bedrock non-Claude models do not get cache points from Pi.',
            };
    }

    if (ANTHROPIC_PROVIDERS.has(provider)) {
        return {
            family: 'anthropic',
            shortLabel: '5 min',
            longLabel: '1 h',
            writeFree: false,
            chipActive: true,
            note: 'Explicit cache_control markers. Long TTL = 1 h with ~2× write cost; short writes are ~1.25×.',
        };
    }

    if (OPENAI_PROVIDER_MANAGED_CACHE_PROVIDERS.has(provider)) {
        return {
            family: 'provider-managed',
            shortLabel: 'provider-managed',
            longLabel: 'not exposed',
            writeFree: true,
            chipActive: false,
            forcedEffective: 'short',
            chipLabel: 'provider',
            note: 'This adapter sends a stable cache key but no selectable retention value, so the provider owns expiry and Pi Code cannot calculate a countdown.',
        };
    }

    if (OPENAI_PROVIDERS.has(provider)) {
        return {
            family: 'openai',
            shortLabel: '5–10 min+',
            longLabel: '30 min / 24 h',
            writeFree: true,
            chipActive: true,
            note: 'OpenAI-style prompt caching. Standard retention is variable; long mode requests the selected model\'s supported fixed window (30 min or 24 h) and shows it after reported cache activity.',
        };
    }

    if (QWEN_PROVIDERS.has(provider)) {
        return {
            family: 'fixed-short',
            shortLabel: '5 min',
            longLabel: 'not supported',
            writeFree: false,
            chipActive: false,
            forcedEffective: 'short',
            note: 'Qwen/DashScope does not expose selectable cache duration. Explicit context cache is ephemeral with a fixed 5 min TTL, while implicit prefix cache is managed by DashScope automatically.',
        };
    }

    if (PROVIDER_MANAGED_CACHE_PROVIDERS.has(provider)) {
        return {
            family: 'provider-managed',
            shortLabel: 'provider-managed',
            longLabel: 'not supported',
            writeFree: false,
            chipActive: false,
            forcedEffective: 'short',
            chipLabel: 'provider',
            note: 'DeepSeek manages context caching automatically on the provider side. Pi Code cannot choose cache duration; DeepSeek persists reusable prompt prefixes on disk and clears unused cache automatically, usually within hours to days.',
        };
    }

    if (AUTO_CACHE_PROVIDERS.has(provider)) {
        return {
            family: 'auto',
            shortLabel: 'auto',
            longLabel: 'auto',
            writeFree: true,
            chipActive: false,
            note: 'Provider auto-caches by prefix; the chip is informational. Cache hits are still reported in usage.',
        };
    }

    if (MIXED_PROVIDERS.has(provider)) {
        return {
            family: 'mixed',
            shortLabel: 'depends',
            longLabel: 'depends',
            writeFree: false,
            chipActive: true,
            note: 'Effective caching depends on the routed upstream provider.',
        };
    }

    if (UNSUPPORTED_PROVIDERS.has(provider)) {
        return {
            family: 'unsupported',
            shortLabel: 'n/a',
            longLabel: 'n/a',
            writeFree: false,
            chipActive: false,
            note: 'Pi does not wire prompt cache control for this provider.',
        };
    }

    // Unknown provider — assume mixed/best-effort.
    return {
        family: 'mixed',
        shortLabel: 'auto',
        longLabel: 'depends',
        writeFree: false,
        chipActive: true,
        note: `Unrecognised provider "${provider}"; cache behaviour depends on upstream.`,
    };
}

export type PromptCacheRetention = 'short' | 'long';
export type PromptCacheState = 'warm' | 'cold';
export type PromptCacheColdReason = 'no-cache-activity' | 'compaction' | 'expired';

/** Provider cache activity projected to the UI. Expiry is a local TTL estimate. */
export interface PromptCacheStatus {
    state: PromptCacheState;
    observedAt: number;
    retention: PromptCacheRetention;
    ttlMs: number;
    expiresAt?: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reason?: PromptCacheColdReason;
}

/** Per-tab observation retained with provider/model identity for safe model switching. */
export interface PromptCacheObservation extends PromptCacheStatus {
    provider: string;
    modelId: string;
}

export interface PromptCacheUsageLike {
    cacheRead?: number;
    cacheWrite?: number;
    /** Anthropic's provider-reported subset written with one-hour retention. */
    cacheWrite1h?: number;
}

const FIVE_MINUTES_MS = 5 * 60_000;
const THIRTY_MINUTES_MS = 30 * 60_000;
const ONE_HOUR_MS = 60 * 60_000;
const TWENTY_FOUR_HOURS_MS = 24 * ONE_HOUR_MS;

/**
 * Return a deterministic-enough TTL for a visible countdown.
 *
 * Anthropic and Bedrock-Claude publish fixed 5m/1h inactivity windows. Direct
 * OpenAI reports its concrete 30m/24h request through the payload hook instead
 * of this provider-only lookup. Provider-managed, routed, and implicit caches stay hidden.
 */
export function getPromptCacheTtlMs(
    provider: string | undefined,
    modelId: string | undefined,
    retention: PromptCacheRetention,
): number | undefined {
    const capability = getCacheCapability(provider, modelId);
    if ((provider === 'anthropic' || provider === 'amazon-bedrock')
        && capability.family === 'anthropic') {
        return retention === 'long' ? ONE_HOUR_MS : FIVE_MINUTES_MS;
    }
    // Direct OpenAI long retention is model-specific: newer explicit-cache
    // models request 30m while other supported models request 24h. The concrete
    // payload hook reports which one it applied; provider/model alone is not
    // enough to display a pre-request countdown.
    return undefined;
}

/** Build one finalized response's cache observation from normalized SDK usage. */
export function createPromptCacheObservation(input: {
    provider: string;
    modelId: string;
    retention: PromptCacheRetention;
    requestedTtlMs?: number;
    usage?: PromptCacheUsageLike;
    requestStartedAt: number;
    observedAt: number;
}): PromptCacheObservation | undefined {
    const cacheReadTokens = finiteTokenCount(input.usage?.cacheRead);
    const cacheWriteTokens = finiteTokenCount(input.usage?.cacheWrite);
    const retention = finiteTokenCount(input.usage?.cacheWrite1h) > 0
        ? 'long'
        : input.retention;
    const ttlMs = resolveObservedPromptCacheTtlMs(
        input.provider,
        input.modelId,
        retention,
        input.requestedTtlMs,
    );
    if (ttlMs === undefined) return undefined;

    const common = {
        provider: input.provider,
        modelId: input.modelId,
        observedAt: input.observedAt,
        retention,
        ttlMs,
        cacheReadTokens,
        cacheWriteTokens,
    };
    if (cacheReadTokens + cacheWriteTokens <= 0) {
        return { ...common, state: 'cold', reason: 'no-cache-activity' };
    }

    const requestStartedAt = Number.isFinite(input.requestStartedAt) && input.requestStartedAt >= 0
        ? input.requestStartedAt
        : input.observedAt;
    return {
        ...common,
        state: 'warm',
        expiresAt: requestStartedAt + ttlMs,
    };
}

/** Hide stale observations from another model and turn elapsed entries cold. */
export function projectPromptCacheStatus(
    observation: PromptCacheObservation | undefined,
    provider: string | undefined,
    modelId: string | undefined,
    now: number,
): PromptCacheStatus | undefined {
    if (!observation || observation.provider !== provider || observation.modelId !== modelId) {
        return undefined;
    }
    const { provider: _provider, modelId: _modelId, ...status } = observation;
    if (status.state === 'warm' && (status.expiresAt === undefined || status.expiresAt <= now)) {
        const { expiresAt: _expiresAt, ...cold } = status;
        return {
            ...cold,
            state: 'cold',
            reason: 'expired',
        };
    }
    return status;
}

/** Compact countdown label used inside the cache selector. */
export function formatPromptCacheCountdown(expiresAt: number, now: number): string {
    const remainingMs = Math.max(0, expiresAt - now);
    if (remainingMs <= 0) return 'cold';
    if (remainingMs >= ONE_HOUR_MS) {
        const totalMinutes = Math.ceil(remainingMs / 60_000);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return `${hours}h ${String(minutes).padStart(2, '0')}m`;
    }
    const totalSeconds = Math.ceil(remainingMs / 1_000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Validate one cache observation replayed from an untrusted session file. */
export function parsePromptCacheObservation(value: unknown): PromptCacheObservation | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.provider !== 'string' || !record.provider) return undefined;
    if (typeof record.modelId !== 'string' || !record.modelId) return undefined;
    if (record.state !== 'warm' && record.state !== 'cold') return undefined;
    if (record.retention !== 'short' && record.retention !== 'long') return undefined;
    if (!isFiniteNonNegative(record.observedAt)) return undefined;
    if (!isFinitePositive(record.ttlMs)) return undefined;
    // OpenAI's 30m-vs-24h capability lives in model metadata that is not
    // available while parsing an untrusted session row. Restore conservatively;
    // a new live response will re-establish the timer from the final payload.
    if (record.provider === 'openai') return undefined;
    const expectedTtlMs = resolveObservedPromptCacheTtlMs(
        record.provider,
        record.modelId,
        record.retention,
        record.ttlMs,
    );
    if (expectedTtlMs === undefined || record.ttlMs !== expectedTtlMs) return undefined;
    if (!isFiniteNonNegative(record.cacheReadTokens)) return undefined;
    if (!isFiniteNonNegative(record.cacheWriteTokens)) return undefined;
    if (record.state === 'warm' && !isFiniteNonNegative(record.expiresAt)) return undefined;
    const allowedReasons: PromptCacheColdReason[] = ['no-cache-activity', 'compaction', 'expired'];
    if (record.reason !== undefined && !allowedReasons.includes(record.reason as PromptCacheColdReason)) {
        return undefined;
    }

    return {
        provider: record.provider,
        modelId: record.modelId,
        state: record.state,
        observedAt: record.observedAt,
        retention: record.retention,
        ttlMs: record.ttlMs,
        ...(isFiniteNonNegative(record.expiresAt) ? { expiresAt: record.expiresAt } : {}),
        cacheReadTokens: record.cacheReadTokens,
        cacheWriteTokens: record.cacheWriteTokens,
        ...(record.reason ? { reason: record.reason as PromptCacheColdReason } : {}),
    };
}

function resolveObservedPromptCacheTtlMs(
    provider: string,
    modelId: string,
    retention: PromptCacheRetention,
    requestedTtlMs: number | undefined,
): number | undefined {
    const fixedTtlMs = getPromptCacheTtlMs(provider, modelId, retention);
    if (fixedTtlMs !== undefined) return fixedTtlMs;
    if (provider === 'openai'
        && retention === 'long'
        && (requestedTtlMs === THIRTY_MINUTES_MS || requestedTtlMs === TWENTY_FOUR_HOURS_MS)) {
        return requestedTtlMs;
    }
    return undefined;
}

function finiteTokenCount(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function isFiniteNonNegative(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
