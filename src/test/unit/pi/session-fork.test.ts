import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PiSessionManager } from '../../../pi/session';

const sdkMocks = vi.hoisted(() => ({
    openSessionManager: vi.fn(),
}));

vi.mock('@earendil-works/pi-coding-agent', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
    return {
        ...actual,
        SessionManager: {
            ...actual.SessionManager,
            open: sdkMocks.openSessionManager,
        },
    };
});

function createSession(): any {
    return {
        messages: [],
        model: undefined,
        thinkingLevel: 'medium',
        isStreaming: false,
        isCompacting: false,
        sessionId: 'session-1',
        sessionName: 'Session',
        getActiveToolNames: () => [],
        getContextUsage: () => undefined,
        subscribe: () => () => undefined,
        abort: vi.fn(async () => undefined),
        dispose: vi.fn(async () => undefined),
    };
}

async function startRuntime(manager: any, sessionManager: any): Promise<void> {
    await manager._runtime.start(async () => ({ session: createSession(), sessionManager }));
}

// Every fork reopens the file it just wrote to settle the trailing turn
// marker. Tests that do not care about that step get a branch which already
// reads as finished.
beforeEach(() => {
    sdkMocks.openSessionManager.mockReset();
    sdkMocks.openSessionManager.mockReturnValue({
        getBranch: () => [
            { type: 'custom', customType: 'pi-code.turn-lifecycle', data: { status: 'completed' } },
        ],
        appendCustomEntry: vi.fn(),
    });
});

function createSessionManager(overrides: Record<string, unknown> = {}): any {
    return {
        getSessionFile: () => '/sessions/original.jsonl',
        getLeafId: () => 'entry-leaf',
        createBranchedSession: vi.fn(() => '/sessions/forked.jsonl'),
        ...overrides,
    };
}

describe('PiSessionManager.forkSession', () => {
    it('forks from the current leaf when no entry is requested', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createSessionManager();
        await startRuntime(manager, sessionManager);

        const forkedPath = await manager.forkSession();

        expect(sessionManager.createBranchedSession).toHaveBeenCalledWith('entry-leaf');
        expect(forkedPath).toBe('/sessions/forked.jsonl');
        await manager.dispose();
    });

    it('forks at the requested session entry id', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createSessionManager();
        await startRuntime(manager, sessionManager);

        const forkedPath = await manager.forkSession('entry-3');

        expect(sessionManager.createBranchedSession).toHaveBeenCalledWith('entry-3');
        expect(forkedPath).toBe('/sessions/forked.jsonl');
        await manager.dispose();
    });

    it('refuses to fork a session that has not been persisted yet', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createSessionManager({ getSessionFile: () => undefined });
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession()).rejects.toThrow(/not been saved/i);
        expect(sessionManager.createBranchedSession).not.toHaveBeenCalled();
        await manager.dispose();
    });

    it('refuses to fork a session that has no entries yet', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createSessionManager({ getLeafId: () => null });
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession()).rejects.toThrow(/no messages/i);
        expect(sessionManager.createBranchedSession).not.toHaveBeenCalled();
        await manager.dispose();
    });

    it('surfaces a failure to write the forked session file', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createSessionManager({
            createBranchedSession: vi.fn(() => undefined),
        });
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession()).rejects.toThrow(/could not be created/i);
        await manager.dispose();
    });
});

describe('PiSessionManager.forkSession tool-call integrity', () => {
    const assistantWithToolCall = {
        id: 'entry-assistant',
        type: 'message',
        message: {
            role: 'assistant',
            content: [
                { type: 'text', text: 'Reading the file' },
                { type: 'toolCall', id: 'call-1', name: 'read', arguments: {} },
            ],
        },
    };
    const toolResult = {
        id: 'entry-result',
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'call-1', toolName: 'read', content: [], isError: false },
    };

    function createBranchingSessionManager(branchByLeaf: Record<string, unknown[]>): any {
        return {
            getSessionFile: () => '/sessions/original.jsonl',
            getLeafId: () => 'entry-result',
            getBranch: vi.fn((leafId?: string) => branchByLeaf[leafId ?? 'entry-result'] ?? []),
            createBranchedSession: vi.fn(() => '/sessions/forked.jsonl'),
        };
    }

    it('refuses a branch point that would cut a tool call off from its result', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createBranchingSessionManager({
            'entry-assistant': [assistantWithToolCall],
            'entry-result': [assistantWithToolCall, toolResult],
        });
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession('entry-assistant')).rejects.toThrow(/tool/i);
        expect(sessionManager.createBranchedSession).not.toHaveBeenCalled();
        await manager.dispose();
    });

    it('allows a branch point whose tool calls all have results', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const sessionManager = createBranchingSessionManager({
            'entry-assistant': [assistantWithToolCall],
            'entry-result': [assistantWithToolCall, toolResult],
        });
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession('entry-result')).resolves.toBe('/sessions/forked.jsonl');
        expect(sessionManager.createBranchedSession).toHaveBeenCalledWith('entry-result');
        await manager.dispose();
    });
});

