import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatController } from '../../../controllers/chat-controller';
import { ChatService } from '../../../core/chat/chat-service';
import { TabRegistry } from '../../../core/chat/tab-registry';
import { TabRuntime } from '../../../core/chat/tab-runtime';
import { EventRouter } from '../../../pi/events';

interface FakeSession {
    readonly events: EventRouter;
    readonly prompts: string[];
    readonly todoStore: { subscribe(listener: () => void): () => void };
    readonly session: undefined;
    readonly sessionPath: undefined;
    readonly isStreaming: boolean;
    prompt(text: string): Promise<void>;
    compact(instructions?: string): Promise<void>;
    getMessages(): any[];
    getFirstTranscriptUserMessage(): undefined;
    setSessionName(name: string): void;
    getCurrentModel(): undefined;
    serializeState(): any;
    setSubagentParentTabId(tabId: string): void;
    onSubagentStateChanged(listener: () => void): { dispose(): void };
    onSubagentMutation(listener: () => void): { dispose(): void };
    onSubagentUsage(listener: (event: any) => void): { dispose(): void };
    emitSubagentUsage(event: any): void;
    onSubagentNotification(listener: () => void): { dispose(): void };
    waitForNextPrompt(): Promise<string>;
    markIdle(): void;
    failNextPromptBeforeStart(): void;
    failNextPromptAfterStart(): void;
    dispose(): Promise<void>;
}

