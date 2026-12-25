const { execFileSync, execSync } = require('node:child_process');

const executionOptions = {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
};
const output = process.platform === 'win32'
    ? execSync('npx.cmd @vscode/vsce ls', executionOptions)
    : execFileSync('npx', ['@vscode/vsce', 'ls'], executionOptions);

const forbiddenPrefixes = ['standalone/'];
const packagedFiles = output.split(/\r?\n/).map((line) => line.trim().replaceAll('\\', '/')).filter(Boolean);
const violations = packagedFiles.filter((file) =>
    forbiddenPrefixes.some((prefix) => file.startsWith(prefix))
);

if (violations.length > 0) {
    console.error('Standalone client files would be included in the VSIX:');
    for (const file of violations) console.error(`- ${file}`);
    process.exit(1);
}

// MCP regex search needs the Node worker when no matching native binary is available.
const unwanted = packagedFiles.filter(file =>
    file.endsWith('node_modules/recheck-jar/recheck.jar') || file.endsWith('node_modules/recheck/lib/browser.js')
);
const required = ['index.js', 'lib/main.js', 'lib/synckit-worker.js'];
const missing = required.filter(name => !packagedFiles.some(file => file.endsWith(`node_modules/recheck/${name}`)));
if (unwanted.length || missing.length) {
    for (const file of unwanted) console.error(`Unexpected recheck payload: ${file}`);
    for (const name of missing) console.error(`Missing recheck runtime file: ${name}`);
    process.exit(1);
}

console.log('VSIX boundary verified: standalone/** is excluded and the recheck Node runtime is intact.');
