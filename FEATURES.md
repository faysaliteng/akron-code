# What Akron Code can do

This list names the parts and where each one lives in the code. How to use them stands in the
[knowledge base](docs/KNOWLEDGE-BASE.md) and in the [docs](https://akroncode.dev/docs/); what changed in which version
stands in the [changelog](CHANGELOG.md).

| Part | What it does | Where it lives |
|---|---|---|
| Chat with any model | Subscriptions through their makers' own CLIs, API keys, local models; Auto picks one for each message | `electron/llm.js`, `electron/model-catalog.js`, `electron/orch-router.js` |
| Agents | Tools for files, shell, web and code, helpers that work side by side, plans as a quiet list | `electron/tools.js`, `electron/swarm.js`, `src/components/` |
| SwoopDive | The one way Akron works at your screen, with a pointer of its own | `swoopdive/`, `electron/swoopdive-chat.js`, `electron/swoopdive-drive.js`, [docs/SWOOPDIVE.md](docs/SWOOPDIVE.md) |
| Browser Bot | An extension for your browser that acts on the app's word | `resources/akron-browser-bot/` |
| Connectors, plugins, skills | MCP servers, plugin bundles, skills of your own | `electron/connector-catalog.js`, `electron/mcpregistry.js`, `electron/mcpoauth.js`, `resources/skills/` |
| Automations | Jobs at a time, on a file or Git change, or from a chat service | `electron/scheduler.js`, `src/components/AutomationsView.jsx` |
| Editor | Monaco with language servers, a terminal and Git | `electron/ide/`, `src/ide/` |
| Office and media | Documents, tables, slides, PDF, pictures and video | `resources/skills/`, `electron/media-gen.js` |
| Phone | Chats, approvals and runs on your phone | `mobile/` |
| Command line and server | The same agent without a window | `electron/cli/`, `docker/akron-server/` |
| The app itself | A Rust shell (Tauri) around a Node back end and a React front end | `src-tauri/`, `electron/`, `src/` |

The folder `electron/` keeps its name from the versions up to 1.8.70, which were built on Electron. Since 1.9.1 the app
has no Electron in it.
