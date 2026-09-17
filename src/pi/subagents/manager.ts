import { randomUUID } from 'node:crypto';
import { SubagentCoordinator } from './coordinator';
import type {
    ChildSessionFactory,
    ChildSessionHandle,
    SubagentCompletion,
    SubagentForegroundResult,
    SubagentManagerSnapshot,
    SubagentTerminationReason,
    SubagentUsageEvent,
} from './runtime';
import { SubagentRunError } from './runtime';
import type { ResolvedAgentSpec, SubagentRun, SubagentRunStatus } from './types';
import type { PersistedSubagentRecord } from './persistence';
import { RepeatedTurnLoopDetector, type RepeatedTurnLoopResult } from './loop-supervision';

const LOOP_STEER_COOLDOWN_MS = 2 * 60_000;

interface ActiveRun {
    controller: AbortController;
    child?: ChildSessionHandle;
    reason?: SubagentTerminationReason;
    loopDetector: RepeatedTurnLoopDetector;
    steerTail?: Promise<void>;
    /** Set once the child has been asked to finalize before its budget runs out. */
    windDownSent?: boolean;
}

/** Steering text injected one turn before the budget is spent. The child cannot
 *  see its own turn accounting, so without this it is stopped mid-tool-call and
 *  its work is lost. One turn is enough to call `complete_subagent`. */
function windDownMessage(maxTurns: number): string {
    return 'You have one turn left of your '
        + `${maxTurns}-turn budget. Stop investigating and call complete_subagent now, by itself, `
        + 'with everything you have established so far. If the task is unfinished, say so in the result '
        + 'and describe precisely what remains — a partial result is far more useful to the parent than being cut off.';
}

function loopNudgeMessage(loop: RepeatedTurnLoopResult): string {
    const tools = loop.toolNames.length > 0 ? ` (${loop.toolNames.join(' → ')})` : '';
    return `You have repeated the same tool sequence for ${loop.repeatCount} turns${tools}. `
        + 'Stop, reassess whether this is making progress, and change approach. Ask for missing evidence '
        + 'or call complete_subagent with a clearly labelled partial result instead of repeating the loop.';
}

export interface SubagentManagerOptions {
    parentSessionId: string;
    parentTabId?: string;
    resultByteLimit?: number;
    now?: () => number;
    createAgentId?: () => string;
    log?: (message: string) => void;
    /** How long terminal rows remain available to launcher subscribers. */
    terminalRetentionMs?: number;
    /** Hard cap for retained terminal rows, independent of retention time. */
    maxRetainedTerminalRuns?: number;
    restoredRecords?: readonly PersistedSubagentRecord[];
    persistRun?: (run: SubagentRun, spec: ResolvedAgentSpec) => Promise<void>;
    dismissRun?: (agentId: string) => Promise<void>;
    /**
     * Read one run back from durable storage. Terminal rows are evicted from
     * memory long before the stored record expires, so without this the
     * retention window would silently become the deadline for resuming,
     * reviewing, or cleaning up a finished child.
     */
    loadRun?: (agentId: string) => Promise<PersistedSubagentRecord | undefined>;
    maxConcurrentRuns?: number;
    onUsageEvent?: (event: SubagentUsageEvent) => void;
    onMutationEvent?: (event: {
        type: 'tool_execution_start' | 'tool_execution_end';
        agentId: string;
        toolCallId: string;
        toolName: string;
        args?: unknown;
        isError?: boolean;
        isolationPath?: string;
    }) => void;
    onBackgroundSettled?: (
        run: SubagentRun,
        result: SubagentForegroundResult | undefined,
        error: Error | undefined,
    ) => Promise<void> | void;
}

export class SubagentManager {
    private readonly runs = new Map<string, SubagentRun>();
    private readonly activeRuns = new Map<string, ActiveRun>();
    private readonly runSpecs = new Map<string, ResolvedAgentSpec>();
    private readonly listeners = new Set<(snapshot: SubagentManagerSnapshot) => void>();
    private readonly runObservers = new Map<string, (run: SubagentRun) => void>();
    private readonly inFlight = new Set<Promise<void>>();
    /** Full detached lifecycle, including parent notification delivery. */
    private readonly backgroundInFlight = new Set<Promise<void>>();
    private readonly backgroundRunIds = new Set<string>();
    private readonly backgroundDeliveryFailures: Array<{ error: unknown }> = [];
    private readonly now: () => number;
    private readonly createAgentId: () => string;
    private readonly resultByteLimit: number;
    private readonly terminalRetentionMs: number;
    private readonly maxRetainedTerminalRuns: number;
    private readonly terminalTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly maxConcurrentRuns: number;
    private parentActive = 0;
    private readonly parentQueue: Array<{
        signal: AbortSignal;
        run: () => Promise<SubagentForegroundResult>;
        resolve: (value: SubagentForegroundResult) => void;
        reject: (error: unknown) => void;
        onAbort: () => void;
    }> = [];
    private parentTabId: string;
    private persistenceTail: Promise<void> = Promise.resolve();
    private disposed = false;

