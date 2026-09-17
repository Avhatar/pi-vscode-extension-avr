import { describe, expect, it, vi } from 'vitest';
import { SubagentCoordinator } from '../../../../pi/subagents/coordinator';
import { SubagentManager } from '../../../../pi/subagents/manager';
import type {
    ChildSessionEvent, ChildSessionFactory, ChildSessionHandle, SubagentCompletion,
} from '../../../../pi/subagents/runtime';
import type { AvailableModel, ResolvedAgentSpec } from '../../../../pi/subagents/types';

function deferred<T = void>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
} {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((settle) => { resolve = settle; });
    return { promise, resolve };
}

class ControlledFactory implements ChildSessionFactory {
    readonly created = deferred<ControlledChild>();

    async create(spec: ResolvedAgentSpec): Promise<ChildSessionHandle> {
        const child = new ControlledChild(spec.model);
        this.created.resolve(child);
        return child;
    }
}

class ControlledChild implements ChildSessionHandle {
    readonly sessionId = 'background-child';
    readonly abort = vi.fn(async () => { this.finish.resolve(); });
    private readonly listeners = new Set<(event: ChildSessionEvent) => void>();
    private readonly finish = deferred();
    private completion?: SubagentCompletion;

    constructor(readonly model: AvailableModel) {}

    subscribe(listener: (event: ChildSessionEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async prompt(): Promise<void> {
        await this.finish.promise;
        if (this.completion) {
            for (const listener of this.listeners) {
                listener({ type: 'turn-ended', hasToolCalls: false });
            }
        }
    }

    complete(result = 'done'): void {
        this.completion = { result };
        this.finish.resolve();
    }

    async steer(): Promise<void> {}
    dispose(): void {}
    getCompletion(): SubagentCompletion | undefined { return this.completion; }
    getLastAssistantText(): string | undefined { return undefined; }
}

describe('background subagent supervision barrier', () => {
    it('waits through result delivery instead of only waiting for run status', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new ControlledFactory();
        const notificationStarted = deferred();
        const releaseNotification = deferred();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'child-1',
            onBackgroundSettled: async () => {
                notificationStarted.resolve();
                await releaseNotification.promise;
            },
        });
        manager.runBackground(spec());
        const child = await factory.created.promise;
        let barrierSettled = false;
        const barrier = manager.waitForBackgroundQuiescence().then(() => { barrierSettled = true; });

        child.complete();
        await notificationStarted.promise;
        await Promise.resolve();
        expect(barrierSettled).toBe(false);

        releaseNotification.resolve();
        await barrier;
        expect(barrierSettled).toBe(true);
        await manager.dispose();
        coordinator.dispose();
    });

    it('cancels owned background children and releases when the parent is explicitly aborted', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new ControlledFactory();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'child-1',
        });
        manager.runBackground(spec());
        const child = await factory.created.promise;
        const controller = new AbortController();
        const barrier = manager.waitForBackgroundQuiescence(controller.signal);

        controller.abort();

        await expect(barrier).rejects.toMatchObject({ name: 'AbortError' });
        expect(child.abort).toHaveBeenCalledTimes(1);
        await manager.dispose();
        coordinator.dispose();
    });

    it('honors a parent abort even when no background lifecycle remains in flight', async () => {
        const coordinator = new SubagentCoordinator(1);
        const manager = new SubagentManager(coordinator, new ControlledFactory(), {
            parentSessionId: 'parent',
        });
        const controller = new AbortController();
        controller.abort();

        await expect(manager.waitForBackgroundQuiescence(controller.signal)).rejects.toMatchObject({
            name: 'AbortError',
        });
        await manager.dispose();
        coordinator.dispose();
    });

    it('surfaces a failed result-delivery callback to the parent supervisor', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new ControlledFactory();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'child-1',
            onBackgroundSettled: async () => { throw new Error('notification delivery failed'); },
        });
        manager.runBackground(spec());
        const child = await factory.created.promise;
        child.complete();

        await expect(manager.waitForBackgroundQuiescence()).rejects.toThrow('notification delivery failed');
        await manager.dispose();
        coordinator.dispose();
    });

    it('does not lose a result-delivery rejection whose reason is undefined', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new ControlledFactory();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'child-1',
            onBackgroundSettled: async () => Promise.reject(undefined),
        });
        manager.runBackground(spec());
        const child = await factory.created.promise;
        child.complete();

        await expect(manager.waitForBackgroundQuiescence()).rejects.toThrow(
            'Background subagent result delivery failed: undefined',
        );
        await manager.dispose();
        coordinator.dispose();
    });
});

function spec(): ResolvedAgentSpec {
    return {
        name: 'worker',
        source: 'invocation',
        task: 'Complete the delegated task.',
        model: { provider: 'openai', id: 'child' },
        modelSource: 'invocation',
        tools: ['read'],
        toolTrace: {
            registered: ['read'], active: ['read'], childSafe: ['read'], denied: [], effective: ['read'],
        },
        maxTurns: 5,
        timeoutMinutes: 1,
        background: true,
        contextMode: 'fresh',
        isolation: 'shared-workspace',
        diagnostics: [],
    };
}
