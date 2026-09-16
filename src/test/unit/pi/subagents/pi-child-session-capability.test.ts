import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SubagentCoordinator } from '../../../../pi/subagents/coordinator';
import { SubagentManager } from '../../../../pi/subagents/manager';
import { PiChildSessionFactory } from '../../../../pi/subagents/pi-child-session';
import type { ChildSessionEvent, ChildSessionHandle } from '../../../../pi/subagents/runtime';
import type { ResolvedAgentSpec } from '../../../../pi/subagents/types';

const sdk = vi.hoisted(() => ({
    createAgentSession: vi.fn(),
    prompt: vi.fn(),
    resourceLoaderOptions: [] as any[],
    sessionListeners: [] as Array<(event: any) => void>,
}));

vi.mock('@earendil-works/pi-coding-agent', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
    return {
        ...actual,
        SessionManager: {
            create: vi.fn(),
            open: vi.fn(),
            inMemory: () => ({ getSessionFile: () => undefined }),
        },
        createAgentSession: sdk.createAgentSession,
        DefaultResourceLoader: class {
            constructor(options: any) { sdk.resourceLoaderOptions.push(options); }
            async reload(): Promise<void> {}
        },
        getAgentDir: () => '/agent',
        SettingsManager: { inMemory: () => ({}) },
    };
});

beforeEach(() => {
    vi.clearAllMocks();
    sdk.resourceLoaderOptions.length = 0;
    sdk.sessionListeners.length = 0;
    sdk.prompt.mockImplementation(async () => undefined);
    sdk.createAgentSession.mockImplementation(async () => ({
        session: {
            sessionId: 'child-session',
            subscribe: (listener: (event: any) => void) => {
                sdk.sessionListeners.push(listener);
                return () => {
                    const index = sdk.sessionListeners.indexOf(listener);
                    if (index >= 0) sdk.sessionListeners.splice(index, 1);
                };
            },
            abort: async () => undefined,
            prompt: sdk.prompt,
            steer: async () => undefined,
            dispose: () => {},
        },
    }));
});

describe('child capability boundary', () => {
    it('refuses shell access for children by default', async () => {
        const factory = createFactory({});

        await expect(factory.create(spec(['read', 'bash']), context()))
            .rejects.toThrow('Unsupported child tools: bash.');
    });

    it('passes shell access through once the host grants it', async () => {
        const factory = createFactory({ allowBash: true });

        await factory.create(spec(['read', 'bash']), context());

        expect(sdk.createAgentSession.mock.calls[0][0].tools)
            .toEqual(['read', 'bash', 'complete_subagent']);
    });

    it('still refuses tools outside the grant when shell access is on', async () => {
        const factory = createFactory({ allowBash: true });

        await expect(factory.create(spec(['read', 'web_search']), context()))
            .rejects.toThrow('Unsupported child tools: web_search.');
    });
});

describe('child turn budget briefing', () => {
    it('tells the child how many turns it has and what a turn costs', async () => {
        const factory = createFactory({});

        await factory.create({ ...spec(['read']), maxTurns: 40 }, context());

        const appended = sdk.resourceLoaderOptions[0].appendSystemPrompt.join('\n');
        expect(appended).toContain('You have a budget of 40 turns');
        expect(appended).toContain('each file you read or edit spends a turn');
        expect(appended).toContain('call complete_subagent before the budget runs out');
    });
});

