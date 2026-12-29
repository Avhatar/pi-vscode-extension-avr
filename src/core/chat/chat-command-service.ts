import type {
    AgentClientMessage,
    AgentServerMessage,
    CacheMode,
    ContextWindowMode,
    PersistentGoal,
    PersistentGoalLimits,
    ImageAttachment,
    FileAttachment,
} from '../../shared/agent-protocol';
import { parsePersistentGoal, PERSISTENT_GOAL_HELP, supportsPersistentGoal } from '../../shared/persistent-goal';
import type { FileMentionsPort } from '../ports/chat-platform';
import {
    ChatService,
    type ChatServiceTab,
    type DirectPromptCallbacks,
    type FileHistoryTarget,
    type StreamingCommandCallbacks,
} from './chat-service';

export interface ChatCommandSession {
    readonly persistentGoal?: PersistentGoal;
    readonly persistentArmed: boolean;
    setPersistentArmed(enabled: boolean): void;
    setPersistentLimits(limits: PersistentGoalLimits): void;
    controlPersistentGoal(action: 'pause' | 'clear'): Promise<void>;
    promptPersistentGoal(goal: string, previous: PersistentGoal | undefined, text: string,
        images?: ImageAttachment[], files?: FileAttachment[], onNoRun?: () => Promise<void>,
        onStarted?: () => void): Promise<void>;
    getModels(): any[];
    getCurrentModel(): any;
    getThinkingLevel(): string | undefined;
    setModel(provider: string, modelId: string): Promise<void>;
    setThinkingLevel(level: string): void;
    getSessions(): Promise<any[]>;
    /** Copy this session's branch into a new session file and return its path. */
    forkSession(entryId?: string): Promise<string>;
    getTranscriptPage(sessionId: string, beforeEntryId: string, limit?: number): unknown;
    readonly session?: { readonly sessionId?: string };
    getSkills(): any[];
}

export type ChatCommandIntent =
    | { readonly type: 'setCacheMode'; readonly mode: CacheMode }
    | { readonly type: 'setContextWindowMode'; readonly mode: ContextWindowMode }
    | { readonly type: 'setModel'; readonly provider: string; readonly modelId: string }
    | { readonly type: 'setThinkingLevel'; readonly level: string }
    | { readonly type: 'toggleFavorite'; readonly provider: string; readonly modelId: string }
    | { readonly type: 'newSession' }
    | { readonly type: 'loadSession'; readonly sessionPath: string }
    | { readonly type: 'createTab' }
    | { readonly type: 'forkSession'; readonly entryId?: string }
    | { readonly type: 'closeTab'; readonly tabId: string }
    | { readonly type: 'switchTab'; readonly tabId: string }
    | { readonly type: 'setTodoEnabled'; readonly enabled: boolean }
    | { readonly type: 'setSubagentsEnabled'; readonly enabled: boolean }
    | { readonly type: 'setPlanModeEnabled'; readonly enabled: boolean }
    | { readonly type: 'setFileUndoViewEnabled'; readonly enabled: boolean }
    | { readonly type: 'setToolDisabled'; readonly toolName: string; readonly disabled: boolean }
    | { readonly type: 'setToolsBulk'; readonly disabled: string[] };

export interface ChatCommandCallbacks {
    readonly directPrompt: DirectPromptCallbacks;
    readonly streaming: StreamingCommandCallbacks;
    readonly fileMentions: FileMentionsPort;
    getFavorites(): readonly string[];
    handleName(text: string, hasAttachments: boolean, publishState?: boolean): boolean;
    publishState(): void;
    dispatchNextQueued(): Promise<void>;
    emit(message: AgentServerMessage): void;
    notifyFileHistory(kind: 'restore' | 'redo', fileCount: number): void;
}

export interface ChatCommandOutcome {
    readonly intent?: ChatCommandIntent;
    readonly result?: unknown;
}

export type ChatCommandTab = ChatServiceTab
    & FileHistoryTarget
    & { readonly session: ChatServiceTab['session'] & FileHistoryTarget['session'] & ChatCommandSession };

export function parseNameCommand(text: string): string | undefined | null {
    const trimmed = text.trim();
    if (trimmed === '/name') return undefined;
    const match = /^\/name\s+([\s\S]+)$/.exec(trimmed);
    if (!match) return null;
    return match[1].replace(/\s+/g, ' ').trim().slice(0, 60) || undefined;
}

/** Portable routing for commands whose semantics belong to the shared agent application. */
export class ChatCommandService {
    constructor(private readonly chat: ChatService) {}

