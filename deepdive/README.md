# akron-deepdive

A computer-use agent for desktop apps that works from live pictures of the screen. It is the engine behind
*Deepdive* in Akron Code, packaged so it can live in its own repository and run without Akron.

- **Live only.** The screen goes to a realtime model as pictures (a fresh one after every action, and whenever
  something changes); its function calls run the moment they arrive. It needs an **OpenAI Realtime** key (default,
  `gpt-realtime-2.1`) or a **Gemini Live** key. Without one it says so; there is no text-planner fallback.
- **One command vocabulary** as function calls: click, drag, type, key, scroll, open, look, wait, say, ask, done, and
  `do` for several steps in one answer. Each carries the id of the picture it was based on; a command based on a stale picture is refused.
- **Pixel clicks.** A click goes to the picture's pixel position as a real mouse event. It is never moved to an
  accessibility element. With OpenAI, a click first gets an enlarged, gridded cut-out for a second, finer aim.
- **Accessibility is evidence, not aim.** It tells the safety gate what lies under the point, protects password
  fields, checks which app and window are in front, and checks numbers in the final answer against the screen.
- **The prompt is the permission; safety is in code.** A gate decides locally before every click, keystroke and key combo:
  it pauses 3 seconds before sending, deleting, quitting or signing in, asks before paying unless the prompt spoke of it,
  never types into password fields (handover) and refuses destructive shell lines. If the host supplies a judge (a small
  fast model, then the main model), it runs alongside, and its refusal stops the run; a step already made stays made.
  `approvals: 'ask'` asks per app and per risky step instead. A fail-closed audit hook refuses the action when the ledger
  cannot be written.
- **The user owns the input.** Their own mouse or keyboard pauses the agent at once, queued commands are
  dropped, commands based on frames older than that input are refused, and Escape twice stops. Nothing is stored
  except an expiring journal the host may encrypt. Streaming happens only during a task, and the host is told
  when it is on.
- **Measured.** Every command reports three latencies: observation → command, queue wait, execution.

## Run it with just an API key

```bash
export OPENAI_API_KEY=...              # or GEMINI_API_KEY with --backend gemini; read it from your secret store
node bin/deepdive.js see --app Calculator
node bin/deepdive.js run "add 2 and 3" --app Calculator
```

macOS only for now: the screen stream comes from the macOS helper. The few questions that remain appear in the
terminal. On macOS the helper binary is needed (`npm run build:helper` inside Akron's repo, or point
`AKRON_COMPUTER_HELPER` at a built one) and the terminal must be allowed under *Privacy & Security →
Accessibility* and *Screen Recording*.

## Use it from Claude (MCP)

`deepdive mcp` is an MCP server on stdin/stdout. Claude looks at each picture and gives the next step itself, so no
API key is needed. This is one picture per step, not the live stream described above.

```bash
claude mcp add deepdive -- node /path/to/deepdive/bin/deepdive.js mcp
```

- **Tools:** `deepdive_start`, `deepdive_step` (click, drag, type, key, scroll, open, wait, look), `deepdive_steps` (several
  at once, each with the same checks), `deepdive_finish`, `deepdive_stop`. One job at a time; a job can move between browsers and apps with `open`.
- **What Claude sees:** the whole screen, whichever app is in front, without the host app's own windows. Everything else
  that is visible is in the pictures, and they become part of the conversation with Claude: close what it should not see.
- **Your prompt is the permission.** No question per app or per step. Before it sends, deletes, quits, signs in or runs a
  Terminal line such as `rm` or `sudo`, it stands still for 3 seconds and the sign says what comes; Escape twice stops it.
  Paying still asks, unless your prompt speaks of buying or paying. Password fields, CAPTCHAs and one-time codes are left
  to you, and lines that would wipe a disk or run a remote script are refused.
- These rules read words and labels. They cannot know every button, so watch it when something matters.
- `deepdive mcp --ask` brings back a macOS dialog for each app and each risky step.
- **On the screen** for the whole job: a small sign at the top ("Deepdive is using this Mac", at the end "Deepdive is done")
  and Deepdive's own pointer, which makes a wave where it clicks. Neither is in Claude's pictures, and clicks go through both.
