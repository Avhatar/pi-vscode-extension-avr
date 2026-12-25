import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    disposeModelRuntime,
    getModelRuntime,
    reloadCredentials,
} from '../../../pi/auth';
import { getAvailableModels, syncCustomProviders } from '../../../pi/models';
import { API_KEY_PROVIDERS } from '../../../shared/providers';


describe('auth portable secret store', () => {
    const values = new Map<string, string>();
    const secrets = {
        get: vi.fn(async (key: string) => values.get(key)),
        store: vi.fn(async () => undefined),
        delete: vi.fn(async () => undefined),
    };

    beforeEach(async () => {
        await disposeModelRuntime();
        values.clear();
        vi.clearAllMocks();
    });

    afterEach(() => disposeModelRuntime());

    it('reads a secret for every provider in the settings dropdown', async () => {
        await getModelRuntime(secrets);
        for (const { id } of API_KEY_PROVIDERS) {
            expect(secrets.get).toHaveBeenCalledWith(`pi-code.apiKey.${id}`);
        }
    });

    it('exposes Google AI Ultra through the OAuth provider list', async () => {
        const runtime = await getModelRuntime();
        expect(runtime.getProvider('google-ai-ultra')?.auth.oauth).toBeDefined();
        expect(runtime.getModel('google-ai-ultra', 'gemini-helium')).toBeDefined();
    });

    it('applies, deduplicates, and removes SecretStorage runtime keys', async () => {
        values.set('pi-code.apiKey.deepseek', 'initial-key');
        const runtime = await getModelRuntime(secrets);

        await expect(runtime.getAuth('deepseek'))
            .resolves.toMatchObject({ auth: { apiKey: 'initial-key' } });

        const setRuntimeApiKey = vi.spyOn(runtime, 'setRuntimeApiKey');
        const removeRuntimeApiKey = vi.spyOn(runtime, 'removeRuntimeApiKey');
        // The SDK synchronizes a credential change through its internal models
        // registry rather than the public `refresh()`, so assert the invariant
        // that actually matters — a SecretStorage change never reaches the
        // network — instead of spying on which refresh entry point is used.
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        await reloadCredentials();
        expect(setRuntimeApiKey).not.toHaveBeenCalled();

        values.delete('pi-code.apiKey.deepseek');
        await reloadCredentials();

        expect(removeRuntimeApiKey).toHaveBeenCalledWith('deepseek', expect.anything());
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(secrets.get).toHaveBeenCalledWith('pi-code.apiKey.deepseek');
        expect(secrets.store).not.toHaveBeenCalled();
    });

    it('retires the shared runtime at shutdown and waits for credential writes', async () => {
        const runtime = await getModelRuntime();
        let release!: () => void;
        const writes = new Promise<void>(resolve => { release = resolve; });
        const dispose = runtime.dispose.bind(runtime);
        vi.spyOn(runtime, 'dispose').mockImplementation(async () => {
            await dispose();
            await writes;
        });
        let done = false;
        const shutdown = Promise.resolve(disposeModelRuntime()).then(() => { done = true; });
        try {
            await new Promise(resolve => setImmediate(resolve));
            expect(runtime.dispose).toHaveBeenCalledOnce();
            expect(done).toBe(false);
        } finally {
            release();
            await shutdown;
        }
        expect(await getModelRuntime()).not.toBe(runtime);
    });

    it('coalesces concurrent runtime initialization', async () => {
        const [first, second] = await Promise.all([
            getModelRuntime(),
            getModelRuntime(),
        ]);

        expect(first).toBe(second);
    });

    it('keeps applying keys after one provider fails, and retries it later', async () => {
        values.set('pi-code.apiKey.anthropic', 'anthropic-key');
        values.set('pi-code.apiKey.deepseek', 'deepseek-key');
        const runtime = await getModelRuntime();

        // `setRuntimeApiKey` rejects on composition, catalog, and availability
        // errors, so a single broken provider must not strand the ones behind
        // it in KNOWN_PROVIDERS or fail the whole session bring-up.
        const setRuntimeApiKey = vi.spyOn(runtime, 'setRuntimeApiKey')
            .mockImplementationOnce(async () => { throw new Error('sync failed'); });

        await expect(getModelRuntime(secrets)).resolves.toBe(runtime);
        expect(setRuntimeApiKey.mock.calls.map(([provider]) => provider))
            .toEqual(['anthropic', 'deepseek']);

        // The failed provider was never recorded as applied, so the next sync
        // retries it while the provider that succeeded is deduplicated away.
        setRuntimeApiKey.mockClear();
        await reloadCredentials();
        expect(setRuntimeApiKey.mock.calls.map(([provider]) => provider))
            .toEqual(['anthropic']);
    });

    it('bounds each credential sync so a stalled provider cannot wedge the runtime', async () => {
        values.set('pi-code.apiKey.anthropic', 'anthropic-key');
        const runtime = await getModelRuntime();

        // The SDK substitutes a never-firing signal when the caller supplies
        // none, and provider availability refresh is not covered by the
        // `allowNetwork: false` it applies to the catalog refresh. Every sync
        // shares one process-wide chain, so an unbounded call here blocks
        // every later getModelRuntime() and every new chat tab with it.
        // Reject immediately rather than waiting the real timeout out: the
        // regression guarded here is a call made with no signal at all, so
        // what matters is that a bounded one is supplied and that a failure
        // leaves the provider retryable.
        const setRuntimeApiKey = vi.spyOn(runtime, 'setRuntimeApiKey')
            .mockRejectedValue(new Error('TimeoutError'));

        await expect(getModelRuntime(secrets)).resolves.toBe(runtime);
        const [, , options] = setRuntimeApiKey.mock.calls[0];
        expect(options?.signal).toBeInstanceOf(AbortSignal);
        expect(options?.signal?.aborted).toBe(false);

        // A timed-out provider is not recorded, so the next sync retries it.
        setRuntimeApiKey.mockClear();
        await reloadCredentials();
        expect(setRuntimeApiKey).toHaveBeenCalledWith('anthropic', 'anthropic-key', expect.anything());
    });

    it.each([
        ['qwen', 'dashscope-intl.aliyuncs.com', 1.5, 4.5],
        ['qwen-cn', 'dashscope.aliyuncs.com', 1.413, 4.24],
    ] as const)('projects current DashScope chat models for %s', async (provider, host, input, output) => {
        values.set(`pi-code.apiKey.${provider}`, 'test-key');
        const runtime = await getModelRuntime(secrets);
        await syncCustomProviders(runtime);
        const available = getAvailableModels(runtime).filter(model => model.provider === provider);
        for (const id of ['qwen4-max', 'qwen3.8-max', 'qwen3.8-flash']) {
            expect(available.find(model => model.id === id)).toMatchObject({
                supportsImages: true,
                supportedThinkingLevels: ['off', 'low', id === 'qwen4-max' ? 'high' : 'medium', 'xhigh'],
            });
            expect(runtime.getModel(provider, id)).toMatchObject({
                baseUrl: `https://${host}/compatible-mode/v1`,
                contextWindow: 1_000_000,
                maxTokens: 131_072,
                compat: { supportsDeveloperRole: false, supportsStore: false, thinkingFormat: 'qwen', supportsReasoningEffort: true },
            });
        }
        expect(runtime.getModel(provider, 'qwen4-max')?.cost).toMatchObject({ input, output });
        expect(runtime.getModel(provider, 'qwen3.8-flash')?.cost.cacheRead).toBe(provider === 'qwen' ? 0.016 : 0.014);
        expect(runtime.getModel(provider, 'qwen3.7-plus')?.cost.tiers).toMatchObject([
            { inputTokensAbove: 256_000, output: provider === 'qwen' ? 4.8 : 3.301 },
        ]);
        expect(runtime.getModel(provider, 'qwen3.6-plus')?.contextWindow).toBe(1_000_000);
        for (const id of ['qwen3.6-max-preview', 'qwen-turbo', 'qwen-vl-max', 'qwq-plus', 'qwen3-max', 'qwen3-coder-plus']) {
            expect(runtime.getModel(provider, id)).toBeUndefined();
        }
    });

    it('projects Qwen only while its SecretStorage override exists', async () => {
        values.set('pi-code.apiKey.qwen', 'qwen-secret');
        const firstRuntime = await getModelRuntime(secrets);
        await syncCustomProviders(firstRuntime);
        expect(firstRuntime.getProviders().some((provider) => provider.id === 'qwen')).toBe(true);

        await disposeModelRuntime();
        const secondRuntime = await getModelRuntime(secrets);
        expect(secondRuntime).not.toBe(firstRuntime);
        await syncCustomProviders(secondRuntime);
        expect(secondRuntime.getProviders().some((provider) => provider.id === 'qwen')).toBe(true);

        values.delete('pi-code.apiKey.qwen');
        await reloadCredentials();
        await syncCustomProviders(secondRuntime);
        expect(secondRuntime.getProviders().some((provider) => provider.id === 'qwen')).toBe(false);
    });
});
