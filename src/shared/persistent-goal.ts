import type { ModelInfo, PersistentGoalLimits } from './agent-protocol';

export const DEFAULT_GOAL_LIMITS = Object.freeze({ maxContinuations: 8, minutes: 30 });

/** Never coerce an empty field or invalid session data to unlimited. */
export function normalizeGoalLimit(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    if (value < 1) return 0;
    return Number.isInteger(value) ? value : undefined;
}

export function normalizeGoalLimits(value: unknown): PersistentGoalLimits | undefined {
    const limits = value as Partial<PersistentGoalLimits> | undefined;
    const maxContinuations = normalizeGoalLimit(limits?.maxContinuations);
    const minutes = normalizeGoalLimit(limits?.minutes);
    if (maxContinuations === undefined || minutes === undefined) return undefined;
    return { maxContinuations, minutes };
}

export const PERSISTENT_GOAL_HELP = [
    'Persistent mode lets GPT keep working toward your goal without another prompt.',
    'Turn on the switch, then send your goal in the chat. The next ordinary message becomes the goal. You can attach files or images.',
    'Shortcuts: /persistent or /goal followed by a task. Example: /goal Fix the failing parser tests and run the full suite.',
    'Switch off before sending to cancel. During work, switch off or click Clear to stop and remove the goal. Pause or Stop keeps it for Resume.',
    'Enter 0 or any number below 1 to remove that limit. If both are unlimited, neither time nor continuation count will stop the goal.',
    'Each start or resume resets the timer and continuation count. Tool calls and retries can use additional requests. Reopening a chat never starts work automatically.',
].join('\n');

/** Pi Code orchestrates this locally; it is not a provider reasoning level. */
export function supportsPersistentGoal(model?: ModelInfo): boolean {
    return !!model && (model.provider === 'openai' || model.provider === 'openai-codex')
        && model.id.startsWith('gpt-');
}

export function parsePersistentGoal(text: string): string | undefined {
    const match = /^\/(?:persistent|goal)(?:\s+([\s\S]*))?$/.exec(text.trim());
    return match ? (match[1] ?? '').trim() : undefined;
}
