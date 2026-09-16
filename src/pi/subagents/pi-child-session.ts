import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
    AgentSession,
    AgentSessionEvent,
    ModelRuntime,
    SessionManager,
} from '@earendil-works/pi-coding-agent';
import { createCompleteSubagentTool } from './completion-tool';
import { formatModelRef } from './model-ref';
import type {
    ChildSessionEvent,
    ChildSessionFactory,
    ChildSessionHandle,
    SubagentCompletion,
} from './runtime';
import type { AvailableModel, ResolvedAgentSpec } from './types';
import type { WriteExecutionLease, WriteIsolationManager } from './write-isolation';
import type { ChildToolFactoryRegistry } from './child-tools';
import type { SessionLockHandle, SessionLockPort } from '../../core/ports/session-platform';
import { acquireSessionLock } from '../../core/session/session-lock-recovery';

export const CHILD_SAFE_TOOLS = ['read', 'grep', 'find', 'ls', 'edit', 'write'] as const;
export const READ_ONLY_CHILD_TOOLS = CHILD_SAFE_TOOLS.slice(0, 4);
const CHILD_SAFE_TOOL_SET = new Set<string>(CHILD_SAFE_TOOLS);
const DISPLAY_ERROR_LIMIT = 200;

/**
 * Shell access for children is a separate capability grant, not part of the
 * child-safe baseline. Worktree isolation bounds a child's *edits*, not what a
 * shell can reach, so `bash` in a child is effectively the parent's own trust
 * level minus the parent's review step. It is opt-in per host and defaults off.
 */
export const CHILD_BASH_TOOL = 'bash';

export interface PiChildSessionFactoryOptions {
    cwd: string;
    workspaceTrusted: boolean;
    modelRuntime: ModelRuntime;
    transcriptDirectory?: string;
    parentSessionPath?: string;
    writeIsolation?: WriteIsolationManager;
    childToolFactories?: ChildToolFactoryRegistry;
    sessionLocks?: SessionLockPort;
    /** Grants children the `bash` tool. See {@link CHILD_BASH_TOOL}. */
    allowBash?: boolean;
    log?: (message: string) => void;
}

export class PiChildSessionFactory implements ChildSessionFactory {
    constructor(private readonly options: PiChildSessionFactoryOptions) {
        if (options.transcriptDirectory && !options.sessionLocks) {
            throw new Error('Persistent child sessions require writable-session locking.');
        }
    }

    async create(spec: ResolvedAgentSpec, context: { agentId: string; signal: AbortSignal }): Promise<ChildSessionHandle> {
        const lease = this.options.writeIsolation
            ? await this.options.writeIsolation.prepare(this.options.cwd, context.agentId, spec)
            : { cwd: this.options.cwd, release: async () => {} };
        const { SessionManager } = await import('@earendil-works/pi-coding-agent');
        let sessionLock: SessionLockHandle | undefined;
        try {
            let sessionManager: SessionManager;
            if (this.options.transcriptDirectory) {
                await fs.mkdir(this.options.transcriptDirectory, { recursive: true });
                sessionManager = SessionManager.create(lease.cwd, this.options.transcriptDirectory, {
                    id: context.agentId,
                    ...(this.options.parentSessionPath ? { parentSession: this.options.parentSessionPath } : {}),
                });
                const transcriptPath = sessionManager.getSessionFile();
                if (!transcriptPath) {
                    throw new Error('Persistent child session did not provide a transcript path.');
                }
                sessionLock = await this._acquireTranscriptLock(transcriptPath);
            } else {
                sessionManager = SessionManager.inMemory(lease.cwd, { id: context.agentId });
            }
            const handle = await this.createWithSessionManager(
                spec,
                context,
                sessionManager,
                lease,
                sessionLock,
            );
            sessionLock = undefined;
            return handle;
        } catch (error) {
            await sessionLock?.release().catch(() => undefined);
            await lease.release();
            throw error;
        }
    }

