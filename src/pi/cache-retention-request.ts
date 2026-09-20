import type { SimpleStreamOptions } from '@earendil-works/pi-ai';
import type { CacheEffective } from '../shared/protocol';

export interface CacheRetentionRequest {
    retention: CacheEffective;
    /** Fixed TTL actually requested on the provider payload, when knowable. */
    ttlMs?: number;
}

type PayloadHook = NonNullable<SimpleStreamOptions['onPayload']>;

const THIRTY_MINUTES_MS = 30 * 60_000;
const ONE_HOUR_MS = 60 * 60_000;
const TWENTY_FOUR_HOURS_MS = 24 * ONE_HOUR_MS;

/**
 * Compose the SDK payload hook with a per-session cache-retention override.
 * The override is read only when the concrete request payload is built, so
 * concurrent tabs never communicate through process-wide environment state.
 */
export function createCacheRetentionPayloadHook(
    previous: PayloadHook | undefined,
    getRetention: () => CacheEffective | undefined,
    onRequestUsed?: (request: CacheRetentionRequest) => void,
): PayloadHook {
    return async (payload, model) => {
        const retention = getRetention();
        if (retention === undefined) {
            return previous ? previous(payload, model) : payload;
        }

        applyCacheRetentionToPayload(payload, model, retention);
        const nextPayload = previous ? await previous(payload, model) : payload;
        const result = nextPayload ?? payload;
        // A prior hook may return a replacement object. Rewrite that final
        // object too, then derive the TTL from exactly what the adapter sends.
        applyCacheRetentionToPayload(result, model, retention);
        onRequestUsed?.({
            retention,
            ...detectRequestedTtl(result, model),
        });
        return result;
    };
}

function detectRequestedTtl(payload: unknown, model: any): { ttlMs?: number } {
    if (model?.provider === 'openai' && payload && typeof payload === 'object') {
        const record = payload as Record<string, any>;
        if (record.prompt_cache_options?.ttl === '30m') return { ttlMs: THIRTY_MINUTES_MS };
        if (record.prompt_cache_retention === '24h') return { ttlMs: TWENTY_FOUR_HOURS_MS };
        return {};
    }
    if (model?.provider === 'anthropic') {
        const marker = findCacheMarker(payload, 'cache_control');
        if (!marker) return {};
        return { ttlMs: marker.ttl === '1h' ? ONE_HOUR_MS : 5 * 60_000 };
    }
    if (model?.provider === 'amazon-bedrock'
        && String(model?.id ?? '').toLowerCase().includes('claude')) {
        const marker = findCacheMarker(payload, 'cachePoint');
        if (!marker) return {};
        return { ttlMs: marker.ttl === '1h' ? ONE_HOUR_MS : 5 * 60_000 };
    }
    return {};
}

function findCacheMarker(value: unknown, key: 'cache_control' | 'cachePoint'): Record<string, any> | undefined {
    if (Array.isArray(value)) {
        for (const item of value) {
            const marker = findCacheMarker(item, key);
            if (marker) return marker;
        }
        return undefined;
    }
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, any>;
    const marker = record[key];
    if (marker && typeof marker === 'object') return marker;
    for (const child of Object.values(record)) {
        const nested = findCacheMarker(child, key);
        if (nested) return nested;
    }
    return undefined;
}

function applyCacheRetentionToPayload(
    payload: unknown,
    model: any,
    retention: CacheEffective,
): void {
    if (!payload || typeof payload !== 'object') return;
    if (model?.provider === 'openai') {
        applyOpenAiRetention(payload as Record<string, any>, model, retention);
        return;
    }
    if (model?.provider === 'anthropic' || model?.provider === 'amazon-bedrock') {
        rewriteExplicitCacheMarkers(payload, retention);
    }
}

function applyOpenAiRetention(
    payload: Record<string, any>,
    model: any,
    retention: CacheEffective,
): void {
    delete payload.prompt_cache_retention;
    if (payload.prompt_cache_options && typeof payload.prompt_cache_options === 'object') {
        delete payload.prompt_cache_options.ttl;
        if (Object.keys(payload.prompt_cache_options).length === 0) {
            delete payload.prompt_cache_options;
        }
    }
    if (retention !== 'long' || model?.compat?.supportsLongCacheRetention === false) return;
    if (model?.compat?.supportsExplicitPromptCacheMode) {
        payload.prompt_cache_options = {
            ...(payload.prompt_cache_options ?? {}),
            ttl: '30m',
        };
    } else {
        payload.prompt_cache_retention = '24h';
    }
}

function rewriteExplicitCacheMarkers(value: unknown, retention: CacheEffective): void {
    if (Array.isArray(value)) {
        for (const item of value) rewriteExplicitCacheMarkers(item, retention);
        return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, any>;
    const cacheControl = record.cache_control;
    if (cacheControl && typeof cacheControl === 'object' && cacheControl.type === 'ephemeral') {
        if (retention === 'long') cacheControl.ttl = '1h';
        else delete cacheControl.ttl;
    }
    const cachePoint = record.cachePoint;
    if (cachePoint && typeof cachePoint === 'object') {
        if (retention === 'long') cachePoint.ttl = '1h';
        else delete cachePoint.ttl;
    }
    for (const child of Object.values(record)) rewriteExplicitCacheMarkers(child, retention);
}
