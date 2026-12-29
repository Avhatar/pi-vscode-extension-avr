import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionLockPath, NodeSessionLock } from '../../../adapters/node/session-lock';
import type { AgentSessionEvent, AgentSessionEventListener } from '@earendil-works/pi-coding-agent';
import { PiSessionManager } from '../../../pi/session';
import { createVsCodeSessionRuntimePorts } from '../../../adapters/vscode/session-platform';
import {
    DEFAULT_SESSION_RUNTIME_PORTS,
    SessionLockConflictError,
    type SessionLockConflict,
} from '../../../core/ports/session-platform';
import { resetTestWorkspace, setTestWorkspaceRoot } from '../../mocks/vscode';

const sdkMocks = vi.hoisted(() => ({
    createAgentSession: vi.fn(),
    createSessionManager: vi.fn(),
    openSessionManager: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
    getModelRuntime: vi.fn(async () => ({})),
}));

const modelMocks = vi.hoisted(() => ({
    refreshModelRuntime: vi.fn(async () => undefined),
}));

const preflightMocks = vi.hoisted(() => ({
    install: vi.fn(),
}));

vi.mock('@earendil-works/pi-coding-agent', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@earendil-works/pi-coding-agent')>();
    return {
        ...actual,
        createAgentSession: sdkMocks.createAgentSession,
        SessionManager: {
            create: sdkMocks.createSessionManager,
            open: sdkMocks.openSessionManager,
        },
    };
});

vi.mock('../../../pi/auth', () => ({
    getModelRuntime: authMocks.getModelRuntime,
    reloadCredentials: vi.fn(async () => undefined),
    disposeModelRuntime: vi.fn(),
}));

vi.mock('../../../pi/models', () => ({
    getAvailableModels: vi.fn(() => []),
    findModel: (runtime: import('@earendil-works/pi-coding-agent').ModelRuntime, provider: string, id: string) =>
        runtime.getModel(provider, id),
    prepareModelRuntime: vi.fn(async (runtime) => runtime),
    refreshModelRuntime: modelMocks.refreshModelRuntime,
    resetModelRuntimeState: vi.fn(),
}));

vi.mock('../../../pi/tools/preflight-edit', () => ({
    installEditToolPreflight: preflightMocks.install,
}));

const replacementPath = join(tmpdir(), 'new.jsonl');

