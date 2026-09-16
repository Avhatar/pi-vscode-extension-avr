import { describe, expect, it } from 'vitest';
import { shouldAutoLoadOlderTranscript } from '../../../webview/transcript-autoload';

describe('transcript auto-loading', () => {
    it('loads another page when a visible transcript does not fill its viewport', () => {
        expect(shouldAutoLoadOlderTranscript({
            hasMoreBefore: true,
            loadInFlight: false,
            documentVisible: true,
            scrollHeight: 399,
            clientHeight: 400,
        })).toBe(true);
    });

    it('does not drain history into a hidden zero-sized webview', () => {
        expect(shouldAutoLoadOlderTranscript({
            hasMoreBefore: true,
            loadInFlight: false,
            documentVisible: false,
            scrollHeight: 0,
            clientHeight: 0,
        })).toBe(false);
    });

    it('does not auto-load before a visible webview receives a positive layout height', () => {
        expect(shouldAutoLoadOlderTranscript({
            hasMoreBefore: true,
            loadInFlight: false,
            documentVisible: true,
            scrollHeight: 0,
            clientHeight: 0,
        })).toBe(false);
    });

    it('does not auto-load while the document is hidden even if layout dimensions remain cached', () => {
        expect(shouldAutoLoadOlderTranscript({
            hasMoreBefore: true,
            loadInFlight: false,
            documentVisible: false,
            scrollHeight: 200,
            clientHeight: 400,
        })).toBe(false);
    });
});
