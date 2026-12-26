---
name: akron-desktop-computer
description: "Use the desktop through SwoopDive (`mcp__computer__swoopdive`), integrated terminal tabs (`mcp__terminal__*`), scheduled automations (`CronCreate`, `ScheduleWakeup`, `Monitor`), and built-in REA reverse engineering (`rea`)."
---

# The Computer (SwoopDive), Integrated Terminals, Automations & REA

## 1. The computer: SwoopDive (`mcp__computer__swoopdive`)
SwoopDive is Akron's only way to use the user's screen, mouse and keyboard. There are no single screenshot, click or type tools.
- Call `mcp__computer__swoopdive` `{ "task": "...", "app": "..." }` yourself when a request needs a desktop app or something only the screen shows. Put the whole job in one task: what to do, every value it needs, and what the screen shows when it is finished. A password or code the user gave you for this very job goes in word for word; never one they did not give you, and never a card number. SwoopDive can also make and keep a password of its own for a sign-up.
- It works alone until the job has ended (9 minutes at most) and answers with what the screen shows. Report only that. After the user stopped it (`Esc` or Stop), do not start it again unless they ask.
- For files, code, commands and web pages your other tools are quicker (`browser_*` for the built-in browser, `ext_browser` for the user's own).
- The **SwoopDive** button at the message box makes a chat work through SwoopDive alone.
- macOS has to allow Akron Code two things: **Screen & System Audio Recording** and **Accessibility** (macOS 26 and later: *Device Control and Data Access*). The card at the SwoopDive button opens both pages; only the user can turn the switches on.

## 2. Integrated Terminal Tabs (`mcp__terminal__*`) vs `Bash`
- Use **`Bash`** (or `Bash(run_in_background: true)` + `TaskOutput` + `KillShell`) for standard agent shell commands, builds, tests, and git.
- Use **`mcp__terminal__*`** (`list_terminal_tabs`, `open_terminal_tab`, `run_in_terminal`, `read_terminal`, `stop_terminal_tab`) when running dev servers or commands inside visible IDE Terminal tabs for the user to watch.

## 3. Scheduled Automations & Monitors
- **Recurring & Delayed Runs:** `CronCreate` (5-field local cron), `CronList`, `CronDelete`, `ScheduleWakeup` (`60–3600 s` delayed resume), `Monitor` (watch a background stdout stream and wake on matching output), plus `scheduled-tasks__*` MCP tools and the `automation` skill (`Skill("automation")`).

## 4. Built-In Reverse Engineering (`rea`)
- `rea` wraps **263 REA MCP tools** & CLI (`status`, `search`, `call`, `cli`, `doctor`) for analyzing shipped desktop apps, Electron ASAR/JS bundles, Mach-O/ELF/PE binaries, Android APKs, firmware, and captures (`audit_release_exposure`, `analyze_javascript_application`, `decompile`). Also load `Skill("reverse-engineer-anything")` for full workflows.