describe('ChatController queued messages', () => {
    const originalCacheRetention = process.env.PI_CACHE_RETENTION;
    let controller: any;

    afterEach(() => {
        if (controller) {
            for (const tab of controller._tabs.values()) tab.unsubscribe();
            controller = undefined;
        }
        if (originalCacheRetention === undefined) delete process.env.PI_CACHE_RETENTION;
        else process.env.PI_CACHE_RETENTION = originalCacheRetention;
    });

    it('waits for agent_settled before dispatching one FIFO message without consuming another tab queue', async () => {
        controller = createControllerHarness();
        const firstTab = createTab('tab-a');
        const secondTab = createTab('tab-b');
        registerTab(controller, firstTab);
        registerTab(controller, secondTab);
        controller._subscribeTab(firstTab);
        controller._subscribeTab(secondTab);

        await controller.handleMessage({ type: 'queueMessage', text: 'a-1' }, firstTab.id);
        await controller.handleMessage({ type: 'queueMessage', text: 'a-2' }, firstTab.id);
        await controller.handleMessage({ type: 'queueMessage', text: 'b-1' }, secondTab.id);

        expect(firstTab.session.prompts).toEqual([]);
        expect(secondTab.session.prompts).toEqual([]);
        expect(firstTab.queuedMessages).toEqual(['a-1', 'a-2']);
        expect(secondTab.queuedMessages).toEqual(['b-1']);

        firstTab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(firstTab.isStreamingLocal).toBe(false));
        expect(firstTab.queuedMessages).toEqual(['a-1', 'a-2']);
        expect(firstTab.session.prompts).toEqual([]);

        const firstPrompt = firstTab.session.waitForNextPrompt();
        firstTab.session.markIdle();
        firstTab.session.events.dispatch({ type: 'agent_settled' } as any);
        await expect(firstPrompt).resolves.toBe('a-1');
        expect(firstTab.queuedMessages).toEqual(['a-2']);
        expect(secondTab.queuedMessages).toEqual(['b-1']);
        expect(secondTab.session.prompts).toEqual([]);

        firstTab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(firstTab.isStreamingLocal).toBe(false));
        expect(firstTab.queuedMessages).toEqual(['a-2']);

        const secondPrompt = firstTab.session.waitForNextPrompt();
        firstTab.session.markIdle();
        firstTab.session.events.dispatch({ type: 'agent_settled' } as any);
        await expect(secondPrompt).resolves.toBe('a-2');
        expect(firstTab.queuedMessages).toEqual([]);
        expect(secondTab.queuedMessages).toEqual(['b-1']);

        secondTab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(secondTab.isStreamingLocal).toBe(false));
        expect(secondTab.queuedMessages).toEqual(['b-1']);

        const otherTabPrompt = secondTab.session.waitForNextPrompt();
        secondTab.session.markIdle();
        secondTab.session.events.dispatch({ type: 'agent_settled' } as any);
        await expect(otherTabPrompt).resolves.toBe('b-1');
        expect(secondTab.queuedMessages).toEqual([]);

        expect(firstTab.session.prompts).toEqual(['a-1', 'a-2']);
        expect(secondTab.session.prompts).toEqual(['b-1']);
        expect(firstTab.checkpointManager.startTurn.mock.calls).toEqual([[1], [2]]);
        expect(secondTab.checkpointManager.startTurn.mock.calls).toEqual([[1]]);
    });

    it('reserves the tab while queued file mentions are prepared', async () => {
        controller = createControllerHarness();
        const tab = createTab('tab-a');
        registerTab(controller, tab);
        controller._subscribeTab(tab);

        let finishAugmentation!: (text: string) => void;
        const augmentation = new Promise<string>((resolve) => { finishAugmentation = resolve; });
        controller._fileMentions.augmentPromptIfNeeded = vi.fn(() => augmentation);

        await controller.handleMessage({ type: 'queueMessage', text: 'read @slow-file' }, tab.id);
        tab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(tab.isStreamingLocal).toBe(false));
        controller.sendStateSync.mockClear();
        tab.session.markIdle();
        tab.session.events.dispatch({ type: 'agent_settled' } as any);

        await vi.waitFor(() => expect(controller._fileMentions.augmentPromptIfNeeded).toHaveBeenCalledOnce());
        expect(controller.sendStateSync).toHaveBeenCalledWith(tab.id);
        expect(tab.isStreamingLocal).toBe(true);
        expect(tab.queuedMessages).toEqual(['read @slow-file']);

        await controller.handleMessage({ type: 'queueMessage', text: 'second task' }, tab.id);
        const nextPrompt = tab.session.waitForNextPrompt();
        finishAugmentation('read expanded file');

        await expect(nextPrompt).resolves.toBe('read expanded file');
        expect(tab.queuedMessages).toEqual(['second task']);
        expect(tab.checkpointManager.startTurn).toHaveBeenCalledOnce();
    });

    it('publishes settled state even when settlement finds no queue', async () => {
        controller = createControllerHarness();
        const tab = createTab('tab-a');
        registerTab(controller, tab);
        controller._subscribeTab(tab);
        controller.sendStateSync.mockClear();

        tab.session.markIdle();
        tab.session.events.dispatch({ type: 'agent_settled' } as any);
        await Promise.resolve();

        expect(controller.sendStateSync).toHaveBeenCalledOnce();
        expect(controller.sendStateSync).toHaveBeenCalledWith(tab.id);
        expect(tab.isStreamingLocal).toBe(true);
    });

    it('retries only prompts rejected before agent_start', async () => {
        controller = createControllerHarness();
        const beforeStart = createTab('tab-a');
        const afterStart = createTab('tab-b');
        registerTab(controller, beforeStart);
        registerTab(controller, afterStart);
        controller._subscribeTab(beforeStart);
        controller._subscribeTab(afterStart);

        beforeStart.session.failNextPromptBeforeStart();
        await controller.handleMessage({ type: 'queueMessage', text: 'retry me' }, beforeStart.id);
        beforeStart.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(beforeStart.isStreamingLocal).toBe(false));
        const retriedPrompt = beforeStart.session.waitForNextPrompt();
        beforeStart.session.markIdle();
        beforeStart.session.events.dispatch({ type: 'agent_settled' } as any);
        await expect(retriedPrompt).resolves.toBe('retry me');
        expect(beforeStart.queuedMessages).toEqual([]);
        expect(beforeStart.isStreamingLocal).toBe(true);

        afterStart.session.failNextPromptAfterStart();
        await controller.handleMessage({ type: 'queueMessage', text: 'do not duplicate' }, afterStart.id);
        afterStart.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(afterStart.isStreamingLocal).toBe(false));
        afterStart.session.markIdle();
        afterStart.session.events.dispatch({ type: 'agent_settled' } as any);
        await vi.waitFor(() => expect(controller._outputChannel.appendLine).toHaveBeenCalledWith(
            expect.stringContaining('[queued prompt error] failed after agent_start'),
        ));
        expect(afterStart.queuedMessages).toEqual([]);
    });

    it('continues to the next queued prompt after queued compaction finishes', async () => {
        controller = createControllerHarness();
        const tab = createTab('tab-a');
        registerTab(controller, tab);
        controller._subscribeTab(tab);

        await controller.handleMessage({ type: 'queueMessage', text: '/compact focus on tests' }, tab.id);
        await controller.handleMessage({ type: 'queueMessage', text: 'continue after compact' }, tab.id);
        tab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(tab.isStreamingLocal).toBe(false));
        const nextPrompt = tab.session.waitForNextPrompt();
        tab.session.markIdle();
        tab.session.events.dispatch({ type: 'agent_settled' } as any);

        await expect(nextPrompt).resolves.toBe('continue after compact');
        expect(tab.session.compact).toHaveBeenCalledWith('focus on tests');
        expect(tab.queuedMessages).toEqual([]);
    });

    it('keeps child usage accounting alive until session disposal', async () => {
        controller = createControllerHarness();
        controller._recordDeepSeekCost = vi.fn(async () => undefined);
        const tab = createTab('tab-a');
        registerTab(controller, tab);
        controller._subscribeTab(tab);
        tab.unsubscribe();
        const at = Date.UTC(2026, 8, 13, 12, 0);

        tab.session.emitSubagentUsage({
            type: 'started',
            agentId: 'child-1',
            model: { provider: 'deepseek', id: 'deepseek-flash' },
            sessionCost: 0,
            at,
        });
        tab.session.emitSubagentUsage({
            type: 'ended',
            agentId: 'child-1',
            model: { provider: 'deepseek', id: 'deepseek-flash' },
            cost: 0.25,
            at: at + 1000,
        });

        // 2026-09-13 is a Sunday, so the turn is booked off-peak: the catalog
        // quotes DeepSeek's peak rate and off-peak is half of it.
        expect(controller._recordDeepSeekCost).toHaveBeenCalledWith(
            tab,
            0.125,
            undefined,
            expect.any(Number),
            'subagent',
        );
    });

    it('waits for a slow agent_end reducer when the SDK settles first', async () => {
        controller = createControllerHarness();
        const tab = createTab('tab-a');
        tab.codexTurnModelId = 'codex-model';
        registerTab(controller, tab);
        controller._subscribeTab(tab);

        let finishAccounting!: () => void;
        const accounting = new Promise<void>((resolve) => { finishAccounting = resolve; });
        controller._refreshCodexUsageForTab = vi.fn(() => accounting);

        await controller.handleMessage({ type: 'queueMessage', text: 'after accounting' }, tab.id);
        const nextPrompt = tab.session.waitForNextPrompt();
        tab.session.events.dispatch({ type: 'agent_end' } as any);
        await vi.waitFor(() => expect(controller._refreshCodexUsageForTab).toHaveBeenCalledOnce());

        tab.session.markIdle();
        tab.session.events.dispatch({ type: 'agent_settled' } as any);
        await vi.waitFor(() => expect(tab.queuedMessages).toEqual(['after accounting']));
        expect(tab.session.prompts).toEqual([]);
        expect(tab.isStreamingLocal).toBe(true);

        finishAccounting();
        await expect(nextPrompt).resolves.toBe('after accounting');
        expect(tab.queuedMessages).toEqual([]);
        expect(tab.checkpointManager.startTurn).toHaveBeenCalledOnce();
    });
});