describe('child provider lifecycle', () => {
    it('maps turn_start to a provider-waiting child event', async () => {
        const { events } = await createObservedChild();

        emitSessionEvent({ type: 'turn_start' });

        expect(events).toEqual([{ type: 'provider-waiting' }]);
    });

    it('preserves retry scheduling details while bounding the display error', async () => {
        const { events } = await createObservedChild();
        const rawError = `429: quota exhausted — ${'provider diagnostic '.repeat(1_000)}`;

        emitSessionEvent({
            type: 'auto_retry_start',
            attempt: 2,
            maxAttempts: 5,
            delayMs: 1_750,
            errorMessage: rawError,
        });

        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: 'retrying',
            attempt: 2,
            maxAttempts: 5,
            delayMs: 1_750,
        });
        const displayError = (events[0] as ChildSessionEvent & { error: string }).error;
        expect(displayError).toMatch(/^429: quota exhausted/);
        expect(displayError.length).toBeLessThan(rawError.length);
    });

    it('maps auto_retry_end to a retry-finished child event', async () => {
        const { events } = await createObservedChild();

        emitSessionEvent({
            type: 'auto_retry_end',
            success: false,
            attempt: 5,
            finalError: 'Provider retries exhausted',
        });

        expect(events).toEqual([{
            type: 'retry-finished',
            success: false,
            attempt: 5,
            finalError: 'Provider retries exhausted',
        }]);
    });

    it('exposes the final assistant provider error after prompt settlement', async () => {
        const { child } = await createObservedChild();
        const rawProviderError = `Provider rejected the request: ${'diagnostic '.repeat(1_000)}`;
        sdk.prompt.mockImplementationOnce(async () => {
            emitSessionEvent({
                type: 'turn_end',
                message: assistantProviderError(rawProviderError),
            });
        });

        await child.prompt('Do the delegated slice.');

        expect(providerErrorOf(child)).toBe(rawProviderError);
    });

    it('projects provider wait and retry phases through manager activity', async () => {
        const coordinator = new SubagentCoordinator(1);
        const manager = new SubagentManager(coordinator, createFactory({}), {
            parentSessionId: 'parent',
            createAgentId: () => 'provider-activity-child',
        });
        const activities: string[] = [];
        const unsubscribe = manager.onDidChange((snapshot) => {
            const activity = snapshot.runs[0]?.activity;
            if (activity) activities.push(activity);
        });
        sdk.prompt.mockImplementationOnce(async () => {
            emitSessionEvent({ type: 'turn_start' });
            emitSessionEvent({
                type: 'auto_retry_start',
                attempt: 1,
                maxAttempts: 3,
                delayMs: 2_000,
                errorMessage: 'Provider timed out before processing started.',
            });
            emitSessionEvent({ type: 'turn_start' });
            emitSessionEvent({
                type: 'turn_end',
                message: assistantProviderError('Provider retries exhausted.'),
            });
        });

        await expect(manager.runForeground(spec(['read'])))
            .rejects.toMatchObject({ reason: 'runtime-error' });

        expect(activities).toContain('Waiting for provider response from test/model');
        expect(activities).toContain(
            'Retrying provider request (attempt 1/3): Provider timed out before processing started.',
        );
        expect(activities.filter((activity) => activity.includes('Waiting for provider response')))
            .toHaveLength(2);
        unsubscribe();
        await manager.dispose();
        coordinator.dispose();
    });

    it('lets the manager fail on a settled provider error without requesting completion', async () => {
        const coordinator = new SubagentCoordinator(1);
        const manager = new SubagentManager(coordinator, createFactory({}), {
            parentSessionId: 'parent',
            createAgentId: () => 'provider-error-child',
        });
        const rawProviderError = 'Authentication failed for the selected provider model.';
        sdk.prompt.mockImplementation(async () => {
            emitSessionEvent({
                type: 'turn_end',
                message: assistantProviderError(rawProviderError),
            });
        });

        let failure: unknown;
        try {
            await manager.runForeground(spec(['read']));
        } catch (error) {
            failure = error;
        } finally {
            await manager.dispose();
            coordinator.dispose();
        }

        expect(failure).toMatchObject({
            reason: 'runtime-error',
            message: expect.stringContaining(rawProviderError),
        });
        expect(sdk.prompt).toHaveBeenCalledTimes(1);
    });
});

async function createObservedChild(): Promise<{ child: ChildSessionHandle; events: ChildSessionEvent[] }> {
    const child = await createFactory({}).create(spec(['read']), context());
    const events: ChildSessionEvent[] = [];
    child.subscribe((event) => events.push(event));
    return { child, events };
}

function emitSessionEvent(event: any): void {
    for (const listener of [...sdk.sessionListeners]) listener(event);
}

function assistantProviderError(errorMessage: string): any {
    return {
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage,
        timestamp: 1,
    };
}

function providerErrorOf(child: ChildSessionHandle): string | undefined {
    return (child as ChildSessionHandle & {
        getFinalProviderError(): string | undefined;
    }).getFinalProviderError();
}

function createFactory(overrides: { allowBash?: boolean }): PiChildSessionFactory {
    return new PiChildSessionFactory({
        cwd: '/workspace',
        workspaceTrusted: true,
        modelRuntime: {
            getModel: () => ({ provider: 'test', id: 'model' }),
            hasConfiguredAuth: () => true,
        } as any,
        ...overrides,
    } as any);
}

function context() {
    return { agentId: 'child', signal: new AbortController().signal };
}

function spec(tools: string[]): ResolvedAgentSpec {
    return {
        name: 'capability',
        source: 'invocation',
        task: 'Do the delegated slice.',
        model: { provider: 'test', id: 'model' },
        modelSource: 'invocation',
        tools,
        toolTrace: { registered: tools, active: tools, childSafe: tools, denied: [], effective: tools },
        maxTurns: 20,
        timeoutMinutes: 5,
        background: false,
        contextMode: 'fresh',
        isolation: 'shared-workspace',
        diagnostics: [],
    };
}