describe('PiSessionManager.forkSession turn lifecycle', () => {
    const LIFECYCLE = 'pi-code.turn-lifecycle';

    function forkedSessionStub(entries: unknown[]): any {
        return {
            getBranch: vi.fn(() => entries),
            appendCustomEntry: vi.fn(),
        };
    }

    it('closes a turn-lifecycle marker the branch inherited without its completion', async () => {
        // Branching mid-turn copies the `started` marker but leaves `completed`
        // behind the cut, so the new chat opened claiming the previous turn was
        // interrupted by an extension-host restart.
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const forked = forkedSessionStub([
            { type: 'message', message: { role: 'user', content: 'Go' } },
            { type: 'custom', customType: LIFECYCLE, data: { status: 'started' } },
            { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } },
        ]);
        sdkMocks.openSessionManager.mockReturnValue(forked);
        await startRuntime(manager, createSessionManager());

        await manager.forkSession('entry-3');

        expect(forked.appendCustomEntry).toHaveBeenCalledWith(LIFECYCLE, { status: 'completed' });
        await manager.dispose();
    });

    it('closes a branch that ends on an unanswered user message with no markers at all', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const forked = forkedSessionStub([
            { type: 'message', message: { role: 'user', content: 'Go' } },
        ]);
        sdkMocks.openSessionManager.mockReturnValue(forked);
        await startRuntime(manager, createSessionManager());

        await manager.forkSession('entry-1');

        expect(forked.appendCustomEntry).toHaveBeenCalledWith(LIFECYCLE, { status: 'completed' });
        await manager.dispose();
    });

    it('leaves an already-complete branch alone', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const forked = forkedSessionStub([
            { type: 'message', message: { role: 'user', content: 'Go' } },
            { type: 'custom', customType: LIFECYCLE, data: { status: 'started' } },
            { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } },
            { type: 'custom', customType: LIFECYCLE, data: { status: 'completed' } },
        ]);
        sdkMocks.openSessionManager.mockReturnValue(forked);
        await startRuntime(manager, createSessionManager());

        await manager.forkSession('entry-4');

        expect(forked.appendCustomEntry).not.toHaveBeenCalled();
        await manager.dispose();
    });
});

describe('PiSessionManager.forkSession while a turn is still running', () => {
    it('clones from the last complete point instead of a leaf mid tool call', async () => {
        // Cloning while the agent streams would otherwise copy an assistant
        // message whose tool calls have no results yet, which every provider
        // rejects on the next request.
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const branch = [
            { id: 'e1', type: 'message', message: { role: 'user', content: 'Go' } },
            {
                id: 'e2',
                type: 'message',
                message: {
                    role: 'assistant',
                    content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }],
                },
            },
        ];
        const sessionManager = {
            getSessionFile: () => '/sessions/original.jsonl',
            getLeafId: () => 'e2',
            getBranch: vi.fn(() => branch),
            createBranchedSession: vi.fn(() => '/sessions/forked.jsonl'),
        };
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession()).resolves.toBe('/sessions/forked.jsonl');

        expect(sessionManager.createBranchedSession).toHaveBeenCalledWith('e1');
        await manager.dispose();
    });

    it('refuses a clone when no point on the branch is complete', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        const branch = [
            {
                id: 'e1',
                type: 'message',
                message: {
                    role: 'assistant',
                    content: [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: {} }],
                },
            },
        ];
        const sessionManager = {
            getSessionFile: () => '/sessions/original.jsonl',
            getLeafId: () => 'e1',
            getBranch: vi.fn(() => branch),
            createBranchedSession: vi.fn(() => '/sessions/forked.jsonl'),
        };
        await startRuntime(manager, sessionManager);

        await expect(manager.forkSession()).rejects.toThrow(/tool/i);
        expect(sessionManager.createBranchedSession).not.toHaveBeenCalled();
        await manager.dispose();
    });
});