function createControllerHarness(): any {
    const controller = Object.create(ChatController.prototype) as any;
    controller._tabs = new TabRegistry();
    controller._sinks = new Set();
    controller._cacheMode = 'short';
    controller._subagentSmokeSnapshot = undefined;
    controller._outputChannel = { appendLine: vi.fn() };
    controller._context = {
        workspaceState: { get: vi.fn(), update: vi.fn(async () => undefined) },
        globalState: { get: vi.fn(), update: vi.fn(async () => undefined) },
    };
    controller._onLauncherStateChanged = { fire: vi.fn() };
    controller._chatService = new ChatService({ now: () => Date.now() });
    controller._fileMentions = { augmentPromptIfNeeded: async (text: string) => text };
    controller._applyPersistedToolSelection = vi.fn();
    controller._persistTabs = vi.fn();
    controller._logPromptToolState = vi.fn();
    controller._sweepPendingTools = vi.fn();
    controller.sendStateSync = vi.fn();
    return controller;
}

function registerTab(controller: any, tab: any): void {
    controller._tabs.register(tab);
    if (!controller._tabs.activeId) controller._tabs.activate(tab.id);
}

function createTab(id: string): any {
    const diffManager = {
        fileChanges: [],
        onFileChange: () => () => undefined,
        setCurrentTurn: vi.fn(),
        discardSuspended: vi.fn(),
        dispose: vi.fn(),
    };
    const checkpointManager = {
        rollbackPoint: null,
        startTurn: vi.fn(),
        discardSuspended: vi.fn(),
        dispose: vi.fn(),
    };
    const tab = new TabRuntime({
        id,
        session: createFakeSession(),
        diffManager,
        checkpointManager,
    });
    tab.isStreamingLocal = true;
    return tab;
}

