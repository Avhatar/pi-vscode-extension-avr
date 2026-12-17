import type { FileAttachment, ImageAttachment } from '../shared/protocol';

type Attachment = ImageAttachment | FileAttachment;

/** Keep partially read files out of the draft until the whole batch can be committed. */
export async function prepareAttachmentBatch(files: readonly File[], callbacks: {
    isCurrent(): boolean;
    prepare(file: File, staged: readonly Attachment[]): Attachment | undefined | Promise<Attachment | undefined>;
}): Promise<readonly Attachment[] | undefined> {
    const staged: Attachment[] = [];
    for (const file of files) {
        if (!callbacks.isCurrent()) return;
        const attachment = await callbacks.prepare(file, staged);
        if (attachment) staged.push(attachment);
    }
    return callbacks.isCurrent() ? staged : undefined;
}
