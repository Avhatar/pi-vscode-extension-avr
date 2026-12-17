import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Credential, CredentialStore, ModelsStore, ModelsStoreEntry } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { afterEach, describe, expect, it } from 'vitest';
import { _resetCodexCatalogCacheForTests, setCachedCodexCatalog } from '../../../pi/codex-catalog-cache';
import { contextWindowTiersFor, resetContextWindowRegistry } from '../../../pi/model-metadata';
import { getAvailableModels, prepareModelRuntime } from '../../../pi/models';
import { registerAstraCatalogFallback } from '../../../pi/providers/astra';

const ASTRA_ID = 'gpt-6.3-astra';
const TEMPLATE_ID = 'gpt-6.2-astra';
const ACCOUNT_ID = 'test-astra-codex-account';
const API_KEY = 'test-openai-key';
const CODEX_TOKEN = `e30.${Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: ACCOUNT_ID },
})).toString('base64url')}.signature`;

function credentials(entries: Record<string, Credential> = {}): CredentialStore {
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

describe('GPT-6.3 Astra catalog fallback', () => {
    it('adds physical models to both authenticated pickers without changing their provider auth or losing catalog entries', async () => {
        const runtime = await ModelRuntime.create({
            modelsPath: null,
            allowModelNetwork: false,
            refreshOnCreate: false,
            credentials: credentials({
                openai: { type: 'api_key', key: API_KEY },
                'openai-codex': {
                    type: 'oauth', access: CODEX_TOKEN, refresh: 'unused', expires: Date.now() + 3_600_000,
                },
            }),
        });
        setCachedCodexCatalog(ACCOUNT_ID, [{ slug: ASTRA_ID, contextWindow: 500_000 }], '0.177.1');
        const providers = ['openai', 'openai-codex'] as const;
        const originalIds = providers.map(provider => runtime.getAllModels(provider).map(model => model.id));

        await registerAstraCatalogFallback(runtime);
        await prepareModelRuntime(runtime);

        const available = getAvailableModels(runtime);
        for (const [index, provider] of providers.entries()) {
            const astra = runtime.getPhysicalModel(provider, ASTRA_ID);
            const template = runtime.getPhysicalModel(provider, TEMPLATE_ID)!;
            expect(astra).toMatchObject({
                provider,
                id: ASTRA_ID,
                name: 'GPT-6.3 Astra',
                api: template.api,
                compat: template.compat,
                input: ['text', 'image'],
                maxTokens: 128_000,
            });
            const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
            expect(getSupportedThinkingLevels(astra!)).toEqual(levels);
            expect(available.filter(model => model.provider === provider && model.id === ASTRA_ID)).toEqual([
                { provider, id: ASTRA_ID, name: 'GPT-6.3 Astra', supportsImages: true, supportedThinkingLevels: levels },
            ]);
            expect(runtime.getAllModels(provider).map(model => model.id).filter(id => id !== ASTRA_ID)).toEqual(originalIds[index]);
            expect((await runtime.getAuth(astra!))?.auth.apiKey).toBe(provider === 'openai' ? API_KEY : CODEX_TOKEN);
        }
        expect(runtime.isUsingSubscription('openai-codex')).toBe(true);
        const directModel = runtime.getPhysicalModel('openai', ASTRA_ID)!;
        expect(directModel.contextWindow).toBe(272_000);
        expect(contextWindowTiersFor(directModel)).toEqual({ base: 272_000, ceiling: 1_050_000, higherRateAboveTokens: 272_000 });
        const codexModel = runtime.getPhysicalModel('openai-codex', ASTRA_ID)!;
        expect(codexModel.contextWindow).toBe(500_000);
        expect(codexModel.cost.tiers).toEqual([]);
    });

    it.each([true, false])('prefers an upstream cached entry (present at startup: %s)', async (presentAtStartup) => {
        const published = {
            ...openaiProvider().getModels().find(model => model.id === TEMPLATE_ID)!,
            id: ASTRA_ID,
            name: 'Upstream Astra',
            contextWindow: 700_000,
        };
        let cached: ModelsStoreEntry | undefined = presentAtStartup
            ? { models: [published], lastModified: Date.UTC(2099, 0, 1) }
            : undefined;
        const modelsStore: ModelsStore = {
            read: async (id) => id === 'openai' ? cached : undefined,
            async write() { throw new Error('Offline refresh must not write a catalog'); },
            async delete() { throw new Error('Offline refresh must not delete a catalog'); },
        };
        const runtime = await ModelRuntime.create({
            modelsPath: null, modelsStore, allowModelNetwork: false, refreshOnCreate: false,
            credentials: credentials({ openai: { type: 'api_key', key: API_KEY } }),
        });
        await registerAstraCatalogFallback(runtime);
        if (presentAtStartup) {
            expect(runtime.getRegisteredNativeProvider('openai')).toBeUndefined();
        } else {
            const fallback = runtime.getModel('openai', ASTRA_ID)!;
            expect(fallback.name).toBe('GPT-6.3 Astra');
            await prepareModelRuntime(runtime);
            expect(contextWindowTiersFor(fallback)?.ceiling).toBe(1_050_000);
            cached = { models: [published], lastModified: Date.UTC(2099, 0, 1) };
        }
        await runtime.refresh({ allowNetwork: false });
        await prepareModelRuntime(runtime);
        expect(runtime.getModels('openai').filter(model => model.id === ASTRA_ID)).toEqual([published]);
        expect(contextWindowTiersFor(runtime.getModel('openai', ASTRA_ID))).toBeUndefined();
    });

    it('does not return while the SDK is still refreshing a newly decorated provider', async () => {
        let entered!: () => void;
        let release!: () => void;
        const refreshing = new Promise<void>(resolve => { entered = resolve; });
        const blocked = new Promise<void>(resolve => { release = resolve; });
        let openaiReads = 0;
        const modelsStore: ModelsStore = {
            async read(id) {
                if (id === 'openai' && ++openaiReads === 2) {
                    entered();
                    await blocked;
                }
                return undefined;
            },
            async write() { throw new Error('Offline refresh must not write a catalog'); },
            async delete() { throw new Error('Offline refresh must not delete a catalog'); },
        };
        const runtime = await ModelRuntime.create({
            modelsPath: null, modelsStore, allowModelNetwork: false, refreshOnCreate: false,
            credentials: credentials({ openai: { type: 'api_key', key: API_KEY } }),
        });
        const originalRefresh = runtime.refresh;
        let finished = false;
        const startup = registerAstraCatalogFallback(runtime).then(() => { finished = true; });
        try {
            await refreshing;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(runtime.refresh).toBe(originalRefresh);
            expect(finished).toBe(false);
        } finally {
            release();
            await startup;
        }
        expect(openaiReads).toBe(2);
        expect(getAvailableModels(runtime).some(model => model.provider === 'openai' && model.id === ASTRA_ID)).toBe(true);
    });

    it('does not capture a stale proxy when models.json changes during startup', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'pi-astra-config-change-'));
        const modelsPath = join(dir, 'models.json');
        try {
            await writeFile(modelsPath, JSON.stringify({ providers: { openai: { baseUrl: 'https://proxy.invalid/v1' } } }));
            const runtime = await ModelRuntime.create({ modelsPath, allowModelNetwork: false, credentials: credentials() });
            expect(runtime.getModel('openai', TEMPLATE_ID)?.baseUrl).toBe('https://proxy.invalid/v1');
            await rm(modelsPath);

            await registerAstraCatalogFallback(runtime);
            expect(runtime.getModel('openai', TEMPLATE_ID)?.baseUrl).toBe('https://api.openai.com/v1');
            expect(runtime.getModel('openai', ASTRA_ID)?.baseUrl).not.toBe('https://proxy.invalid/v1');
        } finally {
            await rm(dir, { force: true, recursive: true });
        }
    });

    it('does not wrap an OpenAI provider customized in models.json', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'pi-astra-'));
        const modelsPath = join(dir, 'models.json');
        try {
            await writeFile(modelsPath, `{
                // Pi accepts comments and trailing commas in models.json.
                "providers": { "openai": { "baseUrl": "https://proxy.invalid/v1", }, },
            }`);
            const runtime = await ModelRuntime.create({ modelsPath, allowModelNetwork: false, credentials: credentials() });
            await registerAstraCatalogFallback(runtime);
            expect(runtime.getRegisteredNativeProvider('openai')).toBeUndefined();
            expect(runtime.getModel('openai', TEMPLATE_ID)?.baseUrl).toBe('https://proxy.invalid/v1');
            expect(runtime.getModel('openai-codex', ASTRA_ID)?.name).toBe('GPT-6.3 Astra');
            await runtime.refresh({ allowNetwork: false });
        } finally {
            await rm(dir, { force: true, recursive: true });
        }
    });
});
