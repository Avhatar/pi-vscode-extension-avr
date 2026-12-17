function hasFiles(dataTransfer: DataTransfer): boolean {
    // Chromium's drag data store hides the FileList until the drop event.
    return dataTransfer.types.includes('Files')
        || dataTransfer.files.length > 0
        || Array.from(dataTransfer.items).some((item) => item.kind === 'file');
}

/** Bind once to the chat webview; only native file drags are claimed. */
export function bindChatFileDrop(root: HTMLElement, attachFiles: (files: File[], warning?: string) => void): void {
    const clearHighlight = (): void => root.classList.remove('file-drop-active');
    const highlight = (event: DragEvent): void => {
        const transfer = event.dataTransfer;
        if (!transfer || !hasFiles(transfer)) return;
        event.preventDefault();
        transfer.dropEffect = 'copy';
        root.classList.add('file-drop-active');
    };

    root.addEventListener('dragenter', highlight);
    root.addEventListener('dragover', highlight);
    root.addEventListener('dragleave', (event) => {
        if (!root.contains(event.relatedTarget as Node | null)) clearHighlight();
    });
    root.addEventListener('dragend', clearHighlight);
    root.addEventListener('drop', (event) => {
        clearHighlight();
        const transfer = event.dataTransfer;
        if (!transfer || !hasFiles(transfer)) return;
        event.preventDefault();

        // Snapshot while the browser still allows access. Directories can be
        // included as placeholder Files, so identify those via their items.
        const fileItems = Array.from(transfer.items).filter((item) => item.kind === 'file');
        const regularItems = fileItems.filter((item) => !item.webkitGetAsEntry?.()?.isDirectory);
        const hasDirectories = regularItems.length !== fileItems.length;
        const files = !hasDirectories && transfer.files.length > 0
            ? Array.from(transfer.files)
            : regularItems.map((item) => item.getAsFile()).filter((file): file is File => file !== null);

        const warning = hasDirectories ? 'Folders cannot be attached. Drop individual files instead.'
            : files.length === 0 ? 'Could not read any files from this drop. Try the attachment button.'
                : undefined;
        attachFiles(files, warning);
    });
}
