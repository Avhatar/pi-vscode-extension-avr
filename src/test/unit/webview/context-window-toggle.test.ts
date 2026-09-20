import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contextWindowToggle } from '../../../webview/context-usage-chip';

const formatTokens = (tokens: number) => (tokens >= 1000 ? `${tokens / 1000}k` : String(tokens));

const CHOICE = { standard: 272_000, max: 872_000 };

describe('context window toggle', () => {
    it('offers the ceiling while the cheaper window is applied', () => {
        const toggle = contextWindowToggle(
            { tokens: 40_000, contextWindow: 272_000, percent: 15, contextWindowChoice: CHOICE },
            'standard',
            formatTokens,
        );

        expect(toggle?.nextMode).toBe('max');
        expect(toggle?.label).toBe('Use 872k window');
        expect(toggle?.title).toContain('272k');
        expect(toggle?.title).toContain('872k');
        expect(toggle?.title).toContain('long-context rate');
    });

    it('offers the cheaper window while the ceiling is applied', () => {
        const toggle = contextWindowToggle(
            { tokens: 40_000, contextWindow: 872_000, percent: 5, contextWindowChoice: CHOICE },
            'max',
            formatTokens,
        );

        expect(toggle?.nextMode).toBe('standard');
        expect(toggle?.label).toBe('Use 272k window');
        expect(toggle?.title).toContain('cheaper');
    });

    it('warns that shrinking the window compacts a conversation that no longer fits', () => {
        const toggle = contextWindowToggle(
            { tokens: 400_000, contextWindow: 872_000, percent: 46, contextWindowChoice: CHOICE },
            'max',
            formatTokens,
        );

        expect(toggle?.title).toContain('compacted');
    });

    it('does not warn about compaction while the conversation still fits', () => {
        const toggle = contextWindowToggle(
            { tokens: 200_000, contextWindow: 872_000, percent: 23, contextWindowChoice: CHOICE },
            'max',
            formatTokens,
        );

        expect(toggle?.title).not.toContain('compacted');
    });

    it('offers nothing when the model runs at a single window', () => {
        expect(contextWindowToggle(
            { tokens: 40_000, contextWindow: 200_000, percent: 20 },
            'standard',
            formatTokens,
        )).toBeUndefined();
        expect(contextWindowToggle(undefined, 'standard', formatTokens)).toBeUndefined();
    });
});

describe('context window toggle rendering', () => {
    const mainSource = readFileSync(resolve(process.cwd(), 'src/webview/main.ts'), 'utf8');

    it('renders the toggle in the context chip picker and reports the choice back', () => {
        expect(mainSource).toContain('contextWindowToggle(');
        expect(mainSource).toContain("type: 'setContextWindowMode'");
    });
});