    async resume(
        spec: ResolvedAgentSpec,
        transcriptPath: string,
        context: { agentId: string; signal: AbortSignal; isolationPath?: string },
    ): Promise<ChildSessionHandle> {
        if (!this.options.transcriptDirectory || !isWithin(this.options.transcriptDirectory, transcriptPath)) {
            throw new Error('Subagent transcript is outside the configured child-session storage boundary.');
        }
        const { SessionManager } = await import('@earendil-works/pi-coding-agent');
        await fs.access(transcriptPath);
        // A recorded worktree is reattached, never recreated: `prepare` opens its
        // create path with `fs.rm`. Without a recorded path the child either was
        // never isolated or had its worktree cleaned up, so a fresh one is right —
        // the conversation is what resume reuses, the checkout is only where it works.
        const lease = this.options.writeIsolation
            ? await this.options.writeIsolation.prepare(this.options.cwd, context.agentId, spec, {
                ...(context.isolationPath ? { reattachWorktreePath: context.isolationPath } : {}),
            })
            : { cwd: this.options.cwd, release: async () => {} };
        let sessionLock: SessionLockHandle | undefined;
        try {
            sessionLock = await this._acquireTranscriptLock(transcriptPath);
            const sessionManager = SessionManager.open(
                transcriptPath,
                this.options.transcriptDirectory,
                lease.cwd,
            );
            const handle = await this.createWithSessionManager(
                spec,
                context,
                sessionManager,
                lease,
                sessionLock,
            );
            sessionLock = undefined;
            return handle;
        } catch (error) {
            await sessionLock?.release().catch(() => undefined);
            await lease.release();
            throw error;
        }
    }

    /** Child transcripts survive their parent, so abandoned locks must be reclaimable too. */
    private _acquireTranscriptLock(transcriptPath: string): Promise<SessionLockHandle> {
        return acquireSessionLock(
            this.options.sessionLocks!,
            transcriptPath,
            this.options.log,
        );
    }

