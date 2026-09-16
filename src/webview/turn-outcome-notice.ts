export interface TurnOutcomeNotice {
    kind: 'stopped';
    message: string;
}

/** Explain an intentional stop only when the transcript has no visible assistant work. */
export function getTurnOutcomeNotice(message: any): TurnOutcomeNotice | undefined {
    if (message?.role !== 'assistant' || message.stopReason !== 'aborted') return undefined;
    if (hasVisibleAssistantContent(message.content)) return undefined;
    return {
        kind: 'stopped',
        message: 'Stopped before a response was received.',
    };
}

function hasVisibleAssistantContent(content: unknown): boolean {
    if (!Array.isArray(content)) return typeof content === 'string' && content.trim().length > 0;
    return content.some((part: any) => {
        if (!part || typeof part !== 'object') return false;
        if (part.type === 'text') return typeof part.text === 'string' && part.text.trim().length > 0;
        if (part.type === 'thinking') {
            return typeof part.thinking === 'string' && part.thinking.trim().length > 0;
        }
        return part.type === 'toolCall' || part.type === 'tool_call';
    });
}