    constructor(
        private readonly coordinator: SubagentCoordinator,
        private readonly factory: ChildSessionFactory,
        private readonly options: SubagentManagerOptions,
    ) {
        this.now = options.now ?? Date.now;
        this.createAgentId = options.createAgentId ?? randomUUID;
        this.resultByteLimit = options.resultByteLimit ?? 50 * 1024;
        this.terminalRetentionMs = options.terminalRetentionMs ?? 10 * 60_000;
        this.maxRetainedTerminalRuns = options.maxRetainedTerminalRuns ?? 20;
        this.maxConcurrentRuns = options.maxConcurrentRuns ?? 2;
        this.parentTabId = options.parentTabId ?? 'unbound';
        if (!Number.isInteger(this.resultByteLimit) || this.resultByteLimit < 1) {
            throw new Error('Subagent resultByteLimit must be a positive integer.');
        }
        if (!Number.isFinite(this.terminalRetentionMs) || this.terminalRetentionMs < 0) {
            throw new Error('Subagent terminalRetentionMs must be a non-negative number.');
        }
        if (!Number.isInteger(this.maxRetainedTerminalRuns) || this.maxRetainedTerminalRuns < 0) {
            throw new Error('Subagent maxRetainedTerminalRuns must be a non-negative integer.');
        }
        if (!Number.isInteger(this.maxConcurrentRuns) || this.maxConcurrentRuns < 1) {
            throw new Error('Subagent maxConcurrentRuns must be a positive integer.');
        }
        for (const record of options.restoredRecords ?? []) {
            const run = cloneRun(record.run);
            run.parentTabId = this.parentTabId;
            this.runs.set(run.agentId, run);
            this.runSpecs.set(run.agentId, cloneSpec(record.definitionSnapshot));
            if (!isActiveStatus(run.status)) this.retainTerminalRun(run);
        }
    }

    setParentTabId(tabId: string): void {
        this.parentTabId = tabId;
        for (const run of this.runs.values()) run.parentTabId = tabId;
        this.emitSnapshot();
    }

    onDidChange(listener: (snapshot: SubagentManagerSnapshot) => void): () => void {
        this.listeners.add(listener);
        listener(this.getSnapshot());
        return () => this.listeners.delete(listener);
    }