    private assertGoalIdle(tab: ChatCommandTab, callbacks: ChatCommandCallbacks): void {
        if (tab.isStreamingLocal || tab.queuedMessages.length || callbacks.directPrompt.isSessionBusy()) {
            throw new Error('Persistent mode requires an idle chat with an empty queue.');
        }
    }

    private async dispatchGoal(
        tab: ChatCommandTab, callbacks: ChatCommandCallbacks, goal: string,
        previous?: PersistentGoal, images?: ImageAttachment[], files?: FileAttachment[], fromSwitch = false,
    ): Promise<void> {
        this.assertGoalIdle(tab, callbacks);
        if (!supportsPersistentGoal(tab.session.getCurrentModel())) throw new Error('Select an OpenAI GPT model first.');
        // Keep normal plan-mode, file mention, checkpoint and notification handling. Arm only
        // at actual submission, not while the prompt is being prepared asynchronously.
        const owner = tab.session.session;
        const text = fromSwitch ? goal : `${previous ? 'Resume persistent goal' : 'Persistent goal'}: ${goal}`;
        await this.chat.dispatchDirectPrompt(tab, { text, images, files }, {
            ...callbacks.directPrompt,
            prompt: async (prepared, images, files, ...onStarted) => {
                if (tab.session.session !== owner) throw new Error('The chat changed before goal submission.');
                this.assertGoalIdle(tab, callbacks);
                if (fromSwitch && !tab.session.persistentArmed) throw new Error('Persistent mode was disabled before submission.');
                // A handled or rejected input has no agent_settled. Only that case
                // releases queued prompts here; real runs use the host's event tail.
                const onNoRun = async () => {
                    if (tab.session.session !== owner || tab.isStreamingLocal || callbacks.directPrompt.isSessionBusy()) return;
                    const reserved = this.chat.reserveQueuedDispatch(tab);
                    callbacks.publishState();
                    if (reserved) await callbacks.dispatchNextQueued();
                };
                const run = tab.session.promptPersistentGoal(goal, previous, prepared, images, files, onNoRun, ...onStarted);
                callbacks.publishState();
                await run;
            },
        });
    }

