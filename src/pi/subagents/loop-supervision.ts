const MAX_ENTRIES = 64;
const MAX_DEPTH = 8;
const MAX_NODES = 512;
const MAX_TEXT = 512;
const MAX_ALERT_SIGNATURES = 64;

export interface RepeatedTurnLoopDetectorOptions {
    repeatThreshold?: number;
    cooldownMs: number;
    now: () => number;
}

export interface RepeatedTurnLoopResult {
    signature: string;
    repeatCount: number;
    toolNames: readonly string[];
}

/** Pure, event-derived supervision for consecutive repeated tool turns. */
export class RepeatedTurnLoopDetector {
    private readonly threshold: number;
    private readonly alertTimes = new Map<string, number>();
    private turnHash = new BoundedHash();
    private turnToolCount = 0;
    private turnToolNames: string[] = [];
    private turnComparable = true;
    private previousSignature: string | undefined;
    private repeatCount = 0;

    constructor(private readonly options: RepeatedTurnLoopDetectorOptions) {
        this.threshold = options.repeatThreshold ?? 3;
        if (!Number.isInteger(this.threshold) || this.threshold < 1) {
            throw new Error('Subagent loop repeatThreshold must be a positive integer.');
        }
        if (!Number.isFinite(options.cooldownMs) || options.cooldownMs < 0) {
            throw new Error('Subagent loop cooldownMs must be a non-negative finite number.');
        }
        if (typeof options.now !== 'function') {
            throw new Error('Subagent loop detector requires an injected clock.');
        }
    }

    recordTool(toolName: string, args: unknown): void {
        this.turnHash.add('tool');
        this.turnHash.add(toolName);
        const argsFingerprint = fingerprint(args);
        if (argsFingerprint === undefined) this.turnComparable = false;
        else this.turnHash.add(argsFingerprint);
        this.turnToolCount = Math.min(this.turnToolCount + 1, Number.MAX_SAFE_INTEGER);
        if (this.turnToolNames.length < MAX_ENTRIES) this.turnToolNames.push(summarize(toolName));
    }

    endTurn(hasToolCalls: boolean): RepeatedTurnLoopResult | undefined {
        const signature = `turn-v1:${this.turnToolCount}:${this.turnHash.digest()}`;
        const toolNames = this.turnToolNames;
        const toolCount = this.turnToolCount;
        const comparable = this.turnComparable;
        this.turnHash = new BoundedHash();
        this.turnToolCount = 0;
        this.turnToolNames = [];
        this.turnComparable = true;

        if (!hasToolCalls || toolCount === 0 || !comparable) {
            this.previousSignature = undefined;
            this.repeatCount = 0;
            return undefined;
        }

        if (signature === this.previousSignature) {
            this.repeatCount = Math.min(this.repeatCount + 1, Number.MAX_SAFE_INTEGER);
        } else {
            this.previousSignature = signature;
            this.repeatCount = 1;
        }
        if (this.repeatCount < this.threshold) return undefined;

        const now = this.options.now();
        if (!Number.isFinite(now)) throw new Error('Subagent loop detector clock must return a finite number.');
        const alertedAt = this.alertTimes.get(signature);
        if (alertedAt !== undefined && now - alertedAt < this.options.cooldownMs) return undefined;

        for (const [alertSignature, alertTime] of this.alertTimes) {
            if (now - alertTime >= this.options.cooldownMs) this.alertTimes.delete(alertSignature);
        }
        if (!this.alertTimes.has(signature) && this.alertTimes.size >= MAX_ALERT_SIGNATURES) {
            const oldest = this.alertTimes.keys().next().value as string | undefined;
            if (oldest !== undefined) this.alertTimes.delete(oldest);
        }
        this.alertTimes.set(signature, now);
        return { signature, repeatCount: this.repeatCount, toolNames };
    }
}

class BoundedHash {
    private first = 0x811c9dc5;
    private second = 0x9e3779b9;