    getSnapshot(): SubagentManagerSnapshot {
        const runs = [...this.runs.values()]
            .sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0))
            .map(cloneRun);
        return {
            runs,
            activeCount: runs.filter((run) => isActiveStatus(run.status)).length,
            queuedCount: runs.filter((run) => run.status === 'queued').length,
        };
    }

    async runForeground(
        spec: ResolvedAgentSpec,
        externalSignal?: AbortSignal,
        onRunChange?: (run: SubagentRun) => void,
    ): Promise<SubagentForegroundResult> {
        if (this.disposed) throw new Error('Subagent manager is disposed.');
        const agentId = this.createAgentId();
        const run: SubagentRun = {
            agentId,
            parentSessionId: this.options.parentSessionId,
            parentTabId: this.parentTabId,
            name: spec.name,
            source: spec.source,
            task: truncateUtf8(spec.task, this.resultByteLimit).value,
            taskPreview: preview(spec.task, 200),
            status: 'queued',
            queuedAt: this.now(),
            model: { ...spec.model },
            turnCount: 0,
        };
        this.runs.set(agentId, run);
        this.runSpecs.set(agentId, cloneSpec(spec));
        this.persist(run, spec);
        this.log(`[subagent queued] agentId=${agentId} name=${spec.name} model=${spec.model.provider}/${spec.model.id}`);
        return this.launchRun(run, spec, false, externalSignal, onRunChange);
    }

    runBackground(spec: ResolvedAgentSpec): { agentId: string; model: ResolvedAgentSpec['model']; background: true } {
        if (this.disposed) throw new Error('Subagent manager is disposed.');
        const agentId = this.createAgentId();
        const run: SubagentRun = {
            agentId,
            parentSessionId: this.options.parentSessionId,
            parentTabId: this.parentTabId,
            name: spec.name,
            source: spec.source,
            task: truncateUtf8(spec.task, this.resultByteLimit).value,
            taskPreview: preview(spec.task, 200),
            status: 'queued',
            queuedAt: this.now(),
            model: { ...spec.model },
            turnCount: 0,
        };
        this.runs.set(agentId, run);
        this.runSpecs.set(agentId, cloneSpec(spec));
        this.persist(run, spec);
        this.log(`[subagent background queued] agentId=${agentId} name=${spec.name} model=${spec.model.provider}/${spec.model.id}`);
        this.backgroundRunIds.add(agentId);
        const lifecycle = this.launchRun(run, spec, false).then(
            async (result) => {
                await this.options.onBackgroundSettled?.(cloneRun(run), result, undefined);
            },
            async (error) => {
                const failure = error instanceof Error ? error : new Error(String(error));
                await this.options.onBackgroundSettled?.(cloneRun(run), undefined, failure);
            },
        ).catch((error) => {
            this.backgroundDeliveryFailures.push({ error });
            this.log(`[subagent background notification error] agentId=${agentId} error=${String(error)}`);
        }).finally(() => {
            this.backgroundRunIds.delete(agentId);
            this.backgroundInFlight.delete(lifecycle);
        });
        this.backgroundInFlight.add(lifecycle);
        void lifecycle;
        return { agentId, model: { ...spec.model }, background: true };
    }

    /**
     * Keep the parent orchestration open until every detached child has both
     * settled and delivered its result. A plain active-run count is too early:
     * notification formatting and transcript delivery happen after launchRun.
     * A parent abort is the explicit escape hatch and cancels the owned runs.
     */
    async waitForBackgroundQuiescence(signal?: AbortSignal): Promise<void> {
        if (signal?.aborted) {
            this.cancelBackgroundRuns();
            throw parentAbortError();
        }
        while (this.backgroundInFlight.size > 0) {
            const current = [...this.backgroundInFlight];
            let onAbort: (() => void) | undefined;
            const aborted = new Promise<never>((_resolve, reject) => {
                if (!signal) return;
                onAbort = () => {
                    this.cancelBackgroundRuns();
                    reject(parentAbortError());
                };
                signal.addEventListener('abort', onAbort, { once: true });
            });
            try {
                await Promise.race([
                    Promise.allSettled(current).then(() => undefined),
                    aborted,
                ]);
            } finally {
                if (onAbort) signal?.removeEventListener('abort', onAbort);
            }
        }
        if (signal?.aborted) {
            this.cancelBackgroundRuns();
            throw parentAbortError();
        }
        if (this.backgroundDeliveryFailures.length > 0) {
            const deliveryFailure = this.backgroundDeliveryFailures.shift()!.error;
            this.backgroundDeliveryFailures.length = 0;
            throw deliveryFailure instanceof Error
                ? deliveryFailure
                : new Error(`Background subagent result delivery failed: ${String(deliveryFailure)}`);
        }
    }

    /**
     * Resolve one run, pulling it back from durable storage when memory has
     * already dropped it.
     *
     * Terminal rows live `terminalRetentionMs` in memory while the stored
     * record lives for weeks. Every lifecycle action goes through here so the
     * in-memory retention window stays what it is meant to be — a memory-
     * pressure policy — instead of a deadline the parent has to plan around.
     */
    async resolveRun(agentId: string): Promise<SubagentRun | undefined> {
        const known = this.runs.get(agentId);
        if (known && this.runSpecs.has(agentId)) return cloneRun(known);
        if (!this.options.loadRun) return known ? cloneRun(known) : undefined;

        let record: PersistedSubagentRecord | undefined;
        try {
            record = await this.options.loadRun(agentId);
        } catch (error) {
            this.log(`[subagent persistence error] load agentId=${agentId} error=${String(error)}`);
            return known ? cloneRun(known) : undefined;
        }
        // A dismissed record was explicitly discarded; rehydrating it would
        // resurrect a row the user removed from the launcher.
        if (!record || record.dismissed || record.agentId !== agentId) {
            return known ? cloneRun(known) : undefined;
        }
        if (this.disposed) return known ? cloneRun(known) : undefined;
        // Racing callers: whoever got here first already adopted the record.
        const current = this.runs.get(agentId);
        if (current && this.runSpecs.has(agentId)) return cloneRun(current);

        const run = cloneRun(record.run);
        run.parentTabId = this.parentTabId;
        // An active status in a stored record cannot be true — a live run is
        // never absent from memory — so the host that owned it is gone.
        if (isActiveStatus(run.status)) {
            run.status = 'failed';
            run.currentTool = undefined;
            run.activity = 'Interrupted by extension restart';
            run.error = run.error ?? 'Subagent execution was interrupted by an extension restart.';
            run.finishedAt = run.finishedAt ?? this.now();
        }
        this.runs.set(agentId, run);
        this.runSpecs.set(agentId, cloneSpec(record.definitionSnapshot));
        // Re-arm eviction: the row is a cache entry again, not a permanent one.
        this.retainTerminalRun(run, false);
        this.log(`[subagent rehydrated] agentId=${agentId} status=${run.status}`);
        this.emitSnapshot();
        return cloneRun(run);
    }

    async resumeForeground(
        agentId: string,
        task: string,
        externalSignal?: AbortSignal,
        onRunChange?: (run: SubagentRun) => void,
    ): Promise<SubagentForegroundResult> {
        if (this.disposed) throw new Error('Subagent manager is disposed.');
        if (!this.runs.has(agentId) || !this.runSpecs.has(agentId)) await this.resolveRun(agentId);
        const run = this.runs.get(agentId);
        const previousSpec = this.runSpecs.get(agentId);
        if (!run || !previousSpec) throw new Error(`Unknown subagent id: ${agentId}.`);
        if (this.activeRuns.has(agentId)) throw new Error(`Subagent ${agentId} is already running.`);
        if (!run.transcriptPath) throw new Error(`Subagent ${agentId} has no persistent transcript to resume.`);
        if (!this.factory.resume) throw new Error('The configured child runtime does not support resume.');
        const spec = { ...cloneSpec(previousSpec), task };
        Object.assign(run, {
            task: truncateUtf8(task, this.resultByteLimit).value,
            taskPreview: preview(task, 200),
            status: 'queued' as const,
            currentTool: undefined,
            activity: 'Queued for resume',
            queuedAt: this.now(),
            queueWaitMs: undefined,
            startedAt: undefined,
            finishedAt: undefined,
            error: undefined,
            result: undefined,
            resultPreview: undefined,
            turnCount: 0,
        });
        const terminalTimer = this.terminalTimers.get(agentId);
        if (terminalTimer) clearTimeout(terminalTimer);
        this.terminalTimers.delete(agentId);
        this.runSpecs.set(agentId, spec);
        this.persist(run, spec);
        this.log(`[subagent resume queued] agentId=${agentId} model=${spec.model.provider}/${spec.model.id}`);
        return this.launchRun(run, spec, true, externalSignal, onRunChange);
    }

    async steer(agentId: string, message: string): Promise<boolean> {
        const active = this.activeRuns.get(agentId);
        if (!active?.child || !message.trim()) return false;
        await this.queueChildSteer(active, message.trim());
        const run = this.runs.get(agentId);
        if (run) this.updateRun(run, { activity: 'Parent sent steering guidance' });
        return true;
    }

    clearIsolationPath(agentId: string): boolean {
        const run = this.runs.get(agentId);
        if (!run?.isolationPath) return false;
        this.updateRun(run, { isolationPath: undefined });
        return true;
    }

    async dismiss(agentId: string): Promise<boolean> {
        const run = this.runs.get(agentId);
        if (!run || isActiveStatus(run.status)) return false;
        this.runs.delete(agentId);
        this.runSpecs.delete(agentId);
        const timer = this.terminalTimers.get(agentId);
        if (timer) clearTimeout(timer);
        this.terminalTimers.delete(agentId);
        if (this.options.dismissRun) {
            this.persistenceTail = this.persistenceTail
                .then(() => this.options.dismissRun!(agentId))
                .catch((error) => this.log(`[subagent persistence error] dismiss agentId=${agentId} error=${String(error)}`));
        }
        this.emitSnapshot();
        return true;
    }

    private async launchRun(
        run: SubagentRun,
        spec: ResolvedAgentSpec,
        resume: boolean,
        externalSignal?: AbortSignal,
        onRunChange?: (run: SubagentRun) => void,
    ): Promise<SubagentForegroundResult> {
        const agentId = run.agentId;
        const active: ActiveRun = {
            controller: new AbortController(),
            loopDetector: new RepeatedTurnLoopDetector({
                cooldownMs: LOOP_STEER_COOLDOWN_MS,
                now: this.now,
            }),
        };
        this.activeRuns.set(agentId, active);
        if (onRunChange) this.runObservers.set(agentId, onRunChange);
        const onExternalAbort = (): void => {
            active.reason = 'cancelled';
            active.controller.abort();
        };
        externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
        if (externalSignal?.aborted) onExternalAbort();
        onRunChange?.(cloneRun(run));
        this.emitSnapshot();

        const execution = this.executeRun(run, active, spec, resume);
        const settled = execution.then(() => undefined, () => undefined);
        this.inFlight.add(settled);
        try {
            return await execution;
        } finally {
            externalSignal?.removeEventListener('abort', onExternalAbort);
            this.activeRuns.delete(agentId);
            this.runObservers.delete(agentId);
            this.inFlight.delete(settled);
            await this.persistenceTail;
        }
    }

    stop(agentId: string): boolean {
        const active = this.activeRuns.get(agentId);
        if (!active) return false;
        active.reason = 'cancelled';
        active.controller.abort();
        void active.child?.abort();
        return true;
    }

    private queueChildSteer(active: ActiveRun, message: string): Promise<void> {
        const child = active.child;
        if (!child) return Promise.reject(new Error('Subagent is not accepting steering.'));
        const execute = async (): Promise<void> => {
            if (active.child !== child || active.controller.signal.aborted) return;
            await child.steer(message);
        };
        const queued = active.steerTail
            ? active.steerTail.catch(() => undefined).then(execute)
            : execute();
        active.steerTail = queued;
        const clear = (): void => {
            if (active.steerTail === queued) active.steerTail = undefined;
        };
        void queued.then(clear, clear);
        return queued;
    }

    private cancelBackgroundRuns(): void {
        for (const agentId of this.backgroundRunIds) this.stop(agentId);
    }

    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        for (const [agentId, active] of this.activeRuns) {
            active.reason = 'cancelled';
            active.controller.abort();
            void active.child?.abort();
            this.log(`[subagent cancel] agentId=${agentId} reason=manager-dispose`);
        }
        await Promise.allSettled([...this.inFlight]);
        await Promise.allSettled([...this.backgroundInFlight]);
        await this.persistenceTail;
        for (const timer of this.terminalTimers.values()) clearTimeout(timer);
        this.terminalTimers.clear();
        this.listeners.clear();
    }

    private async executeRun(
        run: SubagentRun,
        active: ActiveRun,
        spec: ResolvedAgentSpec,
        resume: boolean,
    ): Promise<SubagentForegroundResult> {
        try {
            return await this.scheduleParent(active.controller.signal, () =>
                this.coordinator.schedule(active.controller.signal, async (signal) => {
                const startedAt = this.now();
                this.updateRun(run, {
                    status: 'starting',
                    startedAt,
                    queueWaitMs: Math.max(0, startedAt - (run.queuedAt ?? startedAt)),
                    activity: 'Creating isolated child session',
                });
                let child: ChildSessionHandle | undefined;
                let childCostBaseline: number | undefined;
                let childUsageStarted = false;
                let unsubscribe: (() => void) | undefined;
                let timeout: ReturnType<typeof setTimeout> | undefined;
                try {
                    child = resume
                        ? await this.factory.resume!(spec, run.transcriptPath!, {
                            agentId: run.agentId,
                            signal,
                            // Carries the worktree the child last worked in, so the
                            // runtime reattaches to it instead of recreating it over
                            // the top of everything the child had written.
                            ...(run.isolationPath ? { isolationPath: run.isolationPath } : {}),
                        })
                        : await this.factory.create(spec, { agentId: run.agentId, signal });
                    active.child = child;
                    // Cancellation can land while the async factory is creating
                    // the child, before active.child was available to stop().
                    // Honour it immediately so a parent abort cannot strand a
                    // newly-created background session behind the barrier.
                    if (signal.aborted) {
                        void child.abort();
                        throw this.abortFailure(active, run);
                    }
                    childCostBaseline = child.getSessionCost?.();
                    childUsageStarted = true;
                    this.emitUsage({
                        type: 'started',
                        agentId: run.agentId,
                        model: { ...child.model },
                        ...(childCostBaseline !== undefined
                            ? { sessionCost: childCostBaseline }
                            : {}),
                        at: this.now(),
                    });
                    this.updateRun(run, {
                        status: 'running',
                        model: { ...child.model },
                        ...(child.transcriptPath ? { transcriptPath: child.transcriptPath } : {}),
                        ...(child.isolationPath ? { isolationPath: child.isolationPath } : {}),
                        activity: 'Processing delegated task',
                    });
                    unsubscribe = child.subscribe((event) => {
                        switch (event.type) {
                            case 'provider-waiting':
                                this.updateRun(run, {
                                    status: 'running',
                                    currentTool: undefined,
                                    activity: `Waiting for provider response from ${child!.model.provider}/${child!.model.id}`,
                                });
                                break;
                            case 'turn-ended': {
                                const turnCount = run.turnCount + 1;
                                const loop = active.loopDetector.endTurn(event.hasToolCalls !== false);
                                this.updateRun(run, {
                                    turnCount,
                                    status: 'running',
                                    currentTool: undefined,
                                    activity: `Completed turn ${turnCount}`,
                                });
                                if (
                                    !child?.getCompletion()
                                    && !active.windDownSent
                                    && spec.maxTurns - run.turnCount === 1
                                    && event.hasToolCalls !== false
                                    && !signal.aborted
                                ) {
                                    active.windDownSent = true;
                                    this.log(`[subagent wind-down] agentId=${run.agentId} turn=${run.turnCount}/${spec.maxTurns}`);
                                    this.updateRun(run, { activity: 'One turn left; asked the child to finalize' });
                                    void this.queueChildSteer(active, windDownMessage(spec.maxTurns)).catch((error) => this.log(
                                        `[subagent wind-down failed] agentId=${run.agentId} error=${String(error)}`,
                                    ));
                                }
                                if (
                                    loop
                                    && !child?.getCompletion()
                                    && !active.windDownSent
                                    && !signal.aborted
                                ) {
                                    this.log(
                                        `[subagent loop nudge] agentId=${run.agentId} repeats=${loop.repeatCount} `
                                        + `tools=${loop.toolNames.join(',')}`,
                                    );
                                    this.updateRun(run, { activity: 'Repeated tool loop detected; asked the child to change approach' });
                                    void this.queueChildSteer(active, loopNudgeMessage(loop)).catch((error) => this.log(
                                        `[subagent loop nudge failed] agentId=${run.agentId} error=${String(error)}`,
                                    ));
                                }
                                if (
                                    !child?.getCompletion()
                                    && run.turnCount >= spec.maxTurns
                                    && event.hasToolCalls !== false
                                    && !signal.aborted
                                ) {
                                    active.reason = 'max-turns';
                                    active.controller.abort();
                                    void child?.abort();
                                }
                                break;
                            }
                            case 'tool-started':
                                active.loopDetector.recordTool(event.toolName, event.args);
                                this.options.onMutationEvent?.({
                                    type: 'tool_execution_start',
                                    agentId: run.agentId,
                                    toolCallId: namespaceChildToolCallId(run.agentId, event.toolCallId),
                                    toolName: event.toolName,
                                    ...(event.args !== undefined ? { args: event.args } : {}),
                                    ...(run.isolationPath ? { isolationPath: run.isolationPath } : {}),
                                });
                                this.updateRun(run, {
                                    status: 'running',
                                    currentTool: event.toolName,
                                    activity: `Running ${event.toolName}`,
                                });
                                break;
                            case 'tool-ended':
                                this.options.onMutationEvent?.({
                                    type: 'tool_execution_end',
                                    agentId: run.agentId,
                                    toolCallId: namespaceChildToolCallId(run.agentId, event.toolCallId),
                                    toolName: event.toolName,
                                    isError: event.isError,
                                    ...(event.args !== undefined ? { args: event.args } : {}),
                                    ...(run.isolationPath ? { isolationPath: run.isolationPath } : {}),
                                });
                                this.updateRun(run, {
                                    status: 'running',
                                    currentTool: undefined,
                                    activity: event.isError ? `${event.toolName} failed` : `${event.toolName} completed`,
                                });
                                break;
                            case 'retrying':
                                this.updateRun(run, {
                                    status: 'retrying',
                                    currentTool: undefined,
                                    activity: `Retrying provider request (attempt ${event.attempt}/${event.maxAttempts})`
                                        + (event.error ? `: ${event.error}` : ''),
                                });
                                break;
                            case 'retry-finished':
                                this.updateRun(run, {
                                    status: 'running',
                                    currentTool: undefined,
                                    activity: event.success
                                        ? `Provider retry succeeded on attempt ${event.attempt}`
                                        : `Provider retry failed after attempt ${event.attempt}`
                                            + (event.finalError ? `: ${event.finalError}` : ''),
                                });
                                break;
                            case 'permission-wait':
                                this.updateRun(run, {
                                    status: 'waiting_for_permission',
                                    currentTool: event.toolName,
                                    activity: `Waiting for permission: ${event.toolName}`,
                                });
                                break;
                            case 'completion':
                                this.updateRun(run, {
                                    status: 'running',
                                    currentTool: 'complete_subagent',
                                    activity: 'Finalizing result',
                                });
                                break;
                        }
                    });
                    timeout = setTimeout(() => {
                        active.reason = 'timeout';
                        active.controller.abort();
                        void child?.abort();
                    }, spec.timeoutMinutes * 60_000);

                    await child.prompt(spec.task);
                    // Read the completion before honouring the abort: a child that
                    // called complete_subagent on its final turn has already
                    // delivered, and the wind-down/budget abort can land in the same
                    // tick. Failing that run would discard a finished result.
                    let completion = child.getCompletion();
                    if (!completion && signal.aborted) throw this.abortFailure(active, run);
                    const finalProviderError = child.getFinalProviderError?.();
                    if (!completion && finalProviderError?.trim()) {
                        throw new SubagentRunError(
                            'runtime-error',
                            `Subagent provider request failed: ${finalProviderError}`,
                            run.agentId,
                            child.getLastAssistantText(),
                        );
                    }
                    let recoveredPlainText = false;
                    if (!completion) {
                        if (run.turnCount >= spec.maxTurns) {
                            const finalText = child.getLastAssistantText()?.trim();
                            if (!finalText) {
                                active.reason = 'max-turns';
                                throw this.abortFailure(active, run);
                            }
                            completion = { result: finalText };
                            recoveredPlainText = true;
                        } else {
                            this.updateRun(run, {
                                status: 'running',
                                currentTool: undefined,
                                activity: 'Requesting structured completion',
                            });
                            await child.prompt(
                                'Your previous response did not call complete_subagent. ' +
                                'Call complete_subagent now, by itself, with the complete final result. Do not call any other tool.',
                            );
                            completion = child.getCompletion();
                            if (!completion && signal.aborted) throw this.abortFailure(active, run);
                            const recoveryProviderError = child.getFinalProviderError?.();
                            if (!completion && recoveryProviderError?.trim()) {
                                throw new SubagentRunError(
                                    'runtime-error',
                                    `Subagent provider request failed: ${recoveryProviderError}`,
                                    run.agentId,
                                    child.getLastAssistantText(),
                                );
                            }
                        }
                    }
                    if (!completion?.result.trim()) {
                        throw new SubagentRunError(
                            'incomplete',
                            'Subagent did not call complete_subagent with a non-empty result after one recovery turn.',
                            run.agentId,
                            child.getLastAssistantText(),
                        );
                    }
                    const bounded = truncateUtf8(completion.result, this.resultByteLimit);
                    const result: SubagentForegroundResult = {
                        agentId: run.agentId,
                        result: bounded.value,
                        ...(completion.summary ? { summary: completion.summary } : {}),
                        ...(completion.artifacts ? { artifacts: completion.artifacts.map((artifact) => ({ ...artifact })) } : {}),
                        model: { ...child.model },
                        turnCount: run.turnCount,
                        truncated: bounded.truncated,
                        // Carried out to the caller so the parent learns the
                        // worktree exists; without it the preserved checkout is
                        // invisible to everything except the launcher.
                        ...(run.isolationPath ? { isolationPath: run.isolationPath } : {}),
                    };
                    this.updateRun(run, {
                        status: 'completed',
                        currentTool: undefined,
                        activity: recoveredPlainText
                            ? 'Completed (final text recovered)'
                            : bounded.truncated ? 'Completed (result truncated)' : 'Completed',
                        finishedAt: this.now(),
                        result: result.result,
                        resultPreview: preview(result.result, 500),
                    });
                    this.log(
                        `[subagent end] agentId=${run.agentId} status=completed turns=${run.turnCount} ` +
                        `model=${child.model.provider}/${child.model.id} recoveredPlainText=${recoveredPlainText}`,
                    );
                    return result;
                } finally {
                    if (timeout) clearTimeout(timeout);
                    unsubscribe?.();
                    if (child && childUsageStarted) {
                        const finalCost = child.getSessionCost?.();
                        const cost = sessionCostDelta(childCostBaseline, finalCost);
                        this.emitUsage({
                            type: 'ended',
                            agentId: run.agentId,
                            model: { ...child.model },
                            ...(cost !== undefined ? { cost } : {}),
                            at: this.now(),
                        });
                    }
                    await child?.dispose();
                    active.child = undefined;
                }
            }));
        } catch (error) {
            const failure = normalizeFailure(error, active, run);
            const status: SubagentRunStatus = failure.reason === 'cancelled' ? 'cancelled' : 'failed';
            this.updateRun(run, {
                status,
                currentTool: undefined,
                activity: status === 'cancelled' ? 'Cancelled' : 'Failed',
                finishedAt: this.now(),
                error: failure.message,
            });
            this.log(`[subagent end] agentId=${run.agentId} status=${status} reason=${failure.reason} error=${failure.message}`);
            throw failure;
        }
    }

    private scheduleParent(
        signal: AbortSignal,
        operation: () => Promise<SubagentForegroundResult>,
    ): Promise<SubagentForegroundResult> {
        if (signal.aborted) return Promise.reject(abortError());
        return new Promise<SubagentForegroundResult>((resolve, reject) => {
            const entry = {
                signal,
                run: operation,
                resolve,
                reject,
                onAbort: () => {
                    const index = this.parentQueue.indexOf(entry);
                    if (index >= 0) this.parentQueue.splice(index, 1);
                    reject(abortError());
                },
            };
            signal.addEventListener('abort', entry.onAbort, { once: true });
            this.parentQueue.push(entry);
            this.pumpParentQueue();
        });
    }

    private pumpParentQueue(): void {
        while (this.parentActive < this.maxConcurrentRuns && this.parentQueue.length > 0) {
            const entry = this.parentQueue.shift()!;
            entry.signal.removeEventListener('abort', entry.onAbort);
            if (entry.signal.aborted) {
                entry.reject(abortError());
                continue;
            }
            this.parentActive += 1;
            void entry.run().then(entry.resolve, entry.reject).finally(() => {
                this.parentActive -= 1;
                this.pumpParentQueue();
            });
        }
    }

    private abortFailure(active: ActiveRun, run: SubagentRun): SubagentRunError {
        const reason = active.reason ?? 'cancelled';
        const message = reason === 'timeout'
            ? 'Subagent exceeded its execution timeout.'
            : reason === 'max-turns'
                ? 'Subagent exceeded its maximum turn count.'
                : 'Subagent run was cancelled.';
        return new SubagentRunError(reason, message, run.agentId, active.child?.getLastAssistantText());
    }

    private updateRun(run: SubagentRun, patch: Partial<SubagentRun>): void {
        Object.assign(run, patch);
        this.runObservers.get(run.agentId)?.(cloneRun(run));
        const spec = this.runSpecs.get(run.agentId);
        if (spec) this.persist(run, spec);
        if (!isActiveStatus(run.status)) this.retainTerminalRun(run);
        this.emitSnapshot();
    }

    /**
     * @param enforceCap Skipped for a row pulled back from storage: the sweep
     * orders by `finishedAt`, so an older run would sort past the cap and be
     * evicted again by the very call that fetched it.
     */
    private retainTerminalRun(run: SubagentRun, enforceCap = true): void {
        const previous = this.terminalTimers.get(run.agentId);
        if (previous) clearTimeout(previous);
        const timer = setTimeout(() => {
            this.terminalTimers.delete(run.agentId);
            if (this.runs.get(run.agentId) === run && !isActiveStatus(run.status)) {
                this.runs.delete(run.agentId);
                this.emitSnapshot();
            }
        }, this.terminalRetentionMs);
        timer.unref?.();
        this.terminalTimers.set(run.agentId, timer);
        if (!enforceCap) return;

        const terminal = [...this.runs.values()]
            .filter((candidate) => !isActiveStatus(candidate.status))
            .sort((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0));
        for (const expired of terminal.slice(this.maxRetainedTerminalRuns)) {
            this.runs.delete(expired.agentId);
            const expiredTimer = this.terminalTimers.get(expired.agentId);
            if (expiredTimer) clearTimeout(expiredTimer);
            this.terminalTimers.delete(expired.agentId);
        }
    }

    private persist(run: SubagentRun, spec: ResolvedAgentSpec): void {
        if (!this.options.persistRun) return;
        const runSnapshot = cloneRun(run);
        const specSnapshot = cloneSpec(spec);
        this.persistenceTail = this.persistenceTail
            .then(() => this.options.persistRun!(runSnapshot, specSnapshot))
            .catch((error) => this.log(
                `[subagent persistence error] agentId=${run.agentId} error=${error instanceof Error ? error.message : String(error)}`,
            ));
    }

    private emitSnapshot(): void {
        if (this.listeners.size === 0) return;
        const snapshot = this.getSnapshot();
        for (const listener of this.listeners) {
            try { listener(snapshot); } catch { /* listener isolation */ }
        }
    }

    private emitUsage(event: SubagentUsageEvent): void {
        try {
            this.options.onUsageEvent?.(event);
        } catch (error) {
            this.log(`[subagent usage listener error] agentId=${event.agentId} error=${String(error)}`);
        }
    }

    private log(message: string): void {
        this.options.log?.(message);
    }
}

