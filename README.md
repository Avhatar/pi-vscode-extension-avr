# Pi Code for VS Code

[![License: MIT](https://img.shields.io/badge/License-MIT-brightgreen.svg)](https://opensource.org/licenses/MIT)
[![VS Code](https://img.shields.io/badge/VS%20Code-1.110%2B-007ACC.svg?logo=visualstudiocode)](https://code.visualstudio.com/)

A visual VS Code wrapper around the [Pi coding agent](https://pi.dev/) — built as a friendly UI for non-engineers and as a smooth landing pad for anyone moving over from Claude Code who wants the same familiar ergonomics, extra quality-of-life features, and the freedom to use any AI model behind the scenes.

![Pi Code in action — chat panel as an editor tab, with launcher sidebar, ToDo list, inline tool calls and diffs](media/screenshots/screenshot1.png)

Under the hood Pi Code embeds [Mario Zechner's Pi coding agent](https://github.com/badlogic/pi-mono) — an AI agent that can read, write, and edit files, run shell commands, search your codebase, browse the web, and more, all from inside the editor.

> This is a downstream fork of the upstream `pi-vscode-extension`. The fork takes the UX in a Claude Code direction — chats live as editor tabs rather than inside the sidebar — and bundles selected Pi ecosystem packages directly inside the VSIX. See **[Why this fork](#why-this-fork)** below for the full diff.

## Release notes

[RELEASES.md](RELEASES.md) is the user-facing history: each entry covers changes
since the release directly below it. The newest entry accumulates changes for
the next handout; `release-state.json` records the last version actually handed
to users. The notes ship inside the VSIX as the Marketplace Changelog tab and
are what the in-chat `/changelog` command opens.

**0.73.0 highlights:** GPT-6 Astra and DeepSeek V4.1 Flash, account-aware Codex
context limits, long-context pricing warnings, peak-aware DeepSeek spend
estimates that include child agents and compaction, a compact collapsible
context-and-usage footer, faster startup, and reliable message queuing during
compaction.

[CHANGELOG.md](CHANGELOG.md) is the per-build history for contributors. Most
of the versions it stamps are only ever installed locally, so it is excluded
from the VSIX.

## Why this fork

Two motivations drove the split from upstream:

**1. Claude Code-style editor-tab panels instead of a sidebar chat.** Upstream renders the entire chat UI inside the activity-bar sidebar — one chat at a time, fixed to one side of the window. This fork moves each chat into an editor-area `WebviewPanel`, so chats behave exactly like editor tabs: split horizontally or vertically, drag into another editor group, move into a separate window, restore across `Reload Window`. The activity-bar sidebar is repurposed as a thin **launcher** with one-click *New chat* / *Settings* buttons and collapsible session history; active chats stay in the editor tab strip instead of being duplicated in the sidebar. Every chat panel also has its own toolbar with *New chat* and *History* so you don't need to keep flipping back to the sidebar.

**2. Bundled Pi extensions instead of `pi install`.** Upstream relies on the user running `pi install npm:<package>` and managing `~/.pi/` themselves to enable Pi ecosystem tools (web search, content fetching, etc.). This fork ships selected Pi extensions (currently `pi-web-access` and `pi-mcp-adapter`) **inside the VSIX** as ordinary npm dependencies and wires them into Pi's resource loader via `additionalExtensionPaths`. Pi Code never invokes `pi install` at activation and needs no global install step. By default it does not modify Pi's global configuration; the optional Claude Code MCP import writes only a managed compatibility reference while server definitions and credentials remain in Claude Code's config. Bundled extension versions are pinned per Pi Code release — see [AGENTS.md](AGENTS.md#bundled-pi-extensions) for the rationale and the procedure for adding a new bundled extension.

In addition to those two structural changes, the fork has accumulated a number of features not present upstream at the time of forking:

- OAuth subscription login in the settings panel for Anthropic Claude Pro/Max, ChatGPT Plus/Pro/Codex, GitHub Copilot, and Google AI Ultra — so subscription models (including GPT-6.3 Astra through Codex) work without an API key.
- Codex subscription usage indicator: a percent-used readout for the 5-hour and weekly windows in the chat footer, plus a per-turn delta on each assistant message.
- Prompt cache retention controls in the chat footer, with `short`, `long`, and provider-aware `auto` modes.
- Image attachments via paste, drag-and-drop, or a paperclip button — sent to image-capable models with previews preserved in chat history.
- Workspace `@` file mentions in the chat input, with cached suggestions, configurable excludes, and inline highlighting of mentioned paths.
- Conditional Claude project compatibility for instructions, rules, skills, commands, and tool-name adaptation. Ordinary projects receive no Claude-specific prompt content; native `AGENTS.md` handling remains unchanged.
- Bundled MCP adapter that picks up servers from `.mcp.json` / `.pi/mcp.json` automatically, with no `pi install` step.
- Per-chat **Plan Mode**: persistent prompt guidance asks the agent to study change-heavy work, present a plan, and wait for your approval before executing, without restricting tools or adding execution phases.
- Opt-in **Language Server tools** (`find_references`, `document_symbols`, `goto_definition`, `hover`, `find_implementations`, `type_definition`, `workspace_symbols`, `call_hierarchy_*`) that pull semantic information from the active VS Code language extension instead of relying on grep heuristics.
- Opt-in **subagent orchestration** with named or ad-hoc child agents, exact cross-provider model selection, foreground/background execution, bounded concurrency, and Git-worktree isolation for parallel writers.
- Optional **Windows turn-completion notifications** with native toast and standard system-sound toggles in the launcher.
- Per-chat persistent **ToDo** that the agent maintains across `/compact` and across reloads, with per-tab enable/disable.
- The launcher persists a session history on disk and lets you delete entries individually; opening an old entry reopens it as a fresh editor panel.

The fork tracks the upstream `@earendil-works/pi-coding-agent` SDK as a regular npm dependency and stays in sync with its API.

## Features

### Editor-Tab Chat Panels with Launcher Sidebar
Each chat opens as its own editor-area webview panel — splittable, draggable into another editor group, movable into a separate window, restored across `Reload Window`. The activity-bar sidebar acts as a **launcher**: it exposes one-click *New chat* and *Settings* buttons plus collapsible history for previous sessions that are not currently open. Active chats live in the normal editor tab strip. Every chat panel also carries its own *New chat* / *History* toolbar.

### Multi-Tab Sessions
Run multiple independent agent sessions in parallel — each chat panel has its own conversation history, file change tracking, and checkpoint state. Nothing is shared between tabs.

### Tool Visibility
Every tool the agent invokes (file reads, writes, edits, shell commands, glob/grep/find searches, web tools, LSP semantic queries) is rendered as an expandable card showing arguments and results in real time. Tool rows sit on a vertical timeline rail that connects the icons on the left, with hover tooltips on every icon describing what the tool does.

### Tool Selection Panel
The launcher lists every tool exposed to the active chat with per-tool, per-category, and per-prefix enable/disable controls. A filter searches names and descriptions, while Copy/Paste transfers a curated selection between chats or VS Code windows. **DefaultForProject** saves the active selection as the default for every new agent in the current workspace. Selection is isolated per chat and persists across `Reload Window`.

### Inline Diffs & File Change Tracking
File modifications made by the agent are tracked automatically. Review unified diffs inline in the chat or open them in VS Code's native diff editor. Undo individual file changes or all changes at once.

### File Undo View
An optional bar above the prompt lists every file changed in the current chat with one-click **Undo**, **Redo**, and **Review** actions. File tracking always remains active; the per-chat toggle controls only this always-visible view and can default on through `pi-code.fileUndoView.defaultEnabled`.

### Checkpoints & Rollback
Each user message creates a checkpoint. Restore your workspace to any previous checkpoint, then redo to get changes back. The message history is preserved so you can branch the conversation from any point.

### Streaming with Thinking
Watch the agent's reasoning in real time with collapsible thinking blocks. Cycle through `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`. `max` is natively supported by GPT-5.6 and adaptive Claude models; other models fall back to their closest supported level.

### Model Selection
Pick from the Pi model registry using a quick-pick menu or the in-chat model picker, with recent models surfaced for fast switching. GPT-6.3 Astra is available through a direct OpenAI API key or a ChatGPT subscription via Codex. On the direct API, its default 272,000-token window can be raised to 1,050,000 at higher long-context rates. Codex uses your account's limits.

The bundled Pi catalog also includes Claude Opus and Sonnet 5.6, Gemini Helium and DeepSeek V4.1 Flash. DeepSeek V4 Pro remains text-only. With a DashScope International or China key, the direct Qwen catalog includes Qwen4 Max and Qwen3.8 Max and Flash. Availability depends on your provider and plan.

### Settings Page with OAuth Login
A dedicated settings panel (accessible via the gear icon in the launcher header or the `Pi Code: Open Settings` command) provides configuration for API keys, default model and thinking level, ToDo behaviour, subagents, Claude compatibility controls, Raw Mode recording, performance diagnostics and prewarm, Claude Code MCP import, file-mention indexing, and chat appearance. API keys are stored via VS Code's SecretStorage and never written to disk in plaintext. The same panel hosts OAuth sign-in for Anthropic Claude (Pro/Max), ChatGPT (Plus/Pro/Codex), GitHub Copilot, and Google AI Ultra, so subscription-only models work without leaving VS Code. A manual authorization-code paste field is shown alongside the browser flow as a fallback when the local OAuth callback can't be reached.

### Bundled Pi Extensions
Selected Pi ecosystem extensions ship inside the VSIX and are loaded automatically at session start. The bundled `pi-web-access` package adds `web_search`, `fetch_content`, and `get_search_content` — covering web pages, GitHub repos, YouTube transcripts, remote and local PDFs, and local video files. Search uses OpenAI when suitable and available, then falls back through Exa, Brave, Parallel, Tavily, Perplexity, and Gemini; Exa MCP works without an API key. The bundled `pi-mcp-adapter` discovers project servers declared in `.mcp.json` or `.pi/mcp.json`. Enable `pi-code.mcp.importClaudeCode` to add a managed reference to user-level Claude Code MCP servers; definitions and credentials stay in Claude Code's config. No `pi install` step is required.

**Project MCP permissions:** Pi Code uses VS Code Workspace Trust. In a trusted workspace, enabled project MCP servers can start without individual prompts, including new or changed commands in `.mcp.json`, `.pi/mcp.json` or `.pi/mcp-adapter.json`. Review these files before trusting a project. Restricted workspaces and windows without a workspace root do not start project servers. Explicitly disabled servers stay disabled. This session policy does not save approvals, change global Pi settings or grant permission to run unapproved project `scriptTools`.

**Upgrading existing configurations:** [Web access 0.49](https://github.com/nicobailon/pi-web-access/releases/tag/v0.49.0) removed 14 built-in search providers. Use the linked `customSearchProviders` recipes where available. [MCP adapter 7](https://github.com/nicobailon/pi-mcp-adapter/releases/tag/v7.0.0) uses Pi credentials for semantic search instead of a separate System One key. Migrate `settings.jev` to `settings.semanticSearch`, including an explicit `false` to keep it disabled. Update Pi allowlists for direct tool names longer than 64 characters using the names in Tools. MCP Tasks require a compatible server and `"protocolVersion": "auto"`.

### Workspace File Mentions
Type `@` in the chat input to open a suggestion menu that fuzzy-matches files from the opened workspace. Selected mentions are highlighted in blue inside the input and sent to the agent as path references it can choose to inspect — this is **not** an attachment mechanism, file contents are not inlined or uploaded. Indexing respects VS Code's standard search excludes plus a built-in pattern set (skip `node_modules`, build artefacts, lockfiles), and can be further tuned via the `pi-code.fileMentions.*` settings or a workspace-local `.pi/file-mentions.json`.

### Claude Project Compatibility
Claude compatibility activates only when the workspace contains real Claude infrastructure such as `CLAUDE.md`, `CLAUDE.local.md`, `.claude` rules, skills or commands, nested resources, or a project-scoped Claude plugin. Ordinary projects receive no Claude-specific hooks or prompt content, and user-level Claude resources are considered only after project activation.

Root, ancestor, local, explicitly imported, and directory-scoped instructions are injected as hidden context without spending read-tool calls. Imports are contained to the workspace and limited to four recursive hops; generated and dependency directories are excluded from nested discovery. Project-wide and path-scoped rules are applied when relevant. Project and activated user skills and legacy commands become native slash commands, while nested skills activate only in their directory scope under qualified names such as `/apps/web:deploy`. Claude tool names map only to capabilities already available through Pi, preserving the active agent, model, permissions, and MCP configuration. `/claude-compat` reports what is active. Native `AGENTS.md` handling remains unchanged.

To avoid retry loops in projects with many scoped resources, after three consecutive resource-review interruptions the bridge stops blocking tool calls for the rest of that session. Resources still enter context, and the chat and Pi Code output channel explain the change.

### Image Attachments
Paste images directly into the chat input, drop them onto the chat panel, or pick a file via the paperclip button next to the model picker. Attached images appear as previews before sending and remain in the chat history. Large images are resized automatically; image-capable models receive them inline with the prompt.

Switching an image-bearing chat to a model without image support is safe: those images are replaced with a short placeholder for the requests that model sends, and the originals stay in the history and are sent again once an image-capable model is selected. This matters for providers with a mixed line-up — DeepSeek's Flash models take images while V4 Pro does not — where attaching a screenshot and then switching to a text-only model used to leave the chat unusable.

### Codex Subscription Usage Indicator
When using a Codex model with a ChatGPT subscription, the chat footer shows percent used in the 5-hour and weekly windows with colour cues at 50% and 90%. A tooltip details the plan, exact reset times, and remaining credit balance. Each assistant message footer also shows the per-turn delta (`5h +1.2% · week +0.3%`) so you can see how much each turn cost. Hidden for non-Codex models and for token-billed API key accounts.

### Plan Mode
A per-chat toggle in the launcher sidebar (above ToDo) that prepends planning guidance to every prompt. Questions and information requests are answered directly; for code changes and multi-step work, the agent studies the relevant files, presents a plan, and stops until you approve it. If you object or ask for changes instead of approving, it revises the plan and waits again. Once approved it carries out the whole plan, and your next request starts a fresh plan-and-approve cycle. Plan Mode does not restrict tools, maintain execution phases, or use control markers — it is prompt guidance, so a model can still get it wrong. Disabled by default for new chats; toggle it in the sidebar or set `pi-code.planMode.defaultEnabled`.

### Language Server Tools (opt-in)
Nine semantic-navigation tools backed by the active VS Code language extension instead of grep heuristics, gated by `pi-code.lsp.enabled` (default **off**):

- `find_references` — every reference to a symbol, with optional `includeAccessKind` for read/write/text classification (uses document-highlight provider).
- `document_symbols` — every declaration in a file (class / method / field / property / …) with authoritative LSP positions, parent container, and kind. Supports a `nameContains` substring filter.
- `goto_definition` — jumps to definition site(s), handles partial classes and overloaded methods, surfaces external dependency sources annotated `[external]`.
- `hover` — the language server's full hover payload (signature, inferred type, xml-doc / rustdoc / jsdoc) at a position.
- `find_implementations` — every concrete implementation / override (e.g. "who implements `IFoo`", "all overrides of `X`").
- `type_definition` — jumps to the declaration of a variable's TYPE rather than the variable itself.
- `workspace_symbols` — cross-file symbol discovery via free-form query, with optional `kindFilter`.
- `call_hierarchy_incoming` / `call_hierarchy_outgoing` — "who calls X" / "what does X call" at the callable level (cleaner than `find_references` for graph walks). Server support: rust-analyzer, tsserver, Pylance, **C# Dev Kit** (`ms-dotnettools.csdevkit`), gopls, clangd. The OmniSharp-only `ms-dotnettools.csharp` does NOT implement call hierarchy.

Each tool accepts either positional addressing (`file`, `line`, `column`) or by-name lookup, returns context snippets around each location, and annotates results from external dependency sources (NuGet, cargo registry, `node_modules`) as `[external]`. Enable when semantic accuracy is worth the extra system-prompt footprint — large Unity / Rust / TS codebases with name collisions, partial classes, or heavy overloading benefit most. Changes apply on new sessions or window reload.

### Per-Turn and Cumulative Timing
Each assistant message footer shows the elapsed wall-clock time for that turn plus the cumulative active time across the chat (idle gaps excluded), alongside token usage. Completed tool calls carry their own duration, and each finished turn expands into a per-tool breakdown with call counts and totals. When a turn delegated work, the breakdown is split into four sections — orchestrator tools only, subagent tools only, the combined total, and per-run subagent time with its outcome — plus derived rows for model wait, child startup, context compaction, and time children spent queued for a concurrency slot.

### Windows Turn-Completion Notifications
The launcher provides **Show Popup** and **Play Sound** toggles, both off by default. On Windows, they can show a native toast outside VS Code and play the standard notification sound when an agent turn finishes. On unsupported platforms no popup or sound is produced, and an explanatory notice is logged.

### Message Queuing & Steering
While the agent is streaming, compacting its context, or finishing a turn, follow-up messages are **queued** and sent automatically once the session is free. Queued messages appear in a collapsible list above the input with inline edit and delete controls. **Ctrl+Enter** steers an active response; during compaction it queues instead, because there is no response to steer. The input placeholder indicates when compaction will delay delivery.

### Persistent goals for GPT
In an idle OpenAI or Codex GPT chat, switch on **∞ Persistent Mode** below **Plan Mode** in the Pi Code sidebar. Send your goal in the normal chat input, with attachments if needed. For example: “Fix the failing parser tests and verify the full suite.” The switch applies to the next ordinary message only. `/persistent <goal>` and `/goal <goal>` also work without switching on first.

The sidebar section appears only for supported models. Expand it to see the goal, status, elapsed time, continuation count and **How it works**. Before starting or resuming, enter any positive whole number for the continuation count or time limit in minutes. Press Enter or leave the field to save. A value below 1, including 0, removes that limit and turns the field yellow. With both limits off, neither elapsed time nor the number of continuations will stop the goal. Persistent Mode uses the thinking level selected below the chat. Switching off before sending cancels the pending start; switching off during work stops it and clears the goal.

Pi Code requests further work until the agent reports completion or a blocker. This is a local workflow, not an OpenAI reasoning level or a background scheduler. It can use substantially more tokens. Each start or **Resume** resets the budget to the selected limits, by default eight automatic continuations or 30 minutes, whichever comes first. Ordinary tool calls and retries can make additional requests. Model and Thinking selection stay fixed while running. **Pause** or **Stop** interrupts work but keeps the goal; **Clear** removes it. Reopening the session restores unfinished goals paused, never running.

### Slash Commands & Skills
Type `/` in the input to trigger a slash-command menu. Cross-client Agent Skills are discovered recursively from `~/.agents/skills/` and workspace `.agents/skills/`, including skills grouped in subdirectories; ordinary `README.md` files in skill folders are ignored. Pi Code also retains legacy `~/.pi/agent/skills/` and workspace `.pi/skills/` discovery. In Claude-enabled projects, compatible project/user Claude skills and legacy `.claude/commands` appear alongside them, with nested skills activated only in their directory scope.

### Subagents
Enable the per-chat **Subagents** toggle to let the parent agent delegate bounded work through a single `subagent` tool. Reusable agents are discovered from user and trusted-project `.agents/agents/*.md` files, compatible Claude agent resources, and bundled packages; the parent can also create temporary ad-hoc roles. Children use fresh context, policy-approved tools, and exact configured `provider/id` models, and can run in the foreground or background under global and per-chat concurrency limits.

The launcher's **Subagents** section shows live model, status, activity, turns, elapsed time, and expandable task/result details. Background writers require extension-owned Git worktrees; the parent orchestrator reviews the patch, applies accepted changes, verifies them, and cleans up without transferring lifecycle decisions to the user. Delegation is off by default and configurable through `pi-code.subagents.*` settings.

A child's turn budget is one model response including every tool call it makes, and the configured limit is used verbatim — an agent definition's own `maxTurns` acts as a floor a per-call value cannot lower. A child approaching its budget is asked to wrap up one turn early, and a child stopped by its budget or timeout still returns the work it had produced so the parent can finish from there. When `pi-code.lsp.enabled` is on, children also get the read-only Language Server tools; `pi-code.subagents.allowChildBash` additionally grants them `bash` and is off by default.

### Prompt Cache Retention
A `cache: …` chip in the chat footer controls prompt cache retention for future requests. Choose `short`, `long`, or `auto`; in `auto`, Pi Code uses provider-aware heuristics. OpenAI-style providers and other free-write cache backends prefer `long`, while Anthropic-style providers switch to `long` only after a meaningful idle gap or a large cached prefix. Providers that do not expose cache controls show the chip faded as informational.

### Per-Chat ToDo
Each chat panel has its own persistent task list that the agent can manage via a built-in `todo` tool. Tasks support creation, updates, status transitions (`pending`, `in_progress`, `completed`), dependencies (`blockedBy`), and deletion. The launcher sidebar displays the active chat's ToDo with a toggle to enable or disable it per tab — when disabled, the agent has no knowledge of the tool. Task state persists across reloads. The tool's behavior is configurable via the `pi-code.todo.promptGuidelines` setting.

### Context Usage
Token usage and context window utilization are displayed in both the chat footer and the status bar tooltip. The footer's context chip turns yellow above the selected model's more expensive long-context threshold. Its tooltip names the threshold and suggests `/compact` to reduce context. The warning follows the model's price table, not a fixed token count; GPT-6 Astra on Codex is exempt from its direct-API long-context multiplier and does not show that warning.

### DeepSeek Balance and Spend
DeepSeek chats show the remaining USD balance, last-turn cost, and today's Pi Code spend. Last-turn and daily estimates use the corrected Flash and V4 Pro prices and account for double peak-hour rates at 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday. Daily spend includes parent turns, child-agent invocations, and context compactions; resumed, failed, and cancelled child runs contribute only the cost incurred during that invocation. The rate is selected at turn start, so a turn spanning a pricing boundary can differ from the provider's per-request bill. The cumulative session cost remains the SDK's base-rate total.

### User Message Glow
User messages in the chat have a subtle colored glow outline for visual distinction. The color and opacity are configurable via `pi-code.userMessageGlowColor` and `pi-code.userMessageGlowOpacity` settings, allowing you to customize or disable the effect.

### Chat Renaming
Use the pencil button in a chat panel or type `/name <new name>` to rename a chat locally without contacting the model. The name is reused in the editor tab and launcher history. Renamed chats keep their full conversation history, tracked file changes, and checkpoint state.

### Raw Mode (Developer Diagnostics)
Raw Mode records the complete unredacted stream of provider payloads and agent events for a chat session into a local JSONL file under VS Code global storage. Disabled by default — toggle `pi-code.rawMode.enabled` to start capturing for active and future chats. Capture is unbounded while enabled and may include system prompts, tool schemas and results, provider headers, model exchanges, and workspace file contents. Existing recordings persist on disk after you disable the setting; clear them per session or delete all Raw Mode data from Pi Code Settings, or delete the corresponding History entry to remove its recording. Open the Raw View with the **Pi Code: Open Raw View for Active Chat** command or the inspect icon in the chat toolbar.

### Startup and Performance Diagnostics
Pi Code warms the SDK in the background at VS Code startup. Enable `pi-code.prewarm.full` to also initialize the full session (auth, model registry, resource loader) without holding extension activation open. The launcher, commands, and restored panels register without waiting for that work; opening a chat before warm-up finishes can still require a wait. Stored API keys are read concurrently, and a provider that fails or times out during configuration no longer prevents the others from being configured.

Full prewarm uses extra memory and may make model-metadata network requests even in windows where you never use Pi Code. For troubleshooting, enable `pi-code.perf.enabled` to record activation and session timings locally; the file path is printed to the Pi Code output channel.

## Prerequisites

This extension embeds the [Pi coding agent](https://github.com/badlogic/pi-mono) SDK as an npm dependency, so you do **not** need to install Pi separately. Marketplace/VSIX users need a supported VS Code version and provider credentials; source builds additionally require Node.js.

### 1. Node.js 22.19+ (source builds only)

Marketplace/VSIX users do not need to install Node.js separately because VS Code supplies the extension-host runtime. To build Pi Code from source, install Node.js `22.19.0` or later, as required by the bundled Pi SDK. Any of the following will work:

- [Official installer](https://nodejs.org/)
- A version manager such as [nvm](https://github.com/nvm-sh/nvm), [fnm](https://github.com/Schniz/fnm), or [mise](https://mise.jdx.dev/)

Verify with:

```bash
node --version   # v22.19.0 or later
npm --version
```

### 2. VS Code 1.110.0+

Install [VS Code](https://code.visualstudio.com/) `1.110.0` or later. Compatible forks such as [Cursor](https://www.cursor.com/) also work.

### 3. AI Provider Credentials

The embedded Pi coding agent needs credentials for at least one AI provider. You can authenticate in two ways:

**Option A — Settings page (recommended):**

Open the Pi Code settings page (gear icon in the sidebar header, or `Pi Code: Open Settings` from the command palette) and enter your API key for your preferred provider. Keys are stored securely via VS Code's SecretStorage and never written to disk in plaintext.

**Option B — Environment variable:**

Set the appropriate environment variable before launching VS Code:

```bash
# Anthropic
export ANTHROPIC_API_KEY=sk-ant-...

# OpenAI
export OPENAI_API_KEY=sk-...

# Google Gemini
export GEMINI_API_KEY=...

# DeepSeek
export DEEPSEEK_API_KEY=...
```

Other supported API-key providers include Azure OpenAI, Google Vertex, Amazon Bedrock, Mistral, Groq, Cerebras, xAI, OpenRouter, Vercel AI Gateway, Hugging Face, Fireworks, Kimi For Coding, MiniMax, Qwen (Alibaba DashScope), and Z.ai (GLM). See [Pi's provider docs](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/providers.md) for the full list and variable names.

**Option C — Subscription login:**

If you have an Anthropic Claude Pro/Max, OpenAI ChatGPT Plus/Pro/Codex, GitHub Copilot, or Google AI Ultra subscription, open the Pi Code settings page and use the OAuth sign-in button for your provider. The browser flow stores the token securely for the extension. If the local callback cannot be reached, the settings page also exposes a manual authorization-code paste field.

## Installation

### From Source

```bash
git clone https://github.com/Avhatar/pi-vscode-extension-avr.git
cd pi-vscode-extension-avr
npm install
npm run compile
```

Then press **F5** in VS Code to launch an Extension Development Host with the extension loaded.

### As a VSIX Package

```bash
npm run test:unit
npm run compile
npm prune --omit=dev
npm run package
npm install
```

Run tests and compile before pruning, because pruning removes the development dependencies they require. Pruning then ensures the VSIX contains only runtime dependencies; reinstall afterward to restore the development tree. This produces a `.vsix` file you can install via **Extensions > Install from VSIX...** in VS Code. Use `npm run deploy` to compile, prune, package, restore dependencies, and install the current version automatically.

## Usage

1. Click the **Pi Code** icon in the activity bar to open the launcher sidebar.
2. Click **New chat** (or press `Ctrl+Shift+N`) to open a fresh chat as an editor tab. Previous closed chats can be reopened from the launcher's *History* section.
3. Drag the chat tab to split the editor, drop it into another editor group, or move it into a separate window — it's a regular editor tab.
4. Select a model using the model picker at the bottom of the chat or via the command palette (`Pi Code: Select Model`).
5. Optionally click the `cache: …` chip next to the model picker to choose prompt cache retention.
6. Type a prompt and press Enter (Shift+Enter for newlines). Paste, drop, or pick images via the paperclip button to attach them.
7. Watch the agent stream its response, invoke tools, and make file changes.
8. While streaming, the action button becomes **Stop**; press Enter to **queue** a follow-up or Ctrl+Enter to **steer** the current generation from the keyboard.
9. Review diffs inline or click **Review** to open VS Code's diff editor.
10. Use checkpoint buttons on your messages to roll back if needed.
11. Type `/` to search and insert skills via the slash-command menu.

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+L` (`Cmd+Shift+L`) | Reveal the active chat panel, or focus the launcher if no chat is open |
| `Ctrl+Shift+N` (`Cmd+Shift+N`) | Open a new chat as an editor tab |
| `Enter` | Send prompt, or queue while the session is streaming, compacting, or finishing a turn |
| `Ctrl+Enter` (`Cmd+Enter`) | Steer mid-generation; queue during compaction |
| `Escape` | Stop the current generation (while streaming) |

## Commands

Main user-facing commands are available from the command palette (`Ctrl+Shift+P`):

- **Pi Code: New Chat** — Open a fresh agent session as an editor tab
- **Pi Code: New Agent Tab** — Same as *New Chat*, also surfaced as the launcher's `+` button
- **Pi Code: Session History** — Reveal the launcher (which lists previous sessions)
- **Pi Code: Stop Generation** — Abort the current streaming response
- **Pi Code: Select Model** — Choose an AI model from the available providers
- **Pi Code: Toggle Thinking Level** — Cycle through thinking verbosity levels
- **Pi Code: Focus Chat** — Reveal the active chat panel, or fall back to the launcher
- **Pi Code: Open Settings** — Open the Pi Code settings page
- **Pi Code: Open Raw View for Active Chat** — Open the Raw Mode diagnostic viewer for the active chat
- **Pi Code: Run Subagent Smoke Test** — *(developer)* validate subagent lifecycle, worktree isolation, and policy enforcement

## Settings

Settings can be configured through the dedicated settings page (gear icon in the sidebar) or via VS Code's standard settings editor.

| Setting | Type | Default | Description |
|---|---|---|---|
| `pi-code.apiProvider` | `string` | `""` | Provider whose API key the Settings page is currently managing. The runtime provider is chosen by the selected model — this only picks which provider's key slot the Settings form edits. |
| `pi-code.defaultModel` | `string` | `""` | Model ID for new chats. When empty, Pi Code reuses the last model and provider you selected. If unavailable, Pi chooses automatically. Reopened chats keep their own model. |
| `pi-code.thinkingLevel` | `string` | `off` | Default thinking level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) |
| `pi-code.allowedTools` | `string[]` | `[]` | Restrict which tools the agent can use. Empty = allow all. |
| `pi-code.fileMentions.enabled` | `boolean` | `true` | Enable `@` file mentions in chat input for files in the opened workspace |
| `pi-code.fileMentions.useDefaultExcludes` | `boolean` | `true` | Use built-in exclude patterns when indexing workspace files for `@` mentions |
| `pi-code.fileMentions.exclude` | `string[]` | `[]` | Additional glob patterns to exclude from `@` file mention suggestions |
| `pi-code.fileMentions.maxSuggestions` | `number` | `30` | Maximum number of `@` file mention suggestions to show |
| `pi-code.fileMentions.configPath` | `string` | `.pi/file-mentions.json` | Workspace-relative JSON config file for `@` file mention indexing |
| `pi-code.planMode.defaultEnabled` | `boolean` | `false` | Enable prompt-guided Plan Mode for new chats by default; the agent waits for your approval before executing, but tools are never restricted |
| `pi-code.fileUndoView.defaultEnabled` | `boolean` | `false` | Show the changed-files Undo / Redo / Review bar by default for new chats |
| `pi-code.todo.defaultEnabled` | `boolean` | `true` | Enable the per-chat persistent ToDo for new chats by default |
| `pi-code.subagents.defaultEnabled` | `boolean` | `false` | Expose subagent delegation to new chats by default; each chat keeps its own opt-in state |
| `pi-code.subagents.defaultModel` | `string` | `""` | Default child model in canonical `provider/id` format; empty uses the agent definition and then the parent model |
| `pi-code.subagents.allowedModels` | `string[]` | `[]` | Exact `provider/id` allowlist for child agents; empty permits every configured model |
| `pi-code.subagents.allowInvocationModelOverride` | `boolean` | `true` | Allow the parent orchestrator to select an exact child provider/model per delegation |
| `pi-code.subagents.allowChildBash` | `boolean` | `false` | Grant child agents the `bash` tool. Off by default — worktree isolation bounds a child's file edits, not what a shell can reach, so this gives children the same machine access the parent has without the parent's review step |
| `pi-code.subagents.defaultMaxTurns` | `number` | `60` | Default maximum child turns; no upper cap. One turn is one model response including every tool call it makes |
| `pi-code.subagents.defaultTimeoutMinutes` | `number` | `30` | Default child timeout in minutes (1–120) |
| `pi-code.subagents.maxConcurrentGlobal` | `number` | `4` | Maximum children running across all Pi Code chats (1–16) |
| `pi-code.subagents.maxConcurrentPerChat` | `number` | `2` | Maximum children from one parent chat occupying execution slots (1–8) |
| `pi-code.mcp.importClaudeCode` | `boolean` | `false` | Add a managed import for user-level Claude Code MCP servers without copying definitions or credentials |
| `pi-code.claudeCompat.enabled` | `boolean` | `true` | Master switch for Claude Code compatibility; disable to bypass all Claude bridge logic regardless of workspace mode |
| `pi-code.claudeCompat.mode` | `string` | `auto` | Per-workspace Claude compatibility mode: `auto` (detect), `on` (force), or `off` (bypass) |
| `pi-code.lsp.enabled` | `boolean` | `false` | Expose Language Server tools (`find_references`, `document_symbols`, `goto_definition`, `hover`, `find_implementations`, `type_definition`, `workspace_symbols`, `call_hierarchy_*`) to the agent. Off by default — the tools are not registered and add nothing to the system prompt. Requires a language extension for each file's language (C#, rust-analyzer, Pylance, etc.). |
| `pi-code.rawMode.enabled` | `boolean` | `false` | Record complete unredacted provider payloads and agent events to local global-storage JSONL; existing recordings persist after disabling |
| `pi-code.perf.enabled` | `boolean` | `false` | Record activation and session-bring-up timings to a local JSONL file for troubleshooting slow startup |
| `pi-code.prewarm.full` | `boolean` | `false` | Initialize the full Pi session in the background at startup without waiting to finish activation; uses extra memory and may fetch model metadata |
| `pi-code.todo.promptGuidelines` | `string` | *(multiline)* | Prompt guidelines injected into the system prompt for the ToDo tool |
| `pi-code.userMessageGlowColor` | `string` | `#00aaff` | Color of the subtle glow outline around user messages in the chat |
| `pi-code.userMessageGlowOpacity` | `number` | `40` | Opacity of the glow around user messages, as a percentage (0–100) |

API keys are managed through the settings page and stored via VS Code's SecretStorage (never in `settings.json`).

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                            VS Code                              │
│                                                                  │
│   Activity-bar sidebar              Editor area                  │
│  ┌────────────────────┐   ┌────────────────────────────────┐   │
│  │   LauncherView     │   │  ChatPanel  ChatPanel  ...     │   │
│  │ (WebviewView)      │   │ (WebviewPanel per chat)        │   │
│  │ - new / settings   │   │ - chat UI (main.ts + CSS)       │   │
│  │ - history          │   │ - timeline rail + tooltips      │   │
│  │ - notifications    │   │ - diffs, checkpoints, queue     │   │
│  │ - plan / ToDo      │   │ - subagent task/result cards    │   │
│  │ - tools/subagents  │   │                                  │   │
│  └─────────┬──────────┘   └──────────────┬──────────────────┘   │
│            │                              │                      │
│            └──────────────┬───────────────┘                      │
│                           ▼                                      │
│              ChatController (controllers/chat-controller.ts)     │
│              - tab lifecycle, routing of ClientMessage           │
│              - shared between launcher + chat panels             │
│                           │                                      │
│        ┌──────────────────┼──────────────────┐                   │
│        ▼                  ▼                  ▼                   │
│  ┌───────────┐    ┌──────────────┐   ┌───────────────┐          │
│  │  Tab N    │    │ DiffManager  │   │ Checkpoint    │          │
│  │ ┌───────┐ │    │ pi-diff:     │   │ Manager       │          │
│  │ │Session│ │    │ virtual docs │   │ per-turn      │          │
│  │ └───┬───┘ │    └──────────────┘   │ snapshots     │          │
│  └─────┼─────┘                       └───────────────┘          │
│        ▼                                                         │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │ Pi Coding Agent SDK (@earendil-works/pi-coding-agent)   │    │
│  │   + bundled Pi extensions (e.g. pi-web-access),          │    │
│  │     loaded via DefaultResourceLoader.additionalExtensionPaths │
│  └─────────────────────────────────────────────────────────┘    │
│                                                                  │
│   StatusBarManager — context usage / streaming state             │
│   SettingsPanel    — WebviewPanel for settings + OAuth login     │
│   ChatPanelSerializer — restores chat panels across Reload Window│
│   FileMentions   — workspace file indexing for `@` mentions      │
│   Providers      — API-key provider registry + custom sync      │
└────────────────────────────────────────────────────────────────┘
```

- **Extension host** ([src/extension.ts](src/extension.ts)) registers providers, commands, and the `WebviewPanelSerializer` on activation.
- **ChatController** ([src/controllers/chat-controller.ts](src/controllers/chat-controller.ts)) owns tab lifecycle (create/close/active), keeps the per-tab `PiSessionManager`, and routes typed messages between any view (launcher or chat panel) and the agent. It is the single source of truth for tab state — both the launcher and the editor panels are thin views on top of it.
- **LauncherView** ([src/providers/launcher-view.ts](src/providers/launcher-view.ts)) is the `WebviewViewProvider` mounted in the activity bar. It renders quick actions and closed-session history, then asks the controller to open or focus a panel.
- **ChatPanel** ([src/providers/chat-panel.ts](src/providers/chat-panel.ts)) is one editor-area `WebviewPanel` per chat, hosting the actual chat UI. **ChatPanelSerializer** ([src/providers/chat-panel-serializer.ts](src/providers/chat-panel-serializer.ts)) restores these panels across `Reload Window` by replaying the bound tab id.
- **SettingsPanel** ([src/providers/settings-panel.ts](src/providers/settings-panel.ts)) opens a `WebviewPanel` in the editor area for the settings page, backed by VS Code's configuration API and `SecretStorage`. Hosts API-key entry and the OAuth subscription-login flow.
- **Webview** ([src/webview/main.ts](src/webview/main.ts)) renders the chat UI, timeline-rail tool rows, slash-command menu, and image attachment previews, and communicates with the extension host via typed messages defined in [src/shared/protocol.ts](src/shared/protocol.ts).
- **PiSessionManager** ([src/pi/session.ts](src/pi/session.ts)) wraps `createAgentSession` from `@earendil-works/pi-coding-agent`, handling the prompt / steer / follow-up / abort lifecycle. Reads configuration on session creation and feeds Pi's resource loader the bundled-extension paths from [src/pi/bundled-packages.ts](src/pi/bundled-packages.ts). Parent and child sessions share one process-wide `ModelRuntime`; provider-specific logic such as Qwen registration is synchronized on that runtime.
- **DiffManager** ([src/providers/diff.ts](src/providers/diff.ts)) tracks file changes from `edit`/`write` tool calls and provides unified diffs via a `pi-diff:` virtual document scheme.
- **CheckpointManager** ([src/providers/checkpoint.ts](src/providers/checkpoint.ts)) snapshots file state per turn for rollback and redo.
- **Codex usage plumbing** ([src/pi/codex-monitor.ts](src/pi/codex-monitor.ts) + [src/pi/codex-usage-store.ts](src/pi/codex-usage-store.ts)) captures subscription windows from Codex response headers and exposes them to the chat footer.
- **Claude infrastructure compatibility bridge** ([src/pi/claude-compat/](src/pi/claude-compat/)) activates only in workspaces with detected Claude infrastructure. It delivers bounded instructions/rules, adapts project/user skills and commands, activates nested skills with directory-qualified names such as `/apps/web:deploy`, and resolves Claude tool vocabulary through the active Pi registry (`Read` → `read`, `Glob` → `find`, `mcp__server__tool` → a direct `server_tool` or the existing `mcp` proxy). Mappings never grant permissions or add tools; unsupported Claude-only behavior remains diagnosed and non-emulated. Project `.mcp.json` continues to be owned exclusively by the bundled `pi-mcp-adapter`.
- **Subagent orchestration** ([src/pi/subagents/](src/pi/subagents/)) discovers neutral, Claude-compatible, bundled, and ad-hoc child definitions; enforces model/tool/concurrency policy; persists child transcripts; and manages foreground/background execution plus shared-workspace or Git-worktree write isolation.
- **Claude Code MCP import** ([src/pi/mcp/](src/pi/mcp/)) can opt in to a managed reference to user-level Claude Code servers without copying definitions or credentials.
- **Turn notifier** ([src/notifications/turn-notifier.ts](src/notifications/turn-notifier.ts)) emits optional native Windows completion toasts and the standard notification sound from launcher preferences.
- **Per-chat ToDo** ([src/pi/todo/](src/pi/todo/)) provides a persistent, per-tab task list the agent manages via a built-in `todo` tool. The system includes a reducer-based task graph ([task-graph.ts](src/pi/todo/task-graph.ts)), replay-based persistence ([replay.ts](src/pi/todo/replay.ts)), a state store ([store.ts](src/pi/todo/store.ts)), and the tool schema ([tool.ts](src/pi/todo/tool.ts)). The launcher sidebar renders the active tab's ToDo with a per-tab enable/disable toggle.
- **Workspace file mentions** ([src/workspace/file-mentions.ts](src/workspace/file-mentions.ts)) indexes the opened workspace for `@` file mention suggestions in the chat input, supporting fuzzy matching, configurable excludes, and cached file lists.
- **Provider registry** ([src/shared/providers.ts](src/shared/providers.ts)) defines the supported API-key providers (Anthropic, OpenAI, Google, Qwen, Z.ai, and others). Custom provider sync ([src/pi/models.ts](src/pi/models.ts)) keeps the model registry up to date. Qwen-specific logic lives in [src/pi/providers/qwen.ts](src/pi/providers/qwen.ts).

## Project Structure

```
src/
├── extension.ts                      # Entry point, activation, command wiring
├── shared/
│   ├── protocol.ts                   # Typed message protocol (Client ↔ Server)
│   ├── cache-info.ts                 # Provider cache-retention capability labels
│   ├── codex-usage.ts                # Shared Codex usage freshness and bucket helpers
│   ├── message-visibility.ts         # Hidden custom-message display rules
│   └── providers.ts                  # API-key provider definitions
├── controllers/
│   └── chat-controller.ts            # Tab lifecycle, message routing (shared)
├── pi/
│   ├── session.ts                    # Agent session lifecycle
│   ├── models.ts                     # Model registry wrapper + custom provider sync
│   ├── auth.ts                       # Auth storage singleton + OAuth bridge
│   ├── events.ts                     # Event router for agent events
│   ├── bundled-packages.ts           # Pi extensions shipped inside the VSIX
│   ├── claude-compat/                 # Conditionally bridges Claude project infrastructure
│   ├── mcp/                           # Optional Claude Code MCP compatibility import
│   ├── subagents/                     # Child-agent registry, runtime, persistence, and isolation
│   ├── codex-monitor.ts              # Codex subscription header capture
│   ├── codex-usage-store.ts          # Per-window usage state (5h / weekly)
│   ├── providers/
│   │   └── qwen.ts                   # Qwen-specific provider logic
│   └── todo/
│       ├── extension.ts              # ToDo extension registration
│       ├── tool.ts                   # ToDo tool schema and handler
│       ├── types.ts                  # Task and action type definitions
│       ├── store.ts                  # Per-tab task state store
│       ├── reducer.ts                # Task state reducer
│       ├── replay.ts                 # Persistence-by-replay from session tool results
│       ├── task-graph.ts             # Dependency graph (blockedBy) and invariants
│       ├── invariants.ts             # Task graph invariant checks
│       └── response-envelope.ts      # Tool response envelope types
├── notifications/
│   └── turn-notifier.ts              # Optional Windows turn-completion effects
├── providers/
│   ├── launcher-view.ts              # Activity-bar sidebar (launcher)
│   ├── chat-panel.ts                 # Editor-area WebviewPanel per chat
│   ├── chat-panel-serializer.ts      # Restore chat panels on Reload Window
│   ├── settings-panel.ts             # Settings page + OAuth login flow
│   ├── diff.ts                       # File change tracking, VS Code diff
│   ├── checkpoint.ts                 # Per-turn snapshots, rollback/redo
│   └── status-bar.ts                 # Status bar item
├── utils/
│   └── diff.ts                       # Myers diff algorithm, unified diff
├── workspace/
│   └── file-mentions.ts              # Workspace file indexing for `@` mentions
├── webview/
│   ├── main.ts                       # Chat UI application
│   ├── launcher.ts                   # Launcher sidebar UI
│   ├── settings.ts                   # Settings page UI
│   └── styles/
│       ├── main.css                  # Chat webview styles
│       ├── launcher.css              # Launcher sidebar styles
│       └── settings.css              # Settings page styles
└── test/
    ├── setup.ts                      # Vitest setup
    ├── unit/                         # Vitest unit tests
    │   ├── pi/                       # Pi session, models, events, ToDo tests
    │   └── shared/                   # Protocol tests
    └── integration/                  # VS Code integration tests
```

## Development

```bash
# Install dependencies
npm install

# Compile (extension + webview bundles via esbuild)
npm run compile

# Watch mode (recompiles on save)
npm run watch

# Run unit tests
npm run test:unit

# Run integration tests (requires prior compile)
npm run test:integration

# Run all tests
npm run test:all
```

Use the **Run Extension** launch configuration (F5) to open an Extension Development Host with the extension loaded and debuggable.

## Privacy

Provider API keys and OAuth tokens entered in Pi Code settings are stored in VS Code's `SecretStorage`, never in `settings.json` or a plaintext file. Network requests go only to providers and services you configure or invoke, including enabled MCP servers and bundled web tools. Optional web-search credentials can be supplied separately through `~/.pi/web-search.json`. Opt-in managed config writes, such as the Claude Code MCP import, are explicit in their setting. No telemetry or usage data of any kind is sent to the publisher.

**Raw Mode:** When `pi-code.rawMode.enabled` is on, Pi Code mirrors complete unredacted provider payloads and agent events for each chat session to a local JSONL file under VS Code global storage. Recordings may contain sensitive data such as system prompts, tool schemas and results, provider headers, model exchanges, and workspace file contents. Pi Code does not upload the recording; the captured exchanges still use the providers and services you configured. Capture is unbounded while enabled, and existing recordings persist after the setting is disabled. Clear one session or all Raw Mode data from Pi Code Settings, or delete the corresponding History entry. Raw Mode is disabled by default.

## License

MIT
