import type { AgentSession, ExtensionAPI, SessionManager } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { findLastAssistantMessage, turnCompletionOutcome } from '../core/chat/chat-event-policy';
import type { PersistentGoal, PersistentGoalLimits } from '../shared/agent-protocol';
import { DEFAULT_GOAL_LIMITS, normalizeGoalLimits } from '../shared/persistent-goal';

const ENTRY = 'pi-code.persistent-goal';
const REMINDER = 'pi-code.goal-reminder';
const LIMITS_ENTRY = 'pi-code.goal-limits';
// Node turns longer delays into a 1 ms timeout. Only bound each timer, not the goal.
const MAX_TIMER_DELAY_MS = 2_147_483_647;
type GoalRun = { timer?: ReturnType<typeof setTimeout> };
export const GOAL_TOOL = 'complete_goal';

/** One per SDK session. Only an explicit user submission can arm a run, never replay. */
export class PersistentGoals {
    private current?: PersistentGoal;
    private budget: PersistentGoalLimits = DEFAULT_GOAL_LIMITS;
    private armed = false;
    // A run owns preflight and cleanup even when no timeout is configured.
    private activeRun?: GoalRun;
    private api?: ExtensionAPI;
    private needsMarker = false;
    private preflight = false;

    constructor(private readonly log: (message: string) => void) {}

    get state(): PersistentGoal | undefined { return this.current; }
    get limits(): PersistentGoalLimits { return this.budget; }
    get isArmed(): boolean { return this.armed; }

    setArmed(enabled: boolean): void {
        if (enabled && this.current) throw new Error('Clear the current goal before starting another.');
        this.armed = enabled;
    }

    setLimits(limits: PersistentGoalLimits): void {
        const budget = normalizeGoalLimits(limits);
        if (this.activeRun || !this.api || !budget) throw new Error('Cannot apply these goal limits.');
        this.api.appendEntry(LIMITS_ENTRY, budget);
        this.budget = budget;
    }
    get running(): boolean { return this.current?.status === 'running'; }
    get starting(): boolean { return this.preflight; }

    restore(branch: ReturnType<SessionManager['getBranch']>): void {
        this.current = undefined;
        this.armed = false;
        this.budget = DEFAULT_GOAL_LIMITS;
        this.hideTool();
        // Limits survive completion/clear. The one-shot switch never survives replay.
        let foundGoal = false;
        let foundLimits = false;
        for (let i = branch.length - 1; i >= 0 && !(foundGoal && foundLimits); --i) {
            const entry = branch[i];
            if (entry.type !== 'custom') continue;
            if (!foundLimits && entry.customType === LIMITS_ENTRY) {
                foundLimits = true;
                this.budget = normalizeGoalLimits(entry.data) ?? DEFAULT_GOAL_LIMITS;
            }
            if (foundGoal || entry.customType !== ENTRY) continue;
            foundGoal = true; // A clear/completion tombstone masks earlier goals.
            const data = entry.data as Partial<PersistentGoal> | null;
            if (typeof data?.text === 'string' && data.text.trim() && typeof data.thinkingLevel === 'string'
                && (data.status === 'running' || data.status === 'paused')) {
                this.current = {
                    text: data.text, thinkingLevel: data.thinkingLevel, status: 'paused',
                    continuations: typeof data.continuations === 'number' && Number.isSafeInteger(data.continuations)
                        && data.continuations >= 0 ? data.continuations : 0,
                    elapsedMs: typeof data.elapsedMs === 'number' && Number.isSafeInteger(data.elapsedMs) && data.elapsedMs >= 0
                        ? data.elapsedMs : undefined,
                    reason: data.status === 'paused' && typeof data.reason === 'string' ? data.reason : 'Restored on pause',
                };
            }
        }
    }

