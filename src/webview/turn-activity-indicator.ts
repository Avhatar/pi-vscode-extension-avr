import type { PendingToolInfo, ProviderActivity } from '../shared/agent-protocol';

export interface TurnActivityIndicatorState {
    isStreaming: boolean;
    isCompacting: boolean;
    isThinking: boolean;
    isWritingText: boolean;
    hasStreamingText: boolean;
    pendingToolCount: number;
    pendingSubagentCount: number;
    providerActivity?: ProviderActivity;
    modelLabel?: string;
    /** Injectable wall clock for deterministic rendering/tests. */
    now?: number;
}

/** Count only parent tool calls that wait for a foreground child execution. */
export function countForegroundSubagentTools(pendingTools: readonly PendingToolInfo[]): number {
    return pendingTools.filter((tool) => {
        if (tool.toolName.toLowerCase() !== 'subagent') return false;
        const args = tool.args && typeof tool.args === 'object'
            ? tool.args as Record<string, unknown>
            : {};
        const action = typeof args.action === 'string' ? args.action : 'spawn';
        if (action === 'resume') return true;
        return action === 'spawn' && args.background !== true;
    }).length;
}

/** Describe the single aggregate activity that should terminate the live parent timeline. */
export function getTurnActivityIndicatorLabel(state: TurnActivityIndicatorState): string | undefined {
    if (state.isCompacting) return 'Compacting...';

    const now = state.now ?? Date.now();
    if (state.providerActivity?.kind === 'retrying') {
        const remainingMs = Math.max(0, state.providerActivity.retryAt - now);
        const retryTiming = remainingMs > 0
            ? `in ${formatElapsed(remainingMs)}`
            : 'starting now';
        return `Retrying provider request · attempt ${state.providerActivity.attempt} `
            + `of ${state.providerActivity.maxAttempts} · ${retryTiming}`;
    }

    const hasVisibleTextActivity = state.isWritingText && state.hasStreamingText;
    if (state.isThinking || hasVisibleTextActivity) return undefined;
    if (state.providerActivity?.kind === 'waiting' && state.pendingToolCount === 0) {
        const elapsedMs = Math.max(0, now - state.providerActivity.startedAt);
        const model = state.modelLabel?.trim() || 'model response';
        const prefix = elapsedMs >= 30_000 ? 'Still waiting for' : 'Waiting for';
        return `${prefix} ${model}... · ${formatElapsed(elapsedMs)}`;
    }
    if (!state.isStreaming) return undefined;
    if (
        state.pendingSubagentCount > 0
        && state.pendingSubagentCount === state.pendingToolCount
    ) {
        const noun = state.pendingSubagentCount === 1 ? 'subagent' : 'subagents';
        return `Waiting for ${state.pendingSubagentCount} ${noun}...`;
    }
    return state.pendingToolCount === 0 ? 'Preparing next moves...' : undefined;
}

function formatElapsed(milliseconds: number): string {
    const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s` : `${minutes}m`;
}

/** Decide whether the fallback activity indicator should represent an active turn. */
export function shouldShowTurnActivityIndicator(state: TurnActivityIndicatorState): boolean {
    return getTurnActivityIndicatorLabel(state) !== undefined;
}
