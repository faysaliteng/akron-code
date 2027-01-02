---
title: Plugin and skill authoring
description: Write skills, slash commands, sub-agents, hooks and MCP servers for Akron Code, bundle them as a plugin, and publish a marketplace.
---

Akron uses the same file formats as Claude Code, so a skill, command, agent or plugin written for one works in the other. Everything is plain files in a folder or a git repository: there is no SDK to install and nothing to compile.

| You want to | Write | Where it goes |
|---|---|---|
| Teach the agent a procedure it loads when a task needs it | a **skill** (`SKILL.md`) | `.akron/skills/<name>/` or `.claude/skills/<name>/` |
| Add a `/command` you type in the chat | a **command** (`<name>.md`) | `.claude/commands/` |
| Define a helper agent the main agent can hand work to | an **agent** (`<name>.md`) | `.claude/agents/` |
| Run a script before or after a tool call | a **hook** | `.claude/settings.json` |
| Give the agent new tools from a server | an **MCP server** | `.mcp.json` |
| Share several of these at once | a **plugin** | a git repository with `.claude-plugin/plugin.json` |
| List many plugins for people to browse | a **marketplace** | a git repository with `.claude-plugin/marketplace.json` |

## Skills

A skill is a folder with a `SKILL.md` file. The file starts with YAML front matter that has a `name` and a `description`, followed by the instructions in Markdown. Other files in the folder (scripts, templates, reference notes) can be named in the instructions; the agent reads them when it needs them.

```markdown
---
name: release-notes
description: Write release notes from the git log since the last tag. Use when someone asks for release notes, a changelog entry or "what changed".
---

# Release notes

1. Find the last tag with `git describe --tags --abbrev=0`.
2. Read `git log <tag>..HEAD --oneline` and group the commits into Added, Changed and Fixed.
3. Write one plain sentence per change, for users, not developers.
4. Show the draft and ask before writing it into CHANGELOG.md.
```

**The description decides when the skill is used.** The agent sees every skill's name and description and loads the full instructions only when a task matches, so say what the skill does and when to use it, with the words a user would type. A long description can use a folded block (`description: >` on one line and indented lines below).

**Where Akron finds skills.** When two skills have the same name, the first one found wins, in this order:

1. Skills bundled with Akron, then those of your organisation.
2. Other agents' folders in your home folder, so a skill you added for another tool works here too: `~/.agents/skills`, `~/.codex/skills`, `~/.grok/skills`, `~/.config/agents/skills`, `~/.config/opencode/skills`, `~/.cursor/skills`, `~/.gemini/skills`, `~/.gemini/config/skills` and `~/.copilot/skills`.
3. Skills of Claude Code plugins you have installed and turned on.
4. Your Claude Code skills: `~/.claude/skills/`.
5. Your own Akron skills: `~/.autobot/skills/<name>/SKILL.md` (a single `~/.autobot/skills/<name>.md` file works too).
6. The project, last: `<project>/.akron/skills/` and `<project>/.claude/skills/`, then `.agents/skills`, `.codex/skills`, `.grok/skills` and `.cursor/skills` in it. A project skill whose name is already taken is still there, as `project-<name>`.

Put a skill in the project when it is about that project, and in your home folder when you want it everywhere. Settings → **Skills & Plugins** lists your skills.

::recording Writing a SKILL.md and seeing the agent load it

## Slash commands

A command is a Markdown file. Its path inside the commands folder is its name: `.claude/commands/review.md` is `/review`, and `.claude/commands/db/migrate.md` is `/db:migrate`. When you run it, the file's text is sent as your message after these substitutions:

| In the file | Becomes |
|---|---|
| `$ARGUMENTS` | everything you typed after the command name |
| `$1` … `$9` | the first to ninth word you typed after it |
| `` !`git status --short` `` | the output of that shell command |
| `@path/to/file` | the contents of that file |

The front matter is optional and may set `description` (shown in the command list), `argument-hint` (shown while you type, for example `<issue number>`), `allowed-tools`, `model` and `disable-model-invocation: true` (only you can run it, never the agent). A command may name another `/command` in its text; that one is expanded once.

```markdown
---
description: Review the staged changes for bugs
argument-hint: [focus]
---
Review this diff for correctness bugs. Focus on: $ARGUMENTS

!`git diff --cached`
```

Akron reads commands from `~/.claude/commands/`, `<project>/.claude/commands/` and `~/.autobot/commands/`.

## Agents

An agent definition is a Markdown file with front matter. The main agent can hand a task to it, and it works with only the tools you allow.

```markdown
---
name: code-reviewer
description: Reviews diffs for bugs. Use after finishing a feature.
tools: Read, Grep, Glob, Bash(git diff:*)
model: sonnet
---
You are a senior reviewer. Read the diff, find real bugs, and report each with the file and line.
```

`name` and `description` are required; `tools` (leave it out for every tool) and `model` are optional. Akron reads agents from `~/.claude/agents/`, `~/.autobot/agents/` and `<project>/.claude/agents/`. A definition with the same name as a built-in agent (for example `Explore` or `Plan`) replaces it.

## Hooks

