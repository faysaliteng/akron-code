# Permission model (review, Phase 9)

How Akron Code decides whether an agent's tool call runs, asks, or is blocked. Reviewed 11 Dec 2026.
Code: `electron/permissions.js` (`decide`), `electron/main.js` (`approveTool`), `electron/bridge-approval.js`
(tools of the Claude Code / Codex / Gemini CLIs), `electron/agent-loop.js` (plan gate), `electron/auto-review.js`.

## Order of checks

Every mutating tool call (Bash, Write/Edit, SwoopDive, MCP tools that write, Akron's own tools) and every
read of a key store (`~/.ssh`, `~/.aws`, private keys, saved browser passwords) goes through these, in order:

1. **Deny rules** (`settings.json` `permissions.deny`, Claude Code syntax such as `Bash(rm:*)`). A deny always
   wins, in every mode, Bypass included. For Bash, a deny on any part of a compound command blocks the whole call.
2. **Plan mode** (see below): a tool that changes something is denied here, before any allow rule.
3. **Custom rules** (Settings › Permissions): *Hand off to you* (blocked, the user does it), *Ask before
   taking action*, *Take action when you say so* (allowed only if the request names it), *Take action without asking*.
4. **Ask rules**: always show the Allow card.
5. **Allow rules**: run without asking. For Bash every part of a compound command must be covered.
6. **This chat's grants** ("Yes, and always allow in this conversation").
7. **The mode** of the chat.

## Modes

| Mode | UI name | Runs on its own | Asks | Blocked |
|---|---|---|---|---|
| `auto` | Automatic (recommended) | ordinary work | risky actions that Auto-Review cannot match to the request | deny rules |
| `ask` | Ask first | read-only tools | every mutating action | deny rules |
| `acceptEdits` | Edits only | file edits, read-only tools | commands and everything else | deny rules |
| `plan` | Plan | read-only tools, research subagents, writing the plan file | nothing else: it waits for plan approval | every other mutating tool |
| `bypass` | Full access / Bypass permissions | everything not denied | nothing | deny rules |

**Auto-Review** (on by default, `features.autoReview`): in Automatic mode a push, a password or key, an upload,
a delete outside the project, a global install or a message sent for the user is checked by a small model against
what the user asked; if it is not clearly that, the user gets the Allow card. Ordinary work never waits.

**SwoopDive** (computer use) needs its own grant for a job the agent starts, except in Automatic and Bypass. In a chat
with the SwoopDive button on, that button is the grant, and there is no card per step. Your own rules still count there: a deny
rule covering the steps (also a wildcard such as `mcp__*`) blocks them, an ask rule asks once for the message, PreToolUse and
PostToolUse hooks run at every step, also when the chat's model is Claude Code or Codex, and an organisation policy that switches
computer use off or forbids the model's service is final.

## Warnings shown to the user

- *Full access* is marked with a warning in first run ("Use only in projects you trust").
- *Always allow everything* (`features.autoApproveAgentTools`) is **off by default** and labelled
  "never asks, like Bypass". It never applies in plan mode.
- *Trusted folders* (off by default) lets read-only tools and commands that pass the canonical-command check run
  without asking in Ask-first mode inside those folders; a flagged command still asks.

## Decisions

1. **Plan mode is always read-only.** `permissions.decide` now answers `deny` (not `ask`) for any tool outside the
   plan-safe list, before allow rules and custom rules, so an allow rule such as `Edit` or `Bash(git:*)` cannot
   open a write in plan mode. The only write allowed is the plan file (`PLAN.md`). The run loop's plan gate
   (exact path) stays the first line; this is the second. CLI tools in plan mode are blocked the same way.
2. **Deny beats everything**, Bypass included; a policy deny in Akron's own runs is written to the audit ledger.
3. **Opt-in only** for anything that removes prompts beyond the chosen mode (*Always allow everything*,
   *Trusted folders*). Defaults: Automatic with Auto-Review on.
4. **Secrets are not in reach of the agent's file tools.** Provider keys, push tokens and the phone pairing secret
   moved out of the plain JSON files into the secret store (Phase 9); the store's files (`secrets.json`,
   `master.key`, …) are on the protected list no agent tool or preview may read (`electron/sandbox.js`).
5. **Reads of key stores ask** like writes, so Automatic mode reviews them.
6. **A folder in the policy's lists is a place, not a set of files.** `sandbox.filesystem.denyRead` and `denyWrite`
   (settings.json, managed-settings.json) cover what lies in the folder; a hard link to one of its files that was made
   in another folder is not covered, so a file that must stay closed under every name has to be listed itself.

## Open items

- The *Always allow everything* checkbox could show a stronger, separate warning line (renderer change).
- The renderer still receives full provider keys (the chat send path and the provider settings fields use them);
  moving that flow to masked values plus a main-process send is a larger change, tracked for a later step.
- External security audit of the bridge, SwoopDive, remote server and updater (Phase 9, when funded).
