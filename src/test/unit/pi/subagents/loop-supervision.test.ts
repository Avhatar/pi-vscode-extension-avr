import { describe, expect, it } from 'vitest';
import {
    RepeatedTurnLoopDetector,
    type RepeatedTurnLoopResult,
} from '../../../../pi/subagents/loop-supervision';

type ToolCall = readonly [toolName: string, args: unknown];

function completeTurn(
    detector: RepeatedTurnLoopDetector,
    calls: readonly ToolCall[],
): RepeatedTurnLoopResult | undefined {
    for (const [toolName, args] of calls) detector.recordTool(toolName, args);
    return detector.endTurn(calls.length > 0);
}

describe('RepeatedTurnLoopDetector', () => {
    it('alerts on the third identical completed tool sequence by default', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const sequence: ToolCall[] = [
            ['read', { path: 'src/file.ts' }],
            ['grep', { pattern: 'TODO', path: 'src' }],
        ];

        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toMatchObject({
            repeatCount: 3,
            toolNames: ['read', 'grep'],
        });
        expect(completeTurn(detector, sequence)).toBeUndefined();
    });

    it('honors a configured repeat threshold', () => {
        const detector = new RepeatedTurnLoopDetector({
            repeatThreshold: 2,
            cooldownMs: 1_000,
            now: () => 0,
        });
        const sequence: ToolCall[] = [['read', { path: 'src/file.ts' }]];

        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toMatchObject({ repeatCount: 2 });
    });

    it('starts a new repetition streak when arguments or tool order differ', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const first: ToolCall[] = [
            ['read', { path: 'a.ts' }],
            ['edit', { path: 'a.ts', text: 'one' }],
        ];
        const differentArgs: ToolCall[] = [
            ['read', { path: 'b.ts' }],
            ['edit', { path: 'a.ts', text: 'one' }],
        ];
        const differentOrder: ToolCall[] = [first[1], first[0]];

        expect(completeTurn(detector, first)).toBeUndefined();
        expect(completeTurn(detector, first)).toBeUndefined();
        expect(completeTurn(detector, differentArgs)).toBeUndefined();
        expect(completeTurn(detector, differentArgs)).toBeUndefined();
        expect(completeTurn(detector, differentArgs)).toMatchObject({ repeatCount: 3 });

        expect(completeTurn(detector, differentOrder)).toBeUndefined();
        expect(completeTurn(detector, differentOrder)).toBeUndefined();
        expect(completeTurn(detector, differentOrder)).toMatchObject({
            repeatCount: 3,
            toolNames: ['edit', 'read'],
        });
    });

    it('treats objects with different key insertion order as equal arguments', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const forward = {
            path: 'src/file.ts',
            options: { force: true, mode: 'replace' },
        };
        const reverse: Record<string, unknown> = {};
        reverse.options = { mode: 'replace', force: true };
        reverse.path = 'src/file.ts';

        expect(completeTurn(detector, [['edit', forward]])).toBeUndefined();
        expect(completeTurn(detector, [['edit', reverse]])).toBeUndefined();
        expect(completeTurn(detector, [['edit', forward]])).toMatchObject({
            repeatCount: 3,
            toolNames: ['edit'],
        });
    });

    it('resets repetition after a completed turn without tool calls', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const sequence: ToolCall[] = [['read', { path: 'src/file.ts' }]];

        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(detector.endTurn(false)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toBeUndefined();
        expect(completeTurn(detector, sequence)).toMatchObject({ repeatCount: 3 });
    });

    it('suppresses the same alert until the injected-clock cooldown expires', () => {
        let now = 10_000;
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 500, now: () => now });
        const sequence: ToolCall[] = [['grep', { pattern: 'needle', path: 'src' }]];

        completeTurn(detector, sequence);
        completeTurn(detector, sequence);
        expect(completeTurn(detector, sequence)).toMatchObject({ repeatCount: 3 });

        now += 499;
        expect(completeTurn(detector, sequence)).toBeUndefined();
        now += 1;
        expect(completeTurn(detector, sequence)).toMatchObject({
            repeatCount: 5,
            toolNames: ['grep'],
        });
    });

    it('fingerprints bounded cyclic arguments safely with a bounded signature', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const args: Record<string, unknown> = { path: 'src/file.ts' };
        args.self = args;

        expect(completeTurn(detector, [['write', args]])).toBeUndefined();
        expect(completeTurn(detector, [['write', args]])).toBeUndefined();
        const result = completeTurn(detector, [['write', args]]);

        expect(result).toMatchObject({ repeatCount: 3, toolNames: ['write'] });
        expect(result?.signature.length).toBeLessThanOrEqual(64);
    });

    it('declines to classify over-limit arguments instead of sampling them into false matches', () => {
        const detector = new RepeatedTurnLoopDetector({ cooldownMs: 1_000, now: () => 0 });
        const longPrefix = 'a'.repeat(256);
        const longSuffix = 'z'.repeat(256);
        const longStrings = [
            `${longPrefix}first-middle${longSuffix}`,
            `${longPrefix}other-middle${longSuffix}`,
        ];
        const arrays = [
            [...Array.from({ length: 32 }, (_, index) => index), 'first-middle', ...Array.from({ length: 32 }, (_, index) => index + 100)],
            [...Array.from({ length: 32 }, (_, index) => index), 'other-middle', ...Array.from({ length: 32 }, (_, index) => index + 100)],
        ];
        const manyKeysA = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`key-${index}`, index]));
        const manyKeysB = { ...manyKeysA, 'key-64': 'changed' };
        const longKeyPrefix = 'k'.repeat(256);
        const longKeySuffix = 'q'.repeat(256);
        const longKeys = [
            { [`${longKeyPrefix}first-middle${longKeySuffix}`]: true },
            { [`${longKeyPrefix}other-middle${longKeySuffix}`]: true },
        ];
        let deepA: Record<string, unknown> = { value: 'first' };
        let deepB: Record<string, unknown> = { value: 'other' };
        for (let depth = 0; depth < 9; depth += 1) {
            deepA = { child: deepA };
            deepB = { child: deepB };
        }

        for (const [first, second] of [
            longStrings,
            arrays,
            [manyKeysA, manyKeysB],
            longKeys,
            [deepA, deepB],
        ] as const) {
            expect(completeTurn(detector, [['read', first]])).toBeUndefined();
            expect(completeTurn(detector, [['read', second]])).toBeUndefined();
            expect(completeTurn(detector, [['read', first]])).toBeUndefined();
        }
    });
});
