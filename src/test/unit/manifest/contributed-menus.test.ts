import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_PANEL_VIEW_TYPE } from '../../../providers/chat-panel';

interface Manifest {
    contributes?: {
        commands?: { command: string }[];
        menus?: Record<string, { command: string; when?: string }[]>;
    };
}

function readManifest(): Manifest {
    return JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'));
}

function readActivation(): string {
    return readFileSync(resolve(process.cwd(), 'src/extension.ts'), 'utf8');
}

describe('contributed menus', () => {
    it('only surfaces commands that are declared and registered', () => {
        // A menu entry naming an unregistered command still renders; picking it
        // fails at runtime with "command not found", which no other check here
        // would catch.
        const manifest = readManifest();
        const declared = new Set((manifest.contributes?.commands ?? []).map((entry) => entry.command));
        const activation = readActivation();

        const menuCommands = Object.values(manifest.contributes?.menus ?? {})
            .flat()
            .map((entry) => entry.command);

        expect(menuCommands.length).toBeGreaterThan(0);
        for (const command of menuCommands) {
            expect(declared).toContain(command);
            expect(activation).toContain(`registerCommand('${command}'`);
        }
    });

    it('scopes the chat-tab context menu to Pi Code chat panels', () => {
        // Without the view-type guard the entry would appear on every editor
        // tab, including plain text files where it means nothing.
        const entries = readManifest().contributes?.menus?.['editor/title/context'] ?? [];
        const clone = entries.find((entry) => entry.command === 'pi-code.cloneChat');

        expect(clone?.when).toBe(`activeWebviewPanelId == '${CHAT_PANEL_VIEW_TYPE}'`);
    });
});
