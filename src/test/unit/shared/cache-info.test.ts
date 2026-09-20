import { describe, expect, it } from 'vitest';
import {
    createPromptCacheObservation,
    formatPromptCacheCountdown,
    projectPromptCacheStatus,
} from '../../../shared/cache-info';

const api = {
    createPromptCacheObservation,
    formatPromptCacheCountdown,
    projectPromptCacheStatus,
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('prompt cache lifetime observations', () => {
    it('tracks Anthropic short cache activity from the request start', () => {
        const observation = api.createPromptCacheObservation({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            retention: 'short',
            usage: { cacheRead: 12_000, cacheWrite: 0 },
            requestStartedAt: 1_000_000,
            observedAt: 1_015_000,
        });

        expect(observation).toEqual({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            state: 'warm',
            observedAt: 1_015_000,
            retention: 'short',
            ttlMs: 5 * MINUTE,
            expiresAt: 1_000_000 + 5 * MINUTE,
            cacheReadTokens: 12_000,
            cacheWriteTokens: 0,
        });
    });

    it('uses the reported Anthropic one-hour write bucket over the requested mode', () => {
        const observation = api.createPromptCacheObservation({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            retention: 'short',
            usage: { cacheRead: 0, cacheWrite: 8_000, cacheWrite1h: 8_000 },
            requestStartedAt: 2_000_000,
            observedAt: 2_010_000,
        });

        expect(observation).toMatchObject({
            state: 'warm',
            retention: 'long',
            ttlMs: HOUR,
            expiresAt: 2_000_000 + HOUR,
        });
    });

    it('supports Bedrock Claude but not non-Claude Bedrock models', () => {
        expect(api.createPromptCacheObservation({
            provider: 'amazon-bedrock',
            modelId: 'anthropic.claude-sonnet-4',
            retention: 'long',
            usage: { cacheWrite: 5_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toMatchObject({ state: 'warm', ttlMs: HOUR });

        expect(api.createPromptCacheObservation({
            provider: 'amazon-bedrock',
            modelId: 'meta.llama3-70b',
            retention: 'long',
            usage: { cacheWrite: 5_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toBeUndefined();
        expect(api.createPromptCacheObservation({
            provider: 'kimi-coding',
            modelId: 'kimi-for-coding',
            retention: 'long',
            usage: { cacheWrite: 5_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toBeUndefined();
    });

    it('shows OpenAI extended retention after reported cache activity but not its variable short retention', () => {
        expect(api.createPromptCacheObservation({
            provider: 'openai',
            modelId: 'gpt-5',
            retention: 'long',
            requestedTtlMs: 24 * HOUR,
            usage: { cacheRead: 9_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toMatchObject({
            state: 'warm',
            ttlMs: 24 * HOUR,
            expiresAt: 1_000 + 24 * HOUR,
        });
        expect(api.createPromptCacheObservation({
            provider: 'openai',
            modelId: 'gpt-5.6',
            retention: 'long',
            requestedTtlMs: 30 * MINUTE,
            usage: { cacheRead: 9_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toMatchObject({
            state: 'warm',
            ttlMs: 30 * MINUTE,
            expiresAt: 1_000 + 30 * MINUTE,
        });

        expect(api.createPromptCacheObservation({
            provider: 'openai',
            modelId: 'gpt-5',
            retention: 'short',
            usage: { cacheRead: 9_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toBeUndefined();
        expect(api.createPromptCacheObservation({
            provider: 'openai-codex',
            modelId: 'gpt-5-codex',
            retention: 'long',
            usage: { cacheRead: 9_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toBeUndefined();
        expect(api.createPromptCacheObservation({
            provider: 'azure-openai-responses',
            modelId: 'gpt-5',
            retention: 'long',
            usage: { cacheRead: 9_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toBeUndefined();
    });

    it('records a cold supported cache when a finalized response reports no cache activity', () => {
        expect(api.createPromptCacheObservation({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            retention: 'short',
            usage: { cacheRead: 0, cacheWrite: Number.NaN },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        })).toEqual({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            state: 'cold',
            observedAt: 2_000,
            retention: 'short',
            ttlMs: 5 * MINUTE,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            reason: 'no-cache-activity',
        });
    });

    it('projects only the selected model and turns an elapsed warm observation cold', () => {
        const observation = api.createPromptCacheObservation({
            provider: 'anthropic',
            modelId: 'claude-opus-4-1',
            retention: 'short',
            usage: { cacheRead: 10_000 },
            requestStartedAt: 1_000,
            observedAt: 2_000,
        });

        expect(api.projectPromptCacheStatus(
            observation,
            'anthropic',
            'claude-opus-4-1',
            1_000 + 5 * MINUTE,
        )).toMatchObject({ state: 'cold', reason: 'expired' });
        expect(api.projectPromptCacheStatus(
            observation,
            'anthropic',
            'claude-sonnet-4',
            2_000,
        )).toBeUndefined();
    });

    it('formats compact stable countdown labels', () => {
        expect(api.formatPromptCacheCountdown(5 * MINUTE, 0)).toBe('5:00');
        expect(api.formatPromptCacheCountdown(65_000, 0)).toBe('1:05');
        expect(api.formatPromptCacheCountdown(24 * HOUR, 0)).toBe('24h 00m');
        expect(api.formatPromptCacheCountdown(1_000, 1_000)).toBe('cold');
    });
});