export function namespaceChildToolCallId(agentId: string, toolCallId: string): string {
    return `${agentId}:${toolCallId}`;
}

function sessionCostDelta(before: number | undefined, after: number | undefined): number | undefined {
    if (before === undefined || after === undefined || after < before) return undefined;
    if (!Number.isFinite(before) || !Number.isFinite(after)) return undefined;
    const delta = after - before;
    if (delta <= 0) return undefined;
    return Math.round(delta * 1_000_000_000_000) / 1_000_000_000_000;
}

function abortError(): Error {
    const error = new Error('Subagent queue entry was cancelled.');
    error.name = 'AbortError';
    return error;
}

function parentAbortError(): Error {
    const error = new Error('Parent orchestration was stopped while background subagents were active.');
    error.name = 'AbortError';
    return error;
}

function normalizeFailure(error: unknown, active: ActiveRun, run: SubagentRun): SubagentRunError {
    if (error instanceof SubagentRunError) return error;
    if (active.reason) {
        const message = active.reason === 'timeout'
            ? 'Subagent exceeded its execution timeout.'
            : active.reason === 'max-turns'
                ? 'Subagent exceeded its maximum turn count.'
                : 'Subagent run was cancelled.';
        return new SubagentRunError(active.reason, message, run.agentId, active.child?.getLastAssistantText());
    }
    if (error instanceof Error && error.name === 'AbortError') {
        return new SubagentRunError('cancelled', error.message, run.agentId, active.child?.getLastAssistantText());
    }
    return new SubagentRunError(
        'runtime-error',
        error instanceof Error ? error.message : String(error),
        run.agentId,
        active.child?.getLastAssistantText(),
    );
}