describe('PiSessionManager session replacement', () => {
    let activeManager: PiSessionManager | undefined;

    beforeEach(() => {
        vi.clearAllMocks();
        setTestWorkspaceRoot(process.cwd());
        sdkMocks.createSessionManager.mockReturnValue({ getSessionFile: () => replacementPath });
        sdkMocks.openSessionManager.mockReturnValue({ getSessionFile: () => 'X:/sessions/existing.jsonl' });
    });

    afterEach(async () => {
        await activeManager?.dispose();
        activeManager = undefined;
        resetTestWorkspace();
    });

    it('locks a fresh session before its first write even when the SDK has not created the directory', async ({ onTestFinished }) => {
        const { SessionManager } = await vi.importActual<typeof import('@earendil-works/pi-coding-agent')>('@earendil-works/pi-coding-agent');
        const root = await mkdtemp(join(tmpdir(), 'pi-first-chat-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const locks = new NodeSessionLock({ applicationId: 'first-chat-test' });
        const manager = activeManager = new PiSessionManager(
            { appendLine: vi.fn() }, undefined, undefined, undefined, undefined, undefined,
            { ...DEFAULT_SESSION_RUNTIME_PORTS, sessionLocks: locks },
        );
        (manager as any)._buildResourceLoader = vi.fn(async () => ({}));
        sdkMocks.createAgentSession.mockImplementation(async () => ({ session: createFakeAgentSession('fresh', []).session }));

        for (const kind of ['initial', 'new']) {
            const directory = join(root, 'sessions', kind);
            sdkMocks.createSessionManager.mockImplementationOnce((cwd: string) => SessionManager.create(cwd, directory));
            if (kind === 'initial') await manager.initialize();
            else await manager.newSession();

            const file = manager.sessionPath!;
            expect(await readdir(directory)).toEqual([basename(getSessionLockPath(file))]);
            await expect(locks.acquire(file)).rejects.toBeInstanceOf(SessionLockConflictError);
        }
        await manager.dispose();
        activeManager = undefined;
        expect(await readdir(join(root, 'sessions', 'initial'))).toEqual([]);
        expect(await readdir(join(root, 'sessions', 'new'))).toEqual([]);
    });

    describe('new chat model selection', () => {
        const sol = { provider: 'openai-codex', id: 'gpt-5.6-sol' };
        const astra = { provider: 'openai-codex', id: 'gpt-6.3-astra' };
        const otherAstra = { ...astra, provider: 'openai' };
        let available: typeof sol[];
        let configured: string;
        let registerOnBind: typeof sol | undefined;
        const state = new Map<string, unknown>();
        const globalState = {
            get: <T>(key: string) => state.get(key) as T,
            update: vi.fn(async (key: string, value: unknown) => { state.set(key, value); }),
        };

        beforeEach(() => {
            state.clear();
            configured = '';
            registerOnBind = undefined;
            available = [sol, otherAstra, astra];
            authMocks.getModelRuntime.mockResolvedValue({
                getAvailableSnapshot: () => available,
                getModel: (provider: string, id: string) => available.find(m => m.provider === provider && m.id === id),
            });
            sdkMocks.createAgentSession.mockImplementation(async ({ model = sol }) => {
                const session = {
                    ...createFakeAgentSession('chat', []).session,
                    bindExtensions: async () => {
                        if (registerOnBind) available.push(registerOnBind);
                    },
                    model,
                    getAvailableThinkingLevels: () => ['off'],
                    setModel: async (next: typeof sol) => {
                        if (next === otherAstra) throw new Error('No API key');
                        session.model = next;
                    },
                };
                return { session };
            });
        });

        afterEach(() => {
            authMocks.getModelRuntime.mockReset();
            sdkMocks.createAgentSession.mockReset();
        });

        function createChat() {
            const { lastModel } = createVsCodeSessionRuntimePorts(undefined, undefined, globalState);
            const manager = activeManager = new PiSessionManager(
                { appendLine: vi.fn() }, undefined, undefined, undefined, undefined, undefined,
                {
                    ...DEFAULT_SESSION_RUNTIME_PORTS, lastModel,
                    settings: { get: (key, fallback) => key === 'defaultModel' ? configured as typeof fallback : fallback },
                },
            );
            (manager as any)._buildResourceLoader = vi.fn(async () => ({}));
            return manager;
        }

        it('remembers the last successful provider and model across tabs, not the SDK default or a failed switch', async () => {
            const first = createChat();
            await first.initialize();
            expect(first.getCurrentModel()).toMatchObject(sol);
            await first.setModel(astra.provider, astra.id);
            await expect(first.setModel(otherAstra.provider, otherAstra.id)).rejects.toThrow('No API key');
            await first.dispose();

            const next = createChat();
            await next.initialize();
            expect(next.getCurrentModel()).toMatchObject(astra);
            await next.loadSession('X:/sessions/existing.jsonl');
            expect(next.getCurrentModel()).toMatchObject(sol);
            await next.newSession();
            expect(next.getCurrentModel()).toMatchObject(astra);
            expect(globalState.update).toHaveBeenCalledOnce();
        });

        it('uses the latest choice for fresh chats without changing another live tab', async () => {
            const first = createChat();
            const second = createChat();
            try {
                await first.initialize();
                await first.setModel(astra.provider, astra.id);
                await second.initialize();
                expect(second.getCurrentModel()).toMatchObject(astra);
                await second.setModel(sol.provider, sol.id);
                expect(first.getCurrentModel()).toMatchObject(astra);
                await first.newSession();
                expect(first.getCurrentModel()).toMatchObject(sol);
                expect(globalState.update).toHaveBeenCalledTimes(2);
            } finally {
                await first.dispose();
            }
        });

        it('keeps restored chats independent and respects an explicit default only for fresh chats', async () => {
            const first = createChat();
            await first.initialize();
            await first.setModel(astra.provider, astra.id);
            await first.dispose();
            const restored = createChat();
            const pinned = { ...sol, id: 'pinned-model' };
            available.push(pinned);
            configured = pinned.id;
            await restored.initializeFromPath('X:/sessions/existing.jsonl');
            expect(restored.getCurrentModel()).toMatchObject(sol);
            await restored.newSession();
            expect(restored.getCurrentModel()).toMatchObject(pinned);
            configured = '';
            await restored.newSession();
            expect(restored.getCurrentModel()).toMatchObject(astra);
        });

        it('falls back to the SDK rather than switching providers while a selection is unavailable', async () => {
            const restored = createChat();
            await restored.initialize();
            await restored.setModel(astra.provider, astra.id);
            available = [sol, otherAstra];
            await restored.newSession();
            expect(restored.getCurrentModel()).toMatchObject(sol);
            available.push(astra);
            await restored.newSession();
            expect(restored.getCurrentModel()).toMatchObject(astra);
        });

        it('finds a provider registered by an extension during cold startup', async () => {
            registerOnBind = { provider: 'extension', id: 'late-model' };
            configured = registerOnBind.id;
            const chat = createChat();
            await chat.initialize();
            expect(chat.getCurrentModel()).toMatchObject(registerOnBind);
            expect(globalState.update).not.toHaveBeenCalled();
        });

        it('keeps a successful model switch even if VS Code cannot save the preference', async () => {
            const chat = createChat();
            await chat.initialize();
            globalState.update.mockRejectedValueOnce(new Error('Storage unavailable'));
            await chat.setModel(astra.provider, astra.id);
            expect(chat.getCurrentModel()).toMatchObject(astra);
        });
    });

    it('newSession rebinds extensions and events while preserving router subscribers', async () => {
        const harness = await createReplacementHarness();
        activeManager = harness.manager;

        await harness.manager.newSession();

        expect(sdkMocks.createSessionManager).toHaveBeenCalledWith(process.cwd());
        expect(sdkMocks.openSessionManager).not.toHaveBeenCalled();
        expect(sdkMocks.createAgentSession).toHaveBeenCalledWith(
            expect.objectContaining({ cwd: process.cwd(), tools: ['read'] }),
        );
        expectReplacementLifecycle(harness, true);
    });

    it('loadSession rebinds extensions and events while preserving router subscribers', async () => {
        const harness = await createReplacementHarness();
        const sessionPath = 'X:/sessions/existing.jsonl';
        activeManager = harness.manager;

        await harness.manager.loadSession(sessionPath);

        // Keep subsequent forks beside the original, even outside the default session directory.
        expect(sdkMocks.openSessionManager).toHaveBeenCalledWith(sessionPath, 'X:/sessions');
        expect(sdkMocks.createSessionManager).not.toHaveBeenCalled();
        const creationOptions = sdkMocks.createAgentSession.mock.calls[0][0];
        expect(creationOptions.cwd).toBe(process.cwd());
        expect(creationOptions).not.toHaveProperty('tools');
        expectReplacementLifecycle(harness, false);
    });

    it('reclaims a lock abandoned by a crashed host when loading from history', async () => {
        const harness = await createReplacementHarness();
        const sessionPath = 'X:/sessions/existing.jsonl';
        activeManager = harness.manager;
        harness.acquireSessionLock.mockImplementationOnce(async () => {
            harness.order.push('replacement:lock-conflict');
            throw new SessionLockConflictError(createConflict(sessionPath, {
                ownerLiveness: 'dead',
                staleRecoveryAllowed: true,
            }));
        });

        await harness.manager.loadSession(sessionPath);

        expect(harness.recoverStaleLock).toHaveBeenCalledWith(sessionPath, 'crashed-owner');
        expect(sdkMocks.openSessionManager).toHaveBeenCalledWith(sessionPath, 'X:/sessions');
        expect(harness.manager.isReady).toBe(true);
        expectLifecycleOrder(harness.order, [
            'replacement:lock-conflict',
            'replacement:lock-recover',
            'manager:open',
            'replacement:create',
        ]);
    });

    it('refuses to load a session another live window still owns', async () => {
        const harness = await createReplacementHarness();
        activeManager = harness.manager;
        harness.acquireSessionLock.mockImplementationOnce(async () => {
            throw new SessionLockConflictError(createConflict('X:/sessions/existing.jsonl', {
                ownerLiveness: 'alive',
                staleRecoveryAllowed: false,
            }));
        });

        await expect(harness.manager.loadSession('X:/sessions/existing.jsonl'))
            .rejects.toThrow('Close that chat tab or Pi Code instance');

        expect(harness.recoverStaleLock).not.toHaveBeenCalled();
        expect(sdkMocks.openSessionManager).not.toHaveBeenCalled();
    });

    it('releases a failed replacement candidate lock without restoring writable state', async () => {
        const harness = await createReplacementHarness();
        activeManager = harness.manager;
        sdkMocks.createAgentSession.mockRejectedValueOnce(new Error('candidate failed'));

        await expect(harness.manager.newSession()).rejects.toThrow('candidate failed');

        expect(harness.releaseReplacementLock).toHaveBeenCalledOnce();
        expect(harness.original.session.dispose).toHaveBeenCalledOnce();
        expect(harness.manager.isReady).toBe(false);
        expectLifecycleOrder(harness.order, [
            'original:dispose',
            'manager:create',
            'replacement:lock',
            'replacement:unlock',
        ]);
    });

    it('invalidates and unlocks a candidate whose post-install activation fails', async () => {
        const harness = await createReplacementHarness();
        activeManager = harness.manager;
        (harness.manager as any)._activateSessionRuntime = vi.fn(async () => {
            harness.order.push('replacement-activation:fail');
            throw new Error('activation failed');
        });

        await expect(harness.manager.newSession()).rejects.toThrow('activation failed');

        expect(harness.replacement.session.dispose).toHaveBeenCalledOnce();
        expect(harness.releaseReplacementLock).toHaveBeenCalledOnce();
        expect(harness.manager.isReady).toBe(false);
        expectLifecycleOrder(harness.order, [
            'replacement:subscribe',
            'replacement-activation:fail',
            'replacement:dispose',
            'replacement:unlock',
        ]);
    });

    it('waits for activation and defaults before disposing a replacement', async () => {
        const harness = await createReplacementHarness();
        activeManager = harness.manager;
        let releaseActivation!: () => void;
        let markActivationStarted!: () => void;
        const activationGate = new Promise<void>((resolve) => { releaseActivation = resolve; });
        const activationStarted = new Promise<void>((resolve) => { markActivationStarted = resolve; });
        (harness.manager as any)._activateSessionRuntime = vi.fn(async () => {
            harness.order.push('replacement-activation:start');
            markActivationStarted();
            await activationGate;
            harness.order.push('replacement-activation:end');
        });

        const switching = harness.manager.newSession();
        await activationStarted;
        const disposing = harness.manager.dispose();
        activeManager = undefined;
        releaseActivation();
        await switching;
        await disposing;

        expectLifecycleOrder(harness.order, [
            'replacement-activation:start',
            'replacement-activation:end',
            'replacement-defaults:apply',
            'replacement:dispose',
        ]);
        expect(harness.manager.isReady).toBe(false);
    });

    it('releases active session ownership during global extension shutdown', async () => {
        const manager = new PiSessionManager({ appendLine: vi.fn() } as any) as any;
        const release = vi.fn(async () => undefined);
        await manager._runtime.start(async () => ({
            session: {
                sessionId: 'shutdown-session',
                subscribe: () => () => undefined,
                dispose: vi.fn(),
            },
            sessionManager: { getSessionFile: () => 'X:/sessions/shutdown.jsonl' },
            sessionLock: {
                sessionPath: 'X:/sessions/shutdown.jsonl',
                owner: {
                    ownerId: 'shutdown-owner',
                    applicationId: 'test',
                    processId: 1,
                    hostname: 'test-host',
                    acquiredAt: 0,
                },
                release,
            },
        }));

        await PiSessionManager.disposeGlobal();

        expect(release).toHaveBeenCalledOnce();
        expect(manager.isReady).toBe(false);
    });

    it('cleans local emitters and routing even when runtime teardown rejects', async () => {
        const manager = new PiSessionManager({ appendLine: vi.fn() } as any) as any;
        const stateChangedDispose = vi.spyOn(manager._onSubagentStateChanged, 'dispose');
        const mutationDispose = vi.spyOn(manager._onSubagentMutation, 'dispose');
        const usageDispose = vi.spyOn(manager._onSubagentUsage, 'dispose');
        const notificationDispose = vi.spyOn(manager._onSubagentNotification, 'dispose');
        const clearEvents = vi.spyOn(manager.events, 'clear');
        const dispose = vi.fn(() => { throw new Error('session dispose failed'); });
        await manager._runtime.start(async () => ({
            session: {
                sessionId: 'failing-session',
                subscribe: () => () => undefined,
                dispose,
            },
            sessionManager: { getSessionFile: () => undefined },
        }));

        await expect(manager.dispose()).rejects.toThrow('session dispose failed');

        expect(stateChangedDispose).toHaveBeenCalledOnce();
        expect(mutationDispose).toHaveBeenCalledOnce();
        expect(usageDispose).toHaveBeenCalledOnce();
        expect(notificationDispose).toHaveBeenCalledOnce();
        expect(clearEvents).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
    });
});

interface ReplacementHarness {
    manager: PiSessionManager;
    original: FakeAgentSession;
    replacement: FakeAgentSession;
    order: string[];
    observedEvents: string[];
    resetSubagentManager: ReturnType<typeof vi.fn>;
    applyDefaultSettings: ReturnType<typeof vi.fn>;
    acquireSessionLock: ReturnType<typeof vi.fn>;
    recoverStaleLock: ReturnType<typeof vi.fn>;
    releaseReplacementLock: ReturnType<typeof vi.fn>;
}

function createConflict(
    sessionPath: string,
    overrides: Partial<SessionLockConflict>,
): SessionLockConflict {
    return {
        sessionPath,
        lockPath: `${sessionPath}.pi-code.lock`,
        owner: {
            ownerId: 'crashed-owner',
            applicationId: 'pi-code-vscode',
            processId: 32152,
            hostname: 'test-host',
            acquiredAt: 0,
        },
        ownerLiveness: 'dead',
        ageMs: 0,
        staleRecoveryAllowed: true,
        ...overrides,
    };
}

async function createReplacementHarness(): Promise<ReplacementHarness> {
    const order: string[] = [];
    const original = createFakeAgentSession('original', order);
    const replacement = createFakeAgentSession('replacement', order);
    const outputChannel = { appendLine: vi.fn() };
    const releaseReplacementLock = vi.fn(async () => {
        order.push('replacement:unlock');
    });
    const createLockHandle = (sessionPath: string) => ({
        sessionPath,
        owner: {
            ownerId: 'replacement-owner',
            applicationId: 'test',
            processId: 1,
            hostname: 'test-host',
            acquiredAt: 0,
        },
        release: releaseReplacementLock,
    });
    const acquireSessionLock = vi.fn(async (sessionPath: string) => {
        order.push('replacement:lock');
        return createLockHandle(sessionPath);
    });
    const recoverStaleLock = vi.fn(async (sessionPath: string) => {
        order.push('replacement:lock-recover');
        return createLockHandle(sessionPath);
    });
    const manager = new PiSessionManager(
        outputChannel as any,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
            ...DEFAULT_SESSION_RUNTIME_PORTS,
            settings: {
                get: ((key: string, fallback: unknown) =>
                    key === 'allowedTools' ? ['read'] : fallback) as any,
            },
            sessionLocks: {
                acquire: acquireSessionLock,
                recoverStale: recoverStaleLock,
            },
        },
    );
    const observedEvents: string[] = [];
    manager.events.onAll(event => observedEvents.push(event.type));

    await (manager as any)._runtime.start(async () => ({
        session: original.session,
        sessionManager: { getSessionFile: () => undefined },
    }));
    (manager as any)._modelRuntime = {};
    (manager as any)._subagentManager = {
        async dispose(): Promise<void> {
            order.push('original-subagents:dispose');
        },
    };
    (manager as any)._buildResourceLoader = vi.fn(async () => {
        order.push('resources:build');
        return {};
    });
    const resetSubagentManager = vi.fn(async () => {
        order.push('replacement-subagents:reset');
    });
    const applyDefaultSettings = vi.fn(async () => {
        order.push('replacement-defaults:apply');
    });
    (manager as any)._resetSubagentManager = resetSubagentManager;
    (manager as any)._applyDefaultSettings = applyDefaultSettings;
    preflightMocks.install.mockImplementation(() => order.push('replacement:preflight'));
    modelMocks.refreshModelRuntime.mockImplementation(async () => {
        order.push('models:refresh');
    });
    sdkMocks.createSessionManager.mockImplementation(() => {
        order.push('manager:create');
        return { getSessionFile: () => replacementPath };
    });
    sdkMocks.openSessionManager.mockImplementation(() => {
        order.push('manager:open');
        return { getSessionFile: () => 'X:/sessions/existing.jsonl' };
    });
    sdkMocks.createAgentSession.mockImplementation(async () => {
        order.push('replacement:create');
        return { session: replacement.session };
    });

    original.emit({ type: 'agent_start' } as AgentSessionEvent);
    expect(observedEvents).toEqual(['agent_start']);
    observedEvents.length = 0;
    order.length = 0;

    return {
        manager,
        original,
        replacement,
        order,
        observedEvents,
        resetSubagentManager,
        applyDefaultSettings,
        acquireSessionLock,
        recoverStaleLock,
        releaseReplacementLock,
    };
}

function expectReplacementLifecycle(harness: ReplacementHarness, appliesDefaults: boolean): void {
    const {
        manager,
        original,
        replacement,
        order,
        observedEvents,
        resetSubagentManager,
        applyDefaultSettings,
        acquireSessionLock,
        releaseReplacementLock,
    } = harness;

    expect((manager as any).session).toBe(replacement.session);
    expect(original.session.dispose).toHaveBeenCalledOnce();
    expect(sdkMocks.createAgentSession).toHaveBeenCalledOnce();
    expect(replacement.session.bindExtensions).toHaveBeenCalledOnce();
    expect(replacement.session.subscribe).toHaveBeenCalledOnce();
    expect(resetSubagentManager).toHaveBeenCalledOnce();
    if (appliesDefaults) expect(applyDefaultSettings).toHaveBeenCalledOnce();
    else expect(applyDefaultSettings).not.toHaveBeenCalled();
    expect(acquireSessionLock).toHaveBeenCalledWith(
        appliesDefaults ? replacementPath : 'X:/sessions/existing.jsonl',
    );
    expect(releaseReplacementLock).not.toHaveBeenCalled();

    expectLifecycleOrder(order, [
        'original-subagents:dispose',
        'original:unsubscribe',
        'original:dispose',
        'models:refresh',
        ...(appliesDefaults
            ? ['manager:create', 'replacement:lock']
            : ['replacement:lock', 'manager:open']),
        'resources:build',
        'replacement:create',
        'replacement:bind',
        'replacement:preflight',
        'replacement:subscribe',
        'replacement-subagents:reset',
        ...(appliesDefaults ? ['replacement-defaults:apply'] : []),
    ]);

    original.emit({ type: 'agent_end' } as AgentSessionEvent);
    expect(observedEvents).toEqual([]);
    replacement.emit({ type: 'agent_end' } as AgentSessionEvent);
    expect(observedEvents).toEqual(['agent_end']);
}

function expectLifecycleOrder(actual: string[], expected: string[]): void {
    let previousIndex = -1;
    for (const step of expected) {
        const index = actual.indexOf(step);
        expect(index, `missing lifecycle step: ${step}`).toBeGreaterThan(previousIndex);
        previousIndex = index;
    }
}

interface FakeAgentSession {
    session: {
        sessionId: string;
        agent: { waitForIdle(): Promise<void> };
        reload(): Promise<void>;
        bindExtensions: ReturnType<typeof vi.fn>;
        subscribe: ReturnType<typeof vi.fn>;
        dispose: ReturnType<typeof vi.fn>;
    };
    emit(event: AgentSessionEvent): void;
}

function createFakeAgentSession(label: string, order: string[]): FakeAgentSession {
    let listener: AgentSessionEventListener | undefined;
    let subscribed = false;
    const session = {
        sessionId: `${label}-session`,
        agent: { waitForIdle: async () => undefined },
        reload: async () => undefined,
        bindExtensions: vi.fn(async () => {
            order.push(`${label}:bind`);
        }),
        subscribe: vi.fn((nextListener: AgentSessionEventListener) => {
            order.push(`${label}:subscribe`);
            listener = nextListener;
            subscribed = true;
            return () => {
                order.push(`${label}:unsubscribe`);
                subscribed = false;
            };
        }),
        dispose: vi.fn(() => {
            order.push(`${label}:dispose`);
        }),
    };

    return {
        session,
        emit(event: AgentSessionEvent): void {
            if (subscribed) listener?.(event);
        },
    };
}
