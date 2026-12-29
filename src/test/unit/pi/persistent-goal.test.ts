import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fauxAssistantMessage as reply, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { PiSessionManager } from '../../../pi/session';
import { DEFAULT_GOAL_LIMITS } from '../../../shared/persistent-goal';

// Run the actual SDK settlement loop against scripted provider responses, never a live account.
async function setup(input?: () => Promise<{ action: 'handled' | 'continue' }>, followUp = false) {
    const cwd = await mkdtemp(join(tmpdir(), 'pi-goal-'));
    const log = vi.fn();
    const manager = new PiSessionManager({ appendLine: log });
    after.push(async () => { await manager.dispose(); await rm(cwd, { force: true, recursive: true }); });
    const provider = fauxProvider({ provider: 'openai', models: [{ id: 'gpt-test', reasoning: true }] });
    const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null,
        modelsStorePath: join(cwd, 'models'), refreshOnCreate: false, allowModelNetwork: false });
    modelRuntime.registerNativeProvider(provider.provider);
    await modelRuntime.setRuntimeApiKey('openai', 'offline-test');
    const settingsManager = SettingsManager.inMemory({ cacheWarming: 'off', retry: { enabled: false } });
    const sessionManager = SessionManager.inMemory(cwd);
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager,
        noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        extensionFactories: [pi => {
            (manager as any)._goals.register(pi);
            if (input) pi.on('input', input);
            if (followUp) pi.on('agent_end', () => {
                if (!followUp) return;
                followUp = false;
                pi.sendMessage({ customType: 'test-follow-up', content: 'Review pending work.', display: false }, { deliverAs: 'followUp' });
            });
        }],
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({ cwd, agentDir: cwd, modelRuntime, model: provider.getModel(),
        sessionManager, settingsManager, resourceLoader, noTools: 'builtin' });
    await (manager as any)._runtime.start(async () => ({ session, sessionManager }));
    await session.bindExtensions({});
    return { manager, session, provider, sessionManager, log };
}
const after: (() => Promise<void>)[] = [];
afterEach(async () => {
    vi.useRealTimers();
    while (after.length) await after.pop()!();
});

const complete = () => reply(fauxToolCall('complete_goal', { outcome: 'completed', summary: 'Test passed' }));

