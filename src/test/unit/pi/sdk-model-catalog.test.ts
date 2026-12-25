import { describe, expect, it } from 'vitest';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';

// Read only the shipped static catalogs. Do not initialize ModelRuntime, resolve
// auth, refresh providers, or use the credential-dependent shared test helpers.
const OPENAI_PROVIDERS = [
    { providerId: 'openai', createProvider: openaiProvider },
    { providerId: 'openai-codex', createProvider: openaiCodexProvider },
] as const;

const GPT_MODELS = [
    { id: 'gpt-6.3-astra', requiresThinking: true, codexContextWindow: 272_000 },
    { id: 'gpt-6.2-astra', requiresThinking: true, codexContextWindow: 272_000 },
    { id: 'gpt-6.2-sol', requiresThinking: true, codexContextWindow: 500_000 },
    { id: 'gpt-6.1-terra', requiresThinking: false },
] as const;

describe.each(OPENAI_PROVIDERS)('$providerId builtin SDK catalog', ({ providerId, createProvider }) => {
    const provider = createProvider();

    it.each(GPT_MODELS)('ships $id with its reasoning and image capabilities', (expected) => {
        const model = provider.getModels().find((entry) => entry.id === expected.id);
        expect(model, `Missing builtin SDK model ${providerId}/${expected.id}`).toBeDefined();
        expect(provider.id).toBe(providerId);
        expect(model).toMatchObject({
            provider: providerId,
            id: expected.id,
            reasoning: true,
            input: ['text', 'image'],
            maxTokens: 128_000,
            thinkingLevelMap: {
                low: 'low',
                medium: 'medium',
                high: 'high',
                xhigh: 'xhigh',
                max: 'max',
            },
        });
        expect(getSupportedThinkingLevels(model!)).toEqual(
            expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max']),
        );

        if (expected.requiresThinking) {
            expect(model!.thinkingLevelMap?.off).toBeNull();
            expect(getSupportedThinkingLevels(model!)).not.toContain('off');
            // These are conservative SDK defaults, not Pi Code's documented
            // direct-API ceiling or an account-specific live Codex catalog.
            expect(model!.contextWindow).toBe(
                providerId === 'openai' ? 272_000 : expected.codexContextWindow,
            );
        }
    });
});

describe('Anthropic builtin SDK catalog', () => {
    it.each(['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6'])('ships %s with images and mandatory thinking', (id) => {
        const provider = anthropicProvider();
        const model = provider.getModels().find((entry) => entry.id === id);
        expect(model, `Missing builtin SDK model anthropic/${id}`).toBeDefined();
        expect(provider.id).toBe('anthropic');
        expect(model).toMatchObject({
            provider: 'anthropic',
            id,
            reasoning: true,
            input: ['text', 'image'],
            maxTokens: 128_000,
            thinkingLevelMap: { off: null, xhigh: 'xhigh', max: 'max' },
        });
        expect(getSupportedThinkingLevels(model!)).not.toContain('off');
        expect(getSupportedThinkingLevels(model!)).toEqual(
            expect.arrayContaining(['low', 'medium', 'high', 'xhigh', 'max']),
        );
    });
});

it('ships Gemini Helium with image input and extra-high thinking', () => {
    const model = googleProvider().getModels().find(entry => entry.id === 'gemini-helium');
    expect(model).toMatchObject({ provider: 'google', input: ['text', 'image'], contextWindow: 1_048_576 });
    expect(getSupportedThinkingLevels(model!)).toContain('xhigh');
});

describe('DeepSeek builtin SDK catalog compatibility', () => {
    it.each([
        {
            id: 'deepseek-flash',
            input: ['text', 'image'],
            thinkingLevels: ['off', 'low', 'high', 'max'],
            thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', max: 'max' },
        },
        {
            id: 'deepseek-v4-pro',
            input: ['text'],
            thinkingLevels: ['off', 'high', 'max'],
            thinkingLevelMap: { minimal: null, low: null, medium: null, high: 'high', max: 'max' },
        },
    ])('preserves $id capabilities', ({ id, input, thinkingLevels, thinkingLevelMap }) => {
        const provider = deepseekProvider();
        const model = provider.getModels().find((entry) => entry.id === id);
        expect(model, `Missing builtin SDK model deepseek/${id}`).toBeDefined();
        expect(provider.id).toBe('deepseek');
        expect(model).toMatchObject({
            provider: 'deepseek',
            id,
            reasoning: true,
            input,
            contextWindow: 1_000_000,
            maxTokens: 384_000,
            thinkingLevelMap,
        });
        expect(getSupportedThinkingLevels(model!)).toEqual(thinkingLevels);
    });
});
