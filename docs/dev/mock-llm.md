# Mock model server (`scripts/dev/mock-llm.mjs`)

A local OpenAI-compatible model server for hand-testing Akron Code with **no AI account**. It
answers like a model would, so a real agent turn, a sub-agent (Task) turn and a Swarm turn all
finish, and it reports token `usage` on every reply, so the token counters (the answer's token
chip, the swarm cards, Mission Control, and the Environment panel's **Now running · Tokens** row)
can be checked on a machine where nothing is signed in, such as the Windows 11 and Linux VMs.

Plain Node 22, no dependencies, never needs a key.

## Start it

On the Mac (from the repo root):

```sh
node scripts/dev/mock-llm.mjs                              # http://127.0.0.1:8799/v1, this Mac only
node scripts/dev/mock-llm.mjs --host 0.0.0.0 --port 8799   # also reachable from a VM
```

Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--host` | `127.0.0.1` | Address to listen on. `0.0.0.0` lets a VM reach it. |
| `--port` | `8799` | Port. |
| `--completion-tokens N` | `50` | Completion tokens reported per reply. |
| `--usage-scale N` | `1` | Multiplies both token numbers (e.g. `1000` to see six- and seven-digit counts). |
| `--latency-ms N` | `250` | Wait before each reply. Raise it (e.g. `3000`) to watch a Swarm while it runs. |
| `--chunk-delay-ms N` | `20` | Wait between streamed chunks. |
| `--quiet` | off | No per-request log lines. |

Stop it with Ctrl+C; it prints how many requests it answered and the tokens it reported.

Every request prints one line, for example:

```
[mock-llm] #3 role=worker stream tools=23 -> tool Write+swarm_post_message | prompt=2428 completion=50 total=2478
```

### Token numbers

Deterministic, so a count in the app can be checked by hand:

- `prompt_tokens` = characters of the request's messages (text plus tool-call arguments) / 4, rounded up
- `completion_tokens` = `--completion-tokens` (50)
- both times `--usage-scale`; `total_tokens` = the sum

Streamed replies end with a usage chunk (`choices: []`, `usage: {...}`) whether or not the request
asked for `stream_options.include_usage`; JSON replies carry `usage` at the top level.

## What it answers

The server works out who is asking from the request:

| Role | How it is recognised | Answer |
| --- | --- | --- |
| `main` | Akron's own agent (system prompt plus tools) | See the trigger words below. After a tool result: a short final text. |
| `subagent` | The Task prompt the mock wrote carries `[mock-llm sub-agent]` | One short text reply. |
| `plan` | The Swarm Supervisor's plan prompt (`SUPERVISOR_PLAN_PROMPT` in `electron/swarm.js`) | A JSON plan with two subtasks, owning `mock-swarm/part-1.txt` and `mock-swarm/part-2.txt`. |
| `worker` | A Swarm worker prompt ("You are one worker on a multi-agent team") | Writes its owned file with `Write` and posts one line to the swarm board, then reports with the `REPORT / Files / Checks / Blockers` footer. |
| `review` | The Supervisor's review prompt (`SUPERVISOR_MERGE_PROMPT`) | The final answer, listing both files. |
| `preflight` | "Reply with the single word: ok" | `ok` |
| `other` | Anything else (chat titles, summaries) | `Mock reply.` |

Trigger words in **your** message to the main agent:

| You type (example) | The mock model does |
| --- | --- |
| `Please write a file for me` | calls `Write` to create `mock-llm-main.txt` in the chat's folder, then answers |
| `Use a sub-agent to look at this` | calls `Task`; the sub-agent answers; the main agent answers |
| `Run a swarm: build a tiny frontend and a backend in parallel` (with **Swarm On**) | calls `Swarm`; the Supervisor plans 2 parts, 2 workers each write one file under `mock-swarm/`, the Supervisor reviews, the main agent answers |
| anything else (not a bare greeting) | a short text reply |

Do not test with a bare "hi" or "thanks": Akron answers those itself without calling any model.

## Add it as a provider in Akron

1. Start the server (above).
2. In Akron: **Settings** (gear) → **Models & Accounts**.
3. In the card **LLM Provider (OpenAI-compatible)**:
   - **Base URL**: `http://127.0.0.1:8799/v1` (on a VM: `http://10.0.2.2:8799/v1`, see below)
   - **API Key (optional)**: leave empty (any text also works; the mock ignores it)
   - **Model**: `mock-frontier`
   - keep **Function calling / tools** ticked
4. Close Settings. The model pill in the composer should now read **mock-frontier**. If it reads
   **Auto** or an Orchestrator mode instead, Akron picks the model itself and the turn may not go
   to the mock; switch the chat to a single model (the pill must read `mock-frontier`) before
   testing. The server's log shows at once whether a turn reached it.
5. For the Swarm test, click the **Swarm** pill in the composer so it reads **On**.

`mock-frontier` is a name the Swarm accepts as a frontier model (`electron/swarm.js` keeps only
frontier models in a team); `mock-small` is there for single-model tests.

## From a VM (Windows 11 / Linux in Akron Desktop)

The VM reaches the Mac at **10.0.2.2** (QEMU user networking).

1. On the Mac: `node scripts/dev/mock-llm.mjs --host 0.0.0.0 --port 8799`
   (if macOS asks whether `node` may accept incoming connections, allow it).
2. In the VM, check it answers. Windows (PowerShell): `curl.exe http://10.0.2.2:8799/v1/models`;
   Linux: `curl http://10.0.2.2:8799/v1/models`. Both should list `mock-frontier`.
3. In Akron in the VM, set **Base URL** to `http://10.0.2.2:8799/v1` and **Model** to
   `mock-frontier` as above. Leaving the key empty works for the chat, sub-agents and Swarm.
   Only if a screen insists on a key (the model menu's "Set up provider" box asks for one for any
   address that is not `localhost`), type any text, e.g. `mock`.

## Checking the token counters (the 1.7.50 fix)

For the Environment panel's **Now running · Tokens** row during a swarm:

1. Start the server with slow, big numbers:
   `node scripts/dev/mock-llm.mjs --host 0.0.0.0 --latency-ms 3000 --usage-scale 1000`
2. Swarm **On**, send `Run a swarm: build a tiny frontend and a backend in parallel`.
3. While it runs, open the Environment panel: **Now running · Tokens** must count the supervisor and
   both workers (not `0 in · 0 out`), the same total as the swarm cards.
4. Compare with the server's log: the sum of the `prompt=` / `completion=` numbers of all lines of
   the turn (roles `main`, `plan`, `worker`, `review`) is what the app should show in total.

## Tests

`test/mock-llm.test.js` runs the real Akron agent loop (`llm.runAgent`) against the server: a main
turn with `Write`, a `Task` sub-agent, and a full Swarm (plan, two workers, review), and checks the
plan with swarm.js's own parser. Run it with:

```sh
node scripts/run-tests.js test/mock-llm.test.js
```