Hooks run your own command at moments in a session. They use the same `hooks` block as Claude Code, in `~/.claude/settings.json`, `<project>/.claude/settings.json` or `~/.autobot/hooks.json`:

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "Write|Edit",
        "hooks": [ { "type": "command", "command": "npx prettier --write .", "timeout": 30 } ] }
    ]
  }
}
```

- **Events:** `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Notification`, `Stop`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SessionStart` and `SubagentStop`.
- **Matcher:** a regular expression over the tool name; empty or `*` matches every tool.
- **Input:** a command hook gets one JSON object on standard input with `session_id`, `tool_name`, `tool_input`, `tool_response`, `hook_event_name` and `cwd`.
- **Output:** exit code 2 blocks the action; any other non-zero exit is reported but does not block. A hook may also print JSON, for example `{"hookSpecificOutput": {"permissionDecision": "deny", "permissionDecisionReason": "…"}}` to block a tool call, or `{"systemMessage": "…"}` to show a note.

Hooks run code on the user's computer, so **Akron never installs hooks from a plugin**: an imported plugin's hooks are listed but stay off. To use them, copy the block into your own settings after reading it.

## MCP servers

An MCP server gives the agent new tools. A plugin lists its servers in `.mcp.json` (or under `mcpServers` in `plugin.json`), with a `command` for a local server or a `url` for a remote one:

```json
{
  "mcpServers": {
    "tickets": { "command": "npx", "args": ["-y", "@example/tickets-mcp"] },
    "docs": { "url": "https://mcp.example.com/mcp" }
  }
}
```

Servers that come with a plugin are added **turned off**; the user turns each one on. See [MCP connectors](/docs/mcp-connectors) for adding servers by hand.

## Plugins

A plugin is a git repository (or a folder of one) that bundles any of the above. Its manifest is `.claude-plugin/plugin.json`:

```text
my-plugin/
├── .claude-plugin/
│   └── plugin.json
├── skills/
│   └── release-notes/
│       └── SKILL.md
├── commands/
│   └── review.md
├── agents/
│   └── code-reviewer.md
└── .mcp.json
```

```json
{
  "name": "my-plugin",
  "description": "Release notes, a review command and a reviewer agent.",
  "version": "1.0.0"
}
```

The default folders `skills/`, `agents/` and `commands/` and the file `.mcp.json` are read automatically. `plugin.json` may point to other places with `skills`, `agents` and `commands` (a path or a list of paths inside the repository) and `mcpServers` (a path or an object). A repository without a manifest still works if it has `SKILL.md` files, a `.claude/` folder with skills, agents or commands, or agent Markdown files with a `name` and `description`.

**What installing does.** Akron copies the skills, agents and commands into its own folders (`~/.autobot/skills`, `~/.autobot/pack-agents`, `~/.autobot/pack-commands`) and keeps a list of what it wrote, so **Remove** deletes exactly those files. It never runs the repository's scripts or installers, never writes into your Claude Code folder, skips symbolic links, and stops at 2 MB per file. A skill whose name is already taken gets the plugin's name in front of it. Commands from a plugin are named `/<plugin>:<command>`. MCP servers and the repository's `CLAUDE.md` or `AGENTS.md` rules are offered, never turned on by themselves.

**Try it.** Settings → **Skills & Plugins** → **Import from GitHub**, paste the repository address and press **Import**. The same box lists what you imported, each with **Remove**.

::recording Importing a plugin from GitHub and using its skill

## Marketplaces

A marketplace is a git repository with `.claude-plugin/marketplace.json`, which lists plugins for people to browse and install from **Customizations → Marketplace**:

```json
{
  "name": "my-marketplace",
  "owner": { "name": "Example Team" },
  "plugins": [
    { "name": "my-plugin", "description": "Release notes and a reviewer.", "category": "productivity", "version": "1.0.0", "source": "./plugins/my-plugin" },
    { "name": "ticket-tools", "description": "Tickets from the chat.", "source": { "source": "github", "repo": "example/ticket-tools" } }
  ]
}
```

Each plugin needs a `name` and a `source`; `description`, `category`, `version`, `author` and `homepage` are shown in the list, and `category` becomes a filter. A `source` can be:

| Source | Means |
|---|---|
| `"./plugins/x"` | a folder of the marketplace repository |
| `{ "source": "github", "repo": "owner/name", "ref": "main" }` | a whole GitHub repository (`ref` optional) |
| `{ "source": "url", "url": "https://…/repo.git", "sha": "…" }` | a whole repository at any git address (`sha` optional) |
| `{ "source": "git-subdir", "url": "https://…/repo.git", "path": "plugins/x", "ref": "main" }` | a folder of another repository |

Users add a marketplace by typing `owner/name` or a git address. Nothing is downloaded until they add it, and a plugin is cloned only when they press install. When a plugin's entry or files change (for example a new `version`), users who installed it see that an update is available.

### Ratings and reviews

Signed-in users can rate a plugin or skill from 1 to 5 stars and leave a short review in the marketplace list. The average and the number of ratings show next to each entry. Reviews are plain text and moderated; each person has one review per plugin, which they can edit or delete.

## Orca plugins

Akron also installs plugins in Orca's format (`orca-plugin.json`, or an `orca-catalog.json` marketplace), but only their data parts: looks, editor and terminal themes, fonts, syntax highlighting, file icons and MCP servers. Plugins whose parts are code are listed with the reason they are not supported, and a plugin without a licence is refused. See [Skills and plugins](/docs/skills-and-plugins) for the steps.

## Checklist before you publish

- Every skill has a `name` and a `description` that says when to use it.
- File paths in instructions are relative to the skill folder.
- No keys, tokens or passwords anywhere in the repository.
- The repository has a licence.
- You imported it once yourself and ran each command and skill.