function createFakeSession(): FakeSession {
    const promptWaiters: Array<(text: string) => void> = [];
    const prompts: string[] = [];
    const events = new EventRouter();
    let isBusy = true;
    let promptFailure: 'before-start' | 'after-start' | undefined;
    const disposable = { dispose(): void {} };
    const subagentUsageListeners = new Set<(event: any) => void>();

    return {
        events,
        prompts,
        todoStore: { subscribe: () => () => undefined },
        session: undefined,
        sessionPath: undefined,
        get isStreaming(): boolean {
            return isBusy;
        },
        async prompt(text: string): Promise<void> {
            if (isBusy) {
                throw new Error("Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
            }
            if (promptFailure === 'before-start') {
                promptFailure = undefined;
                throw new Error('failed before agent_start');
            }
            isBusy = true;
            if (promptFailure === 'after-start') {
                promptFailure = undefined;
                events.dispatch({ type: 'agent_start' } as any);
                isBusy = false;
                throw new Error('failed after agent_start');
            }
            prompts.push(text);
            promptWaiters.shift()?.(text);
        },
        compact: vi.fn(async () => undefined),
        getMessages: () => [],
        getFirstTranscriptUserMessage: () => undefined,
        setSessionName: vi.fn(),
        getCurrentModel: () => undefined,
        serializeState: () => ({ messages: [], isStreaming: isBusy }),
        setSubagentParentTabId: vi.fn(),
        onSubagentStateChanged: () => disposable,
        onSubagentMutation: () => disposable,
        onSubagentUsage: (listener) => {
            subagentUsageListeners.add(listener);
            return { dispose: () => subagentUsageListeners.delete(listener) };
        },
        emitSubagentUsage: (event) => {
            for (const listener of [...subagentUsageListeners]) listener(event);
        },
        onSubagentNotification: () => disposable,
        waitForNextPrompt(): Promise<string> {
            return new Promise(resolve => promptWaiters.push(resolve));
        },
        markIdle(): void {
            isBusy = false;
        },
        failNextPromptBeforeStart(): void {
            promptFailure = 'before-start';
        },
        failNextPromptAfterStart(): void {
            promptFailure = 'after-start';
        },
        dispose: vi.fn(async () => { subagentUsageListeners.clear(); }),
    };
}
