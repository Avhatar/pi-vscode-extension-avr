import type { ModelRuntime, ProviderModelConfig } from '@earendil-works/pi-coding-agent';

const DASHSCOPE_INTL_BASE_URL = 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
const DASHSCOPE_CN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

// DashScope rejects the developer role and OpenAI's store/cache parameters.
const BASE_COMPAT = {
    supportsDeveloperRole: false,
    supportsStore: false,
    supportsLongCacheRetention: false,
} as const;
const THINKING_COMPAT = { ...BASE_COMPAT, thinkingFormat: 'qwen', supportsReasoningEffort: false } as const;
const EFFORT_COMPAT = { ...THINKING_COMPAT, supportsReasoningEffort: true } as const;

// USD per million tokens, Singapore (International) or Beijing. Use implicit
// cache reads; Pi Code does not request explicit DashScope cache writes.
// https://www.alibabacloud.com/help/en/model-studio/model-pricing
function rates(input: number, output: number, cacheRead = input) {
    return { input, output, cacheRead, cacheWrite: 0 };
}

function tier(inputTokensAbove: number, input: number, output: number, cacheRead = input) {
    return { inputTokensAbove, ...rates(input, output, cacheRead) };
}

function dashScopeModels(region: 'international' | 'china'): ProviderModelConfig[] {
    const cn = region === 'china';
    const vision = {
        reasoning: true,
        input: ['text', 'image'] as ('text' | 'image')[],
        contextWindow: 1_000_000,
        // Qwen4-Max allows 262,144 only with thinking on. Keep the shared
        // output cap valid when the user turns thinking off.
        maxTokens: 131_072,
        compat: THINKING_COMPAT,
    };
    const qwen38 = {
        ...vision,
        compat: EFFORT_COMPAT,
        thinkingLevelMap: { minimal: null, low: 'low', medium: 'medium', high: null, xhigh: 'xhigh', max: null },
    } as const;
    return [
        {
            ...vision,
            id: 'qwen4-max', name: 'Qwen4 Max',
            compat: EFFORT_COMPAT,
            thinkingLevelMap: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null },
            // Cache discounts are console-specific; estimate at full input price.
            cost: cn ? rates(1.413, 4.24) : rates(1.5, 4.5),
        },
        {
            ...qwen38,
            id: 'qwen3.8-max', name: 'Qwen3.8 Max',
            cost: cn ? rates(1.65, 4.951, 0.206) : rates(2, 6, 0.25),
        },
        {
            ...qwen38,
            id: 'qwen3.8-flash', name: 'Qwen3.8 Flash',
            cost: cn ? rates(0.113, 0.382, 0.014) : rates(0.15, 0.47, 0.016),
        },
        {
            ...vision,
            id: 'qwen3.7-max', name: 'Qwen3.7 Max',
            cost: cn ? rates(1.65, 4.951, 0.33) : rates(2.5, 7.5, 0.5),
        },
        {
            ...vision,
            id: 'qwen3.7-plus', name: 'Qwen3.7 Plus',
            cost: cn
                ? { ...rates(0.276, 1.101, 0.056), tiers: [tier(256_000, 0.826, 3.301, 0.166)] }
                : { ...rates(0.4, 1.6, 0.08), tiers: [tier(256_000, 1.2, 4.8, 0.24)] },
        },
        {
            ...vision,
            id: 'qwen3.7-flash', name: 'Qwen3.7 Flash',
            cost: cn
                ? { ...rates(0.028, 0.11, 0.006), tiers: [tier(32_000, 0.083, 0.33, 0.017), tier(256_000, 0.165, 0.66, 0.033)] }
                : { ...rates(0.03, 0.13, 0.006), tiers: [tier(32_000, 0.1, 0.4, 0.02), tier(256_000, 0.2, 0.8, 0.04)] },
        },
        {
            ...vision,
            id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', maxTokens: 65_536,
            cost: cn
                ? { ...rates(0.276, 1.651), tiers: [tier(256_000, 1.101, 6.602)] }
                : { ...rates(0.5, 3), tiers: [tier(256_000, 2, 6)] },
        },
        {
            ...vision,
            id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', maxTokens: 65_536,
            cost: cn
                ? { ...rates(0.115, 0.688), tiers: [tier(128_000, 0.287, 1.72), tier(256_000, 0.573, 3.44)] }
                : { ...rates(0.4, 2.4), tiers: [tier(256_000, 0.5, 3)] },
        },
        {
            ...vision,
            id: 'qwen3-coder-flash', name: 'Qwen3 Coder Flash', maxTokens: 65_536,
            reasoning: false, input: ['text'], compat: BASE_COMPAT,
            cost: cn
                ? { ...rates(0.144, 0.574, 0.029), tiers: [tier(32_000, 0.216, 0.861, 0.044), tier(128_000, 0.359, 1.434, 0.072), tier(256_000, 0.717, 3.584, 0.144)] }
                : { ...rates(0.3, 1.5, 0.06), tiers: [tier(32_000, 0.5, 2.5, 0.1), tier(128_000, 0.8, 4, 0.16), tier(256_000, 1.6, 9.6, 0.32)] },
        },
        {
            ...vision,
            id: 'qwen-plus', name: 'Qwen Plus', input: ['text'], maxTokens: 32_768,
            // One cost table per model: these are the non-thinking rates.
            cost: cn
                ? { ...rates(0.115, 0.287, 0.023), tiers: [tier(128_000, 0.345, 2.868, 0.069), tier(256_000, 0.689, 6.881, 0.138)] }
                : { ...rates(0.4, 1.2, 0.08), tiers: [tier(256_000, 1.2, 3.6, 0.24)] },
        },
        {
            ...vision,
            id: 'qwen3-vl-plus', name: 'Qwen3 VL Plus', contextWindow: 262_144, maxTokens: 32_768,
            cost: cn
                ? { ...rates(0.144, 1.434, 0.029), tiers: [tier(32_000, 0.216, 2.151, 0.044), tier(128_000, 0.431, 4.301, 0.087)] }
                : { ...rates(0.2, 1.6, 0.04), tiers: [tier(32_000, 0.3, 2.4, 0.06), tier(128_000, 0.6, 4.8, 0.12)] },
        },
    ];
}

// Registration requires a credential. The real runtime override already exists
// and takes precedence (see syncCustomProviders in ../models.ts).
const REGISTRATION_APIKEY_PLACEHOLDER = 'managed-by-pi-code-vscode';

export function registerQwenProvider(runtime: ModelRuntime, baseUrl?: string): void {
    runtime.registerProvider('qwen', {
        api: 'openai-completions',
        baseUrl: baseUrl || DASHSCOPE_INTL_BASE_URL,
        apiKey: REGISTRATION_APIKEY_PLACEHOLDER,
        models: dashScopeModels('international'),
    });
}

export function registerQwenCnProvider(runtime: ModelRuntime, baseUrl?: string): void {
    runtime.registerProvider('qwen-cn', {
        api: 'openai-completions',
        baseUrl: baseUrl || DASHSCOPE_CN_BASE_URL,
        apiKey: REGISTRATION_APIKEY_PLACEHOLDER,
        models: dashScopeModels('china'),
    });
}