    private async createWithSessionManager(
        spec: ResolvedAgentSpec,
        context: { agentId: string; signal: AbortSignal },
        sessionManager: SessionManager,
        lease: WriteExecutionLease,
        sessionLock?: SessionLockHandle,
    ): Promise<ChildSessionHandle> {
        const contributedToolNames = new Set(this.options.childToolFactories?.listNames() ?? []);
        const unsafeTools = spec.tools.filter((tool) => !CHILD_SAFE_TOOL_SET.has(tool)
            && !contributedToolNames.has(tool)
            && !(this.options.allowBash && tool === CHILD_BASH_TOOL));
        if (unsafeTools.length > 0) {
            throw new Error(`Unsupported child tools: ${unsafeTools.join(', ')}.`);
        }

        const model = this.options.modelRuntime.getModel(spec.model.provider, spec.model.id);
        if (!model) {
            throw new Error(`Subagent model ${formatModelRef(spec.model)} is unavailable; no fallback was applied.`);
        }
        if (!this.options.modelRuntime.hasConfiguredAuth(spec.model.provider)) {
            throw new Error(`Authentication is not configured for subagent model ${formatModelRef(spec.model)}; no fallback was applied.`);
        }

        const {
            createAgentSession,
            DefaultResourceLoader,
            getAgentDir,
            SettingsManager,
        } = await import('@earendil-works/pi-coding-agent');
        const agentDir = getAgentDir();
        const settingsManager = SettingsManager.inMemory({}, { projectTrusted: this.options.workspaceTrusted });
        const resourceLoader = new DefaultResourceLoader({
            cwd: lease.cwd,
            agentDir,
            settingsManager,
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: !this.options.workspaceTrusted,
            appendSystemPrompt: [buildChildSystemInstructions(spec)],
        });
        await resourceLoader.reload();

        let completion: SubagentCompletion | undefined;
        let lastAssistantText: string | undefined;
        let finalProviderError: string | undefined;
        const listeners = new Set<(event: ChildSessionEvent) => void>();
        const emit = (event: ChildSessionEvent): void => {
            for (const listener of listeners) {
                try { listener(event); } catch { /* listener isolation */ }
            }
        };
        const contributedTools = await this.options.childToolFactories?.createTools(spec.tools, {
            agentId: context.agentId,
            cwd: lease.cwd,
            signal: context.signal,
            spec,
        }) ?? [];
        const completionTool = createCompleteSubagentTool({
            onComplete(value) {
                completion = cloneCompletion(value);
                emit({ type: 'completion', completion: cloneCompletion(value) });
            },
        });

        let session: AgentSession | undefined;
        try {
            ({ session } = await createAgentSession({
                cwd: lease.cwd,
                model,
                thinkingLevel: spec.thinkingLevel as any,
                modelRuntime: this.options.modelRuntime,
                sessionManager,
                settingsManager,
                resourceLoader,
                tools: [...spec.tools, 'complete_subagent'],
                customTools: [completionTool as any, ...contributedTools as any[]],
            }));
            const unsubscribe = session.subscribe((event) => {
                if (event.type === 'turn_start') finalProviderError = undefined;
                if (event.type === 'turn_end') {
                    finalProviderError = extractAssistantProviderError((event as any).message);
                }
                const mapped = mapSessionEvent(event);
                if (!mapped) return;
                if (mapped.type === 'turn-ended' && mapped.assistantText) lastAssistantText = mapped.assistantText;
                emit(mapped);
            });
            const abortFromSignal = (): void => { void session!.abort(); };
            context.signal.addEventListener('abort', abortFromSignal, { once: true });
            if (context.signal.aborted) abortFromSignal();

            this.options.log?.(
                `[subagent child created] agentId=${context.agentId} sessionId=${session.sessionId} ` +
                `model=${formatModelRef(spec.model)} tools=${spec.tools.join(',') || '(none)'}`,
            );
            return new PiChildSessionHandle(
                session,
                sessionManager.getSessionFile(),
                lease.isolationPath,
                { provider: spec.model.provider, id: spec.model.id, name: spec.model.name },
                listeners,
                () => completion ? cloneCompletion(completion) : undefined,
                () => lastAssistantText,
                () => finalProviderError,
                async () => {
                    let firstError: unknown;
                    context.signal.removeEventListener('abort', abortFromSignal);
                    try { unsubscribe(); } catch (error) { firstError ??= error; }
                    try { session!.dispose(); } catch (error) { firstError ??= error; }
                    try { await sessionLock?.release(); } catch (error) { firstError ??= error; }
                    try { await lease.release(); } catch (error) { firstError ??= error; }
                    if (firstError !== undefined) throw firstError;
                },
            );
        } catch (error) {
            try { session?.dispose(); } catch { /* preserve the creation failure */ }
            throw error;
        }
    }
}

class PiChildSessionHandle implements ChildSessionHandle {
    constructor(
        private readonly session: AgentSession,
        readonly transcriptPath: string | undefined,
        readonly isolationPath: string | undefined,
        readonly model: AvailableModel,
        private readonly listeners: Set<(event: ChildSessionEvent) => void>,
        private readonly completion: () => SubagentCompletion | undefined,
        private readonly lastAssistantText: () => string | undefined,
        private readonly finalProviderError: () => string | undefined,
        private readonly cleanup: () => Promise<void>,
    ) {}
    private disposePromise: Promise<void> | undefined;

    get sessionId(): string {
        return this.session.sessionId;
    }

