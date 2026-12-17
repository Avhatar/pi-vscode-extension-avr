import { describe, expect, it } from 'vitest';
import type { FileAttachment } from '../../../shared/protocol';
import { prepareAttachmentBatch } from '../../../webview/attachment-batch';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((finish) => { resolve = finish; });
    return { promise, resolve };
}

function attachment(name: string): FileAttachment {
    return { type: 'file', data: '', mimeType: 'text/plain', name, size: 0 };
}

const first = new File([], 'first.txt');
const second = new File([], 'second.txt');

describe('preparing an attachment batch', () => {
    it('does not commit a partial batch into a replacement session in the same tab', async () => {
        const pending = deferred<FileAttachment>();
        const secondStarted = deferred<void>();
        let completed = false;
        let session = 'original';
        const originalSession = session;
        const work = prepareAttachmentBatch([first, second], {
            isCurrent: () => session === originalSession,
            prepare: (file) => {
                if (file === first) return attachment(file.name);
                secondStarted.resolve();
                return pending.promise;
            },
        }).then((batch) => {
            completed = true;
            return batch;
        });
        await secondStarted.promise;
        expect(completed).toBe(false);
        session = 'replacement';
        pending.resolve(attachment(second.name));
        expect(await work).toBeUndefined();
    });

    it('returns the full current batch in drop order', async () => {
        const staged = await prepareAttachmentBatch([first, second], {
            isCurrent: () => true,
            prepare: (file) => attachment(file.name),
        });
        expect(staged?.map((item) => item.name)).toEqual(['first.txt', 'second.txt']);
    });
});
