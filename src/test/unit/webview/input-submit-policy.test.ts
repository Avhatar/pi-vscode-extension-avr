import { describe, expect, it } from 'vitest';
import { decideInputSubmit, isCompactCommandText } from '../../../webview/input-submit-policy';

function context(overrides: Partial<Parameters<typeof decideInputSubmit>[0]> = {}) {
    return {
        text: 'hello',
        isStreaming: false,
        isCompacting: false,
        isRetrying: false,
        hasAttachments: false,
        isPreparingAttachments: false,
        steerRequested: false,
        ...overrides,
    };
}

describe('webview input submit policy', () => {
    it('sends directly only while the tab is idle', () => {
        expect(decideInputSubmit(context())).toEqual({ kind: 'send' });
        expect(decideInputSubmit(context({ hasAttachments: true, text: '' })))
            .toEqual({ kind: 'send' });
    });

    it('keeps the prompt in the draft while attachments are still being read', () => {
        const pending = { isPreparingAttachments: true };
        expect(decideInputSubmit(context(pending))).toEqual({
            kind: 'reject',
            message: 'Wait for files to finish attaching before sending.',
        });
        expect(decideInputSubmit(context({ ...pending, isStreaming: true, steerRequested: true })).kind).toBe('reject');
    });

    it('queues while a compaction runs instead of dispatching a doomed prompt', () => {
        expect(decideInputSubmit(context({ isCompacting: true })))
            .toEqual({ kind: 'queue' });
        expect(decideInputSubmit(context({ isStreaming: true })))
            .toEqual({ kind: 'queue' });
    });

    it('queues a compaction-time or retry-time steer request because there is no turn to inject into', () => {
        expect(decideInputSubmit(context({ isStreaming: true, steerRequested: true })))
            .toEqual({ kind: 'steer' });
        expect(decideInputSubmit(context({ isCompacting: true, steerRequested: true })))
            .toEqual({ kind: 'queue' });
        expect(decideInputSubmit(context({
            isStreaming: true,
            isRetrying: true,
            steerRequested: true,
        }))).toEqual({ kind: 'queue' });
    });

    it('keeps /compact immediate while streaming and refuses a second concurrent one', () => {
        expect(decideInputSubmit(context({ text: '/compact', isStreaming: true })))
            .toEqual({ kind: 'compact' });
        expect(decideInputSubmit(context({ text: '/compact keep tests', isStreaming: true })))
            .toEqual({ kind: 'compact' });
        expect(decideInputSubmit(context({
            text: '/compact',
            isStreaming: true,
            isRetrying: true,
        }))).toEqual({ kind: 'queue' });

        const rejected = decideInputSubmit(context({ text: '/compact', isCompacting: true }));
        expect(rejected.kind).toBe('reject');
        expect(rejected).toMatchObject({ message: expect.stringContaining('already running') });
    });

    it('refuses attachments while busy so they are not silently dropped from the queue', () => {
        const busyStates = [{ isStreaming: true }, { isCompacting: true }];
        for (const busy of busyStates) {
            const decision = decideInputSubmit(context({ ...busy, hasAttachments: true }));
            expect(decision.kind).toBe('reject');
            expect(decision).toMatchObject({
                message: expect.stringContaining('Attachments cannot be queued'),
            });
        }

        const slashDecision = decideInputSubmit(context({
            text: '/compact',
            isStreaming: true,
            hasAttachments: true,
        }));
        expect(slashDecision).toMatchObject({
            kind: 'reject',
            message: expect.stringContaining('Slash commands cannot include attachments'),
        });
    });

    it('ignores an empty submission while busy', () => {
        expect(decideInputSubmit(context({ text: '   ', isCompacting: true })))
            .toEqual({ kind: 'ignore' });
    });

    it('recognises compact command text', () => {
        expect(isCompactCommandText('  /compact  ')).toBe(true);
        expect(isCompactCommandText('/compact focus on tests')).toBe(true);
        expect(isCompactCommandText('/compaction')).toBe(false);
        expect(isCompactCommandText('compact')).toBe(false);
    });
});
