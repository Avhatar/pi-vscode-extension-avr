/**
 * Selectable context windows for models that expose more than one.
 *
 * Some providers publish two numbers for the same model: a conservative window
 * the account starts with, and a larger ceiling the same account may use. Pi
 * Code used to always take the ceiling, which quietly opted every chat into the
 * pricier long-context tier that sits between the two. This module turns that
 * pair into an explicit choice — a cheaper `standard` window and the `max`
 * ceiling — and decides when there is a choice worth showing at all.
 *
 * The facts live on `ContextWindowTiers` and come from the model catalog
 * (`src/pi/model-metadata.ts`); everything user-facing is derived here so the
 * extension host, the webview, and the tests all agree on one definition.
 */

export type ContextWindowMode = 'standard' | 'max';

export const DEFAULT_CONTEXT_WINDOW_MODE: ContextWindowMode = 'standard';

/** Catalog facts about one model's context window. */
export interface ContextWindowTiers {
    /** Conservative window the provider or account starts with. */
    base: number;
    /** Largest window the same account or API allows. */
    ceiling: number;
    /**
     * Lowest input-token threshold at which the model switches to a pricier
     * tier. Absent when the model has one price at any context size — and then
     * a smaller window costs headroom while saving nothing.
     */
    higherRateAboveTokens?: number;
}

/** The two windows offered to the user, once there is a reason to offer them. */
export interface ContextWindowChoice {
    /** Largest window that stays entirely inside the model's cheapest tier. */
    standard: number;
    /** The ceiling, reachable only at the pricier rate. */
    max: number;
}

/**
 * Describe the choice a model offers, or `undefined` when it offers none.
 *
 * A choice exists only when the ceiling is genuinely larger *and* reaching it
 * can cross into a pricier tier. Where the two windows are priced the same, the
 * selector would be noise and the ceiling is simply used.
 */
export function contextWindowChoice(tiers: ContextWindowTiers): ContextWindowChoice | undefined {
    const base = usableTokenCount(tiers.base);
    const ceiling = usableTokenCount(tiers.ceiling);
    const higherRateAboveTokens = usableTokenCount(tiers.higherRateAboveTokens);
    if (base === undefined || ceiling === undefined || higherRateAboveTokens === undefined) {
        return undefined;
    }
    // A tier at or above the ceiling can never be reached inside the larger
    // window, so both options bill identically.
    if (higherRateAboveTokens >= ceiling) return undefined;

    const standard = Math.min(base, higherRateAboveTokens);
    if (standard >= ceiling) return undefined;
    return { standard, max: ceiling };
}

/** Resolve the context window to apply for a model under the selected mode. */
export function selectContextWindow(tiers: ContextWindowTiers, mode: ContextWindowMode): number {
    const choice = contextWindowChoice(tiers);
    if (choice) return mode === 'max' ? choice.max : choice.standard;
    return usableTokenCount(tiers.ceiling) ?? usableTokenCount(tiers.base) ?? 0;
}

/** Read a persisted or transport-supplied mode, defaulting to the cheaper window. */
export function normalizeContextWindowMode(value: unknown): ContextWindowMode {
    return value === 'max' ? 'max' : DEFAULT_CONTEXT_WINDOW_MODE;
}

function usableTokenCount(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}
