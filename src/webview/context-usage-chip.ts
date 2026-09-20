import type { ContextUsageInfo } from '../shared/agent-protocol';
import type { ContextWindowMode } from '../shared/context-window';

export interface HigherRateContextNotice {
    /** Token count above which the model switches to its pricier tier. */
    aboveTokens: number;
    /** Warning appended to the context chip tooltip. */
    note: string;
}

/**
 * Describe the model's pricier tier once the conversation has entered it.
 *
 * A request whose total input exceeds the tier threshold is billed — or metered
 * against the plan — at that tier's rates for the whole request, so the chip
 * turns yellow before the next message is sent rather than after.
 *
 * @param formatTokens Token formatter; the webview passes the shared
 * `formatTokenCount` so the tooltip and the chip spell numbers the same way.
 * @returns the notice, or undefined while the conversation is still below the
 * threshold or the model has a single price at any context size.
 */
export function higherRateContextNotice(
    usage: ContextUsageInfo | undefined,
    formatTokens: (tokens: number) => string,
): HigherRateContextNotice | undefined {
    const aboveTokens = usage?.higherRateAboveTokens;
    if (aboveTokens === undefined || usage?.tokens == null || usage.tokens <= aboveTokens) {
        return undefined;
    }
    const threshold = formatTokens(aboveTokens);
    return {
        aboveTokens,
        note: ` This conversation is past ${threshold} tokens, the point where this model switches to its more expensive long-context tier. Compact it to go back below ${threshold}.`,
    };
}

export interface ContextWindowToggle {
    /** Window applied when the user activates the item. */
    nextMode: ContextWindowMode;
    /** Item label — names the window being switched to. */
    label: string;
    /** Item tooltip: what changes, and what it costs. */
    title: string;
}

/**
 * Describe the single context-window action the chip picker offers.
 *
 * Models that expose a larger ceiling than their cheapest window always have
 * exactly one useful move: take the ceiling, or come back down. Which one it is
 * follows from the window currently applied.
 *
 * @param mode The window currently applied to the model catalog.
 * @param formatTokens Token formatter; the webview passes the shared
 * `formatTokenCount` so every number in the footer is spelled the same way.
 * @returns the action, or undefined when the model runs at a single window.
 */
export function contextWindowToggle(
    usage: ContextUsageInfo | undefined,
    mode: ContextWindowMode,
    formatTokens: (tokens: number) => string,
): ContextWindowToggle | undefined {
    const choice = usage?.contextWindowChoice;
    if (!choice) return undefined;

    const standard = formatTokens(choice.standard);
    const max = formatTokens(choice.max);
    if (mode === 'standard') {
        return {
            nextMode: 'max',
            label: `Use ${max} window`,
            title: `Raise the context window from ${standard} to ${max} tokens. `
                + `Input past ${standard} is billed at this model's more expensive long-context rate.`,
        };
    }

    // Auto-compaction triggers as soon as the conversation no longer fits, so
    // say that up front rather than letting it happen on the next message.
    const compacts = usage.tokens != null && usage.tokens > choice.standard;
    return {
        nextMode: 'standard',
        label: `Use ${standard} window`,
        title: `Lower the context window to ${standard} tokens, keeping this conversation inside `
            + 'the model\'s cheaper rate.'
            + (compacts ? ` It is larger than that now, so it will be compacted before the next message.` : ''),
    };
}
