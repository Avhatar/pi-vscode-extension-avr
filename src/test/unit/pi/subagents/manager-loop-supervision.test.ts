import { describe, expect, it } from 'vitest';
import { SubagentCoordinator } from '../../../../pi/subagents/coordinator';
import { SubagentManager } from '../../../../pi/subagents/manager';
import type {
    ChildSessionEvent, ChildSessionFactory, ChildSessionHandle, SubagentCompletion,
} from '../../../../pi/subagents/runtime';
import type { AvailableModel, ResolvedAgentSpec } from '../../../../pi/subagents/types';

class LoopingFactory implements ChildSessionFactory {
    child: LoopingChild | undefined;

    constructor(private readonly changingArgs = false) {}

    async create(spec: ResolvedAgentSpec): Promise<ChildSessionHandle> {
        this.child = new LoopingChild(spec.model, this.changingArgs);
        return this.child;
    }
}

class LoopingChild implements ChildSessionHandle {
    readonly sessionId = 'looping-child';
    readonly steered: string[] = [];
    private readonly listeners = new Set<(event: ChildSessionEvent) => void>();
    private completion?: SubagentCompletion;
    private promptCount = 0;

    constructor(readonly model: AvailableModel, private readonly changingArgs: boolean) {}

    subscribe(listener: (event: ChildSessionEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async prompt(): Promise<void> {
        this.promptCount += 1;
        if (this.promptCount > 1) {
            this.completion = { result: 'Recovered after supervision.' };
            return;
        }
        for (let turn = 1; turn <= 3; turn += 1) {
            const args = { path: this.changingArgs ? `/tmp/file-${turn}` : '/tmp/same-file' };
            this.emit({ type: 'tool-started', toolName: 'read', toolCallId: `read-${turn}`, args });
            this.emit({ type: 'tool-ended', toolName: 'read', toolCallId: `read-${turn}`, args, isError: false });
            this.emit({ type: 'turn-ended', hasToolCalls: true });
            await Promise.resolve();
        }
    }

    async steer(text: string): Promise<void> { this.steered.push(text); }
    async abort(): Promise<void> {}
    dispose(): void {}
    getCompletion(): SubagentCompletion | undefined { return this.completion; }
    getLastAssistantText(): string | undefined { return 'Still investigating.'; }

    private emit(event: ChildSessionEvent): void {
        for (const listener of [...this.listeners]) listener(event);
    }
}

describe('subagent repeated-turn supervision', () => {
    it('steers a child after three identical tool sequences', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new LoopingFactory();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'looping-child',
            now: () => 10_000,
        });

        await manager.runForeground(spec());

        expect(factory.child?.steered).toHaveLength(1);
        expect(factory.child?.steered[0]).toContain('repeated the same tool sequence for 3 turns');
        expect(factory.child?.steered[0]).toContain('change approach');
        await manager.dispose();
        coordinator.dispose();
    });

    it('does not treat materially changing tool arguments as a loop', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new LoopingFactory(true);
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'progressing-child',
            now: () => 10_000,
        });

        await manager.runForeground(spec());

        expect(factory.child?.steered).toHaveLength(0);
        await manager.dispose();
        coordinator.dispose();
    });

    it('gives the max-turn wind-down priority over a loop warning', async () => {
        const coordinator = new SubagentCoordinator(1);
        const factory = new LoopingFactory();
        const manager = new SubagentManager(coordinator, factory, {
            parentSessionId: 'parent',
            createAgentId: () => 'budget-child',
            now: () => 10_000,
        });

        await manager.runForeground(spec({ maxTurns: 4 }));

        expect(factory.child?.steered).toHaveLength(1);
        expect(factory.child?.steered[0]).toContain('one turn left');
        expect(factory.child?.steered[0]).not.toContain('repeated the same tool sequence');
        await manager.dispose();
        coordinator.dispose();
    });
});

function spec(overrides: Partial<ResolvedAgentSpec> = {}): ResolvedAgentSpec {
    return {
        name: 'loop-supervision',
        source: 'invocation',
        task: 'Investigate without repeating ineffective actions.',
        model: { provider: 'openai', id: 'child' },
        modelSource: 'invocation',
        tools: ['read'],
        toolTrace: {
            registered: ['read'], active: ['read'], childSafe: ['read'], denied: [], effective: ['read'],
        },
        maxTurns: 10,
        timeoutMinutes: 1,
        background: false,
        contextMode: 'fresh',
        isolation: 'shared-workspace',
        diagnostics: [],
        ...overrides,
    };
}
