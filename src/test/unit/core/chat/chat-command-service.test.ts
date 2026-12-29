import { describe, expect, it, vi } from 'vitest';
import { ChatCommandService } from '../../../../core/chat/chat-command-service';
import { ChatService } from '../../../../core/chat/chat-service';

function createHarness() {
    const chat = {
        dispatchDirectPrompt: vi.fn(async () => ({ kind: 'prompt_dispatched' })),
        dispatchStreamingCommand: vi.fn(async () => undefined),
        applyQueueControl: vi.fn(),
        reserveQueuedDispatch: vi.fn((tab: any) => tab.queuedMessages.length > 0),
        undoFileChange: vi.fn(async () => undefined),
        restoreCheckpoint: vi.fn(async () => ['a.txt']),
        redoCheckpoint: vi.fn(async () => ['a.txt']),
        annotateTranscriptPage: vi.fn((_tab: unknown, page: unknown) => page),
    };
    const session = {
        getModels: vi.fn(() => [{ provider: 'p', id: 'm' }]),
        getCurrentModel: vi.fn(() => ({ provider: 'p', id: 'm' })),
        getThinkingLevel: vi.fn(() => 'high'),
        setModel: vi.fn(async () => undefined),
        setThinkingLevel: vi.fn(),
        getSessions: vi.fn(async () => [{ id: 's', path: '/s' }]),
        getTranscriptPage: vi.fn(() => ({ sessionId: 's', items: [], hasMoreBefore: false, totalUserMessages: 0 })),
        session: { sessionId: 's' },
        getSkills: vi.fn(() => [{ name: 'skill' }]),
    };
    const tab = {
        id: 'tab-1',
        queuedMessages: [],
        session,
    } as any;
    const emit = vi.fn();
    const publishState = vi.fn();
    const handleName = vi.fn(() => false);
    const notifyFileHistory = vi.fn();
    const fileMentions = {
        isReady: true,
        ensureIndexed: vi.fn<() => Promise<void>>(async () => undefined),
        search: vi.fn(async () => [{ relativePath: 'src/a.ts', basename: 'a.ts', insertText: '@src/a.ts ' }]),
        augmentPromptIfNeeded: vi.fn(async (text: string) => text),
    };
    const callbacks = {
        directPrompt: {} as any,
        streaming: {} as any,
        fileMentions,
        getFavorites: () => ['p:m'],
        handleName,
        publishState,
        dispatchNextQueued: vi.fn(async () => undefined),
        emit,
        notifyFileHistory,
    };
    return {
        service: new ChatCommandService(chat as any),
        chat,
        session,
        tab,
        callbacks,
        emit,
        publishState,
        handleName,
        notifyFileHistory,
        fileMentions,
    };
}