    subscribe(listener: (event: ChildSessionEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async prompt(text: string): Promise<void> {
        await this.session.prompt(text, { expandPromptTemplates: false });
    }

    async steer(text: string): Promise<void> {
        await this.session.steer(text);
    }

    async abort(): Promise<void> {
        await this.session.abort();
    }

    dispose(): Promise<void> {
        this.disposePromise ??= (async () => {
            this.listeners.clear();
            await this.cleanup();
        })();
        return this.disposePromise;
    }

    getCompletion(): SubagentCompletion | undefined {
        return this.completion();
    }

    getLastAssistantText(): string | undefined {
        return this.lastAssistantText();
    }

    getFinalProviderError(): string | undefined {
        return this.finalProviderError();
    }

    getSessionCost(): number | undefined {
        const cost = this.session.getSessionStats?.().cost;
        return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0
            ? cost
            : undefined;
    }
}

function mapSessionEvent(event: AgentSessionEvent): ChildSessionEvent | undefined {
    switch (event.type) {
        case 'turn_start':
            return { type: 'provider-waiting' };
        case 'turn_end': {
            const message = (event as any).message;
            return {
                type: 'turn-ended',
                assistantText: extractAssistantText(message),
                hasToolCalls: hasAssistantToolCalls(message),
            };
        }
        case 'tool_execution_start':
            return {
                type: 'tool-started',
                toolName: String((event as any).toolName ?? '?'),
                toolCallId: String((event as any).toolCallId ?? ''),
                args: (event as any).args,
            };
        case 'tool_execution_end':
            return {
                type: 'tool-ended',
                toolName: String((event as any).toolName ?? '?'),
                toolCallId: String((event as any).toolCallId ?? ''),
                isError: Boolean((event as any).isError),
                args: (event as any).args,
            };
        case 'auto_retry_start':
            return {
                type: 'retrying',
                attempt: event.attempt,
                maxAttempts: event.maxAttempts,
                delayMs: event.delayMs,
                error: boundDisplayError(event.errorMessage),
            };
        case 'auto_retry_end':
            return {
                type: 'retry-finished',
                success: event.success,
                attempt: event.attempt,
                ...(event.finalError ? { finalError: boundDisplayError(event.finalError) } : {}),
            };
        default:
            return undefined;
    }
}

function extractAssistantProviderError(message: any): string | undefined {
    return message?.role === 'assistant'
        && message.stopReason === 'error'
        && typeof message.errorMessage === 'string'
        ? message.errorMessage
        : undefined;
}

function boundDisplayError(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (!normalized) return undefined;
    return normalized.length <= DISPLAY_ERROR_LIMIT
        ? normalized
        : `${normalized.slice(0, DISPLAY_ERROR_LIMIT - 1)}…`;
}

function extractAssistantText(message: any): string | undefined {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) return undefined;
    const text = message.content
        .filter((part: any) => part?.type === 'text' && typeof part.text === 'string')
        .map((part: any) => part.text)
        .join('\n')
        .trim();
    return text || undefined;
}

function hasAssistantToolCalls(message: any): boolean {
    return message?.role === 'assistant' && Array.isArray(message.content)
        && message.content.some((part: any) => part?.type === 'toolCall' || part?.type === 'tool_call');
}

function buildChildSystemInstructions(spec: ResolvedAgentSpec): string {
    return [
        '<subagent-instructions>',
        'You are an isolated child agent working on one delegated task.',
        'The parent conversation is not available. Use only the task and workspace evidence provided here.',
        spec.tools.some((tool) => tool === 'edit' || tool === 'write')
            ? `Write access is enabled with ${spec.isolation} isolation. Modify only files required by the delegated task.`
            : 'This child is read-only. Do not attempt to modify files or repository state.',
        `You have a budget of ${spec.maxTurns} turns. One turn is one of your responses together with every tool call it `
        + 'makes, so each file you read or edit spends a turn. Plan the work to fit, and call complete_subagent before the '
        + 'budget runs out — a partial result you deliver yourself is far more useful than being stopped mid-task.',
        'When finished, call complete_subagent exactly once and by itself. Put the complete parent-facing answer in result.',
        spec.instructions ? `\nSpecialized instructions:\n${spec.instructions}` : '',
        '</subagent-instructions>',
    ].filter(Boolean).join('\n');
}

function isWithin(root: string, candidate: string): boolean {
    const relative = path.relative(path.resolve(root), path.resolve(candidate));
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function cloneCompletion(completion: SubagentCompletion): SubagentCompletion {
    return {
        result: completion.result,
        ...(completion.summary ? { summary: completion.summary } : {}),
        ...(completion.artifacts ? { artifacts: completion.artifacts.map((artifact) => ({ ...artifact })) } : {}),
    };
}
