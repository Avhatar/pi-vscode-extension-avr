export interface ThinkingLevelOption {
    value: string;
    label: string;
    desc: string;
}

export const THINKING_LEVEL_OPTIONS: readonly ThinkingLevelOption[] = [
    { value: 'off', label: 'Off', desc: 'No chain-of-thought.' },
    { value: 'minimal', label: 'Minimal', desc: 'Shortest possible reasoning, fastest responses.' },
    { value: 'low', label: 'Low', desc: 'Brief reasoning before each action.' },
    { value: 'medium', label: 'Medium', desc: 'Balanced reasoning depth.' },
    { value: 'high', label: 'High', desc: 'Deep reasoning, slower but more thorough.' },
    { value: 'xhigh', label: 'Extra High', desc: 'Extended reasoning above High for hard problems.' },
    { value: 'max', label: 'Max', desc: 'Deepest reasoning tier supported by the selected model.' },
];

/** Thinking levels shown in the chat picker for the selected model. */
export function getThinkingLevelOptions(supportedLevels?: readonly string[]): readonly ThinkingLevelOption[] {
    if (!supportedLevels) return THINKING_LEVEL_OPTIONS;
    const supported = new Set(supportedLevels);
    return THINKING_LEVEL_OPTIONS.filter(option => supported.has(option.value));
}
