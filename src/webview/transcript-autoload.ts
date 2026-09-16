export interface TranscriptAutoLoadState {
    readonly hasMoreBefore: boolean;
    readonly loadInFlight: boolean;
    readonly documentVisible: boolean;
    readonly scrollHeight: number;
    readonly clientHeight: number;
}

/** Whether the transcript should fetch another page to fill its visible viewport. */
export function shouldAutoLoadOlderTranscript(state: TranscriptAutoLoadState): boolean {
    return state.hasMoreBefore
        && !state.loadInFlight
        && state.documentVisible
        && state.clientHeight > 0
        && state.scrollHeight <= state.clientHeight + 1;
}