describe('portable ChatCommandService', () => {
    it.each(['queued', 'handled', 'rejected', 'started'])('tracks the matching preview for a %s prompt', async outcome => {
        const { tab, callbacks, emit } = createHarness();
        const service = new ChatCommandService(new ChatService({ now: () => 0 }));
        tab.checkpointManager = { rollbackPoint: null, startTurn: vi.fn() };
        tab.diffManager = { setCurrentTurn: vi.fn() };
        tab.turnNotificationGate = { arm: vi.fn(), cancelArm: vi.fn() };
        tab.turnCounter = 0;
        let finish!: () => void;
        const preflight = new Promise<void>(resolve => { finish = resolve; });
        callbacks.directPrompt = {
            isSessionBusy: () => outcome === 'queued',
            decoratePrompt: (text: string) => text,
            augmentPrompt: async (text: string) => text,
            prepareRequest: vi.fn(), logPrompt: vi.fn(), publishState: vi.fn(),
            reportDetachedFailure: vi.fn(),
            prompt: async (_text: string, _images: unknown, _files: unknown, onStarted?: () => void) => {
                if (outcome === 'started') onStarted?.();
                await preflight;
                if (outcome === 'rejected') throw new Error('Rejected');
            },
        };
        await service.dispatch(tab, { type: 'prompt', text: 'test', previewId: 'p1' }, callbacks);
        if (outcome === 'started') {
            expect(emit).toHaveBeenCalledWith({ type: 'promptPreview', previewId: 'p1', phase: 'started' });
        } else if (outcome !== 'queued') expect(emit).not.toHaveBeenCalled();
        finish();
        await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: 'promptPreview', previewId: 'p1', phase: 'ended' }));
        expect(emit).toHaveBeenCalledTimes(outcome === 'started' ? 2 : 1);
        expect(callbacks.directPrompt.reportDetachedFailure).toHaveBeenCalledTimes(outcome === 'rejected' ? 1 : 0);
    });

    it.each(['/persistent', '/goal'])('starts %s through the normal prompt path without dispatching nested commands', async command => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        tab.session.getCurrentModel = () => ({ provider: 'openai-codex', id: 'gpt-test' });
        tab.session.promptPersistentGoal = vi.fn();
        const images = [{ type: 'image' as const, data: 'data', mimeType: 'image/png' }];
        await service.dispatch(tab, { type: 'prompt', text: `${command} /compact\nthen verify`, images }, callbacks);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledWith(tab, {
            text: 'Persistent goal: /compact\nthen verify', images,
        }, expect.objectContaining({ prompt: expect.any(Function) }));
        const [, , direct] = chat.dispatchDirectPrompt.mock.calls[0] as any;
        await direct.prompt('decorated', images);
        expect(tab.session.promptPersistentGoal).toHaveBeenCalledWith('/compact\nthen verify', undefined, 'decorated', images, undefined, expect.any(Function));
    });

    it('arms the next ordinary prompt with attachments, not slash commands, steering or queued text', async () => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        tab.session.setPersistentArmed = (enabled: boolean) => { tab.session.persistentArmed = enabled; };
        tab.session.promptPersistentGoal = vi.fn();
        await service.dispatch(tab, { type: 'persistentGoalControl', action: 'arm' }, callbacks);
        expect(tab.session.persistentArmed).toBe(true);
        await service.dispatch(tab, { type: 'prompt', text: '/compact' }, callbacks);
        await service.dispatch(tab, { type: 'steer', text: 'steering' }, callbacks);
        await service.dispatch(tab, { type: 'queueMessage', text: 'queued' }, callbacks);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledWith(tab, { type: 'prompt', text: '/compact' }, callbacks.directPrompt);
        const files = [{ type: 'file' as const, data: 'data', mimeType: 'text/plain', name: 'a.txt', size: 4 }];
        await service.dispatch(tab, { type: 'prompt', text: 'verify the file', files }, callbacks);
        const [, request, direct] = chat.dispatchDirectPrompt.mock.calls[1] as any;
        expect(request.files).toEqual(files);
        await direct.prompt('decorated', undefined, files);
        expect(tab.session.promptPersistentGoal).toHaveBeenCalledWith('verify the file', undefined, 'decorated', undefined, files, expect.any(Function));
        await service.dispatch(tab, { type: 'persistentGoalControl', action: 'disarm' }, callbacks);
        await expect(direct.prompt('late')).rejects.toThrow(/disabled/i);
    });

    it('rejects invalid starts and never queues or steers a goal command', async () => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        for (const command of ['/persistent', '/goal']) {
            await expect(service.dispatch(tab, { type: 'prompt', text: `${command} ` }, callbacks))
                .rejects.toThrow(/without another prompt[\s\S]*Example: \/goal \S+[\s\S]*Clear[\s\S]*Pause[\s\S]*Resume/);
        }
        await expect(service.dispatch(tab, { type: 'prompt', text: '/goal test' }, callbacks)).rejects.toThrow(/GPT/);
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        callbacks.directPrompt.isSessionBusy = () => true;
        for (const type of ['prompt', 'queueMessage', 'steer', 'followUp', 'editQueuedMessage'] as const) {
            await expect(service.dispatch(tab, { type, text: '/persistent test', index: 0 }, callbacks)).rejects.toThrow(/idle/);
        }
        expect(chat.dispatchDirectPrompt).not.toHaveBeenCalled();
        expect(chat.applyQueueControl).not.toHaveBeenCalled();
    });

    it('does not jump the FIFO while its head is reserved or a goal is being prepared', async () => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        const prompt = { type: 'prompt', text: '/goal test' } as const;
        tab.isStreamingLocal = true;
        await expect(service.dispatch(tab, prompt, callbacks)).rejects.toThrow(/idle/);
        tab.isStreamingLocal = false;
        await service.dispatch(tab, prompt, callbacks);
        const [, , direct] = chat.dispatchDirectPrompt.mock.calls[0] as any;
        tab.queuedMessages.push('queued');
        await expect(direct.prompt('prepared')).rejects.toThrow(/idle/);
    });

    it('releases messages queued during a failed goal preflight without SDK settlement', async () => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        tab.session.promptPersistentGoal = async (...args: any[]) => {
            tab.queuedMessages.push('queued');
            await args.at(-1)();
            throw new Error('preflight failed');
        };
        await service.dispatch(tab, { type: 'prompt', text: '/goal test' }, callbacks);
        const [, , direct] = chat.dispatchDirectPrompt.mock.calls[0] as any;
        await expect(direct.prompt('prepared')).rejects.toThrow('preflight failed');
        expect(callbacks.dispatchNextQueued).toHaveBeenCalledOnce();
    });

    it('leaves normal goal settlement and queue release to the serialized host event tail', async () => {
        const { service, tab, callbacks, chat } = createHarness();
        callbacks.directPrompt.isSessionBusy = () => false;
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        tab.session.promptPersistentGoal = async () => { tab.queuedMessages.push('queued during work'); };
        await service.dispatch(tab, { type: 'prompt', text: '/goal test' }, callbacks);
        const [, , direct] = chat.dispatchDirectPrompt.mock.calls[0] as any;
        await direct.prompt('prepared');
        expect(callbacks.dispatchNextQueued).not.toHaveBeenCalled();
    });

    it('resumes only a paused goal, and routes pause and clear without model prompts', async () => {
        const { service, tab, callbacks, chat, publishState } = createHarness();
        tab.session.getCurrentModel = () => ({ provider: 'openai', id: 'gpt-test' });
        tab.session.controlPersistentGoal = vi.fn();
        callbacks.directPrompt.isSessionBusy = () => false;
        const resume = { type: 'persistentGoalControl', action: 'resume' } as const;
        await expect(service.dispatch(tab, resume, callbacks)).rejects.toThrow(/paused/i);
        tab.session.persistentGoal = { status: 'paused', text: 'test' };
        await expect(service.dispatch(tab, { type: 'prompt', text: '/goal second' }, callbacks)).rejects.toThrow(/clear/i);
        await service.dispatch(tab, resume, callbacks);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledWith(tab, expect.objectContaining({ text: 'Resume persistent goal: test' }), expect.anything());
        for (const action of ['pause', 'clear'] as const) {
            await service.dispatch(tab, { type: 'persistentGoalControl', action }, callbacks);
            expect(tab.session.controlPersistentGoal).toHaveBeenCalledWith(action);
        }
        expect(publishState).toHaveBeenCalledTimes(2);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledTimes(1);
    });

    it('returns host lifecycle and preference intents without executing host policy', async () => {
        const { service, tab, callbacks } = createHarness();
        const cases = [
            [{ type: 'setCacheMode', mode: 'long' }, { type: 'setCacheMode', mode: 'long' }],
            [{ type: 'toggleFavorite', provider: 'p', modelId: 'm' }, { type: 'toggleFavorite', provider: 'p', modelId: 'm' }],
            [{ type: 'newSession' }, { type: 'newSession' }],
            [{ type: 'loadSession', sessionPath: '/session' }, { type: 'loadSession', sessionPath: '/session' }],
            [{ type: 'createTab' }, { type: 'createTab' }],
            [{ type: 'forkChat' }, { type: 'forkSession', entryId: undefined }],
            [{ type: 'forkChat', entryId: 'entry-7' }, { type: 'forkSession', entryId: 'entry-7' }],
            [{ type: 'closeTab', tabId: 'tab-2' }, { type: 'closeTab', tabId: 'tab-2' }],
            [{ type: 'switchTab', tabId: 'tab-2' }, { type: 'switchTab', tabId: 'tab-2' }],
            [{ type: 'setTodoEnabled', enabled: false }, { type: 'setTodoEnabled', enabled: false }],
            [{ type: 'setSubagentsEnabled', enabled: true }, { type: 'setSubagentsEnabled', enabled: true }],
            [{ type: 'setPlanModeEnabled', enabled: true }, { type: 'setPlanModeEnabled', enabled: true }],
            [{ type: 'setFileUndoViewEnabled', enabled: true }, { type: 'setFileUndoViewEnabled', enabled: true }],
            [{ type: 'setToolDisabled', toolName: 'read', disabled: true }, { type: 'setToolDisabled', toolName: 'read', disabled: true }],
            [{ type: 'setToolsBulk', disabled: ['read'] }, { type: 'setToolsBulk', disabled: ['read'] }],
        ] as const;
        for (const [message, intent] of cases) {
            await expect(service.dispatch(tab, message, callbacks)).resolves.toEqual({ intent });
        }
    });

    it('stamps turn metadata onto a history page fetched by scrolling back', async () => {
        const { service, chat, session, tab, callbacks } = createHarness();
        const page = { sessionId: 's', items: [], hasMoreBefore: true, totalUserMessages: 3 };
        session.getTranscriptPage.mockReturnValueOnce(page as any);

        const outcome = await service.dispatch(
            tab,
            { type: 'getTranscriptPage', sessionId: 's', beforeEntryId: 'entry-9', limit: 40 },
            callbacks,
        );

        // Without this the page arrives stripped of durations and breakdowns,
        // because only `buildState` annotated the page it shipped itself.
        expect(chat.annotateTranscriptPage).toHaveBeenCalledWith(tab, page);
        expect(outcome).toEqual({ result: page });
    });

    it('routes prompt, streaming, queue, and rename commands through existing portable services', async () => {
        const { service, chat, tab, callbacks, handleName, publishState } = createHarness();

        await service.dispatch(tab, { type: 'prompt', text: 'task' }, callbacks);
        expect(handleName).toHaveBeenCalledWith('task', false);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledWith(tab, { type: 'prompt', text: 'task' }, callbacks.directPrompt);

        await service.dispatch(tab, { type: 'steer', text: 'guide' }, callbacks);
        expect(chat.dispatchStreamingCommand).toHaveBeenCalledWith(
            { type: 'steer', text: 'guide' },
            callbacks.streaming,
        );

        await service.dispatch(tab, { type: 'queueMessage', text: 'next' }, callbacks);
        expect(chat.applyQueueControl).toHaveBeenCalledWith(tab, { type: 'queueMessage', text: 'next' });
        expect(publishState).toHaveBeenCalled();

        await service.dispatch(tab, { type: 'renameTab', name: 'Local' }, callbacks);
        expect(handleName).toHaveBeenCalledWith('/name Local', false);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledTimes(1);

        handleName.mockReturnValueOnce(true);
        await service.dispatch(tab, { type: 'prompt', text: '/name Local' }, callbacks);
        expect(chat.dispatchDirectPrompt).toHaveBeenCalledTimes(1);
    });

    it('routes model, session, state, and skill commands through semantic messages', async () => {
        const { service, session, tab, callbacks, emit, publishState } = createHarness();

        await service.dispatch(tab, { type: 'getModels' }, callbacks);
        expect(emit).toHaveBeenCalledWith({
            type: 'models',
            models: [{ provider: 'p', id: 'm' }],
            current: { provider: 'p', id: 'm' },
            thinkingLevel: 'high',
            favorites: ['p:m'],
        });

        await expect(service.dispatch(
            tab,
            { type: 'setModel', provider: 'p2', modelId: 'm2' },
            callbacks,
        )).resolves.toEqual({ intent: { type: 'setModel', provider: 'p2', modelId: 'm2' } });
        expect(session.setModel).not.toHaveBeenCalled();

        await expect(service.dispatch(
            tab,
            { type: 'setThinkingLevel', level: 'low' },
            callbacks,
        )).resolves.toEqual({ intent: { type: 'setThinkingLevel', level: 'low' } });
        expect(session.setThinkingLevel).not.toHaveBeenCalled();

        await service.dispatch(tab, { type: 'getSessions' }, callbacks);
        expect(emit).toHaveBeenCalledWith({
            type: 'sessions',
            sessions: [{ id: 's', path: '/s' }],
            currentSessionId: 's',
        });

        await expect(service.dispatch(tab, {
            type: 'getTranscriptPage', sessionId: 's', beforeEntryId: 'entry-20', limit: 80,
        }, callbacks)).resolves.toEqual({
            result: { sessionId: 's', items: [], hasMoreBefore: false, totalUserMessages: 0 },
        });
        expect(session.getTranscriptPage).toHaveBeenCalledWith('s', 'entry-20', 80);

        await service.dispatch(tab, { type: 'getSkills' }, callbacks);
        expect(emit).toHaveBeenCalledWith({ type: 'skills', skills: [{ name: 'skill' }] });
        await service.dispatch(tab, { type: 'getState' }, callbacks);
        expect(publishState).toHaveBeenCalled();
    });

    it('emits indexing and final workspace suggestions in order', async () => {
        const { service, tab, callbacks, emit, fileMentions } = createHarness();
        let finish!: () => void;
        fileMentions.isReady = false;
        fileMentions.ensureIndexed.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));

        const dispatch = service.dispatch(tab, {
            type: 'searchWorkspaceFiles', query: 'a', requestId: 7,
        }, callbacks);
        await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({
            type: 'workspaceFileSuggestions', requestId: 7, query: 'a', isIndexing: true, items: [],
        }));
        finish();
        await dispatch;
        expect(emit).toHaveBeenLastCalledWith({
            type: 'workspaceFileSuggestions',
            requestId: 7,
            query: 'a',
            items: [{ relativePath: 'src/a.ts', basename: 'a.ts', insertText: '@src/a.ts ' }],
        });
    });

    it('routes file-history transactions and reports only non-empty native-notice intents', async () => {
        const { service, chat, tab, callbacks, notifyFileHistory, publishState } = createHarness();

        await service.dispatch(tab, {
            type: 'undoFileChange', filePath: 'a.txt', toolCallId: 'tool-1',
        }, callbacks);
        expect(chat.undoFileChange).toHaveBeenCalledWith(tab, 'a.txt', 'tool-1');

        await service.dispatch(tab, { type: 'restoreCheckpoint', messageIndex: 0 }, callbacks);
        expect(notifyFileHistory).toHaveBeenCalledWith('restore', 1);
        await service.dispatch(tab, { type: 'redoCheckpoint' }, callbacks);
        expect(notifyFileHistory).toHaveBeenCalledWith('redo', 1);
        expect(publishState).toHaveBeenCalledTimes(3);
    });
});
