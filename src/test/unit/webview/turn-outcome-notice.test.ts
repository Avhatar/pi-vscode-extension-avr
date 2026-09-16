import { describe, expect, it } from 'vitest';

import { getTurnOutcomeNotice } from '../../../webview/turn-outcome-notice';

describe('turn outcome notice', () => {
    it('explains an intentional stop that produced no visible response', () => {
        expect(getTurnOutcomeNotice({
            role: 'assistant',
            content: [],
            stopReason: 'aborted',
        })).toEqual({
            kind: 'stopped',
            message: 'Stopped before a response was received.',
        });
    });

    it('does not duplicate a stop notice when the assistant produced visible work', () => {
        expect(getTurnOutcomeNotice({
            role: 'assistant',
            content: [{ type: 'text', text: 'Partial answer' }],
            stopReason: 'aborted',
        })).toBeUndefined();
        expect(getTurnOutcomeNotice({
            role: 'assistant',
            content: [{ type: 'toolCall', name: 'read', arguments: {} }],
            stopReason: 'aborted',
        })).toBeUndefined();
    });

    it('does not misclassify provider failures or empty successful responses as stops', () => {
        expect(getTurnOutcomeNotice({
            role: 'assistant',
            content: [],
            stopReason: 'error',
        })).toBeUndefined();
        expect(getTurnOutcomeNotice({
            role: 'assistant',
            content: [],
            stopReason: 'stop',
        })).toBeUndefined();
    });
});
