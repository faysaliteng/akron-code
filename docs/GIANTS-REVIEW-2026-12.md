# Akron Code 1.8.7 against the big apps (12 Dec 2026)

Compared with: the Claude app and Claude Code, the Codex app and CLI, Cursor, Windsurf, Google Antigravity and GitHub Copilot.
Akron numbers were measured on this Mac. The others are described by what they ship, not by numbers we invented.

## Where Akron is ahead

| Area | Akron | The big apps |
|---|---|---|
| One app for every model | Claude, Codex, Gemini/Antigravity, Grok, Kimi, Z.ai, Copilot, Cursor and OpenCode sign-ins plus API keys, all in one chat; usage limits for each shown together (status bar and Environment pane) | Each one sells its own models; Cursor and Copilot mix a few, but none run the other companies' subscriptions side by side |
| Uses the subscriptions you already pay for | Runs the official Claude Code / Codex / agy CLIs, so plan usage counts instead of API bills | Each app bills its own plan |
| Teams of agents | Swarm, teammates, Duet review, Mission Control | Claude Code has subagents; Cursor has background agents; none have a named, visible team |
| Your own machines | This Mac, SSH hosts, Akron Desktop VMs, dev containers, WSL | Mostly local plus the vendor's own cloud |
| Privacy controls | Each optional connection has its own switch (Network & Privacy); crash reports need consent; keys only in Keychain | Mostly all-or-nothing telemetry settings |
| Team admin | SAML, SCIM, org policy enforced on every request (tested 92/92) | Cursor, Copilot and Claude have this on business plans |
| Cursor feature match | 74 of 77 rows Done (docs/CURSOR-PARITY.md) | — |
| All-day sessions | 1,000,000-token window on Opus 5.5, Fable 5.2 and Sonnet 5.5 (confirmed by the bundled Claude Code); auto-compact at 60%, background summary from 50%, every compacted turn saved word for word | Claude Code and Codex compact on their own, later and without a saved copy the agent can read back |
| Windows background load | No PowerShell on a timer (1.8.7: netstat for ports) | — |

## Where Akron is behind (fix list)

1. **Output looked busy.** Boxes around every step, a Summary box and chip buttons hid the answer. Claude and Codex show plain text with one quiet line per step. **Fixed in 1.8.5** (`src/styles/plain-output.css`); "Boxed Tool Cards" in Settings › Appearance brings the old look back.
2. **Token cost through the Claude Code CLI.** Short requests sent Akron's full instructions (about 49,000 characters) on top of Claude Code's own: 24,898 input tokens for a one-sentence question. **Fixed in 1.8.7:** they now get the lean profile: 7,408 tokens, same answer (measured on the real CLI). What remains is Claude Code's tool definitions.
3. **Hosted cloud agents.** Cursor, Codex and Claude run agents on their own servers from the web or phone. Akron needs your own SSH host or Akron Server (owner deferred).
4. **Signing and phone push.** Apple notarisation and a store-signed Windows build are not done (owner deferred). Claude, Codex and Cursor ship signed.
5. **Polish across many panels.** Akron has far more panels than the Claude app. Each extra panel is more to learn; the Claude app wins on calm. Keep merging panels into the side pane and hiding rare ones under More.
6. **Proof of quality.** The big apps publish SWE-bench-style scores. Akron's own suite (docs/BENCHMARKS.md, 70/70) tests its tools, not the models' coding. A public, repeatable coding score would help the website.

## Speed and size (measured)

| | Akron 1.8.4 |
|---|---|
| First answer, warm | 2–3 s (5 rounds, hand-1.8.0) |
| First answer, cold start | 2–5 s (4 rounds) |
| Memory with a long chat open | about 518 MB (status bar, 12 Dec) |
| Desktop tests | 3172 pass, 0 fail |

## Next steps, in order

1. 1.8.7 (plain output, Windows fix, lean short requests, 60% compaction): one hand round in the installed app.
2. Look at trimming Claude Code's remaining ~7K tokens of tool definitions for questions that need no tools.
3. Keep simplifying the screen: fewer always-visible panels.
4. When the owner is ready: signing, phone push, hosted agents, audits.
