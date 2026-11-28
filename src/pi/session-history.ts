import type { AgentSession } from '@earendil-works/pi-coding-agent';

/**
 * Canonical branch surgery behind checkpoint rollback and redo.
 *
 * Until SDK 0.87 the chat truncated history by assigning
 * `session.state.messages`. That stopped working when `SessionManager` became
 * canonical for the provider context: the assignment is a write to a derived
 * view, so the model kept seeing the rolled-back turns and the next
 * `refreshContext()` discarded the edit anyway.
 *
 * `SessionManager.branch()` is the supported equivalent. It only moves the leaf
 * pointer — no entry is rewritten or deleted — so the abandoned turns stay in
 * the session file and redo is the same call with the leaf that was active
 * before the rollback.
 */

export interface BranchRollback {
    /** The leaf that was active before the rollback, for a later redo. */
    previousLeafId: string | null;
}

type HistorySession = Pick<AgentSession, 'sessionManager' | 'refreshContext'> & {
    getUserMessagesForForking(): Array<{ entryId: string; text: string }>;
};

/**
 * Move the branch leaf to just before the `userMessageIndex`-th user message,
 * dropping it and everything after it from the model's context.
 *
 * Returns `undefined` when the index names no user message, leaving history
 * untouched — a checkpoint that cannot be located must not truncate anything.
 */
export function rollbackBranchToUserMessage(
    session: HistorySession,
    userMessageIndex: number,
): BranchRollback | undefined {
    const sessionManager = session.sessionManager;
    if (!sessionManager) return undefined;

    const target = session.getUserMessagesForForking()[userMessageIndex];
    if (!target) return undefined;

    const previousLeafId = sessionManager.getLeafId();
    const parentId = sessionManager.getEntry(target.entryId)?.parentId ?? null;

    // Rolling back the very first user message leaves no parent to branch from;
    // the next append has to become a new root instead.
    if (parentId === null) sessionManager.resetLeaf();
    else sessionManager.branch(parentId);

    session.refreshContext();
    return { previousLeafId };
}

/**
 * Put the leaf back where a rollback found it. A `null` leaf means the rollback
 * started from an empty session, which `resetLeaf()` reproduces exactly.
 */
export function redoBranchToLeaf(session: HistorySession, leafId: string | null): void {
    const sessionManager = session.sessionManager;
    if (!sessionManager) return;

    if (leafId === null) sessionManager.resetLeaf();
    else sessionManager.branch(leafId);

    session.refreshContext();
}
