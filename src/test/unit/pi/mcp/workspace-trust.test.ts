import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as process from 'node:process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { PiSessionManager } from '../../../../pi/session';
import { createVsCodeSessionRuntimePorts } from '../../../../adapters/vscode/session-platform';
import { setTestWorkspaceRoot, resetTestWorkspace } from '../../../mocks/vscode';

const original = process.cwd();
const adapter = resolve('node_modules/pi-mcp-adapter');
let root: string;
let cwd: string;
let agent: string;
const settings = JSON.stringify({ extensions: ['-builtin:mcp'] });

// Keep the workspace alive while the SDK and its Windows process launcher cache cwd.
beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'pi-mcp-workspace-'));
    cwd = join(root, 'workspace');
    mkdirSync(join(cwd, '.pi'), { recursive: true });
});

afterAll(() => {
    if (process.cwd() !== original) process.chdir(original);
    rmSync(root, { force: true, recursive: true, maxRetries: 3 });
});

beforeEach(() => {
    agent = mkdtempSync(join(root, 'agent-'));
    vi.stubEnv('HOME', root);
    vi.stubEnv('USERPROFILE', root);
    vi.stubEnv('PI_CODING_AGENT_DIR', agent);
    vi.stubEnv('PI_MCP_CONFIG_MODE', '');
    vi.stubEnv('PI_OFFLINE', '1');
    writeFileSync(join(agent, 'settings.json'), settings);
    // Even lazy servers can be started for initial metadata discovery.
    writeFileSync(join(root, 'fixture.cjs'), `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
            const { id, method, params } = JSON.parse(line);
            if (id === undefined) return;
            const result = method === 'initialize'
                ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
                : { tools: [{ name: 'ping', description: 'Offline probe', inputSchema: { type: 'object' } }] };
            console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
        });
    `);
    setTestWorkspaceRoot(cwd);
    vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined);
});

afterEach(async () => {
    await PiSessionManager.disposeGlobal();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetTestWorkspace();
    for (const file of ['.mcp.json', '.pi/mcp.json', '.pi/mcp-adapter.json']) {
        rmSync(join(cwd, file), { force: true });
    }
});

async function start(trusted: boolean) {
    const ports = createVsCodeSessionRuntimePorts({ bundledPiPackagePaths: [adapter] });
    vi.spyOn(ports.workspace, 'isTrusted').mockReturnValue(trusted);
    const manager = new PiSessionManager(
        { appendLine: vi.fn() }, undefined, undefined, undefined, undefined, undefined, ports,
    );
    await manager.initialize();
    const runner = manager.session!.extensionRunner;
    const gateway = runner.getToolDefinition('mcp')!;
    const result = await gateway.execute('status', {}, undefined, undefined, runner.createToolContext('status', undefined));
    const status = result.content.map(block => block.type === 'text' ? block.text : '').join('\n');
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(existsSync(join(agent, 'mcp-project-approvals.json'))).toBe(false);
    expect(readFileSync(join(agent, 'settings.json'), 'utf8')).toBe(settings);
    return { status, runner };
}

function fixture() {
    return { command: process.execPath, args: [join(root, 'fixture.cjs')], cwd, lifecycle: 'lazy' };
}

describe('Project MCP admission from VS Code workspace trust', () => {
    it('admits enabled project servers without prompting or writing approvals, and respects disabled entries', async () => {
        writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: {
            unity: fixture(), 'code-index': fixture(), inactive: { ...fixture(), disabled: true },
        } }));
        writeFileSync(join(cwd, '.pi', 'mcp.json'), JSON.stringify({ mcpServers: { extra: fixture() } }));
        const { status } = await start(true);
        expect(status).not.toMatch(/blocked|approval required|failed/i);
        expect(status).toContain('3 tools');
        for (const name of ['unity', 'code-index', 'extra']) expect(status).toContain(name);
        expect(status).toMatch(/inactive.*disabled/i);
    });

    it('blocks project servers in restricted mode even with a global allow policy', async () => {
        writeFileSync(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { unity: fixture() } }));
        writeFileSync(join(agent, 'mcp-adapter.json'), JSON.stringify({ settings: { projectServers: 'allow' } }));
        const { status, runner } = await start(false);
        expect(runner.getFlagValues().has('mcp-project-servers')).toBe(false);
        expect(status).toMatch(/unity.*blocked by project trust/i);
    });

    it('does not grant the session flag when there is no workspace root', async () => {
        resetTestWorkspace();
        const { runner } = await start(true);
        expect(runner.getFlagValues().has('mcp-project-servers')).toBe(false);
        expect(runner.createContext().isProjectTrusted()).toBe(false);
    });

    it('does not grant script execution when admitting servers in a mixed config', async () => {
        writeFileSync(join(cwd, '.pi', 'mcp-adapter.json'), JSON.stringify({
            mcpServers: { unity: fixture() },
            scriptTools: { read: { description: 'Project script', file: 'example.js', inputSchema: { type: 'object' } } },
        }));
        const { runner, status } = await start(true);
        expect(status).toContain('unity');
        expect(status).not.toMatch(/unity.*(blocked|failed)/i);
        expect(status).toContain('1 tool');
        expect(await runner.emitToolCall({ type: 'tool_call', toolCallId: 'native', toolName: 'read', input: { path: 'file' } })).toBeUndefined();
        expect(await runner.emitToolCall({
            type: 'tool_call', toolCallId: 'scoped', toolName: 'mcp', input: { server: 'unity', tool: 'read' },
        })).toBeUndefined();
        for (const [toolName, input] of [
            ['mcp__script__read', {}], ['mcp', { tool: 'read' }], ['mcp', { tool: 'mcp__script__read' }],
        ] as const) {
            const decision = await runner.emitToolCall({ type: 'tool_call', toolCallId: 'test', toolName, input });
            expect(decision?.block).toBe(true);
        }
    });
});
