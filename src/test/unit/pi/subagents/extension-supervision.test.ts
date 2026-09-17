import { describe, expect, it, vi } from 'vitest';
import { createSubagentExtension } from '../../../../pi/subagents/extension';

interface RegisteredHandler {
    event: string;
    handler: (event: unknown, context: { signal?: AbortSignal }) => Promise<void> | void;
}

function createApi(): {
    api: any;
    handlers: RegisteredHandler[];
    sendMessage: ReturnType<typeof vi.fn>;
} {
    const handlers: RegisteredHandler[] = [];
    const sendMessage = vi.fn();
    return {
        api: {
            registerTool: vi.fn(),
            on(event: string, handler: RegisteredHandler['handler']): void {
                handlers.push({ event, handler });
            },
            sendMessage,
        },
        handlers,
        sendMessage,
    };
}

function deferred<T>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
} {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((settle) => { resolve = settle; });
    return { promise, resolve };
}

describe('subagent parent supervision extension', () => {
    it('holds agent_end until background children settle and queues one batched follow-up', async () => {
        const gate = deferred<readonly any[]>();
        const waitForBackgroundQuiescence = vi.fn(() => gate.promise);
        const { api, handlers, sendMessage } = createApi();
        createSubagentExtension({ definitions: [], execute: vi.fn() }, {
            waitForBackgroundQuiescence,
        })(api);
        const agentEnd = handlers.find((entry) => entry.event === 'agent_end')?.handler;
        expect(agentEnd).toBeTypeOf('function');

        let settled = false;
        const handling = Promise.resolve(agentEnd!({}, { signal: undefined })).then(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(sendMessage).not.toHaveBeenCalled();

        gate.resolve([
            {
                content: '<subagent-notification>child one result</subagent-notification>',
                details: { agentId: 'child-1', status: 'completed', finishedAt: 100 },
            },
            {
                content: '<subagent-notification>child two result</subagent-notification>',
                details: { agentId: 'child-2', status: 'failed', finishedAt: 200 },
            },
        ]);
        await handling;

        expect(waitForBackgroundQuiescence).toHaveBeenCalledWith(undefined);
        expect(sendMessage).toHaveBeenCalledTimes(1);
        const [message, options] = sendMessage.mock.calls[0];
        expect(message.customType).toBe('pi-code.subagent-notification');
        expect(message.content).toContain('child one result');
        expect(message.content).toContain('child two result');
        expect(message.content).toContain('Do not finish the parent task until you have reviewed every result');
        expect(message.details).toMatchObject({
            task: 'Review 2 completed background subagents',
            status: 'failed',
            finishedAt: 200,
        });
        expect(message.details.notifications).toHaveLength(2);
        expect(options).toEqual({ deliverAs: 'followUp' });
    });

    it('does not queue a continuation when no background result needs review', async () => {
        const { api, handlers, sendMessage } = createApi();
        createSubagentExtension({ definitions: [], execute: vi.fn() }, {
            waitForBackgroundQuiescence: vi.fn(async () => []),
        })(api);
        const agentEnd = handlers.find((entry) => entry.event === 'agent_end')!.handler;

        await agentEnd({}, { signal: undefined });

        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('lets an explicit parent abort release the barrier without another continuation', async () => {
        const controller = new AbortController();
        controller.abort();
        const abortError = new Error('Parent orchestration was stopped.');
        abortError.name = 'AbortError';
        const { api, handlers, sendMessage } = createApi();
        createSubagentExtension({ definitions: [], execute: vi.fn() }, {
            waitForBackgroundQuiescence: vi.fn(async () => { throw abortError; }),
        })(api);
        const agentEnd = handlers.find((entry) => entry.event === 'agent_end')!.handler;

        await agentEnd({}, { signal: controller.signal });

        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('does not queue results when the parent aborts as the barrier finishes', async () => {
        const controller = new AbortController();
        const { api, handlers, sendMessage } = createApi();
        createSubagentExtension({ definitions: [], execute: vi.fn() }, {
            waitForBackgroundQuiescence: vi.fn(async () => {
                controller.abort();
                return [{ content: 'late result', details: { status: 'completed' } }];
            }),
        })(api);
        const agentEnd = handlers.find((entry) => entry.event === 'agent_end')!.handler;

        await agentEnd({}, { signal: controller.signal });

        expect(sendMessage).not.toHaveBeenCalled();
    });

    it('fails closed with a model-visible follow-up when supervision itself fails', async () => {
        const { api, handlers, sendMessage } = createApi();
        createSubagentExtension({ definitions: [], execute: vi.fn() }, {
            waitForBackgroundQuiescence: vi.fn(async () => { throw new Error('barrier failed'); }),
        })(api);
        const agentEnd = handlers.find((entry) => entry.event === 'agent_end')!.handler;

        await agentEnd({}, { signal: undefined });
        await agentEnd({}, { signal: undefined });

        expect(sendMessage).toHaveBeenCalledTimes(1);
        expect(sendMessage.mock.calls[0][0].content).toContain('Subagent supervision failed');
        expect(sendMessage.mock.calls[0][0].content).toContain('barrier failed');
        expect(sendMessage.mock.calls[0][1]).toEqual({ deliverAs: 'followUp' });
    });
});
