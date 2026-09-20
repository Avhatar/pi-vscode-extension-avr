import { describe, expect, it, vi } from 'vitest';
import { createCacheRetentionPayloadHook } from '../../../pi/cache-retention-request';

const context = { provider: 'anthropic', id: 'claude-opus-4-1' } as any;

function anthropicPayload() {
    return {
        system: [{ type: 'text', text: 'system', cache_control: { type: 'ephemeral' } }],
        messages: [],
    };
}

describe('request-scoped cache retention payloads', () => {
    it('keeps concurrent sessions on their own Anthropic retention', async () => {
        let firstRetention: 'short' | 'long' | undefined = 'long';
        let secondRetention: 'short' | 'long' | undefined = 'short';
        const firstUsed = vi.fn();
        const secondUsed = vi.fn();
        const first = createCacheRetentionPayloadHook(undefined, () => firstRetention, firstUsed);
        const second = createCacheRetentionPayloadHook(undefined, () => secondRetention, secondUsed);

        const firstPayload = anthropicPayload();
        const secondPayload = anthropicPayload();
        await first(firstPayload, context);
        await second(secondPayload, context);
        firstRetention = 'short';
        secondRetention = 'long';
        const nextFirstPayload = anthropicPayload();
        const nextSecondPayload = anthropicPayload();
        await first(nextFirstPayload, context);
        await second(nextSecondPayload, context);

        expect(firstPayload.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
        expect(secondPayload.system[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(nextFirstPayload.system[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(nextSecondPayload.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
        expect(firstUsed.mock.calls.map(([request]) => request)).toEqual([
            { retention: 'long', ttlMs: 3_600_000 },
            { retention: 'short', ttlMs: 300_000 },
        ]);
        expect(secondUsed.mock.calls.map(([request]) => request)).toEqual([
            { retention: 'short', ttlMs: 300_000 },
            { retention: 'long', ttlMs: 3_600_000 },
        ]);
    });

    it('uses the concrete OpenAI model cache mode and preserves the prior hook', async () => {
        const previous = vi.fn(async (payload: any) => ({ ...payload, extensionField: true }));
        const used = vi.fn();
        const hook = createCacheRetentionPayloadHook(previous, () => 'long', used);

        const extendedPayload: any = { prompt_cache_key: 'session' };
        const explicitPayload: any = { prompt_cache_key: 'session' };
        const extended = await hook(extendedPayload, {
            provider: 'openai', id: 'gpt-5', compat: { supportsLongCacheRetention: true },
        } as any) as any;
        const explicit = await hook(explicitPayload, {
            provider: 'openai', id: 'gpt-5.6', compat: {
                supportsLongCacheRetention: true,
                supportsExplicitPromptCacheMode: true,
            },
        } as any) as any;

        expect(extended).toMatchObject({ prompt_cache_retention: '24h', extensionField: true });
        expect(explicit).toMatchObject({
            prompt_cache_options: { ttl: '30m' },
            extensionField: true,
        });
        expect(used.mock.calls.map(([request]) => request.ttlMs)).toEqual([
            24 * 60 * 60_000,
            30 * 60_000,
        ]);
    });

    it('records no fixed TTL when the final composed payload has no cache marker', async () => {
        const used = vi.fn();
        const hook = createCacheRetentionPayloadHook(
            async () => ({ messages: [] }),
            () => 'long',
            used,
        );

        const result = await hook(anthropicPayload(), context);

        expect(result).toEqual({ messages: [] });
        expect(used).toHaveBeenCalledWith({ retention: 'long' });
    });

    it('leaves requests unchanged when the session has no override', async () => {
        const previous = vi.fn(async (payload: any) => payload);
        const used = vi.fn();
        const hook = createCacheRetentionPayloadHook(previous, () => undefined, used);
        const payload = anthropicPayload();

        await hook(payload, context);

        expect(payload.system[0].cache_control).toEqual({ type: 'ephemeral' });
        expect(previous).toHaveBeenCalledOnce();
        expect(used).not.toHaveBeenCalled();
    });
});
