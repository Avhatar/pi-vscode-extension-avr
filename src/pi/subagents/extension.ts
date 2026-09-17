import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerSubagentTool, type SubagentToolServices } from './tool';

export interface BackgroundSubagentNotification {
    content: string;
    details: Record<string, unknown>;
}

export interface SubagentSupervisorServices {
    waitForBackgroundQuiescence(
        signal: AbortSignal | undefined,
    ): Promise<readonly BackgroundSubagentNotification[]>;
}

export function createSubagentExtension(
    services: SubagentToolServices,
    supervisor?: SubagentSupervisorServices,
): (api: ExtensionAPI) => void {
    return (api) => {
        registerSubagentTool(api, services);
        if (!supervisor) return;
        let supervisionFailureDelivered = false;
        api.on('agent_end', async (_event, context) => {
            try {
                const notifications = await supervisor.waitForBackgroundQuiescence(context.signal);
                supervisionFailureDelivered = false;
                if (notifications.length === 0 || context.signal?.aborted) return;
                api.sendMessage(buildSupervisorFollowUp(notifications), { deliverAs: 'followUp' });
            } catch (error) {
                if (context.signal?.aborted || isAbortError(error) || supervisionFailureDelivered) return;
                supervisionFailureDelivered = true;
                api.sendMessage({
                    customType: 'pi-code.subagent-notification',
                    content: [
                        '<subagent-supervision-error>',
                        `Subagent supervision failed: ${error instanceof Error ? error.message : String(error)}`,
                        'Do not finish the parent task yet. Inspect the retained subagent runs and recover or stop them explicitly.',
                        '</subagent-supervision-error>',
                    ].join('\n'),
                    display: true,
                    details: {
                        task: 'Recover subagent supervision',
                        result: error instanceof Error ? error.message : String(error),
                        status: 'failed',
                    },
                }, { deliverAs: 'followUp' });
            }
        });
    };
}

function buildSupervisorFollowUp(
    notifications: readonly BackgroundSubagentNotification[],
): {
    customType: string;
    content: string;
    display: boolean;
    details: Record<string, unknown>;
} {
    const count = notifications.length;
    const statuses = notifications.map((notification) => notification.details.status);
    const failed = statuses.some((status) => status !== 'completed');
    const finishedAt = notifications.reduce<number | undefined>((latest, notification) => {
        const value = notification.details.finishedAt;
        return typeof value === 'number' && (latest === undefined || value > latest) ? value : latest;
    }, undefined);
    const content = [
        ...notifications.map((notification) => notification.content),
        '<subagent-supervisor-instruction>',
        'All background subagents have now returned.',
        'Do not finish the parent task until you have reviewed every result, reconciled conflicts, and completed parent-owned verification.',
        'For every preserved worktree, call action="review" before action="apply"; clean it up after accepting or rejecting the patch.',
        '</subagent-supervisor-instruction>',
    ].join('\n\n');
    return {
        customType: 'pi-code.subagent-notification',
        content,
        display: true,
        details: {
            task: `Review ${count} completed background subagent${count === 1 ? '' : 's'}`,
            result: content,
            status: failed ? 'failed' : 'completed',
            notifications: notifications.map((notification) => ({ ...notification.details })),
            ...(finishedAt !== undefined ? { finishedAt } : {}),
        },
    };
}

function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}
