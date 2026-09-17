import { describe, expect, it, vi } from 'vitest';
import { registerSubagentTool } from '../../../../pi/subagents/tool';
import { SubagentRunError } from '../../../../pi/subagents/runtime';

describe('parent subagent tool', () => {
    it('registers one parallel tool with delegation guidelines and named catalog', () => {
        const registerTool = vi.fn();
        registerSubagentTool({ registerTool } as any, {
            definitions: [{
                name: 'reviewer',
                description: 'Review evidence',
                model: { provider: 'deepseek', id: 'reasoner' },
                source: 'project',
            }],
            execute: vi.fn(),
        });

        expect(registerTool).toHaveBeenCalledTimes(1);
        const tool = registerTool.mock.calls[0][0];
        expect(tool.name).toBe('subagent');
        expect(tool.executionMode).toBe('parallel');
        expect(tool.description).toContain('reviewer');
        expect(tool.description).toContain('deepseek/reasoner');
        const guidelines = tool.promptGuidelines.join('\n');
        expect(guidelines).toContain('already opted into autonomous delegation');
        expect(guidelines).toContain('If none fits');
        expect(guidelines).toContain('sibling `subagent` calls');
        expect(guidelines).toContain('model: "inherit"');
        expect(guidelines).toContain('must not present a final answer while background children remain active');
        expect(guidelines).toContain('mandatory follow-up');
    });

    it('returns a persistent id immediately for a background spawn', async () => {
        let tool: any;
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(async () => ({
                agentId: 'background-1',
                model: { provider: 'deepseek', id: 'reasoner' },
                background: true as const,
            })),
        });
        const result = await tool.execute('background-call', {
            task: 'Review in background.', background: true,
        }, undefined, undefined, {});
        expect(result.content[0].text).toContain('background-1');
        expect(result.details).toMatchObject({ agentId: 'background-1', status: 'queued' });
    });

    it('routes persistent lifecycle actions by agent id without requiring a spawn task', async () => {
        let tool: any;
        const control = vi.fn(async () => ({
            text: 'Persistent transcript.',
            details: { agentId: 'child-1', name: 'reviewer', status: 'completed' as const },
        }));
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(),
            control,
        });
        const result = await tool.execute('control-1', {
            action: 'inspect', agentId: 'child-1',
        }, undefined, undefined, {});
        expect(control).toHaveBeenCalledWith(
            'inspect',
            expect.objectContaining({ action: 'inspect', agentId: 'child-1' }),
            undefined,
            expect.any(Function),
        );
        expect(result.content).toEqual([{ type: 'text', text: 'Persistent transcript.' }]);
    });

    it('forwards action: review by agentId through services.control', async () => {
        let tool: any;
        const control = vi.fn(async () => ({
            text: '[review patch] auth.ts: +12 / -3',
            details: { agentId: 'child-1', name: 'reviewer', status: 'completed' as const },
        }));
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [{
                name: 'reviewer',
                description: 'Review evidence',
                model: { provider: 'deepseek', id: 'reasoner' },
                source: 'project',
            }],
            execute: vi.fn(),
            control,
        });
        const result = await tool.execute('review-1', {
            action: 'review', agentId: 'child-1',
        }, undefined, undefined, {});
        expect(control).toHaveBeenCalledWith(
            'review',
            expect.objectContaining({ action: 'review', agentId: 'child-1' }),
            undefined,
            expect.any(Function),
        );
        expect(result.content).toEqual([{ type: 'text', text: '[review patch] auth.ts: +12 / -3' }]);
        expect(result.details).toMatchObject({ agentId: 'child-1', status: 'completed' });
    });

    it('forwards transient name and uses it for initial progress display', async () => {
        let tool: any;
        const execute = vi.fn(async (_invocation, _signal, progress) => {
            progress({ agentId: 'child-1', name: 'summarizer', status: 'running' });
            return {
                agentId: 'child-1',
                result: 'Done.',
                model: { provider: 'openai', id: 'parent' },
                turnCount: 1,
                truncated: false,
            };
        });
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute,
        });
        const updates: unknown[] = [];

        const result = await tool.execute('call-1', {
            task: 'Summarize.',
            name: 'summarizer',
        }, undefined, (update: unknown) => updates.push(update), {});

        expect(execute).toHaveBeenCalledWith(expect.objectContaining({
            task: 'Summarize.',
            name: 'summarizer',
        }), undefined, expect.any(Function));
        expect(result.details.name).toBe('summarizer');
        expect((updates[0] as any).details.name).toBe('summarizer');
    });

    it('forwards named and ad-hoc parameters and returns the bounded child result', async () => {
        let tool: any;
        const execute = vi.fn(async (_invocation, _signal, progress) => {
            progress({ agentId: 'child-1', name: 'reviewer', status: 'running' });
            return {
                agentId: 'child-1',
                result: 'Review complete.',
                model: { provider: 'deepseek', id: 'reasoner' },
                turnCount: 2,
                truncated: false,
            };
        });
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute,
        });
        const updates: unknown[] = [];

        const result = await tool.execute('call-1', {
            task: 'Review auth.',
            agent: 'reviewer',
            instructions: 'Focus on races.',
            model: { provider: 'deepseek', id: 'reasoner' },
            tools: ['read'],
            maxTurns: 5,
            timeoutMinutes: 2,
        }, undefined, (update: unknown) => updates.push(update), {});

        expect(execute).toHaveBeenCalledWith(expect.objectContaining({
            task: 'Review auth.',
            agent: 'reviewer',
            instructions: 'Focus on races.',
            model: { provider: 'deepseek', id: 'reasoner' },
            tools: ['read'],
            maxTurns: 5,
            timeoutMinutes: 2,
        }), undefined, expect.any(Function));
        expect(result.content[0].text).toContain('Review complete.');
        expect(result.details).toMatchObject({ status: 'completed', model: { provider: 'deepseek', id: 'reasoner' } });
        expect(updates.length).toBeGreaterThanOrEqual(2);
    });

    it('names the agentId in the foreground result the model actually reads', async () => {
        let tool: any;
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(async () => ({
                agentId: 'foreground-1',
                result: 'Review complete.',
                model: { provider: 'deepseek', id: 'reasoner' },
                turnCount: 3,
                truncated: false,
            })),
        });

        const result = await tool.execute('call-1', { task: 'Review auth.' }, undefined, undefined, {});

        expect(result.content[0].text).toContain('agentId=foreground-1');
        expect(result.content[0].text).toContain('turns=3');
        expect(result.details).toMatchObject({ agentId: 'foreground-1' });
    });

    it('names the preserved worktree so the parent never has to locate one by hand', async () => {
        let tool: any;
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(async () => ({
                agentId: 'isolated-1',
                result: 'Implemented the slice.',
                model: { provider: 'deepseek', id: 'reasoner' },
                turnCount: 9,
                truncated: false,
                isolationPath: '/storage/subagents/worktrees/isolated-1',
            })),
        });

        const result = await tool.execute('call-1', {
            task: 'Implement the slice.', isolation: 'worktree',
        }, undefined, undefined, {});

        expect(result.content[0].text).toContain('/storage/subagents/worktrees/isolated-1');
        expect(result.content[0].text).toContain('action="review"');
        expect(result.details).toMatchObject({
            agentId: 'isolated-1',
            isolationPath: '/storage/subagents/worktrees/isolated-1',
        });
    });

    it('tells the caller that a worktree is reachable only through the lifecycle actions', () => {
        const registerTool = vi.fn();
        registerSubagentTool({ registerTool } as any, { definitions: [], execute: vi.fn() });

        const guidelines = registerTool.mock.calls[0][0].promptGuidelines.join('\n');
        expect(guidelines).toContain('`Subagent handle:` line naming its agentId');
        expect(guidelines).toContain('never locate one by hand');
    });

    it('documents what a turn costs so the caller does not under-budget the child', () => {
        const registerTool = vi.fn();
        registerSubagentTool({ registerTool } as any, { definitions: [], execute: vi.fn() });

        const tool = registerTool.mock.calls[0][0];
        expect(tool.parameters.properties.maxTurns.description)
            .toContain('one turn is one model response together with every tool call it makes');
        expect(tool.promptGuidelines.join('\n')).toContain('Leave `maxTurns` unset');
    });

    it('surfaces a stranded child partial output instead of only the failure reason', async () => {
        let tool: any;
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(async () => {
                throw new SubagentRunError(
                    'max-turns',
                    'Subagent exceeded its maximum turn count.',
                    'stranded-1',
                    'Refactored CardData and started on CardView.',
                );
            }),
        });

        await expect(tool.execute('call-1', { task: 'Refactor.' }, undefined, undefined, {}))
            .rejects.toThrowError(expect.objectContaining({
                message: expect.stringContaining('Refactored CardData and started on CardView.'),
            }));
    });

    it('leaves a failure without salvage untouched', async () => {
        let tool: any;
        const failure = new SubagentRunError('runtime-error', 'Child runtime exploded.', 'broken-1');
        registerSubagentTool({ registerTool(value: any) { tool = value; } } as any, {
            definitions: [],
            execute: vi.fn(async () => { throw failure; }),
        });

        await expect(tool.execute('call-1', { task: 'Refactor.' }, undefined, undefined, {}))
            .rejects.toBe(failure);
    });
});