describe('Persistent goal with the Pi SDK', () => {
    it('identifies direct and goal previews before the SDK publishes the user message, but not for handled input', async () => {
        let handled = true;
        const { manager, session, provider } = await setup(async () => ({ action: handled ? 'handled' : 'continue' }));
        const events: string[] = [];
        session.subscribe(event => {
            if (event.type === 'message_end' && event.message.role === 'user') events.push('user');
        });
        provider.setResponses([reply('Ordinary'), complete(), reply('Verified')]);
        await manager.prompt('local', undefined, undefined, () => events.push('handled'));
        handled = false;
        await manager.prompt('direct', undefined, undefined, () => events.push('direct'));
        await manager.promptPersistentGoal('verify', undefined, 'Persistent goal: verify', undefined, undefined,
            undefined, () => events.push('goal'));
        expect(events).toEqual(['direct', 'user', 'goal', 'user']);
    });

    it('continues once inside a single settlement, then stops explicitly without affecting normal prompts', async () => {
        const { manager, session, provider } = await setup();
        const settled = vi.fn();
        session.subscribe(event => { if (event.type === 'agent_settled') settled(); });
        provider.setResponses([reply('First pass'), complete(), reply('Verified'), reply('Ordinary')]);
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
        const pending = manager.promptPersistentGoal('verify', undefined, 'Persistent goal: verify');
        expect(manager.serializeState().persistentGoal?.status).toBe('running');
        expect(session.getActiveToolNames()).toContain('complete_goal');
        expect(() => manager.setThinkingLevel('low')).toThrow(/persistent/i);
        expect(manager.cycleThinkingLevel()).toBeUndefined();
        await pending;
        expect(settled).toHaveBeenCalledTimes(1);
        expect(provider.state.callCount).toBe(3);
        expect(manager.persistentGoal).toBeUndefined();
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
        await manager.prompt('normal');
        expect(provider.state.callCount).toBe(4);
        expect(manager.getTranscriptUserTurnCount()).toBe(2);
    });

    it('consumes the one-shot switch and restores only the limits and paused state in the owning chat', async () => {
        const { manager, provider, sessionManager } = await setup();
        const other = await setup();
        manager.setPersistentLimits({ maxContinuations: 1, minutes: 5 });
        manager.setPersistentArmed(true);
        expect(other.manager.persistentArmed).toBe(false);
        expect(other.manager.persistentLimits).toEqual({ maxContinuations: 8, minutes: 30 });
        provider.setResponses([reply('First'), reply('Second'), reply('Unused')]);
        await manager.promptPersistentGoal('verify', undefined, 'Persistent goal: verify');
        expect(manager.persistentArmed).toBe(false);
        expect(provider.state.callCount).toBe(2);
        expect(manager.persistentGoal).toMatchObject({ status: 'paused', continuations: 1, elapsedMs: expect.any(Number) });
        const leaf = sessionManager.getLeafId();
        manager.setPersistentLimits({ maxContinuations: 2, minutes: 15 });
        manager.redoHistoryToLeaf(leaf);
        expect(manager.persistentLimits).toEqual({ maxContinuations: 1, minutes: 5 });
        expect(manager.persistentArmed).toBe(false);
        expect(manager.persistentGoal?.status).toBe('paused');
    });

    it('normalizes sub-one limits, restores them and cleans up after an unlimited run', async () => {
        const { manager, session, provider, sessionManager } = await setup();
        manager.setPersistentLimits({ maxContinuations: -3, minutes: 0.5 });
        const leaf = sessionManager.getLeafId();
        manager.setPersistentLimits(DEFAULT_GOAL_LIMITS);
        manager.redoHistoryToLeaf(leaf);
        expect(manager.persistentLimits).toEqual({ maxContinuations: 0, minutes: 0 });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        provider.setResponses([
            () => { vi.advanceTimersByTime(3 * 60 * 60_000); return reply('First'); },
            ...Array.from({ length: 32 }, () => reply('Not done')),
            complete(), reply('Verified'),
        ]);
        const onNoRun = vi.fn(async () => undefined);
        const run = manager.promptPersistentGoal('test', undefined, 'Persistent goal: test', undefined, undefined, onNoRun);
        expect(() => manager.setPersistentLimits(DEFAULT_GOAL_LIMITS)).toThrow();
        await run;
        expect(provider.state.callCount).toBe(35);
        expect(manager.persistentGoal).toBeUndefined();
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
        expect(onNoRun).not.toHaveBeenCalled();
    });

    it('restores large limits and does not overflow a single Node timer', async () => {
        const { manager, provider, sessionManager } = await setup();
        const limits = { maxContinuations: 500, minutes: 40_000 };
        manager.setPersistentLimits(limits);
        manager.redoHistoryToLeaf(sessionManager.getLeafId());
        expect(manager.persistentLimits).toEqual(limits);
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        let beforeDeadline: string | undefined;
        provider.setResponses([() => {
            vi.advanceTimersByTime(limits.minutes * 60_000 - 1);
            beforeDeadline = manager.persistentGoal?.status;
            vi.advanceTimersByTime(1);
            return reply('Interrupted');
        }]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(beforeDeadline).toBe('running');
        expect(manager.persistentGoal).toMatchObject({ status: 'paused', reason: 'Time limit reached' });
    });

    it('still enforces the continuation budget without a timer', async () => {
        const { manager, provider, session } = await setup();
        manager.setPersistentLimits({ maxContinuations: 1, minutes: 0 });
        provider.setResponses([reply('First'), reply('Second'), reply('Unused')]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(provider.state.callCount).toBe(2);
        expect(manager.persistentGoal?.reason).toBe('Continuation limit reached');
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
    });

    it('enforces the time limit with unlimited continuations and freezes elapsed time on pause', async () => {
        const { manager, provider } = await setup();
        manager.setPersistentLimits({ maxContinuations: 0, minutes: 5 });
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        provider.setResponses([() => {
            vi.advanceTimersByTime(5 * 60_000);
            return reply('Interrupted');
        }]);
        await manager.promptPersistentGoal('verify', undefined, 'Persistent goal: verify');
        vi.advanceTimersByTime(5_000);
        expect(manager.persistentGoal).toMatchObject({ status: 'paused', reason: 'Time limit reached', elapsedMs: 300_000 });
    });

    it('bounds automatic requests and resumes only on explicit request; replays branch-local state paused', async () => {
        const { manager, provider, sessionManager } = await setup();
        provider.setResponses(Array.from({ length: DEFAULT_GOAL_LIMITS.maxContinuations + 2 }, () => reply('Not done')));
        await manager.promptPersistentGoal('verify', undefined, 'Persistent goal: verify');
        expect(provider.state.callCount).toBe(DEFAULT_GOAL_LIMITS.maxContinuations + 1);
        expect(manager.persistentGoal).toMatchObject({ status: 'paused', continuations: DEFAULT_GOAL_LIMITS.maxContinuations });
        const leaf = sessionManager.getLeafId();
        const running = sessionManager.getBranch().find(e => e.type === 'custom'
            && e.customType === 'pi-code.persistent-goal' && (e.data as { status: string }).status === 'running');
        expect(running).toBeDefined();
        manager.redoHistoryToLeaf(running!.id);
        expect(manager.persistentGoal).toMatchObject({ text: 'verify', status: 'paused' });
        manager.redoHistoryToLeaf(leaf);
        provider.setResponses([complete(), reply('Verified')]);
        await manager.promptPersistentGoal('verify', manager.persistentGoal, 'Resume persistent goal: verify');
        expect(manager.persistentGoal).toBeUndefined();
        manager.redoHistoryToLeaf(sessionManager.getLeafId());
        expect(manager.persistentGoal).toBeUndefined();
    });

    it.each(['pause', 'clear', 'stop', 'timeout'] as const)('handles %s during work without another request', async action => {
        const { manager, provider } = await setup();
        if (action === 'timeout') vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        provider.setResponses([() => {
            if (action === 'timeout') vi.advanceTimersByTime(DEFAULT_GOAL_LIMITS.minutes * 60_000);
            else if (action === 'stop') void manager.abort();
            else void manager.controlPersistentGoal(action);
            return reply('Interrupted');
        }]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(provider.state.callCount).toBe(1);
        if (action === 'clear') expect(manager.persistentGoal).toBeUndefined();
        else expect(manager.persistentGoal?.status).toBe('paused');
        if (action === 'timeout') expect(manager.persistentGoal?.reason).toMatch(/time/i);
    });

    it('allows the SDK to deliver a pending follow-up after goal completion', async () => {
        const { manager, provider } = await setup(undefined, true);
        provider.setResponses([complete(), reply('Verified'), reply('Reviewed')]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(provider.state.callCount).toBe(3);
        expect(manager.getMessages().at(-1)?.stopReason).toBe('stop');
    });

    it('reserves the session against overlapping prompts during goal preflight', async () => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let first = true;
        const { manager, provider } = await setup(async () => {
            if (first) { first = false; await gate; }
            return { action: 'continue' };
        });
        provider.setResponses([complete(), reply('Verified')]);
        const pending = manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        try {
            expect(manager.isStreaming).toBe(true);
            expect(manager.serializeState().isStreaming).toBe(true);
            await expect(manager.prompt('another')).rejects.toThrow(/starting/);
        } finally {
            release();
            await pending;
        }
        expect(provider.state.callCount).toBe(2);
        expect(manager.isStreaming).toBe(false);
    });

    it.each([DEFAULT_GOAL_LIMITS, { maxContinuations: 0, minutes: 0 }])('honors Stop during delayed preflight with %o', async limits => {
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const { manager, provider } = await setup(async () => { await gate; return { action: 'continue' }; });
        manager.setPersistentLimits(limits);
        provider.setResponses([reply('Should not run')]);
        const pending = manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        const stop = manager.abort();
        release();
        await Promise.all([pending, stop]);
        expect(provider.state.callCount).toBe(0);
        expect(manager.persistentGoal?.status).toBe('paused');
    });

    it('does not leave an invisible goal after an input hook handles the submission', async () => {
        const { manager, session } = await setup(async () => ({ action: 'handled' }));
        const onNoRun = vi.fn(async () => undefined);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test', undefined, undefined, onNoRun);
        expect(onNoRun).toHaveBeenCalledOnce();
        expect(manager.serializeState().interruptedTurn).toBeUndefined();
        expect(manager.persistentGoal).toBeUndefined();
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
    });

    it('writes the running marker before provider I/O and drops it on rollback', async () => {
        const { manager, sessionManager, provider } = await setup();
        let marked = false;
        provider.setResponses([() => {
            marked = sessionManager.getBranch().some(e => e.type === 'custom' && e.customType === 'pi-code.persistent-goal');
            return reply('', { stopReason: 'error', errorMessage: 'test failure' });
        }]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(marked).toBe(true);
        expect(manager.rollbackHistoryToUserMessage(0)).toBeDefined();
        expect(manager.persistentGoal).toBeUndefined();
    });

    it('still aborts and removes the tool if writing the paused marker fails', async () => {
        const { manager, sessionManager, session, provider, log } = await setup();
        const abort = vi.spyOn(session, 'abort');
        let stop: Promise<void> | undefined;
        provider.setResponses([() => {
            vi.spyOn(sessionManager, 'appendCustomEntry').mockImplementationOnce(() => { throw new Error('test disk failure'); });
            stop = manager.abort();
            return reply('Interrupted');
        }]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        await stop;
        expect(abort).toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('test disk failure'));
        expect(session.getActiveToolNames()).not.toContain('complete_goal');
    });

    it('does not continue on a provider failure or when user input is required', async () => {
        const { manager, provider } = await setup();
        provider.setResponses([reply('', { stopReason: 'error', errorMessage: 'invalid input' })]);
        await manager.promptPersistentGoal('test', undefined, 'Persistent goal: test');
        expect(provider.state.callCount).toBe(1);
        expect(manager.persistentGoal?.status).toBe('paused');
        provider.setResponses([reply(fauxToolCall('complete_goal', { outcome: 'blocked', summary: 'Need approval' })), reply('Waiting')]);
        await manager.promptPersistentGoal('test', manager.persistentGoal, 'Resume persistent goal: test');
        expect(manager.persistentGoal).toMatchObject({ status: 'paused', reason: 'Need approval' });
        expect(provider.state.callCount).toBe(3);
        await manager.controlPersistentGoal('clear');
        expect(manager.persistentGoal).toBeUndefined();
    });
});
