import type { ModelInfo, PersistentGoalLimits } from './agent-protocol';

export const DEFAULT_GOAL_LIMITS = Object.freeze({ maxContinuations: 8, minutes: 30 });
export const MAX_GOAL_CONTINUATIONS = 32;
export const MAX_GOAL_MINUTES = 120;

export function validGoalLimits(value: unknown): value is PersistentGoalLimits {
    const limits = value as PersistentGoalLimits | undefined;
    return !!limits && Number.isInteger(limits.maxContinuations) && limits.maxContinuations >= 1
        && limits.maxContinuations <= MAX_GOAL_CONTINUATIONS && Number.isInteger(limits.minutes)
        && limits.minutes >= 1 && limits.minutes <= MAX_GOAL_MINUTES;
}

export const PERSISTENT_GOAL_HELP = [
    'Persistent mode lets GPT keep working toward your goal without another prompt.',
    'Turn on the switch, then send your goal in the chat. The next ordinary message becomes the goal. You can attach files or images.',
    'Shortcuts: /persistent or /goal followed by a task. Example: /goal Fix the failing parser tests and run the full suite.',
    'Switch off before sending to cancel. During work, switch off or click Clear to stop and remove the goal. Pause or Stop keeps it for Resume.',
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