    async dispatch(
        tab: ChatCommandTab,
        message: AgentClientMessage,
        callbacks: ChatCommandCallbacks,
    ): Promise<ChatCommandOutcome> {
        if (message.type === 'prompt' && message.previewId) {
            const { previewId } = message;
            const preview = {
                started: () => callbacks.emit({ type: 'promptPreview', previewId, phase: 'started' }),
                ended: () => callbacks.emit({ type: 'promptPreview', previewId, phase: 'ended' }),
            };
            callbacks = { ...callbacks, directPrompt: { ...callbacks.directPrompt, preview } };
        }
        if (message.type === 'persistentGoalControl') {
            if (message.action === 'resume') {
                const previous = tab.session.persistentGoal;
                if (previous?.status !== 'paused') throw new Error('No paused goal to resume.');
                await this.dispatchGoal(tab, callbacks, previous.text, previous);
            } else {
                if (message.action === 'limits') {
                    this.assertGoalIdle(tab, callbacks);
                    tab.session.setPersistentLimits(message);
                } else if (message.action === 'arm' || message.action === 'disarm') {
                    if (message.action === 'arm') this.assertGoalIdle(tab, callbacks);
                    tab.session.setPersistentArmed(message.action === 'arm');
                } else {
                    await tab.session.controlPersistentGoal(message.action);
                }
                callbacks.publishState();
            }
            return {};
        }
        if ('text' in message) {
            const goal = parsePersistentGoal(message.text);
            if (goal !== undefined) {
                if (message.type !== 'prompt') throw new Error('Start a persistent goal in an idle chat.');
                if (!goal) throw new Error(PERSISTENT_GOAL_HELP);
                if (tab.session.persistentGoal) throw new Error('Clear the current goal before starting another.');
                await this.dispatchGoal(tab, callbacks, goal, undefined, message.images, message.files);
                return {};
            }
        }
        switch (message.type) {
            case 'prompt':
                // Only a direct, ordinary chat message can consume the one-shot switch.
                // Slash commands, queue dispatch and steering keep their existing semantics.
                if (tab.session.persistentArmed && message.text.trim() && !message.text.trimStart().startsWith('/')) {
                    await this.dispatchGoal(tab, callbacks, message.text.trim(), undefined, message.images, message.files, true);
                    return {};
                }
                if (callbacks.handleName(
                    message.text,
                    Boolean(message.images?.length || message.files?.length),
                )) {
                    callbacks.directPrompt.preview?.ended();
                    return {};
                }
                await this.chat.dispatchDirectPrompt(tab, message, callbacks.directPrompt);
                return {};
            case 'steer':
            case 'followUp':
                if (callbacks.handleName(
                    message.text,
                    Boolean(message.images?.length || message.files?.length),
                )) return {};
                await this.chat.dispatchStreamingCommand(message, callbacks.streaming);
                return {};
            case 'abort':
                await this.chat.dispatchStreamingCommand(message, callbacks.streaming);
                return {};
            case 'queueMessage':
                if (callbacks.handleName(message.text, false)) return {};
                this.chat.applyQueueControl(tab, message);
                callbacks.publishState();
                return {};
            case 'editQueuedMessage':
            case 'removeQueuedMessage':
            case 'cancelQueue':
                this.chat.applyQueueControl(tab, message);
                callbacks.publishState();
                return {};
            case 'setCacheMode':
                return { intent: { type: 'setCacheMode', mode: message.mode } };
            case 'setContextWindowMode':
                return { intent: { type: 'setContextWindowMode', mode: message.mode } };
            case 'setTodoEnabled':
            case 'setSubagentsEnabled':
            case 'setPlanModeEnabled':
            case 'setFileUndoViewEnabled':
            case 'setToolDisabled':
            case 'setToolsBulk':
                return { intent: message };
            case 'getModels':
                callbacks.emit({
                    type: 'models',
                    models: tab.session.getModels(),
                    current: tab.session.getCurrentModel(),
                    thinkingLevel: tab.session.getThinkingLevel(),
                    favorites: [...callbacks.getFavorites()],
                });
                return {};
            case 'setModel':
                return { intent: message };
            case 'toggleFavorite':
                return {
                    intent: {
                        type: 'toggleFavorite',
                        provider: message.provider,
                        modelId: message.modelId,
                    },
                };
            case 'setThinkingLevel':
                return { intent: message };
            case 'newSession':
                return { intent: { type: 'newSession' } };
            case 'loadSession':
                return { intent: { type: 'loadSession', sessionPath: message.sessionPath } };
            case 'getSessions':
                callbacks.emit({
                    type: 'sessions',
                    sessions: await tab.session.getSessions(),
                    currentSessionId: tab.session.session?.sessionId,
                });
                return {};
            case 'getState':
                callbacks.publishState();
                return {};
            case 'getTranscriptPage':
                return {
                    result: this.chat.annotateTranscriptPage(tab, tab.session.getTranscriptPage(
                        message.sessionId,
                        message.beforeEntryId,
                        message.limit,
                    )),
                };
            case 'renameTab':
                callbacks.handleName(`/name ${message.name}`, false);
                return {};
            case 'getSkills':
                callbacks.emit({ type: 'skills', skills: tab.session.getSkills() });
                return {};
            case 'searchWorkspaceFiles':
                if (!callbacks.fileMentions.isReady) {
                    const indexing = callbacks.fileMentions.ensureIndexed();
                    callbacks.emit({
                        type: 'workspaceFileSuggestions',
                        requestId: message.requestId,
                        query: message.query,
                        isIndexing: true,
                        items: [],
                    });
                    await indexing;
                }
                callbacks.emit({
                    type: 'workspaceFileSuggestions',
                    requestId: message.requestId,
                    query: message.query,
                    items: await callbacks.fileMentions.search(message.query),
                });
                return {};
            case 'undoFileChange':
                await this.chat.undoFileChange(tab, message.filePath, message.toolCallId);
                callbacks.publishState();
                return {};
            case 'restoreCheckpoint': {
                const files = await this.chat.restoreCheckpoint(tab, message.messageIndex);
                if (files.length > 0) callbacks.notifyFileHistory('restore', files.length);
                callbacks.publishState();
                return {};
            }
            case 'redoCheckpoint': {
                const files = await this.chat.redoCheckpoint(tab);
                if (files.length > 0) callbacks.notifyFileHistory('redo', files.length);
                callbacks.publishState();
                return {};
            }
            case 'createTab':
                return { intent: { type: 'createTab' } };
            case 'forkChat':
                return { intent: { type: 'forkSession', entryId: message.entryId } };
            case 'closeTab':
                return { intent: { type: 'closeTab', tabId: message.tabId } };
            case 'switchTab':
                return { intent: { type: 'switchTab', tabId: message.tabId } };
        }
        const exhaustive: never = message;
        return exhaustive;
    }
}
