import { describe, expect, it } from 'vitest';
import { createTestSession } from '../../setup';
import { redoBranchToLeaf, rollbackBranchToUserMessage } from '../../../pi/session-history';

/**
 * SDK 0.87 made `SessionManager` canonical for the provider context: assigning
 * `session.state.messages` no longer changes what later requests carry, and the
 * next `refreshContext()` discards the assignment outright. Checkpoint rollback
 * therefore has to move the branch leaf, which is what these tests pin.
 */
async function seedConversation(session: any): Promise<void> {
    const sm = session.sessionManager;
    sm.appendMessage({ role: 'user', content: 'u1' });
    sm.appendMessage({ role: 'assistant', content: 'a1' });
    sm.appendMessage({ role: 'user', content: 'u2' });
    sm.appendMessage({ role: 'assistant', content: 'a2' });
    sm.appendMessage({ role: 'user', content: 'u3' });
    sm.appendMessage({ role: 'assistant', content: 'a3' });
    session.refreshContext();
}

function texts(session: any): string[] {
    return session.state.messages.map((m: any) =>
        typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content),
    );
}

describe('canonical checkpoint rollback', () => {
    it('drops everything from the rolled-back user message onward', async () => {
        const session = await createTestSession();
        await seedConversation(session);
        expect(texts(session)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3']);

        const result = rollbackBranchToUserMessage(session, 1);

        expect(result).toBeDefined();
        expect(texts(session)).toEqual(['u1', 'a1']);
    });

    it('survives a refreshContext, unlike a state.messages assignment', async () => {
        const session = await createTestSession();
        await seedConversation(session);

        rollbackBranchToUserMessage(session, 1);
        session.refreshContext();

        expect(texts(session)).toEqual(['u1', 'a1']);
    });

    it('restores the full branch on redo', async () => {
        const session = await createTestSession();
        await seedConversation(session);

        const result = rollbackBranchToUserMessage(session, 1)!;
        expect(texts(session)).toEqual(['u1', 'a1']);

        redoBranchToLeaf(session, result.previousLeafId);

        expect(texts(session)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3']);
    });

    it('rolls back to an empty context when the first user message is the target', async () => {
        const session = await createTestSession();
        await seedConversation(session);

        rollbackBranchToUserMessage(session, 0);

        expect(texts(session)).toEqual([]);
    });

    it('reports failure for an out-of-range user message instead of truncating', async () => {
        const session = await createTestSession();
        await seedConversation(session);

        expect(rollbackBranchToUserMessage(session, 99)).toBeUndefined();
        expect(texts(session)).toEqual(['u1', 'a1', 'u2', 'a2', 'u3', 'a3']);
    });
});