    add(value: string): void {
        this.mix(value.length & 0xffff);
        this.mix((value.length / 0x10000) >>> 0);
        if (value.length <= MAX_TEXT) {
            for (let index = 0; index < value.length; index += 1) this.mix(value.charCodeAt(index));
        } else {
            const half = MAX_TEXT / 2;
            for (let index = 0; index < half; index += 1) this.mix(value.charCodeAt(index));
            for (let index = value.length - half; index < value.length; index += 1) {
                this.mix(value.charCodeAt(index));
            }
        }
        this.mix(0xffff);
    }

    digest(): string {
        return hex(this.first) + hex(this.second);
    }

    private mix(value: number): void {
        this.first = Math.imul(this.first ^ value, 0x01000193) >>> 0;
        this.second = Math.imul(this.second ^ value, 0x5bd1e995) >>> 0;
        this.second ^= this.second >>> 13;
    }
}

interface FingerprintState {
    hash: BoundedHash;
    nodes: number;
    nextReference: number;
    seen: WeakMap<object, number>;
    comparable: boolean;
}

function fingerprint(value: unknown): string | undefined {
    const state: FingerprintState = {
        hash: new BoundedHash(),
        nodes: 0,
        nextReference: 0,
        seen: new WeakMap<object, number>(),
        comparable: true,
    };
    appendValue(state, value, 0);
    return state.comparable ? state.hash.digest() : undefined;
}

function appendValue(state: FingerprintState, value: unknown, depth: number): void {
    if (!state.comparable) return;
    if (state.nodes >= MAX_NODES) {
        state.comparable = false;
        return;
    }
    state.nodes += 1;
    if (value === null) {
        state.hash.add('null');
        return;
    }

    const type = typeof value;
    state.hash.add(type);
    if (type === 'undefined') return;
    if (type === 'string') {
        const text = value as string;
        if (text.length > MAX_TEXT) {
            state.comparable = false;
            return;
        }
        state.hash.add(text);
        return;
    }
    if (type === 'number') {
        state.hash.add(numberText(value as number));
        return;
    }
    if (type === 'boolean' || type === 'bigint') {
        state.hash.add(String(value));
        return;
    }
    if (type === 'symbol' || type === 'function') {
        state.comparable = false;
        return;
    }

    appendObject(state, value as object, depth);
}

function appendObject(state: FingerprintState, value: object, depth: number): void {
    const reference = state.seen.get(value);
    if (reference !== undefined) {
        state.hash.add(`reference:${reference}`);
        return;
    }
    const assignedReference = state.nextReference;
    state.nextReference += 1;
    state.seen.set(value, assignedReference);
    state.hash.add(`object:${assignedReference}`);
    if (depth >= MAX_DEPTH) {
        state.comparable = false;
        return;
    }

    if (Array.isArray(value)) {
        if (value.length > MAX_ENTRIES) {
            state.comparable = false;
            return;
        }
        state.hash.add(`array:${value.length}`);
        for (let index = 0; index < value.length; index += 1) {
            state.hash.add(`index:${index}`);
            if (Object.prototype.hasOwnProperty.call(value, index)) appendValue(state, value[index], depth + 1);
            else state.hash.add('hole');
        }
        return;
    }
    if (value instanceof Date) {
        state.hash.add(`date:${numberText(value.getTime())}`);
        return;
    }

    const keys: string[] = [];
    try {
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) {
            state.comparable = false;
            return;
        }
        for (const key in value) {
            if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
            if (key.length > MAX_TEXT || keys.length >= MAX_ENTRIES) {
                state.comparable = false;
                return;
            }
            keys.push(key);
        }
        keys.sort();
    } catch {
        state.comparable = false;
        return;
    }
    state.hash.add(`keys:${keys.length}`);
    for (const key of keys) {
        state.hash.add(key);
        try {
            appendValue(state, (value as Record<string, unknown>)[key], depth + 1);
        } catch {
            state.comparable = false;
            return;
        }
    }
}

function summarize(value: string): string {
    if (value.length <= 160) return value;
    return `${value.slice(0, 80)}…${value.slice(-80)}`;
}

function numberText(value: number): string {
    if (Number.isNaN(value)) return 'NaN';
    if (Object.is(value, -0)) return '-0';
    return String(value);
}

function hex(value: number): string {
    return (value >>> 0).toString(16).padStart(8, '0');
}
