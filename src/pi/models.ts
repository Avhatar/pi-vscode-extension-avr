import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { ModelInfo } from '../shared/protocol';
import { getInitializedModelRuntime, hasRuntimeSecretOverride } from './auth';
import { registerQwenCnProvider, registerQwenProvider } from './providers/qwen';
import { DEEPSEEK_FLASH_MODEL_ID, registerDeepSeekFlashModel } from './providers/deepseek';
import { refreshModelMetadata, type ModelMetadataLog } from './model-metadata';

let registeredProviders = new WeakMap<ModelRuntime, Set<string>>();

export async function prepareModelRuntime(
    runtime: ModelRuntime,
    log?: ModelMetadataLog,
): Promise<ModelRuntime> {
    await syncCustomProviders(runtime);
    syncDeepSeekFlashModel(runtime, log);
    await refreshModelMetadata(runtime, log);
    return runtime;
}

/**
 * Temporary catalog shim; see `registerDeepSeekFlashModel`. A failure here must
 * not cost the user their whole model list, so it is reported and swallowed.
 */
function syncDeepSeekFlashModel(runtime: ModelRuntime, log?: ModelMetadataLog): void {
    try {
        if (registerDeepSeekFlashModel(runtime)) {
            log?.(`DeepSeek V4.1 Flash added until the Pi SDK catalog ships it: ${DEEPSEEK_FLASH_MODEL_ID}`);
        }
    } catch (err) {
        console.error('[pi-code] Failed to register the DeepSeek V4.1 Flash model:', err);
    }
}

// Pi Code keeps its DashScope providers conditional because their model list
// should only be visible while a real SecretStorage key is applied to the
// canonical ModelRuntime.
export async function syncCustomProviders(runtime: ModelRuntime): Promise<void> {
    let runtimeProviders = registeredProviders.get(runtime);
    if (!runtimeProviders) {
        runtimeProviders = new Set<string>();
        registeredProviders.set(runtime, runtimeProviders);
    }
    syncProvider(runtime, runtimeProviders, 'qwen', () => registerQwenProvider(runtime));
    syncProvider(runtime, runtimeProviders, 'qwen-cn', () => registerQwenCnProvider(runtime));
}

function syncProvider(
    runtime: ModelRuntime,
    runtimeProviders: Set<string>,
    providerId: string,
    register: () => void,
): void {
    const wantRegistered = hasRuntimeSecretOverride(providerId);
    const isRegistered = runtimeProviders.has(providerId);
    try {
        if (wantRegistered && !isRegistered) {
            register();
            runtimeProviders.add(providerId);
        } else if (!wantRegistered && isRegistered) {
            runtime.unregisterProvider(providerId);
            runtimeProviders.delete(providerId);
        }
    } catch (err) {
        console.error(`[pi-code] Failed to sync provider "${providerId}":`, err);
    }
}

export async function refreshModelRuntime(log?: ModelMetadataLog): Promise<void> {
    const runtime = getInitializedModelRuntime();
    if (!runtime) return;
    await runtime.refresh({ allowNetwork: false });
    await prepareModelRuntime(runtime, log);
}

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function getAvailableModels(runtime: ModelRuntime): ModelInfo[] {
    return runtime.getAvailableSnapshot().map((model) => ({
        provider: String(model.provider),
        id: model.id,
        name: model.name,
        supportsImages: Array.isArray(model.input) ? model.input.includes('image') : undefined,
        supportedThinkingLevels: getSupportedThinkingLevels(model),
    }));
}

/** Mirror the SDK capability projection so webviews never offer a level that the session will clamp. */
function getSupportedThinkingLevels(model: {
    reasoning?: boolean;
    thinkingLevelMap?: Partial<Record<(typeof THINKING_LEVELS)[number], string | null>>;
}): string[] {
    if (!model.reasoning) return ['off'];
    return THINKING_LEVELS.filter((level) => {
        const mapped = model.thinkingLevelMap?.[level];
        if (mapped === null) return false;
        return level !== 'xhigh' && level !== 'max' || mapped !== undefined;
    });
}

export function findModel(runtime: ModelRuntime, provider: string, modelId: string) {
    return runtime.getModel(provider, modelId);
}

export function resetModelRuntimeState(): void {
    registeredProviders = new WeakMap<ModelRuntime, Set<string>>();
}