function isActiveStatus(status: SubagentRunStatus): boolean {
    return status === 'queued' || status === 'starting' || status === 'running' ||
        status === 'waiting_for_permission' || status === 'retrying';
}

function cloneRun(run: SubagentRun): SubagentRun {
    return {
        ...run,
        ...(run.model ? { model: { ...run.model } } : {}),
    };
}

function cloneSpec(spec: ResolvedAgentSpec): ResolvedAgentSpec {
    return JSON.parse(JSON.stringify(spec)) as ResolvedAgentSpec;
}

function preview(value: string, maximum: number): string {
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length <= maximum ? normalized : `${normalized.slice(0, maximum - 1)}…`;
}

function truncateUtf8(value: string, maximumBytes: number): { value: string; truncated: boolean } {
    const bytes = Buffer.byteLength(value, 'utf8');
    if (bytes <= maximumBytes) return { value, truncated: false };
    const suffix = '\n\n[Subagent result truncated by Pi Code.]';
    const suffixBytes = Buffer.byteLength(suffix, 'utf8');
    if (suffixBytes >= maximumBytes) {
        return { value: utf8Prefix(suffix, maximumBytes), truncated: true };
    }
    return {
        value: `${utf8Prefix(value, maximumBytes - suffixBytes)}${suffix}`,
        truncated: true,
    };
}

function utf8Prefix(value: string, maximumBytes: number): string {
    let low = 0;
    let high = value.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (Buffer.byteLength(value.slice(0, middle), 'utf8') <= maximumBytes) low = middle;
        else high = middle - 1;
    }
    let result = value.slice(0, low);
    const finalCode = result.charCodeAt(result.length - 1);
    if (finalCode >= 0xD800 && finalCode <= 0xDBFF) result = result.slice(0, -1);
    return result;
}
