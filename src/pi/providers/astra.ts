import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { Provider } from '@earendil-works/pi-ai';

const ASTRA_ID = 'gpt-6.3-astra';
const TEMPLATE_ID = 'gpt-6.2-astra';
const PROVIDERS = [
    ['openai', 'openai-responses'],
    ['openai-codex', 'openai-codex-responses'],
] as const;

/** Temporary runtime-only fallback until the bundled Pi catalog supplies Astra. */
export async function registerAstraCatalogFallback(runtime: ModelRuntime): Promise<void> {
    const initialProviders = new Map(PROVIDERS.map(([id]) => [id, runtime.getProvider(id)]));
    await runtime.refresh({ allowNetwork: false });

    const decorators: Provider[] = [];
    for (const [id, api] of PROVIDERS) {
        if (runtime.getModel(id, ASTRA_ID) || runtime.getRegisteredProviderConfig(id)
            || runtime.getRegisteredNativeProvider(id)) continue;
        const provider = runtime.getProvider(id);
        const template = runtime.getPhysicalModel(id, TEMPLATE_ID);
        // Pi 1.7 reuses its native built-ins across refreshes but recomposes
        // models.json and other provider overrides into new objects. Never
        // capture a composed provider as the native base, even during reload.
        if (!provider || provider !== initialProviders.get(id) || !template || template.api !== api) continue;

        try {
            const astra: typeof template = {
                ...structuredClone(template),
                id: ASTRA_ID,
                name: 'GPT-6.3 Astra',
                reasoning: true,
                input: ['text', 'image'],
                thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
                contextWindow: 272_000,
                maxTokens: 128_000,
                // The existing Codex metadata pass strips the copied API surcharge.
                cost: {
                    input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10,
                    tiers: [{ inputTokensAbove: 272_000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
                },
            };
            const addFallback = <T extends { id: string; type?: string }>(models: readonly T[]) =>
                models.some(model => model.id === ASTRA_ID && (model.type ?? 'chat') === 'chat')
                    ? models : [...models, astra];
            // Decorate the live SDK provider instead of replacing its catalog with
            // a cloned list. This keeps auth, streaming, stable model objects, and
            // the SDK's cached catalog refresh; an upstream chat entry always wins.
            decorators.push({
                ...provider,
                getModels: () => addFallback(provider.getModels()),
                getAllModels: () => addFallback(provider.getAllModels?.() ?? provider.getModels()),
            });
        } catch (error) {
            console.error(`[pi-code] Failed to add ${id}/${ASTRA_ID}:`, error);
        }
    }
    if (decorators.length) await registerAndRefresh(runtime, decorators);
}

async function registerAndRefresh(runtime: ModelRuntime, decorators: readonly Provider[]): Promise<void> {
    // Pi 1.7 starts an unawaited refresh inside each synchronous registration.
    // While this runtime is still private to startup, coalesce those requests
    // into one real SDK refresh and await it before exposing any snapshot.
    const refresh = runtime.refresh;
    const original = Object.getOwnPropertyDescriptor(runtime, 'refresh');
    let pending: ReturnType<ModelRuntime['refresh']> | undefined;
    runtime.refresh = (...args) => pending ??= Promise.resolve().then(() => refresh.apply(runtime, args));
    try {
        for (const provider of decorators) {
            try {
                runtime.registerNativeProvider(provider);
            } catch (error) {
                console.error(`[pi-code] Failed to register ${provider.id}/${ASTRA_ID}:`, error);
            }
        }
    } finally {
        if (original) Object.defineProperty(runtime, 'refresh', original);
        else Reflect.deleteProperty(runtime, 'refresh');
    }
    await pending;
}
