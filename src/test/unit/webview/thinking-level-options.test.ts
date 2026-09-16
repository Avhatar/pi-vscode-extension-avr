import { describe, expect, it } from 'vitest';
import { getThinkingLevelOptions } from '../../../webview/thinking-level-options';

describe('thinking level options', () => {
    it('shows only levels supported by the selected model', () => {
        const options = getThinkingLevelOptions(['off', 'low', 'high', 'max']);

        expect(options.map(option => option.value)).toEqual(['off', 'low', 'high', 'max']);
    });

    it('keeps the full list when model capabilities are unavailable', () => {
        const options = getThinkingLevelOptions();

        expect(options.map(option => option.value)).toEqual([
            'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
        ]);
    });
});
