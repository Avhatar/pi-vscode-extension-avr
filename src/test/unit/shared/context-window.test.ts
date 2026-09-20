import { describe, expect, it } from 'vitest';
import {
    contextWindowChoice,
    normalizeContextWindowMode,
    selectContextWindow,
    type ContextWindowTiers,
} from '../../../shared/context-window';

/** Codex catalog: conservative 272K, account ceiling 872K, 2x input above 272K. */
const CODEX_GPT_56: ContextWindowTiers = {
    base: 272_000,
    ceiling: 872_000,
    higherRateAboveTokens: 272_000,
};

/** Direct OpenAI API: bundled catalog 272K, documented ceiling 1.05M. */
const DIRECT_GPT_56: ContextWindowTiers = {
    base: 272_000,
    ceiling: 1_050_000,
    higherRateAboveTokens: 272_000,
};

/** gpt-6-astra inside Codex: the long-context multiplier is exempted. */
const CODEX_ASTRA: ContextWindowTiers = {
    base: 272_000,
    ceiling: 872_000,
};

/** A model whose account ceiling equals its conservative window. */
const FIXED_WINDOW: ContextWindowTiers = {
    base: 272_000,
    ceiling: 272_000,
    higherRateAboveTokens: 272_000,
};

describe('contextWindowChoice', () => {
    it('offers both windows when the ceiling costs more', () => {
        expect(contextWindowChoice(CODEX_GPT_56)).toEqual({ standard: 272_000, max: 872_000 });
        expect(contextWindowChoice(DIRECT_GPT_56)).toEqual({ standard: 272_000, max: 1_050_000 });
    });

    it('caps the standard window at the pricier tier when the base window already crosses it', () => {
        expect(contextWindowChoice({ base: 400_000, ceiling: 872_000, higherRateAboveTokens: 272_000 }))
            .toEqual({ standard: 272_000, max: 872_000 });
    });

    it('offers nothing when the model has one price at any context size', () => {
        expect(contextWindowChoice(CODEX_ASTRA)).toBeUndefined();
    });

    it('offers nothing when the ceiling is not larger than the conservative window', () => {
        expect(contextWindowChoice(FIXED_WINDOW)).toBeUndefined();
    });

    it('offers nothing when the pricier tier starts at or above the ceiling', () => {
        // The tier is unreachable inside the larger window, so both options are
        // priced the same and the selector would be noise.
        expect(contextWindowChoice({ base: 272_000, ceiling: 400_000, higherRateAboveTokens: 900_000 }))
            .toBeUndefined();
        expect(contextWindowChoice({ base: 272_000, ceiling: 400_000, higherRateAboveTokens: 400_000 }))
            .toBeUndefined();
    });

    it('rejects tiers that are not usable token counts', () => {
        expect(contextWindowChoice({ base: 0, ceiling: 872_000, higherRateAboveTokens: 272_000 })).toBeUndefined();
        expect(contextWindowChoice({ base: 272_000, ceiling: Number.NaN, higherRateAboveTokens: 272_000 }))
            .toBeUndefined();
    });
});

describe('selectContextWindow', () => {
    it('returns the standard window in standard mode', () => {
        expect(selectContextWindow(CODEX_GPT_56, 'standard')).toBe(272_000);
        expect(selectContextWindow(DIRECT_GPT_56, 'standard')).toBe(272_000);
    });

    it('returns the ceiling in max mode', () => {
        expect(selectContextWindow(CODEX_GPT_56, 'max')).toBe(872_000);
        expect(selectContextWindow(DIRECT_GPT_56, 'max')).toBe(1_050_000);
    });

    it('keeps the ceiling in either mode when there is nothing to choose', () => {
        // Shrinking the window would cost headroom and save nothing, so these
        // models keep the behaviour they had before the selector existed.
        expect(selectContextWindow(CODEX_ASTRA, 'standard')).toBe(872_000);
        expect(selectContextWindow(CODEX_ASTRA, 'max')).toBe(872_000);
        expect(selectContextWindow(FIXED_WINDOW, 'standard')).toBe(272_000);
    });

    it('falls back to the conservative window when the ceiling is unusable', () => {
        expect(selectContextWindow({ base: 272_000, ceiling: Number.NaN }, 'max')).toBe(272_000);
    });
});

describe('normalizeContextWindowMode', () => {
    it('keeps the two known modes', () => {
        expect(normalizeContextWindowMode('standard')).toBe('standard');
        expect(normalizeContextWindowMode('max')).toBe('max');
    });

    it('falls back to the cheaper window for anything else', () => {
        expect(normalizeContextWindowMode(undefined)).toBe('standard');
        expect(normalizeContextWindowMode('maximum')).toBe('standard');
        expect(normalizeContextWindowMode(872_000)).toBe('standard');
    });
});
