import { describe, expect, it } from 'vitest';
import { bindChatFileDrop } from '../../../webview/chat-file-drop';

function setup() {
    const classes = new Set<string>();
    const descendant = {};
    const root = Object.assign(new EventTarget(), {
        classList: { add: classes.add.bind(classes), remove: classes.delete.bind(classes) },
        contains: (target: unknown) => target === descendant,
    });
    const attachments: File[][] = [];
    const errors: string[] = [];
    bindChatFileDrop(root as unknown as HTMLElement, (files, warning) => {
        if (files.length) attachments.push(files);
        if (warning) errors.push(warning);
    });
    return {
        isHighlighted: () => classes.has('file-drop-active'),
        descendant,
        attachments,
        errors,
        dispatch: (type: string, dataTransfer: unknown, relatedTarget: unknown = null) => {
            const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer, relatedTarget });
            root.dispatchEvent(event);
            return event.defaultPrevented;
        },
    };
}

function transfer({ types = ['Files'], files = [] as File[], items = [] as object[] } = {}) {
    return { types, files, items, dropEffect: 'none' };
}

function fileItem(file: File, isDirectory = false) {
    return { kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory }) };
}

const image = new File(['image'], 'screenshot.png', { type: 'image/png' });
const text = new File(['notes'], 'notes.txt', { type: 'text/plain' });

describe('chat-wide file drops', () => {
    it('shows a copy cue before the browser exposes the files and attaches the whole drop once', () => {
        const chat = setup();
        const drag = transfer();
        expect(chat.dispatch('dragover', drag)).toBe(true);
        expect(drag.dropEffect).toBe('copy');
        expect(chat.isHighlighted()).toBe(true);
        expect(chat.attachments).toEqual([]);

        expect(chat.dispatch('drop', transfer({ files: [image, text] }))).toBe(true);
        expect(chat.isHighlighted()).toBe(false);
        expect(chat.attachments).toEqual([[image, text]]);
    });

    it('keeps the highlight between children and clears it on leaving or ending the drag', () => {
        const chat = setup();
        chat.dispatch('dragenter', transfer());
        chat.dispatch('dragleave', transfer(), chat.descendant);
        expect(chat.isHighlighted()).toBe(true);
        chat.dispatch('dragleave', transfer());
        expect(chat.isHighlighted()).toBe(false);

        chat.dispatch('dragenter', transfer());
        chat.dispatch('dragend', null);
        expect(chat.isHighlighted()).toBe(false);
    });

    it('leaves text and URI-only drags to the browser', () => {
        const chat = setup();
        const drag = transfer({ types: ['text/plain', 'text/uri-list'], items: [{ kind: 'string' }] });
        expect(chat.dispatch('dragenter', drag)).toBe(false);
        expect(chat.dispatch('dragover', drag)).toBe(false);
        expect(chat.dispatch('drop', drag)).toBe(false);
        expect(chat.isHighlighted()).toBe(false);
        expect(chat.attachments).toEqual([]);
        expect(chat.errors).toEqual([]);
    });

    it('reports folders but still attaches files from the same drop', () => {
        const chat = setup();
        const folder = new File([], 'folder.txt');
        const drop = transfer({ files: [folder, text], items: [fileItem(folder, true), fileItem(text)] });
        expect(chat.dispatch('drop', drop)).toBe(true);
        expect(chat.attachments).toEqual([[text]]);
        expect(chat.errors).toEqual(['Folders cannot be attached. Drop individual files instead.']);
    });

    it('falls back to file items and forwards unknown formats for normal attachment validation', () => {
        const chat = setup();
        const unknown = new File(['data'], 'example.unknown');
        expect(chat.dispatch('drop', transfer({ types: [], items: [fileItem(unknown)] }))).toBe(true);
        expect(chat.attachments).toEqual([[unknown]]);
    });

    it('reports a file drop with no readable files and prevents its default action', () => {
        const chat = setup();
        expect(chat.dispatch('drop', transfer())).toBe(true);
        expect(chat.attachments).toEqual([]);
        expect(chat.errors).toEqual(['Could not read any files from this drop. Try the attachment button.']);
    });
});
