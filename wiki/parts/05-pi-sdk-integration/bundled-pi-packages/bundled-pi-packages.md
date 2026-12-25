# bundled-pi-packages

## Stance

Bundled Pi packages are a policy, not a mechanism. The mechanism is trivial (a hardcoded list + absolute path resolution + feeding paths to `DefaultResourceLoader`). The policy is: **the VSIX is self-contained**. `pi install npm:<pkg>` writes to `~/.pi/settings.json` and downloads to `~/.pi/npm/node_modules/`, which is not part of the VSIX, not owned by the extension, and not guaranteed to survive a marketplace install. Bundling costs one entry in `BUNDLED_PI_PACKAGES` and one production dependency; the upshot is deterministic, offline, uninstallable behavior.

## Role

[`BUNDLED_PI_PACKAGES`](../../../../src/pi/bundled-packages.ts#L11) is a `readonly string[]` naming npm packages that ship in the VSIX. Current entries:

- `pi-web-access` 0.49.0 — search, custom readers and local/remote PDF support. Fourteen former built-in search providers were removed; see the [migration recipes](https://github.com/nicobailon/pi-web-access/blob/v0.49.0/docs/custom-providers.md).
- `pi-mcp-adapter` 7.0.1 — independent of the Claude-compat MCP import path. Semantic search uses Pi credentials and `settings.semanticSearch` instead of `settings.jev` (even for `false`). MCP Tasks require a compatible server with `protocolVersion: "auto"`. The `extract` parameter is absent unless extraction is configured for allowed servers. Direct tool names longer than 64 characters are shortened with a hash; use the displayed names for Pi allowlists.

[`getBundledPiPackagePaths(extensionRoot, log?)`](../../../../src/pi/bundled-packages.ts#L25) resolves each name against `${extensionRoot}/node_modules/<name>`, checks existence, and returns the surviving absolute paths. Missing packages are skipped and logged — a defensive behavior for stale dev checkouts where a listed package was uninstalled without updating the list.

The paths are then handed to `DefaultResourceLoader.additionalExtensionPaths` in [`_buildResourceLoader`](../../../../src/pi/session.ts#L670). The SDK's own package-manager machinery treats each directory as a local `pi-package`: it reads the package's `package.json`, finds the `pi.extensions` and `pi.skills` manifests, and auto-registers whatever the package declares. No separate skills wiring in Pi Code is needed.

Bundled packages may declare `pi.skills` we did not opt into — pi-web-access shipped a `librarian` research skill before 0.14; the retained filter currently matches nothing. Pi Code hides those at the loader boundary via `DefaultResourceLoader.skillsOverride`: [`filterBundledPackageSkills`](../../../../src/pi/bundled-packages.ts#L50) drops any skill whose name is in [`HIDDEN_BUNDLED_PACKAGE_SKILLS`](../../../../src/pi/bundled-packages.ts#L37) **and** whose `filePath` physically lives inside one of the bundled package directories. A same-named skill in `.agents/skills` or `~/.pi/agent/skills` is never hidden. The package's extension tools keep loading; only the skill disappears from the agent's skill list and the `/` menu.

## Role — workspace trust for project MCP servers

Trusted VS Code parent sessions set the bundled adapter's `mcp-project-servers` flag to `allow` before binding extensions. Newly discovered or changed project servers need no per-server prompt. The adapter still owns disabled entries, lazy discovery, authentication and individual tool approvals. Restricted projects stay blocked even with a global allow policy. Pi Code does not write `mcp-project-approvals.json` or change global settings to grant access.

Adapter 7's flag covers project `scriptTools` as well. [createMcpScriptGuard](../../../../src/pi/mcp/workspace-trust.ts) checks the adapter's normal policy without that flag at `session_start` and blocks calls to unapproved scripts by their direct and gateway names. Keep the bundled `dist/config.js` and `dist/project-server-trust.js` helpers and verify them on adapter upgrades.

## Role — packaging constraints

The mechanism only works if the VSIX actually contains the packages. Four rules:

1. **The package must be a production dependency in the root `package.json`.** `devDependencies` are stripped by `npm prune --omit=dev` before packaging (see [Part I § bundle-targets-and-esbuild](../../01-extension-host-substrate/bundle-targets-and-esbuild/bundle-targets-and-esbuild.md)) and will not be in the VSIX.
2. **`.vscodeignore` must not filter `node_modules/**`.** Any broad filter (even with `!node_modules/@earendil-works/**` exceptions) strips hoisted transitive dependencies and breaks activation. Current `.vscodeignore` leaves `node_modules/` alone, keep it that way. **Narrow per-file globs are safe and in use**: `node_modules/pi-web-access/banner.png`, `node_modules/pi-mcp-adapter/cli.js`, `**/*.map`, etc. prune only specific files and never touch the hoisted `@earendil-works` tree. Note the vsce quirk: a bare pattern like `*.map` matches **root-level files only**, so recursive pruning needs `**/*.map`.
3. **Don't call `pi install` from extension code or lifecycle scripts.** No activation-time package install and no calls into `~/.pi/`; bundled resources still arrive only through `additionalExtensionPaths`.
4. **Repair and verify the physical runtime tree after every reification step.** Pi SDK 0.82.1 shipped a shrinkwrap that pinned vulnerable nested `brace-expansion` 5.0.7, and 1.0.1 stopped publishing a shrinkwrap at all. The root declares 5.0.12, and `scripts/ensure-safe-brace-expansion.js --repair` removes a nested copy older than that floor when one exists, so Pi's `minimatch` resolves the root package. Root `postinstall` repairs after install; because `npm prune` restores the shrinkwrapped copy, packaging repairs again and then verifies before `vsce` runs. This local deterministic repair never downloads packages or writes user-global Pi state.

## Keywords

**Types:**
- `BUNDLED_PI_PACKAGES` — const array [bundled-packages.ts:11](../../../../src/pi/bundled-packages.ts#L11)
- `HIDDEN_BUNDLED_PACKAGE_SKILLS` — denylist of bundled-package skills hidden from agents (`librarian` today) [bundled-packages.ts:37](../../../../src/pi/bundled-packages.ts#L37)

**Methods:**
- `getBundledPiPackagePaths(extensionRoot, log?)` — [bundled-packages.ts:61](../../../../src/pi/bundled-packages.ts#L61)
- `filterBundledPackageSkills(skills)` — drops denylisted skills that live inside bundled package dirs; wired as `DefaultResourceLoader.skillsOverride` [bundled-packages.ts:50](../../../../src/pi/bundled-packages.ts#L50)
- `ensure-safe-brace-expansion.js --repair` — install-time nested-package repair and package-time physical-resolution verification

**Attributes / markers:**
- Path resolution: `${extensionRoot}/node_modules/<name>`
- Missing package handling: skip + log (never throw)
- Handed to SDK as: `DefaultResourceLoader.additionalExtensionPaths`

**Namespaces:**
- [src/pi/bundled-packages.ts](../../../../src/pi/bundled-packages.ts) — the entire module

## Lifecycle edges

**Depends on:**
- [session-lifecycle](../session-lifecycle/session-lifecycle.md) — the resource loader that consumes the paths is built there.
- [Part I § bundle-targets-and-esbuild](../../01-extension-host-substrate/bundle-targets-and-esbuild/bundle-targets-and-esbuild.md) — the packaging invariants that keep the packages inside the VSIX.

**Used by:**
- [bundle-targets-and-esbuild](../../01-extension-host-substrate/bundle-targets-and-esbuild/bundle-targets-and-esbuild.md) — VSIX contents depend on `node_modules/` hoisting rules honored by the current `.vscodeignore`; bundled Pi extensions ride the same tree.
- [packaging-and-release](../../11-auxiliary-systems/packaging-and-release/packaging-and-release.md) — bundled Pi extensions must be production deps so `npm prune --omit=dev` doesn't strip them.
- [session-lifecycle](../session-lifecycle/session-lifecycle.md) — `additionalExtensionPaths` is fed from this list.

## See also

- **Rule — add a new bundled Pi extension in four steps.** (1) `npm install <package> --save` — MUST be a production dependency. (2) Append the name to `BUNDLED_PI_PACKAGES`. (3) Confirm `.vscodeignore` doesn't exclude `node_modules/<pkg>/**`. (4) Smoke-test the produced VSIX in a clean VS Code window; new tools should show in the tool list, new skills in the `/` menu (minus any names in `HIDDEN_BUNDLED_PACKAGE_SKILLS`).
- **Rule — never call `pi install npm:<pkg>` from extension code or lifecycle scripts.** It writes to user-global state and pollutes the install; the local `brace-expansion` repair is not a Pi package install and never touches `~/.pi/`.
- **Rule — a bundled package's own writes to user-global Pi state are assessed when it is added or upgraded, not assumed away.** Pi Code's own code never writes `~/.pi/settings.json`, but a package loaded through `additionalExtensionPaths` runs with the same rights as any Pi extension. `pi-mcp-adapter` 5.0.0 and later add `-builtin:mcp` to the user's global `extensions` once per adapter version, so Pi's built-in MCP stops running beside the adapter that supersedes it. The adapter suppresses this when handed a config path, but both channels for that — `createMcpAdapter({ configPath })` and a `--mcp-config` argument — are out of reach here: the adapter's main entry is TypeScript that only Pi's loader executes, and the argv belongs to VS Code. The write is accepted deliberately and is bounded: once per version, skipped when the user already has an explicit `builtin:mcp` entry, and reversible in `pi config`.
- **Rule — do not rely on transitive dependencies.** Declare the Pi package explicitly in the root `package.json`. `npm prune --omit=dev` cannot drop what's a direct production dep; it can drop packages only reachable through another dep.
- **Pattern — the SDK reads the package manifest.** You don't wire skills or extensions manually. Ensure the package's `package.json` correctly declares `pi.extensions` and `pi.skills`; the SDK does the rest. Skills the project did not request are filtered via `skillsOverride` (`HIDDEN_BUNDLED_PACKAGE_SKILLS`) before they reach agents.
- **Pitfall — Pi extension versions are pinned to the VSIX release.** Upgrading a bundled Pi extension requires cutting a new Pi Code release. Tradeoff: an upstream regression in a bundled extension can't break the plugin between our releases; a fix requires a release.
- **Pitfall — missing package = silent skip.** If the extensionRoot's `node_modules` is missing a listed package (e.g. developer nuked `node_modules` and forgot `npm install`), `getBundledPiPackagePaths` logs and moves on. Activation will not crash; the affected extension will simply be unavailable at runtime.
- **Pitfall — audit metadata can lag behind the repaired tree.** While the SDK still shipped a shrinkwrap it named `brace-expansion` 5.0.7, so `npm audit` could report it after postinstall removed that nested directory. Release acceptance checks `verify:runtime-dependencies` and the VSIX contents. The guard is kept even now that no shrinkwrap is published, because a future SDK release can start pinning transitive dependencies again.
