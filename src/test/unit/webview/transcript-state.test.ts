import { describe, expect, it } from 'vitest';
import type { TranscriptPage } from '../../../shared/agent-protocol';
import {
    createTranscriptState,
    mergeTranscriptTail,
    prependTranscriptPage,
    reconcilePromptPreviews,
} from '../../../webview/transcript-state';

function page(
    sessionId: string,
    ids: string[],
    options: Partial<TranscriptPage> = {},
): TranscriptPage {
    return {
        sessionId,
        items: ids.map((id) => ({
            id: `${id}:0`,
            entryId: id,
            message: { role: id.startsWith('u') ? 'user' : 'assistant', content: id },
        })),
        beforeCursor: ids[0],
        hasMoreBefore: true,
        totalUserMessages: ids.filter((id) => id.startsWith('u')).length,
        ...options,
    };
}

function itemIds(messages: any[]): string[] {
    return messages.flatMap((message) => message._transcriptItemId ?? []);
}

describe('webview transcript state', () => {
    it('keeps direct previews through stale snapshots and replaces each once, even for identical prompts', () => {
        const pending = [{ id: 'one', started: true }, { id: 'two', started: false }];
        const before = createTranscriptState(page('s1', ['u1', 'a1'], { totalUserMessages: 80 }));
        const unchanged = mergeTranscriptTail(before, page('s1', ['a1'], { totalUserMessages: 80 }));
        expect(reconcilePromptPreviews(pending, before, unchanged)).toEqual(pending);
        const confirmed = mergeTranscriptTail(unchanged, page('s1', ['a1', 'u2'], { totalUserMessages: 81 }));
        const remaining = reconcilePromptPreviews(pending, unchanged, confirmed);
        expect(remaining).toEqual([pending[1]]);
        expect(reconcilePromptPreviews(remaining, confirmed, confirmed)).toEqual(remaining);
        expect(reconcilePromptPreviews(remaining, confirmed, createTranscriptState(page('s2', [])))).toEqual([]);
    });

    it('confirms the actual run when a later submit finishes preflight first', () => {
        const slow = { id: 'slow', started: false };
        const fast = { id: 'fast', started: true };
        const before = createTranscriptState(page('s1', ['u1', 'a1']));
        const after = mergeTranscriptTail(before, page('s1', ['u1', 'a1', 'u2']));
        expect(reconcilePromptPreviews([slow, fast], before, after)).toEqual([slow]);
        expect(reconcilePromptPreviews([slow], before, after)).toEqual([slow]);
    });

    it('does not let older history acknowledge an in-flight prompt before the refreshed tail arrives', () => {
        const before = createTranscriptState(page('s1', ['u2', 'a2'], { totalUserMessages: 2 }));
        const older = prependTranscriptPage(before, page('s1', ['u1', 'a1'], { totalUserMessages: 3 }));
        const after = mergeTranscriptTail(older, page('s1', ['a2', 'u3'], { totalUserMessages: 3 }));
        const pending = [{ started: true }];
        expect(reconcilePromptPreviews(pending, before, older)).toEqual(pending);
        expect(reconcilePromptPreviews(pending, older, after)).toEqual([]);
        const reset = prependTranscriptPage(before, page('s1', ['u3'], { reset: true, totalUserMessages: 3 }));
        expect(reconcilePromptPreviews(pending, before, reset)).toEqual([]);
    });

    it('starts from the latest page and annotates stable identities', () => {
        const state = createTranscriptState(page('s1', ['u2', 'a2']));
        expect(itemIds(state.messages)).toEqual(['u2:0', 'a2:0']);
        expect(state).toMatchObject({
            sessionId: 's1',
            beforeCursor: 'u2',
            hasMoreBefore: true,
        });
    });

    it('prepends older pages without duplicates', () => {
        const current = createTranscriptState(page('s1', ['u2', 'a2']));
        const next = prependTranscriptPage(current, page('s1', ['u1', 'a1'], {
            beforeCursor: 'u1',
            hasMoreBefore: false,
            totalUserMessages: 2,
        }));

        expect(itemIds(next.messages)).toEqual(['u1:0', 'a1:0', 'u2:0', 'a2:0']);
        expect(next.beforeCursor).toBe('u1');
        expect(next.hasMoreBefore).toBe(false);
    });

    it('reconciles a new tail while retaining loaded ancestors and local errors', () => {
        const loaded = prependTranscriptPage(
            createTranscriptState(page('s1', ['u2', 'a2'])),
            page('s1', ['u1', 'a1'], { beforeCursor: 'u1', hasMoreBefore: false }),
        );
        loaded.messages.push({ role: 'error', content: 'Local error' });

        const next = mergeTranscriptTail(loaded, page('s1', ['a2', 'u3', 'a3']));
        expect(itemIds(next.messages)).toEqual(['u1:0', 'a1:0', 'u2:0', 'a2:0', 'u3:0', 'a3:0']);
        expect(next.messages.at(-1)).toMatchObject({ role: 'error', content: 'Local error' });
        expect(next.beforeCursor).toBe('u1');
        expect(next.hasMoreBefore).toBe(false);
    });

    it('resets when the session or active branch no longer matches', () => {
        const current = createTranscriptState(page('s1', ['u1', 'a1']));

        expect(itemIds(mergeTranscriptTail(current, page('s2', ['u9'], {
            beforeCursor: 'u9', hasMoreBefore: false,
        })).messages)).toEqual(['u9:0']);
        expect(itemIds(prependTranscriptPage(current, page('s1', ['u8'], {
            reset: true,
        })).messages)).toEqual(['u8:0']);
    });
});
