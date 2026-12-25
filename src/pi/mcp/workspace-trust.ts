import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExtensionContext, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import type { LoadedMcpConfig } from 'pi-mcp-adapter/config';

// Adapter 7's mcp-project-servers flag also admits scriptTools. Ask the same
// bundled adapter which scripts its normal print-mode policy would block,
// without the server flag. Do not write approvals or duplicate its hashing.
async function blockedScripts(adapterPath: string, ctx: ExtensionContext): Promise<Set<string>> {
    const moduleUrl = (file: string) => pathToFileURL(join(adapterPath, 'dist', file)).href;
    const config: {
        setPiMcpConfigEnabled(enabled: boolean): void;
        loadMcpConfigWithSources(overridePath: undefined, cwd: string): LoadedMcpConfig;
    } = await import(moduleUrl('config.js'));
    config.setPiMcpConfigEnabled(true);
    const loaded = config.loadMcpConfigWithSources(undefined, ctx.cwd);
    if (!loaded.projectScriptTools?.size) return new Set();
    const trust = await import(moduleUrl('project-server-trust.js'));
    const result = await trust.applyProjectServerTrust(loaded, ctx);
    const blocked = new Set<string>();
    for (const name of result.blockedScriptTools.keys()) {
        blocked.add(name);
        blocked.add(`mcp__script__${name}`);
    }
    return blocked;
}

/** Guard direct and gateway calls, including after a session reload. */
export function createMcpScriptGuard(adapterPath: string): ExtensionFactory {
    return pi => {
        let blocked: Set<string> | undefined;
        pi.on('session_start', async (_event, ctx) => {
            blocked = undefined;
            if (ctx.isProjectTrusted()) blocked = await blockedScripts(adapterPath, ctx);
            else blocked = new Set(); // The adapter itself rejects all project entries.
        });
        pi.on('tool_call', event => {
            const gateway = event.toolName === 'mcp' && event.input.server === undefined;
            if (!gateway && !event.toolName.startsWith('mcp__script__')) return;
            const name = gateway ? event.input.tool : event.toolName;
            if (typeof name === 'string' && (!blocked || blocked.has(name))) {
                return { block: true, reason: 'Project MCP script tools require separate approval.' };
            }
        });
    };
}