    register(pi: ExtensionAPI): void {
        this.api = pi;
        pi.registerTool({
            name: GOAL_TOOL, label: 'Finish persistent goal', exposure: 'model-only', defaultActive: false,
            description: 'Finish the active persistent goal. Report verified completion, or a blocker that needs the user.',
            promptGuidelines: [
                'Keep working toward the persistent goal, respecting steering, approvals and existing constraints. Before your final answer call complete_goal with completed only after verification, or blocked when you need input, approval, or cannot progress. Do not retry a blocker.',
            ],
            parameters: Type.Object({
                outcome: Type.Union([Type.Literal('completed'), Type.Literal('blocked')]),
                summary: Type.String({ minLength: 1 }),
            }),
            execute: async (_id, { outcome, summary }, signal) => {
                if (!this.running || signal?.aborted) throw new Error('No running persistent goal.');
                if (outcome === 'blocked') this.pause(summary);
                else this.clear();
                return { content: [{ type: 'text', text: 'Goal recorded. Report the result to the user now.' }], details: { outcome, summary } };
            },
        });
        pi.on('session_start', (_, ctx) => this.restore(ctx.sessionManager.getBranch()));
        pi.on('session_tree', (_, ctx) => this.restore(ctx.sessionManager.getBranch()));
        // SDK input hooks and auth can outlive an abort made before _startRun.
        pi.on('agent_start', (_, ctx) => {
            if (!this.preflight) return;
            this.preflight = false;
            if (!this.running) ctx.abort();
        });
        // The user message is now on the branch, but provider I/O has not yet started.
        pi.on('context', () => {
            if (this.needsMarker && this.running) this.save();
        });
        pi.on('agent_before_settle', (event, ctx) => {
            const goal = this.current;
            if (goal?.status !== 'running' || event.continue) return;
            const last = findLastAssistantMessage(event.context.contextMessages);
            if (ctx.signal?.aborted || event.outcome !== 'completed' || !last || turnCompletionOutcome(last) !== 'completed') {
                return this.pause('Run interrupted or failed');
            }
            if (this.budget.maxContinuations > 0 && goal.continuations >= this.budget.maxContinuations) {
                return this.pause('Continuation limit reached');
            }
            if (pi.getThinkingLevel() !== goal.thinkingLevel || !pi.getActiveTools().includes(GOAL_TOOL)) {
                return this.pause('Thinking level or tool availability changed');
            }
            this.current = { ...goal, continuations: goal.continuations + 1 };
            return {
                continue: true,
                entries: [
                    ...event.entries,
                    { type: 'custom', customType: ENTRY, data: this.current },
                    { type: 'custom_message', customType: REMINDER, display: false,
                        content: `Continue the persistent goal, respecting any later user instructions. Call complete_goal when verified or blocked. Original goal: ${goal.text}` },
                ],
            };
        });
        pi.on('agent_settled', event => this.finish(event.aborted ? 'Stopped' : 'Run ended without completion'));
        pi.on('session_shutdown', () => this.dispose());
    }

    async run(
        session: AgentSession, goal: string, previous: PersistentGoal | undefined,
        submit: () => Promise<void>, onNoRun: () => Promise<void>,
    ): Promise<void> {
        if (!this.api || session.isStreaming || session.isCompacting || this.activeRun || this.current !== previous || this.running) {
            throw new Error('The chat or goal changed before submission. Try again when idle.');
        }
        this.api.setActiveTools([...this.api.getActiveTools(), GOAL_TOOL]);
        if (!this.api.getActiveTools().includes(GOAL_TOOL)) throw new Error('The complete_goal tool is unavailable.');
        this.armed = false;
        const startedAt = Date.now();
        this.current = { text: goal, status: 'running', thinkingLevel: session.thinkingLevel, continuations: 0, startedAt };
        this.needsMarker = true;
        this.preflight = true;
        const run: GoalRun = {};
        this.activeRun = run;
        if (this.budget.minutes > 0) {
            const deadline = startedAt + this.budget.minutes * 60_000;
            const checkDeadline = () => {
                if (this.activeRun !== run) return;
                const remaining = deadline - Date.now();
                if (remaining > 0) {
                    run.timer = setTimeout(checkDeadline, Math.min(remaining, MAX_TIMER_DELAY_MS));
                    return;
                }
                this.pause('Time limit reached');
                void session.abort().catch(error => this.log(`Goal timeout abort failed: ${error}`));
            };
            checkDeadline();
        }
        try {
            await submit();
        } finally {
            // Prompt preflight may reject without ever emitting agent_settled. A new
            // run may already own the session by the time the old promise resolves.
            if (this.activeRun === run) {
                if (this.needsMarker) this.current = previous;
                this.finish('Could not start the goal');
                await onNoRun();
            }
        }
    }

    pause(reason: string): void {
        if (this.current?.status !== 'running') return;
        const { startedAt, ...goal } = this.current;
        const elapsedMs = startedAt === undefined ? undefined : Math.max(0, Date.now() - startedAt);
        this.current = { ...goal, status: 'paused', reason, elapsedMs };
        this.save();
    }

    clear(): void {
        if (!this.current) return;
        this.current = undefined;
        this.save();
    }

    private save(): void {
        this.needsMarker = false;
        try {
            this.api?.appendEntry(ENTRY, this.current ?? null);
        } catch (error) {
            // A failed session entry write must never prevent Stop, timeout or tool cleanup.
            this.log(`Could not persist goal state: ${error}`);
        }
    }

    private hideTool(): void {
        const tools = this.api?.getActiveTools();
        if (tools?.includes(GOAL_TOOL)) this.api?.setActiveTools(tools.filter(name => name !== GOAL_TOOL));
    }

    private finish(reason: string): void {
        if (!this.activeRun) return;
        this.preflight = false;
        clearTimeout(this.activeRun.timer);
        this.activeRun = undefined;
        this.pause(reason);
        this.hideTool();
    }

    dispose(): void {
        this.armed = false;
        this.preflight = false;
        clearTimeout(this.activeRun?.timer);
        this.activeRun = undefined;
        this.current = undefined;
        this.api = undefined;
    }
}
