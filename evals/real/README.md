# Real coding evals

Thirty-five fixed coding tasks (thirty general ones and five taken from Akron Code's own source), run by real models through each tool, scored automatically by hidden tests.

| Task | Kind | What the hidden tests check |
|---|---|---|
| `slugify` | write from a spec | accents and special letters, separators, 60-character cut |
| `lru-cache` | data structure | eviction order, updates, `has` not touching order, read-only `size`, falsy values, O(1) speed |
| `csv-parse` | parser | RFC 4180 quoting, CRLF, empty fields, unclosed quote → `SyntaxError` |
| `todo-api` | HTTP API (no packages) | status codes, validation, JSON content type, 404s |
| `wc-cli` | command-line tool | byte vs character counts, flag order, totals, standard input, missing file and exit code |
| `roman-py` | Python | round trip 1–3999, canonical forms only, type errors |
| `refactor-pricing` | refactor | results unchanged, one shared `total()`, rules written once |
| `booking-overlap` | bug fix in a small repo | touching intervals, containment, free slots before and after a booking |
| `async-order` | bug fix (concurrency) | input order, at most `limit` running, first error stops new work, bad limits |
| `paginate-fix` | bug fix in a small repo | pages from 1, partial last page, empty list, page past the end, bad page or size, pager window at both ends and with an even width |
| `money-cents` | bug fix in a small repo | exact cents from price strings, bad prices → `TypeError`, negative amounts printed, tax rounded half up, bill split that adds up |
| `retry-backoff` | bug fix in a small repo | number of calls for `retries`, exponential delays with a cap, no wait after the last try, the last error itself, `shouldRetry`, no retry on a 404 |
| `emitter-leak` | bug fix in a small repo | no listeners left after many mounts, unsubscribe twice, `off` for `once` listeners, removal during `emit`, `eventNames` |
| `query-string` | bug fix in a small repo | encoded exactly once, repeated keys for arrays, null and empty values, round trip, joining onto an existing query, fragment last |
| `date-tz` | bug fix in a small repo | same dates in six time zones, daylight-saving changes, month-end clamping, leap years, weekdays |
| `store-query` | feature in existing code | equality and operators, unknown operator → `TypeError`, stable multi-key sort, missing values last, offset and limit, `count` |
| `stats-json` | feature in existing code | `--json` anywhere, exact numbers, nulls for empty files, totals, missing files in `errors` with exit 1, unknown option exit 2, text output unchanged |
| `rate-limit` | feature in existing code (HTTP) | remaining count, 429 with `Retry-After`, keys counted apart, window from the first request, `/health` exempt, 404s counted, defaults |
| `undo-redo` | feature in existing code | one step per edit, redo cleared by a new edit, clamped deletes restored, no-op edits, transactions (nested, rolled back on error), `maxHistory` |
| `page-links` | feature in existing code (HTTP) | `X-Total-Count`, `Link` rels, tag kept in links, per_page cap, bad values → 400, page past the end, empty results |
| `semver-sort` | write from a spec | parsing, invalid versions → `TypeError`, prerelease precedence from the spec, build ignored, stable sort without mutation |
| `mini-template` | write from a spec | HTML escaping, raw output, dotted paths, 0 and missing values, `if`/`else`, `each` with outer lookup, nesting, malformed templates → `SyntaxError` |
| `ini-parse` | write from a spec | sections and nesting, comments, CRLF, types, quoted values and escapes, inline comments, `key[]` arrays, errors with line numbers |
| `debounce-throttle` | write from a spec (fake timers) | trailing and leading calls, `this` and arguments, `cancel` and `flush`, throttle periods and trailing call |
| `refactor-report` | refactor | report output unchanged byte for byte, exported `validateOrder`, `summarizeCustomer`, `formatMoney`, `buildReport` at most 30 lines |
| `refactor-shapes` | refactor | results and errors unchanged, `shapes` registry, `registerShape` works everywhere, unknown types incl. `toString`, no `switch` left |
| `ledger-py` | Python | exact `Decimal` balances, float and bool → `TypeError`, bad amounts → `ValueError`, overdraft, history entries, transfers, nothing changes on error |
| `tokenizer-py` | Python | token kinds and values, longest-match operators, string escapes, comments, line and column, keywords, errors with positions, EOF |
| `flatten-py` | Python bug fix | no state between calls, separator at every depth, list indexes, empty containers kept, round trip, input not modified |
| `contacts-api` | HTTP API with validation (no packages) | trimming and lower-casing, first bad field, bad JSON, 415, 409 without case, tag filter, 204/404, 405 with `Allow` |
| `akron-verify-gate` | bug fix (Akron's verify gate) | ok results and no files give nothing, relative and absolute paths, passing checks ignored, continuation lines, `maxLines` |
| `akron-cursor-args` | bug fix (Akron's Cursor CLI arguments) | prompt last after `--`, system prompt joined, model prefix in any case, permission flags, resume ids validated |
| `akron-tap-parse` | write from a spec (Akron's test report) | `# pass` count, block and inline error messages, indented subtests, parent "subtests failed" rows left out, 300-character cap |
| `akron-model-score` | write from a spec (Akron's model quality) | model keys, half-life decay, no decay for a future time, Beta-prior score, adjustment that fades in with evidence |
| `akron-artifact-path` | bug fix, security (Akron's artifacts) | never outside the project, never overwrites a file unless asked, plan mode, default names and extensions |

## Release benchmark

`node scripts/bench-release.js` runs the whole set through Akron's own agent loop (the `akron -p` path) on one model and appends the pass rate for the app version in `package.json` to `evals/results/history.json` (one row per version and model; a re-run replaces its row). The model comes from `AKRON_BENCH_API_KEY`, `AKRON_BENCH_BASE_URL` (an OpenAI-compatible endpoint) and `AKRON_BENCH_MODEL`; without them it prints a skip and exits 0. Tasks run in a temporary eval root with a temporary Akron home. `--from <results.json> --model <id>` records a run scored by hand. The CI job `.github/workflows/bench-release.yml` runs it on release tags only, and only when the key secret exists.

## How a run works

1. `node evals/real/run.mjs prepare <run> <tool>` copies each task's starting files (if any) into `~/akron-evals/<run>/<tool>/<task>/` and writes the prompts, with that folder in them.
2. The tool does the task from the prompt alone, **on a model you name**: comparisons are model to model. **Claude Code**, **Antigravity** and **Cursor** run headless through their official CLIs: `node evals/real/run.mjs cli <run> claude-code|antigravity|cursor --model <id>` (defaults: `claude-opus-5-5`, `gemini-4-carbon-high`, `auto`). Each task's `meta.json` keeps the model asked for and the model the tool reported. **Akron Code** runs in the installed app: `node evals/real/akron-phone.mjs <run> --model "<label>" --use <model id>` sends each prompt to a new chat through the app's phone link (Settings → Server & Pairing → "Keep a connection open for my phone"), the same path as typing in the message box, with no debugging port; the chat switches to the named model like `/model`, a task that ran on another model is run again from a clean folder, and time and tokens come from the reply's footer.
3. `node evals/real/run.mjs score <run>` copies each finished folder to a temporary directory, adds the hidden tests there (the agent never sees them), runs them, and writes `results.json` and `results.md`: tests passed, solved (all passed), seconds and tokens (every model call, cache reads included).

Each task folder holds `prompt.md`, the starting files in `seed/` (if any), the hidden tests in `hidden/`, and a correct solution in `reference/`. The tools only ever see the prompt and the seed. `node evals/real/run.mjs verify [task...]` checks every task before any tool runs: the hidden tests must fail on the untouched starting files and all pass with `reference/` laid over them.

Rounds: `node evals/real/report.mjs evals/real/rounds-2026-12-02.json evals/results/real30-2026-12-02` merges scored runs into one table per model (results in `evals/results/real30-2026-12-02.md`).

Token counts are every model call added up (new input, cache writes, cache reads, output) for every tool. Before 1.7.25 Akron's own footer counted cache reads twice on Claude turns; figures from older Akron runs were corrected from the CLI's per-call usage in the session log.

One change after the first run: the `lru-cache` test first required `keys()` to return an array; the prompt only says it "returns keys", so any iterable is now accepted (Cursor returned a Map iterator). All tools were scored again with the same tests.
