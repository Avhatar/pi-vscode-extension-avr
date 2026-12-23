import { describe, expect, it, vi } from 'vitest';
import { LauncherView } from '../../../providers/launcher-view';
import type { LauncherClientMessage } from '../../../shared/protocol';

// A webview click can be delivered after focus or the session in a tab has changed.
describe('Persistent launcher routing', () => {
    it('forwards only validated controls for the same open tab and session', async () => {
        const controller = {
            activeTabId: 'tab',
            activeSession: { session: { sessionId: 'session' } },
            handleMessage: vi.fn(async () => ({ ok: true })),
        };
        const view = new LauncherView({} as any, controller as any, {} as any);
        const dispatch = (msg: LauncherClientMessage) => (view as any)._handleMessage(msg);
        const message = {
            type: 'persistentMode', tabId: 'tab', sessionId: 'session',
            command: { type: 'persistentGoalControl', action: 'arm' },
        } as const;
        await dispatch({ ...message, tabId: 'stale' });
        await dispatch({ ...message, sessionId: 'other' });
        await dispatch({ ...message, command: { type: 'prompt', text: 'not a launcher action' } } as any);
        await dispatch({ ...message, command: { type: 'setThinkingLevel', level: 'high' } } as any);
        await dispatch({ ...message, command: { type: 'persistentGoalControl', action: 'limits', minutes: 1.5, maxContinuations: 4 } });
        expect(controller.handleMessage).not.toHaveBeenCalled();
        const large = { type: 'persistentGoalControl', action: 'limits', minutes: 1440, maxContinuations: 100 } as const;
        await dispatch({ ...message, command: large });
        expect(controller.handleMessage).toHaveBeenCalledWith(large, 'tab');
        const unlimited = { type: 'persistentGoalControl', action: 'limits', minutes: 0, maxContinuations: 0 } as const;
        await dispatch({ ...message, command: unlimited });
        expect(controller.handleMessage).toHaveBeenCalledWith(unlimited, 'tab');
        await dispatch(message);
        expect(controller.handleMessage).toHaveBeenCalledWith(message.command, 'tab');
        const pause = { type: 'persistentGoalControl', action: 'pause' } as const;
        await dispatch({ ...message, command: pause });
        expect(controller.handleMessage).toHaveBeenCalledWith(pause, 'tab');
        view.dispose();
    });
});
