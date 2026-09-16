import { describe, expect, it, vi } from 'vitest';
import { PiSessionManager } from '../../../pi/session';

function createSession(): any {
    return {
        messages: [],
        model: {
            provider: 'deepseek',
            id: 'deepseek-flash',
            name: 'DeepSeek V4.1 Flash',
            input: ['text', 'image'],
        },
        thinkingLevel: 'high',
        isStreaming: false,
        isCompacting: false,
        sessionId: 'session-1',
        sessionName: 'Session',
        getAvailableThinkingLevels: () => ['off', 'low', 'high', 'max'],
        getActiveToolNames: () => [],
        getContextUsage: () => undefined,
        subscribe: () => () => undefined,
        abort: vi.fn(async () => undefined),
        dispose: vi.fn(async () => undefined),
    };
}

describe('PiSessionManager thinking level projection', () => {
    it('projects the selected model supported thinking levels', async () => {
        const manager = new PiSessionManager({ appendLine(): void {} } as any) as any;
        await manager._runtime.start(async () => ({
            session: createSession(),
            sessionManager: { getBranch: () => [] },
        }));

        expect(manager.getCurrentModel()).toMatchObject({
            provider: 'deepseek',
            id: 'deepseek-flash',
            supportedThinkingLevels: ['off', 'low', 'high', 'max'],
        });
        expect(manager.serializeState().model).toMatchObject({
            supportedThinkingLevels: ['off', 'low', 'high', 'max'],
        });

        await manager.dispose();
    });
});
