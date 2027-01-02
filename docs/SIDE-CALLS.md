# Side calls: every model call besides your own turn

Item 72 (from the rival teardowns, `docs/teardown/*/05-*.md`). One rival spends about 45-50K
tokens per 10-turn thread on calls nobody sees (a "thread purpose" and a "next prompt" call
after every turn, titles with retries). Akron makes no model call per turn by default. This
page lists every call Akron does make outside the turn you typed, where it runs, when, on
which model, and with which caps. Nothing here is hidden from the meter.

## How they run

All one-shot calls go through one function, `run()` in `electron/helper-lane.js`
(`llm.chatOnce` delegates to it). For each call it:

- **picks the model lane.** `cheap`: the small fast model of the same account (Claude Haiku,
  Gemini Flash, GPT mini, GLM Flash...; `orch-router.selectFastConversationalModel`, or the
  orchestrator's `fast` rows when an orchestrator is set), with your chat model as the
  failover so a helper never fails because the small model is missing. `chat`: the model you
  picked, for answers you read as replies. `rows`: the caller picks (a reviewer that must
  differ from the chat model, a vision model, the router's own model).
- **caps the input** at a hard number of characters per feature. System text keeps up to a
  quarter of the cap; the messages share the rest fairly. Diffs (commit message, PR summary,
  second-model review) give **every file a fair share** of the cap (`helper-lane.fitDiff`):
  before, one big lock file early in the diff hid every file after it.
- **caps the output** tokens per feature.
- takes the **lean path** when no tools are offered: through a subscription CLI a helper used
  to carry the CLI's whole instruction and tool set, about 20,000 tokens per call.
- **meters** the call: feature, model, tokens and an estimated dollar figure (numbers only,
  never text) go to the side-call ledger, `<AUTOBOT_HOME>/side-calls.json`. Calls made inside a
  turn (background summary, second-model review, turn-limit summary) are also added to that
  turn's usage, so the token chip, the cost line and the Stop hook include them. `/usage` shows
  the ledger; the renderer reads it with `window.autobot.sideCalls()` (`'reset'` clears it).

## The list

Caps are input characters / output tokens. Rows marked "metered only" are plain HTTP calls
whose request is fixed by the caller; they are recorded in the same ledger.

| Feature | Where | When | Model | Caps |
|---|---|---|---|---|
| `commit-message` | Source Control > Generate | user presses Generate | cheap lane | 24,000 / 300; diff 20 KB, fair share per file |
| `pr-summary` | Source Control > PR summary | user presses Generate | cheap lane | 32,000 / 900; diff 20 KB, fair share per file |
| `terminal-command` | IDE terminal, Cmd-K | user asks for a command in plain English | cheap lane | 8,000 / 300; last output 3,000 chars, credential-looking lines removed |
| `reply-summary` | chat, under a reply | after a reply, only with "Summary and next steps" on (off by default) | Akron Tiny writes the recap when it can be reached and the chat's model does not run on this computer, else cheap lane | 8,000 / 360 |
| `reply-suggestions` | chat, under a reply | after a reply, only with "Prompt suggestions" on (off by default) | Akron Tiny writes the recap when it can be reached and the chat's model does not run on this computer, else cheap lane | 8,000 / 200 |
| `memory-curate` | Memory > Curate | user presses Curate | cheap lane | 24,000 / 1,600 |
| `attention-gate` | scheduler | before a scheduled task that has the attention gate on | cheap lane | 6,000 / 180 |
| `next-edit` | IDE editor | after an edit, only when a key or local model is set | cheap lane | 8,000 / 160 |
| `inline-complete` | IDE ghost text (chat endpoint) | while typing in the IDE, cached and debounced | cheap lane (it used to be the chat model when no orchestrator was set) | 3,000 / 96 |
| `fim-complete` | IDE ghost text (FIM endpoint) | while typing, when a FIM model is configured | the FIM model you set | metered only |
| `inline-edit` | IDE inline edit (Cmd+K) | you ask for an inline edit | chat lane (your coder chain) | 12,000 / 4,096 |
| `background-summary` | agent loop | once the context passes the background-summary mark, ahead of compaction | small fast row of the chat's chain (`auto-review.reviewerRows`) | 160,000 / 900; added to the turn's usage |
| `change-review` | agent loop, end of a turn that edited code | once per edited turn, "Review changes" on | a different model (`review-gate.pickReviewer`) | 60,000 / 1,500; diff 24 KB, fair share per file; added to the turn's usage |
| `auto-review` | Auto permission mode | a risky tool call the rules cannot decide | small fast row, or Claude Haiku on a Claude subscription | 16,000 / 300 |
| `route-classifier` | Smart Auto routing | an Auto turn the local rules cannot place | the router model you set (DeepSeek by default) | 8,000 / 60 through chatOnce; metered only on the DeepSeek HTTP path |
| `prompt-enhance` | composer wand | you press the wand | the wand's own rows (DeepSeek, Gemini Flash, Sonnet) | 14,000 / 900 |
| `compact` | `/compact` | you run `/compact` (automatic compaction writes a local digest, no call) | chat lane | 130,000 / 4,000 |
| `side-question` | side chat pane | you ask a side question | chat lane | 60,000 / 1,200 |
| `slash-command` | `/btw`, `/advisor`, `/recap`, `/brief` | you run the command | chat lane | 60,000 / 1,200 |
| `history-answer` | History > Ask | you ask across past chats | chat lane | 40,000 / 1,600 |
| `skill-extract` | Learn skill | you save a chat as a skill | chat lane | 40,000 / 1,200 |
| `verify-ui` | `verify_ui` tool | the agent calls `verify_ui` | the cheapest vision model of the account (never Akron Tiny: it cannot see images) | 20,000 / 700; images never cut |
| `duet-review` | Duet review, PR webhook | you start a review, or a configured webhook fires | chat lane | 60,000 / 2,000 |
| `provider-test` | Settings > Providers > Test, Auto-pick ping, router key test | you press Test or Auto-pick | the model being tested | metered only (16 tokens out) |
| `model-autopick` | Settings > Orchestrator > Auto-pick | you press Auto-pick (DeepSeek key only) | DeepSeek | metered only (1,500 out) |
| `swoopdive-note` | a chat that works with SwoopDive | after a job on the screen that you corrected, or that followed another one within 15 minutes; each job is looked at once, and never with Memory off | cheap lane | 24,000 / 200; only what you typed, and the first words of its answers |
| `chat-once` | any other one-shot call | on request | chat lane | 120,000 / 4,000 |

## Not side calls (no model, or part of your turn)

- **Chat titles**: the first words of the first prompt, no model (`src/App.jsx`).
- **Automatic compaction**: a local digest; only `/compact` asks a model.
- **Akron Tiny**: runs on Akron's own Tiny server (since 1.7.78), zero tokens for the user. It gets the one
  small-talk sentence you wrote, and for the recap a reply with the message of yours that it answers (with the names of
  the changed files and of the programs that ran), and no other text: no side call in the table above goes there. Of a
  request only what you wrote or said goes, which the window hands over by itself (`words`, `electron/user-words.js`):
  no text of a command, skill, hook, automation or another agent, no note of the last steps, attached file, project rules
  or teammate. Without `words` nothing is sent. A chat or a reply of a model on this computer never goes there.
- **Turn-limit summary**, **Swarm fast path** and **Browser Bot extension turns**: part of the
  turn you started, metered with it.

## Rules for new calls

1. Go through `helper-lane.run()` (or `llm.chatOnce` with a `feature`), never straight to
   `chatWithFailover`, and add the feature to `FEATURES` with a lane and caps.
2. Never run one per turn by default. A per-turn helper is opt-in in Settings.
3. Add it to the table above; `test/cost-72-side-calls.test.js` fails when a feature is missing.
