import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Credential, CredentialStore, ModelsStoreEntry } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { afterEach, describe, expect, it } from 'vitest';
import { _resetCodexCatalogCacheForTests, setCachedCodexCatalog } from '../../../pi/codex-catalog-cache';
import { contextWindowTiersFor, resetContextWindowRegistry } from '../../../pi/model-metadata';
import { getAvailableModels, prepareModelRuntime } from '../../../pi/models';

const ASTRA_ID = 'gpt-6.3-astra';
const ACCOUNT_ID = 'test-astra-codex-account';
const API_KEY = 'test-openai-key';
const CODEX_TOKEN = `e30.${Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: ACCOUNT_ID },
})).toString('base64url')}.signature`;

function credentials(entries: Record<string, Credential>): CredentialStore {
    const stored = new Map(Object.entries(entries));
    return {
        read: async (id) => stored.get(id),
        list: async () => [...stored].map(([providerId, value]) => ({ providerId, type: value.type })),
        async modify(id, update) {
            const next = await update(stored.get(id));
            if (next) stored.set(id, next);
            return stored.get(id);
        },
        async delete(id) { stored.delete(id); },
    };
}

afterEach(() => {
    resetContextWindowRegistry();
    _resetCodexCatalogCacheForTests();
});

describe('Native GPT-6.3 Astra', () => {
    it('keeps API pricing and Codex account limits separate in the authenticated picker', async ({ onTestFinished }) => {
        const runtime = await ModelRuntime.create({
            modelsPath: null,
            allowModelNetwork: false,
            credentials: credentials({
                openai: { type: 'api_key', key: API_KEY },
                'openai-codex': {
                    type: 'oauth', access: CODEX_TOKEN, refresh: 'unused', expires: Date.now() + 3_600_000,
                },
            }),
        });
        onTestFinished(() => runtime.dispose());
        setCachedCodexCatalog(ACCOUNT_ID, [{ slug: ASTRA_ID, contextWindow: 500_000 }], '0.177.1');
        await prepareModelRuntime(runtime);
        const available = getAvailableModels(runtime);
        for (const provider of ['openai', 'openai-codex']) {
            const astra = runtime.getPhysicalModel(provider, ASTRA_ID)!;
            const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
            // Codex maps minimal to low, whereas the direct API rejects minimal.
            if (provider === 'openai-codex') levels.unshift('minimal');
            expect(available.filter(model => model.provider === provider && model.id === ASTRA_ID)).toEqual([
                { provider, id: ASTRA_ID, name: 'GPT-6.3 Astra', supportsImages: true, supportedThinkingLevels: levels },
            ]);
            expect((await runtime.getAuth(astra))?.auth.apiKey).toBe(provider === 'openai' ? API_KEY : CODEX_TOKEN);
        }
        expect(runtime.isUsingSubscription('openai-codex')).toBe(true);
        const directModel = runtime.getPhysicalModel('openai', ASTRA_ID)!;
        expect(directModel.contextWindow).toBe(272_000);
        expect(contextWindowTiersFor(directModel)).toEqual({ base: 272_000, ceiling: 1_050_000, higherRateAboveTokens: 272_000 });
        const codexModel = runtime.getPhysicalModel('openai-codex', ASTRA_ID)!;
        expect(codexModel.contextWindow).toBe(500_000);
        expect(codexModel.cost.tiers).toEqual([]);
    });

    it('respects a newer offline catalog instead of reapplying the API ceiling', async ({ onTestFinished }) => {
        let cached: ModelsStoreEntry | undefined;
        const runtime = await ModelRuntime.create({
            modelsPath: null,
            allowModelNetwork: false,
            credentials: credentials({ openai: { type: 'api_key', key: API_KEY } }),
            modelsStore: {
                read: async (id) => id === 'openai' ? cached : undefined,
                async write() { throw new Error('Offline refresh must not write a catalog'); },
                async delete() { throw new Error('Offline refresh must not delete a catalog'); },
            },
        });
        onTestFinished(() => runtime.dispose());
        await prepareModelRuntime(runtime);
        expect(contextWindowTiersFor(runtime.getModel('openai', ASTRA_ID))?.ceiling).toBe(1_050_000);
        const published = {
            ...openaiProvider().getModels().find(model => model.id === ASTRA_ID)!,
            contextWindow: 700_000,
        };
        cached = { models: [published], lastModified: Date.UTC(2099, 0, 1) };
        await runtime.refresh({ allowNetwork: false });
        await prepareModelRuntime(runtime);
        expect(runtime.getModels('openai').filter(model => model.id === ASTRA_ID)).toEqual([published]);
        expect(contextWindowTiersFor(runtime.getModel('openai', ASTRA_ID))).toBeUndefined();
    });
});
