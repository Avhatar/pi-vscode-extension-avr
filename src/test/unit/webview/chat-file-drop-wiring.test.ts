import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const chatSource = readFileSync('src/webview/main.ts', 'utf8');

// The webview entry point requires the VS Code host; check that the drop
// controller is mounted on the entire webview, not just the composer.
describe('chat file drop wiring', () => {
    it('routes drops from the chat root into the existing attachment pipeline', () => {
        expect(/bindChatFileDrop\(document\.body,\s*addAttachedFiles\)/.test(chatSource)).toBe(true);
    });
});