- Nothing is written to disk and no port is opened. The host app needs macOS Accessibility and Screen Recording.

## The provider interface

A provider is a plain object; six adapters ship in `providers/`, and a host can hand in its own.

```js
provider = {
  id, kind, model,
  complete({ messages, tools, maxTokens, temperature, signal, onDelta })
    → { text, toolCalls: [{ id, name, args }], usage, ms, model, finish },
  warm?()                      // one tiny request, to open the connection while the user types
  realtime?: { available(), open({ instructions, tools, onEvent }) → session }   // required to run a task
}
```

Messages are in the OpenAI chat shape (`content` a string or parts of `text` / `image_url` data URLs); tools are
`{ name, description, parameters }` JSON-schema functions. A realtime `session` has `sendFrame(jpegBase64,
{ frameId, capturedAt })`, `sendText`, `sendAudio`, `commitAudio`, `sendToolResult`, `respond`, `interrupt`,
`close`, and reports `ready | text | toolCall | turnDone | interrupted | error | closed` events.

| kind | adapter | notes |
| --- | --- | --- |
| `anthropic` | `createAnthropic({ apiKey, model })` | Messages API, streamed, tools and images |
| `openai` | `createOpenAI({ apiKey, model, realtimeModel })` | chat completions + Realtime websocket |
| `gemini` | `createGemini({ apiKey, model, liveModel })` | generateContent SSE + Live API websocket |
| `openai-compatible` | `createOpenAICompatible({ baseUrl, apiKey, model })` | any server with `/chat/completions` |
| `ollama` | `createOllama({ model, baseUrl })` | a local server, no key |
| `akron-tiny` | `createAkronTiny({ tiny })` | a host's small model as the fast tier |

`createProvider(spec)` picks by `kind`; `providerFromEnv()` reads the variables above. No key is ever stored by
this package: hosts pass keys in at run time.

## Use it from a host

```js
const { createAgent, createProvider } = require('akron-deepdive');
const agent = createAgent({
  provider, fastProvider,                 // the main model and an optional fast tier
  browser,                                // optional: a DOM adapter for a web surface
  journalDir, grantsFile, cipher,         // storage under the host's data folder; optional line cipher
  confirm, requestGrant,                  // the approval and per-app grant cards (async → boolean)
  audit,                                  // a ledger; throwing refuses the action
  hud, emit, openApp, capture, speak,     // overlay, events, app launcher, screenshots, speech
  realtime, excludeBundle,                // a host-supplied live session factory; the host's own windows stay out of the capture
});
await agent.warm({ app: 'Calculator' });  // while the user is still typing
const out = await agent.run({ task, app, speed: 'balanced', mode: 'background', });
agent.stop(); agent.steer('use the second result'); agent.interrupt(); agent.status();
```

`run` resolves with `{ status: done | asked | stopped | denied | handover | failed | max_turns, message, actions,
ms, timing: { obsToCmdMs, queueMs, execMs, … } }` and `emit` receives every event along the way
(`started`, `turn`, `frame`, `action`, `nack`, `confirm`, `confirm_pill`, `paused`, `resumed`, `say`, `live`,
`judged`, `warm`, `ended`).

## Layout

```
index.js            createAgent and the public surface
providers/          the provider interface, six adapters, the realtime transport
src/                perception (ax-snapshot, grounding, perceive, watch, web), the live loop (live-loop),
                    chat-model helpers (planner, model, loop; not used by a run), safety (gate, judge, grants), input (monitor, native*), journal, voice
native/             the Windows UIA and Linux AT-SPI helpers (the macOS helper is built from Akron's native/ folder)
bin/deepdive.js     the CLI demo
test/               runs with `npm test`; the one test that needs a live server skips without its variables
```

## Development

```bash
npm test                              # every test, no network, no real home folder touched
DEEPDIVE_LIVE_BASE_URL=… DEEPDIVE_LIVE_API_KEY=… DEEPDIVE_LIVE_MODELS=a,b npm test   # plus the live smoke test
```

Dependencies: `pngjs` (masking screenshots) and `ws` (the realtime websocket). Node 20 or newer.
