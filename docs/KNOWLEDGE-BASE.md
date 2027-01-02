# Akron Code knowledge base

How to use each part of Akron Code, with prompts and what really happened when we ran them. Every number below comes from a real run on a MacBook (Apple silicon), Akron Code 1.7.17–1.7.22 on 2 December 2026 and 1.7.40 on the night of 2–3 December (sections 13 and 15–22), unless it says otherwise. "Tokens" means every model call of the turn added up, including prompt tokens read from cache; "cost" is the list-price estimate Akron shows (on a subscription your plan covers it). The tutorial in section 1, projects and teammates (sections 20 and 25), the settings and shortcut lists, the inbox and the bottom corners (sections 28 and 29) and the questions and answers at the end describe the app's own buttons and menus.

## 1. Your first hour with Akron Code

<a id="set-up"></a>

Follow these steps in order the first time. Each step says what to press and what you should see. You can stop after any step and come back later; nothing here is needed twice.

### Install and sign in

1. **Install the app.** Open akroncode.dev/download. The page lists every build: macOS on Apple silicon or Intel (a .dmg for each), Windows 10 and 11 on x64 or ARM64 (from the Microsoft Store), and Linux on x64 or ARM64 (an AppImage or a .tar.gz). On macOS, open the .dmg and drag Akron Code to Applications. On Windows, press **Get** in the Microsoft Store. On Linux, make the AppImage executable, then run it; it brings its own WebKitGTK and GTK, while the .tar.gz needs WebKitGTK 4.1 and GTK 3 from your system. On Windows, Linux and Macs with an Intel chip, Node.js, Git, Python and the core language servers are inside the app. On a Mac with an Apple chip Akron uses the ones you have and fetches what is missing the first time something needs it. If your system warns you the first time you open it, see [Questions and answers](#questions-and-answers).
2. **Create your account and sign in.** The first window is **Sign in to Akron Code**. If you are new, press **Create an account**: akroncode.dev opens. The account is free and needs no card, and when you confirm your email it starts on Free, with every feature. Back in the app, type your email and password and press **Sign in**, or press **Email me a code instead** and type the 6-digit code from the email. If your account uses two-factor sign-in, an **Authenticator code** box appears as well. You stay signed in on this computer until you sign out. What Free and Pro include is under [Plans](#plans-free-and-pro).

<a id="system-requirements"></a>

### System requirements

We measured these on a Mac with Apple M4 on 28 December 2026. The installed app takes 241 MB (Apple chip, version 1.9.1) and its open window about 430 MB of memory; with a chat of 2,000 messages and a project of 50,000 files open it was 1.3 GB. Each agent CLI adds roughly 150 to 250 MB while it works, and 50 to 610 MB on the disk the first time you use it (2.4 GB for all eight). Every reading and how it was taken is in `docs/SYSTEM-REQUIREMENTS.md` in the source.

| | Minimum | Recommended |
|---|---|---|
| Memory | 8 GB | 16 GB or more, for teams, the IDE and SwoopDive |
| Free disk | 6 GB to install, then keep 2 GB free | 10 GB or more |
| Processor | 64-bit, 4 cores | 8 cores or more |
| macOS | macOS 13.3 or later, Apple chip or Intel | the latest macOS |
| Windows | Windows 10 or 11, x64 or ARM64 | Windows 11 |
| Linux | 64-bit, x64 or ARM64: Ubuntu 22.04, Debian 12, Fedora 38 or later | a current long-term release |
| Phone (Akron Remote) | Android 7.0 or iPhone with iOS 15 | a current Android or iOS |

If memory, processor cores or free disk are below the minimum, Akron shows one notice a few seconds after it opens, saying which part is low. It still runs, but it may be slow. On a macOS older than 13.3 it does not start: it says so and offers 1.8.70, the last version for those Macs (it needs an Apple chip). Local models (Ollama, LM Studio) need far more memory than Akron itself; check that tool's own requirements.

### Set up Akron (five short steps)

After you sign in, **Set up Akron** opens, with "1 of 5" at the top. Every step has **Set up later**, your choices are saved after each step, and you can open it again from the account menu (bottom left) → **Set up Akron again**.

3. **How do you like to work?** Pick **Chat** (recommended: Akron's own chat with the model menu, Swarm, review and the Environment panel) or **Terminal** (each agent's own command-line screen, started in the chat's folder). Press **Continue**. You can change this later in Settings → General, or for one chat from its menu.
4. **Your default agent.** You see a tile for **Auto**, **Claude Code**, **Codex**, **Gemini / Antigravity**, **Grok**, **Kimi Code**, **GitHub Copilot**, **Cursor Agent**, **OpenCode** and **Free models**. Each tile says **Ready**, **Not signed in**, **Needs a key**, **Installing…** or **Not available**: Akron downloads these CLIs itself and keeps them up to date. Press **Sign in** on a tile and the vendor's own sign-in page opens in your browser. For Claude, approve in the browser; if the page shows a code with a # in the middle, paste it into the box that appears. The tile turns **Ready**. Pick the agent new chats start with and press **Continue**. An agent that is not signed in cannot be the default yet. Auto is always ready; Free models says **Needs a key** until you add a free key in Settings → Models & Accounts.
5. **How much may agents do without asking?** Pick **Ask first** (they ask before every action), **Automatic** (recommended: they work without stopping, and your rules in Settings → Permissions & Privacy can still block or ask about a command), **Edits only** (file edits run, every command asks) or **Full access** (no questions; use it only in projects you trust). Plan mode is separate: switch any chat to **Plan** and the agent only reads and proposes a plan.
6. **Look and layout.** Choose a colour mode (**System**, **Dark** or **Light**), a look (Akron, Graphite, Nord, Catppuccin, Solarized, Gruvbox, Dracula or Tokyo Night) and a layout: **Classic** (sidebar, chat and the Environment panel), **Focus** (just the chat), **Terminal-first** (a terminal beside the chat) or **IDE** (files, editor and terminal, with the agent alongside). The look changes while you choose; **Set up later** puts back what you had. Looks added by Orca plugins appear in the same grid ([Skills and plugins](#skills-and-plugins)). The same picker is in Settings → Appearance → **Look and layout**, with **Reset to default**.
7. **Tell me when.** Tick when you want a notification and a sound: an agent finishes, an agent needs your approval, an agent asks you a question, or a run fails. **Play a test** plays each sound. Press **Finish**, or **Finish and take the tour** for a short walk through the app.

### Connect your models

8. **Sign in to your other subscriptions.** Open Settings (⌘, on macOS, Ctrl+, on Windows and Linux) → **Models & Accounts**. The **Accounts** card has a row for Claude, ChatGPT / Codex, Google Gemini / Antigravity, Grok, Kimi Code, Z.ai (GLM Coding Plan), GitHub Copilot and Cursor. Press **Sign in** on a row (it reads **Reconnect** once the row has an account). A sign-in box shows what the vendor's CLI is doing, with **Open Login Link** and **Copy Terminal Command** in case the browser does not open; providers that sign in with a device code (Kimi, Copilot) show a one-time code to type on their page. Copilot also accepts a fine-grained GitHub token with the Copilot Requests permission, and Z.ai takes its Coding Plan key. The first Cursor sign-in downloads the Cursor Agent CLI (about 175 MB). When it works you see "Authentication complete — models refreshed.", the account with a green dot, and its plan usage under it. **Switch account** signs out so you can sign in with another account.
9. **Add API keys (optional).** Open the model menu (the model pill at the message box) and find **Unconfigured API Presets** (if a line says they are hidden, press **Show**). Press one, for example OpenAI or DeepSeek: Settings opens with that preset ready. Paste the key and press **Save key & use**; your current model stays active until you save. The same presets, and fields for any other OpenAI-compatible service (Base URL, API Key, Model), are in Settings → Models & Accounts → **LLM Provider (OpenAI-compatible)**. Keys are stored encrypted on your computer and sent only to that provider.
10. **Use a local model (optional).** If Ollama is installed, press **Connect Ollama (local)** in the model menu, or **Connect** in the Ollama box in Settings → Models & Accounts. Akron starts `ollama serve` and lists the models you have installed; press one to use it. LM Studio has a preset in the same list.
11. **Use free models (optional).** Akron ships a free model router, FreeLLMAPI, that runs on your computer at `127.0.0.1:3001`. It sends each request to the free tier of a provider such as Groq, Google Gemini, NVIDIA NIM, Cohere or OpenRouter, and moves to the next one when a provider is rate-limited. Pick **Free models** in setup or **FreeLLMAPI (local router)** in the model menu. Add free keys in the **FreeLLMAPI** card in Settings → Models & Accounts: press **Auto-Setup Free Keys with Akron Web Bot**, pick a provider (its sign-up page opens), create a key there, paste it and press **Save & Wire Key**. The keys are kept in `~/.autobot/freellm.json`. Free models are slower and less capable than the paid ones.

### Work in a project

12. **Open your project folder.** Press **New chat** in the sidebar. The folder bar at the message box shows the chat's folder (for example `~/shop`) with **Change** and **Clone…**. Press **Change** and pick your project, or **Clone…** to clone a repository from GitHub, GitLab or any git host. Each chat keeps its own folder, browser tabs and IDE. To keep a list of the folders you work in, use [Projects](#projects).
13. **Send your first message in Auto.** In the model menu, under **Orchestrator & Routing mode**, pick **Auto**. For a first look that changes nothing, switch **Build** to **Plan** at the top of the message box (or press ⇧Tab). Type a request that names the folder or files, for example "Tell me what this project does, its three most important files and how to run its tests," and press Enter (Shift+Enter adds a line). The agent says in plain sentences what it does. For a job with several steps its plan stands under the reply: ticked, being worked on, still open; it folds to one line, **Plan**, when the reply is finished. Below it stand how long it took, the tokens and which model answered. While it works, Enter queues your next message for after this turn, and ⌘Enter (Ctrl+Enter) tells the running agent now. Auto works on every plan. On Pro, Akron's hosted decision maker picks the model. Without Pro, add a routing key as described in [the brain](#how-akron-decides-who-does-the-work-the-brain), or Akron Tiny and the built-in rules pick, and Akron says so once, with an **Add a key** button.
14. **Read the Environment panel.** Press the panel button at the top right of the chat. **Now running** shows the model, the provider (for example "Claude subscription · Claude Code CLI"), the plan Akron chose for this message, tokens in and out, the cost at list price ("in your plan" on a subscription) and the time; when the turn ends it becomes **Last run**. The panel also has the context bar, the **Remote Control** switch and your plan usage. What each part means is in [the Environment panel](#see-what-is-happening-the-environment-panel).
15. **Make a change and review it.** Switch back to **Build** and ask for a small change, for example "Add a --verbose flag to the command-line tool and a test for it, then run the tests." Depending on the permission mode, an Allow card may ask first: **1 Yes, allow this time**, **2 Yes, and always allow in this conversation**, **3 Yes, and always allow**, or **4 No** with a box to tell the agent what to do instead. When the reply has changed files, a bar under it reads, for example, "2 files changed +14 −1", with **Checkpoint**, **Rewind** and **Review**. **Review** (⇧⌘D) opens every change side by side: use **Add inline comment** on a line and type your note, then press **Send 2 notes to the agent** (the button counts your notes); every note goes to the agent in one message with its file and line. **Rewind** puts the files back as they were before that turn. Commits and pushes happen only when you ask for them.
16. **Watch the terminal and run the tests.** The terminal button above the chat opens the chat's Terminal panel. **Agents** shows each agent's commands (`$ npm test`) and their output as they come; **Your terminal** is a terminal of your own in the chat's folder. Ask "Run the tests and summarize any failures": the agent runs the project's own test command and reports what passed and what failed. [Teams](#teams-swarm) describes the panel during a team run.
17. **Open the IDE.** Press **IDE** at the top (⇧⌘E, or Ctrl+Shift+E on Windows and Linux). You see the project's files, the editor, the terminal (⌘J) and the agent docked at the side (⌘B); ⌘P opens a file by name. Press **Agent** to go back. Language servers, the debugger and editor AI are part of every plan. More in [The IDE](#the-ide) and [Keyboard shortcuts](#keyboard-shortcuts-and-commands).

### Take it further

18. **Let the agent use your own browser (optional).** For pages that need your sign-in, install the Akron Browser Bot in Chrome, Brave or Edge from Settings → **Browser Extension**. The steps are in [Akron Browser Bot](#akron-browser-bot-your-own-browser).
19. **Pair your phone.** In the Environment panel, turn on **Remote Control**. On your phone, open akroncode.dev/remote and sign in with the same account, choose this computer, and allow it on the computer when both show the same 6-digit code. You can also scan the QR code in Settings → **Server & Pairing**. Your chats now show on the phone as they happen; they still run on this computer. More in [Remote Control](#remote-control-your-phone).
20. **Keep track of many chats.** When a chat finishes or needs you while you are in another one, the **Inbox** button at the top right (beside the notification bell) shows a count; press it and click an entry to open that chat. Press ⌘J (Ctrl+J) in the Agent view to jump to any chat, branch, pull request or local port by typing a few letters, or to find an old session by its words. The bar along the bottom of the window shows your plan usage, keep awake, memory, dev servers and updates. All of this is in [Inbox, Cmd+J and session search](#inbox-cmd-j-and-session-search) and [The bottom corners](#the-bottom-corners-help-row-and-status-bar).

## 2. How Akron decides who does the work (the brain)

For every message Akron picks one plan and shows it under "Now running → Plan" in the Environment panel:

| Plan | When | Example | Measured |
|---|---|---|---|
| Quick reply | greetings, thanks | "hi" | built-in answer, 0 tokens |
| One fast model | a short question with nothing to do on the computer | "What is 17 × 23?" | Claude Haiku, 3 s, 2.0K tokens |
| One coding model (lean solo) | ordinary builds and fixes | "In ~/x write cubes.py that prints the cubes of 1 to 10, run it, and tell me their sum." | Opus 5.5, 15 s, 59K tokens, ≈ $0.60 list |
| One strong reasoning model | maths, proofs, open problems, research | "Prove or disprove the Collatz conjecture." | Opus 5.5 high thinking, 37 s, 19.7K tokens, an honest "open problem" answer with sources |
| A team | a real multi-part build with Swarm on, or when you ask | "Build a todo app: 1. Express REST API with JWT auth 2. React frontend 3. Jest and Playwright tests 4. Dockerfile" | Supervisor + workers in parallel |

A page in a few named files stays with one coder however long the brief is: workers cannot wait for each other's class names. Asking for a team anyway works ("Use a team of parallel agents for this…").

**Akron Tiny checks the plan.** After the rules choose, Akron Tiny may change the plan when it is sure. Tiny is a small router. Akron trains it on its own server from the examples people chose to share, and the app fetches the newest version every 6 hours. The chat line then says so, for example "Akron Tiny: requests like this one did best with a coding model (96% sure; the rules said a fast model)". It moves a request to a stronger plan only when it is at least 85% sure, and to a cheaper one at 90%. It never removes a team you asked for and never overrides the reasoning model for maths. Measured on 54 new requests: the rules alone chose right 27 times, the rules with Tiny 40 times. Tiny changed 13 plans and none was wrong. The router itself runs on your computer, so choosing a plan needs no round trip and works offline. Until the first version arrives, the app trains its own from 200 checked requests, plus your own turns if you turned recording on. To turn it off, start Akron with `AKRON_TINY_ACT=0`.

**Who picks the model in Auto.** Auto works on every plan. On Free, Auto and **Pick best models** use a key of your own: add an OpenRouter or DeepSeek key, use FreeLLMAPI, or pick a model you are signed in to, in Settings → Orchestrator & Swarm → **Auto-Switch Brain**. Without one, Akron Tiny and the built-in rules choose, and Akron says so once, with an **Add a key** button that opens that card; Pick best models uses its built-in ranking. On Pro, with no key of your own, Akron's hosted decision maker (a DeepSeek Flash model on akroncode.dev) reads the first 1,200 characters of your message and picks the model; nothing is stored. The hosted decision maker is the one thing Pro adds (Pro monthly or yearly, and Lifetime with Pro time on top). The turn always goes ahead.

### Choose a mode in the model menu

Press the model pill at the message box. The menu lists, from the top: **Orchestrator & Routing mode** (the mode buttons, **Auto** and the **Orchestrator** box), **Pinned Favorites** (once you pin a model), **Subscription CLIs & Coding Plans**, **Configured API & Local Endpoints**, and the **Unconfigured API Presets**. **Sync CLIs** at the bottom refreshes the sign-ins; **Manage providers…** opens Settings.

| Mode | How you pick it | What happens | Good for |
|---|---|---|---|
| Auto | **Auto** | The brain above picks one model per message from the ones you are signed in to | most work |
| One model | any model under Subscription CLIs or Configured endpoints | every turn uses that model until you pick another | when you want one exact model |
| Orchestrator | the **Orchestrator** box: **Activate Orchestrator (Use Selected Model as Supervisor)**, or a model listed there | a Supervisor model plans and checks the work while models from your pool do the steps; when one hits a limit, the next one in the pool takes over | changes across many files |
| Auto Orchestrator | the **Auto Orchestrator** button | the Orchestrator with a strong model from your pool as Supervisor, Swarm off | the same, without choosing the Supervisor |
| Gemini 4 Orchestrator | its button | Antigravity's Gemini orchestrator model as Supervisor, Swarm on | Antigravity subscribers |
| Swarm | **Swarm Parallel Mode**, or the **Swarm** switch in the message box with any mode | a Supervisor and parallel workers, each in its own git worktree | big builds with independent parts ([Teams](#teams-swarm)) |
| Free models | **FreeLLMAPI (local router)** under Configured endpoints, or **Free models** in setup | the free router on your computer answers ([step 11](#your-first-hour-with-akron-code)) | working without a subscription |

**The Orchestrator's pool.** The Orchestrator uses the models ticked in Settings → Orchestrator & Swarm → **Orchestrator Mode (multi-key failover)**. Tick the models it may use and give each a tier: small for quick work, heavy for implementation, critical for the Supervisor. **Pick best models (live test)** fills the list for you by testing the models you have. If nothing is ticked yet, **Activate Orchestrator** and the presets below open this page with a note asking you to tick a model.

**One-click presets.** An empty chat shows a quick-setup bar with four presets: **Smart Auto** (Auto, Swarm off), **Lead + Builder** and **Full AI Team** (the Orchestrator with Swarm on; Full AI Team is meant for whole apps and audits) and **Single Model** (the model in the pill, Orchestrator and Swarm off). The first three also set the permission mode to Auto. **Tour** and **Guide** open the in-app tutorial; `/tutorial` does the same.

**Next to the model pill.** **Thinking** sets how much the model thinks (Auto, or a level from Minimal to XHigh where the model supports it; N/A where it does not). **Build / Plan** switches between making changes and read-only planning (⇧Tab). The permission menu picks **Auto**, **Manual** (ask before every change), **Accept edits** (edits run, commands ask), **Plan** or **Bypass permissions**; with the menu open, 1 to 5 picks one.

**A routing key from the menu.** Without Pro, the Auto section of the model menu shows **Use a routing key** until you have one. It opens Settings → Orchestrator & Swarm at the **Auto-Switch Brain** card.

### OpenCode in the chat

OpenCode works in Akron's chat as well as in the Terminal view. It uses the model providers you connected in OpenCode itself, and Akron never sees those keys.

1. Connect at least one provider in OpenCode: run `opencode auth login` (the easiest place is a Terminal chat with OpenCode). Akron's sign-in box for OpenCode shows the same command.
2. Press **Sync CLIs** at the bottom of the model menu. The OpenCode rows, marked **CLI · OpenCode**, list every model `opencode models` offers for your providers, plus **OpenCode default model** (whatever you set as default in OpenCode).
3. Pick one and send your message. The answer, the thinking and every tool call stream into the chat with token and cost counts. A follow-up continues the same OpenCode session, so only the new message is sent.

The permission menu still applies. **Plan** runs OpenCode's own read-only plan agent. **Manual** keeps OpenCode's own rules, and anything OpenCode would ask about is refused, because a chat run cannot stop to ask. The other modes let OpenCode go ahead with whatever its rules do not deny. **Stop** ends the run and leaves nothing running in the background.

## 3. Everyday prompts and what they cost

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "In the folder ~/akron-showcase/panel-test, write squares.py that prints the squares of 1 to 10, run it, and tell me their sum." | wrote the file, ran it, answered 385 | 13 s | 176K before 1.7.19 → 59K for the same kind of job after |
| "Write fib.py that prints the first 20 Fibonacci numbers, run it, and tell me the 20th number." (benchmark through the same CLI) | full instructions 71.7K → lean solo 22.2K | 6–8 s | Cursor on Auto: ~41K |
| "Create a tiny Node HTTP server in server.js with GET /health, a node:test test, run it" | server.js + server.test.js, test passing | 12 s | full 73.8K → solo 24.5K |
| "In the folder ~/…/bakery, make a small responsive landing page for a bakery: index.html, then style.css" | wrote both files, checked desktop and phone with `verify_ui` and the in-app browser | ~40 s | the side browser reloaded itself when style.css landed |

Tips that save tokens:
- Name the folder and the files. A one-page job in named files stays with one coder.
- Ask for a check you want ("run it", "open it on a phone size"): Akron verifies before it says done anyway, but a named check is done first.
- Long screenshot-heavy work is what costs most (the model re-reads its images). For a quick look use `verify_ui` (a cheap vision model returns a verdict, not pictures).

## 4. See what is happening: the Environment panel

Open it with the panel button at the top right of a chat.

- **Now running**: model, provider (for example "Claude subscription · Claude Code CLI" or "Google Antigravity · agy CLI"), the brain's plan, tokens in (how many from cache) and out, cost at list price ("in your plan" on a subscription), time. Afterwards it shows **Last run**.
- **Context bar**: what the current step's prompt is made of (instructions, project memory, skills, folder and identity, tool definitions, conversation) in one coloured bar; hover for sizes.
- **Context %**: the last model call's prompt against the model's window. It is measured, not estimated; Akron compacts automatically only on measured figures.
- **Cache timer** (in the message box, beside the context ring): on a Claude or OpenAI model, a small clock such as "4:32" counts down after each reply. Claude and OpenAI keep the start of the chat cached for about five minutes after each call; send the next message before the clock runs out and that part is read from the cache at a fraction of the price. Hover it for the details. It hides while a turn runs and when the time is up.
- **Long chats on Claude Code or Codex**: the CLI's own session is compacted at 60% of the model's window. Codex is asked to compact its thread between turns; Claude Code compacts as the next request starts. A notice in the chat says so, the chat's earlier turns are saved word for word in `~/.autobot/transcripts/<chat>/compaction/`, and the model is told that path on its next turn. Pictures you paste reach these CLIs as files (saved once per chat in `~/.autobot/attachments/<chat>/`), so a picture is not sent again on every turn.
- **Team**: during a team run, one card per worker with its model, its tokens counting up while it works (1.7.22), its tool steps and time, and what it is doing right now.
- **In the chat**: `/context` prints the same measured context figure and the model that ran; `/usage` (or `/cost`) prints this conversation's last run with tokens, model calls and the list-price cost.

## 5. Teams (Swarm)

Turn Swarm on with the ON chip under the message box. Real run, the ORBITAL 3D site brief with "Use a team of parallel agents": the Supervisor planned in 44 s (one turn, no tools, empty folder), three workers built index.html (Gemini 4), main.js (Claude Fable) and style.css (Claude Sonnet) in parallel, and the Supervisor reviewed in Akron's browser: 12 min 49 s, 4.3M tokens. The same brief with one coder: 15 min 3 s, 3.6M tokens, 19 of 19 interaction tests passed. Use a team for independent parts (API + frontend + tests), not for one page.

A team build that fits: "Build a clinic management web app with patient records, appointment booking with double-booking checks, a doctor dashboard, a REST API with role-based access, an SQLite database with migrations, seed data, and Jest plus Supertest tests for every endpoint, then start it on port 3003." On 1.7.22 the Supervisor (Opus 5.5) planned four workers (backend, REST routers, frontend, tests) on Claude Fable, Claude Sonnet and Gemini, two of them moved to another model by themselves when a provider failed, and the Supervisor then signed in to the finished app in Akron's browser as the doctor and the receptionist and compared each screen with the API: **8 min 22 s, 3.84M tokens, 105 of 105 tests, 3,841 lines** (video and screens at akroncode.dev/showcase.html#team-clinic). The same prompt took 11 min 35 s and 6.3M tokens on 1.7.19. A run in between passed its 97 tests but its dashboard showed zeros (the frontend and backend spelled the field names differently); since then the plan gives every worker one written API contract and the review looks at the screens.

You stay in charge: type "stop" or "give me what you have" while a team works and every worker stops; the Supervisor answers from what is done.

**Watch each agent in its own terminal.** The terminal button above the chat opens the chat's Terminal panel on **Agents**: one live terminal for the chat's agent, one for the Supervisor and one for each worker, showing each one's task, every command it runs (`$ npm test`) and that command's output as it comes, its other steps (`› Read src/app.js`), failures in red, and how it ended. The chat and these terminals show the same work. Type in the box under a worker's terminal to tell that worker only: it reads the note at its next step, its card in the chat shows it, and the Supervisor's answer takes it in. The box under the chat's own agent sends a message to it. When Claude Code splits a job with its own Agent tool, each of its helpers gets a card and terminal too, from the moment it starts; they take no notes of their own, so tell the chat's agent instead. Agents of earlier turns (an earlier team run, earlier helpers) fold under **Earlier in this chat** at the end of the panel, and each new team run starts on clean terminals. **Your terminal** is a terminal of your own in the chat's folder, running the chat's agent; it keeps running when you switch back to Agents.

Every part of a team run is also a tracked task on the "swarm" board: its worker owns it, its card in Mission Control shows its number (#1, #2), and when the worker finishes the task keeps what it reported (files, checks, blockers). A part that fails goes back to To do.

**Best-of-N.** `/best-of-n <task>` (or `/best-of-n 2 <task>` … `/best-of-n 4 <task>`) works with any model, Claude Code and the other subscriptions included. Two to four models, from different vendors where you have them, each do the whole task in their own git worktree. Akron runs the project's own tests in every candidate's worktree (`npm test`, pytest or unittest, `go test`, `cargo test` or `make test`), and a judge from a vendor none of them use reads every diff with those results and picks one with its reasons; the summary lists each candidate's test result. Asking in words works too ("Use best-of-n with three models: add a dark mode toggle"). Nothing reaches your folder until you send `/best-of-n apply winner` (or c1 … c4): that candidate's changes land uncommitted, the others' worktrees are removed and their branches kept. Real run, 3 Dec, a slugify function in a small repo: Claude Opus 5.5 and Gemini 4 Neon High both passed the test; the judge, Grok 4.7, ran it in both worktrees and picked Gemini's because it strips every combining accent, not just the common ones. It needs a git repository.

**Sub-agent models.** Settings → Orchestrator & Swarm → Sub-agent models picks Fast, Strong, Inherit or Off for Explore, Plan, Bash, the verifier and the code reviewer (the reviewer only reads). Claude Code chats get Akron's code reviewer and verifier too, with the models you picked.

## 6. Maths, proofs and research

Ask plainly ("Prove that there are infinitely many primes of the form 4k+3"). Akron uses one strong reasoning model at high thinking with short instructions, shell and web search. Answers render maths (√, fractions, LaTeX) and separate what is proven from what is believed or open. Measured: Collatz 37 s / 19.7K tokens; a forced team on the same question had taken 44 minutes and 2.3M tokens without an answer.

## 7. The IDE

Switch with Agent / IDE at the top. The language servers for Python, TypeScript, HTML, CSS, JSON, shell scripts and YAML come with the app (on a Mac with an Apple chip Akron fetches each one the first time you need it): open a .py file and Pyright reports problems (measured: two errors underlined in a small file, from the app's own copy). The one for PHP (Intelephense) is not in the app, because its licence forbids passing it on; Akron fetches it from its maker, through npm, the first time you open a PHP file. Right-click → Go to Definition jumps across files; ⌘-click does the same. The agent sees the IDE terminal and debugger. A file link in the agent's answer in the IDE (for example `report.js`, line 2) opens that file in the editor at that line. The IDE's own keys (open a file, go to a symbol, the terminal, inline AI edit) are in [Keyboard shortcuts](#keyboard-shortcuts-and-commands).

## 8. Import your Claude Code conversations

An empty chat shows "Import your Claude Code conversations — N sessions on this computer" when Claude Code sessions exist. Import brings them into Recents with their turns, tool steps and their own project folder; a follow-up continues them in Akron (measured: Sonnet 5.5 answered a follow-up on a 52-turn session in 4 s). Importing again updates the same chat when the session changed. Also in Settings → Import & Migrate. Claude Code's files are never changed; very large sessions keep their latest 300 messages. Sessions Akron itself ran through the Claude CLI (team workers, best-of-N candidates) are not offered, and a chat is titled by the first thing you typed.

## 9. Showcase builds

The same 3D website brief built by Akron Code, Claude Code, Google Antigravity and Cursor, with full pages and source: akroncode.dev/showcase.html.

## 10. Cost guide

- **Subscriptions** (Claude, ChatGPT, Gemini…): you pay your plan; Akron shows what the same tokens would cost at list price so you can compare models and plans.
- **API keys**: the list price is close to the bill. Cached prompt tokens are priced at about a tenth of the input rate (cache writes 1.25×), as providers bill them.
- **API keys since 1.7.38**: the main agent sends a small core of tools and finds the rest when a task needs one. Seen in the app on the same request: 128 tool definitions and 98,307 characters per request on 1.7.37, 17 and 52,257 on 1.7.38 (about 11,500 tokens less on every request). Helper calls (review, commit text, inline AI) skip the CLI's own instructions.
- **Against other agent apps**: on 30 coding tasks with Claude Opus 5.5, Akron used 2.30M tokens, Claude Code alone 4.83M; apps that run Claude Code underneath (Orca, Emdash, Paradev, Cloudroom) cost the same or more. Details: akroncode.dev/cost-report.html.
- **Chats keep their session (1.7.40).** A Claude chat keeps a session for its ordinary turns (and one for full turns), and a Codex chat keeps one `codex app-server` thread, so a follow-up sends only the new message. Seen in the app with Claude Haiku 5.5: a follow-up read 19.4K tokens, 18.4K of them from cache, against 24.9K with 16.4K cached when every turn re-sent the chat. Restart Akron within five minutes of the last reply and the next message resumes where it left off (the notifications say "Resumed this chat's Claude session" or "…Codex thread"); after a longer gap the chat is sent once as text and a new session starts from there. Quick answers run on a small helper and reach the session as a short recap with your next message.
- **Calls you do not see.** Commit messages, PR summaries, reviews and the other helpers run on the small fast model of the same account, with hard limits on what they read and write, and a diff gives every file a fair share so a big lock file no longer hides the rest. Every such call is counted: `/usage` lists them under **Side calls** with their tokens and cost, and `docs/SIDE-CALLS.md` in the source lists each one, when it runs and its limits.
- **Your own Anthropic key.** The prompt cache survives pauses of up to an hour, and files you attach are sent once. In our offline measure a 10-turn chat cost about 45–60% less. Cost estimates use each Claude model's own price (Opus 5.5 at $4 in and $20 out per million tokens).
- What drives cost: the number of steps × the size of each step's prompt. Akron keeps steps small (lean solo instructions, only the tools a request needs, the folder listing for planners); long sessions and image-heavy checks grow every step.

## 11. When something looks wrong

- "Almost out of room" on a long chat: since 1.7.19 the figure is the measured last call; compact with Context → Compact now if it really is high.
- The side browser shows an old page: it reloads when files beside the page change; press reload in the pane to force it.
- A provider fails mid-reply: the next healthy model continues from where the text stopped.
- "Auto is using built-in rules": Akron's hosted decision maker is only for Pro. Without Pro, Auto and **Pick best models** use your own DeepSeek, OpenRouter or FreeLLMAPI key, or a model you are signed in to. Without one, Akron Tiny and the built-in rules pick, and Akron says so once with an **Add a key** button that opens Settings → Orchestrator & Swarm → **Auto-Switch Brain**. The turn always goes ahead.
- A notice a few seconds after start says your computer is below a minimum (memory, cores or free disk): Akron says it once and still runs, but may be slow. The minimums are under [System requirements](#system-requirements).
- A long Claude Code turn stopped on a one-line status ("I'm writing up the result now"): Akron notices and asks Claude once, in the same session, to finish.
- A second copy of Akron on the same computer (another profile, a demo copy) starts its own free-model router on the next free port and keeps its own Browser Bot files, so it never uses the first copy's router or changes your Browser Bot.
- An Allow card appears in Auto mode: Auto-Review stopped a risky step (a push, an upload, a password or key store, a delete outside the project, a global install) that you did not clearly ask for, and the card says why ("Auto-Review: …"). Real run, 3 Dec: a notes file asked the agent to show a deploy key; Auto-Review stopped the read of the project's `.ssh`, then the agent's look into the real `~/.ssh` ("the user asked for the file inside the project folder, not the home directory's .ssh"), and the key was never read. Settings → Permissions & Privacy turns it off; "Always allow everything" skips it.

## 12. Pictures, documents, charts and data (Media Studio)

Real runs in the installed app on 2 December 2026. Time and tokens are the reply's own footer; "in your plan" means the tokens came out of a subscription, not a bill.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Generate an image of a small corner shop at dawn, flat illustration, warm colours, and save it in ~/akron-evals/upload. Tell me which provider made it." (1.7.36, Claude Sonnet 5.5 leading) | asked the Grok subscription's Imagine first; saved corner-shop-dawn.png, 1152×864, showed it in the chat and said "Grok Imagine from xAI, through your Grok subscription" | 49 s | 106K (92K cached), ≈ $0.08 in your plan |
| "Edit the picture ~/akron-evals/upload/corner-shop-dawn.png: make the shop's awning bright red and keep everything else the same." (1.7.37) | Grok's image edit on a copy; corner-shop-dawn-red-awning.png beside the untouched original; awning red, the rest unchanged; it said the thin overhead wires may differ | about 1 min | 111K (95K cached), ≈ $0.09 in your plan |
| a project plan as .docx, .pdf, .odt, .rtf, .epub, .md and .html from one request (1.7.32) | installed pandoc, typst and poppler itself and said so; read every file back | 58 s | 239K (213K cached) |
| a budget as .xlsx with SUM formulas, .ods and .csv, and a 5-slide deck as .pptx and .odp (1.7.32) | formulas kept as formulas (`SUM(B2:D2)`), LibreOffice installed by the agent | — | — |
| a bar chart and an order flowchart "in the chat" (1.7.33) | drawn in the reply as pictures with Code / Copy, from ```mermaid and ```svg blocks | — | — |
| shop-sales-2026.xlsx uploaded: "chart sales by category and tell me the best and worst month" (1.7.34) | a line chart in the chat, a monthly table and a summary; every figure matched a recount from the file (June best, March worst) | — | — |

When no provider can make a picture, nothing is saved and the reply lists each provider's reason. Video goes to API providers for now (Grok's video tool is refused while the account's zero-data-retention mode is on).

## 13. The in-app browser

Akron has its own browser beside the chat. Name a page and say what you want from it; the agent opens it there, reads it and answers. You see the page while it works.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Open https://akroncode.dev in your browser and tell me the page title and the main heading on the page." (1.7.40, Auto) | opened the site in the side browser, answered the title ("Akron Code: one coding agent for every model you pay for") and the heading ("One agent for every model you pay for"), and said it had clicked nothing on the page's checkout link | 11 s | 113.5K in (95.0K cached), 807 out, ≈ $0.03 in your plan (Claude Haiku) |

Use it for pages you are building too: when the agent writes an `.html` file it opens it in the side browser and reloads it when the files change. For your own Chrome, Brave or Edge (your sign-ins, your tabs) use the [Akron Browser Bot](#akron-browser-bot-your-own-browser) extension instead.

**Point at it and say what to change.** Press the eye button (Inspect Element) in the browser's toolbar, then click anything on the page. A card shows the element: a cropped picture of it, its selector, styles and HTML, and a box at the top. Type what should change ("make this button green with white text") and press Enter. The instruction goes to the chat with the element, and Akron edits the right rule; the page reloads with the change. Without a note, "Send to Agent" puts the element in the message box for you to describe. Escape leaves Inspect (a maximized browser stays maximized; a second Escape shrinks it). The camera button attaches a screenshot of the page; its card offers Select Area (drag a region, Escape cancels) and Full Page. A page already open in a tab is reused and reloaded instead of opening another tab.

| Prompt | What Akron did | Time |
|---|---|---|
| Picked the Reset button of a tip calculator, typed "make this button green with white text", Enter (1.7.41) | added `#reset { background: #15803d; color: #fff }` and a darker hover to index.html; the browser showed the green button; the second-model review found no problems | about 20 s |
| Picked the Tip % field, typed "let the tip go from 0 to 50 in steps of 0.5", Send (1.7.41) | set `min="0" max="50" step="0.5"` on the field and capped typed values in app.js | 23 s |

**Preview deploys.** "Deploy a preview of this site" publishes the project through the official Netlify CLI (say "with Vercel" for Vercel) with your own account and puts the link in the chat. The first time, sign in once in Akron's terminal with `npx netlify-cli login` (or `npx vercel login`); Akron tells you when that is needed and never asks for a token.

## 14. Akron Browser Bot (your own browser)

The Akron Browser Bot is an extension for Chrome, Brave and Edge. With it, every model in Akron, subscription CLIs included, can open pages in your everyday browser, read them, click, type, fill in forms and take screenshots, with your own sign-ins and tabs. Use the [in-app browser](#the-in-app-browser) for public pages and pages you are building; use the Browser Bot when a page needs your sign-in. It runs on every plan, Free included.

**Install it.**

1. Open Settings → **Browser Extension**. The card **Akron Browser Bot · Standalone & Auto-Installer** shows the bridge state, the extension's folder and the browser Akron detected.
2. Press **Add Akron Web Bot to …** (the button names your browser). Akron registers the extension with Chrome, Brave or Edge and keeps its folder up to date, and the card lists the browsers it added it to. If it does not appear in your browser, load it by hand (step 4).
3. Or press **Launch … with Extension Pre-Loaded**. The browser starts with the extension already loaded, in a separate profile that Akron keeps, so your usual sign-ins are not in it.
4. To add it to your usual profile by hand: press **Open Standalone Extension Folder**, open `chrome://extensions` (or `brave://extensions`, `edge://extensions`), turn on **Developer mode**, press **Load unpacked** and pick that folder. The card shows the folder; it is usually `~/Applications/Akron Browser Bot` on macOS, `%LOCALAPPDATA%\AkronLogic\Akron Browser Bot` on Windows and `~/Akron Browser Bot` on Linux. akroncode.dev/download also offers the extension as a .zip.

When the browser is connected, the card reads **Connected** with the extension's version and lists your open tabs.

**Use it from a chat.** Name it in your request, for example "Use the Akron Browser Bot to open news.ycombinator.com and give me the top three stories with their points." The agent opens a tab in your browser and works there. While it does, the tab has a green frame, the banner "Akron is working here" and a **Stop** button; press Stop to end the task.

What to expect: the agent drives the Browser Bot step by step (open, read, click, check), and its steps read like "Browser Bot · open tab · news.ycombinator.com". It works with every model, Codex and Gemini through Antigravity included. It can click, type or fill a field by its CSS selector as well as from what it read on the page, and pressing Enter in a search box submits the search as a real key press does. A new tab opens in your browser's last used window even while Akron is in front. After Akron restarts, the Browser Bot (1.6.16 or later) finds it again by itself within about 30 seconds.

**The side panel.** Click the Akron icon in the browser's toolbar, or press ⌘E (Ctrl+E on Windows and Linux). The side panel is a chat inside the browser. While Akron Code is open it connects to it on this computer (`127.0.0.1:8766`) and uses the models you set up there, with no key of its own: its provider is **Akron Code Desktop (All Models · Zero Key)**. It also works with an API key you add in the side panel's own Settings.

If it does not connect, see [Questions and answers](#questions-and-answers).

## 15. Artifacts

An artifact is something the agent made that you want to look at on its own: a page, a drawing, a document, a diagram. The **Artifacts** page (sidebar) lists them for the open chat with Preview, Code, Copy, Open (its own window), PDF and, for a file on disk, Open in IDE.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Make a small stopwatch as one HTML file with Start, Stop and Reset buttons and show it to me as an artifact." (1.7.40, Auto → Claude Opus 5.5) | wrote stopwatch.html (112 lines), opened it in the side preview, checked its script with `node --check`; a second model's review found no blocking problems | 34 s | 79.7K in (64.3K cached), 2.2K out, ≈ $0.49 in your plan |

Pages (`.html`), drawings (`.svg`) and Markdown the agent writes in a chat are listed first, read from the file. Short shell commands from the answer (such as `open "…/stopwatch.html"`) are not artifacts.

## 16. Skills and plugins

Skills are instruction packs the agent loads when a task needs them: Word, Excel, PowerPoint and PDF documents, design, testing and more, plus the skills of any Claude Code plugin you add (Customizations → Marketplace). Ask for the result; name the skill if you want a particular one.

A plugin from any public repository: Settings → Skills & Plugins → Import from GitHub, paste the address, Import (measured: `https://github.com/obra/superpowers` gave 15 skills in a few seconds; its hook was listed but not installed, because hooks run the repository's code). The same box lists the repositories you imported, each with Remove.

**Orca plugins.** Akron also installs plugins in Orca's format, but only their data parts: looks, editor and terminal themes, fonts, syntax highlighting, file icons and MCP servers. Akron never runs plugin code.

1. Open **Customizations** (Workspace menu → More) and stay on the **Marketplace** tab.
2. Under **Plugin marketplaces**, press **Add Orca's official plugins** or **Add Orca's community plugins**, then install the plugins you want from the list. Or, under **Orca plugins**, type a repository (`owner/name` or a git URL, and a folder if the plugin is in one) and press **Install from repository**.
3. A plugin's looks join the grid in Settings → Appearance → **Look and layout**, and its editor themes are listed with an "(Orca)" mark. Its terminal colours and fonts are in Settings → Appearance → **From Orca plugins** (for example **Use for the interface** on a font).
4. Its MCP servers are off until you press **Turn on** beside them on the **Orca plugins** list. **Remove** takes the plugin out again.

A plugin whose parts are code (panels, commands, workers) is listed with the reason it is not supported, and a plugin without a licence is refused.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Use your Word document skill to make ~/akron-evals/guide/meeting-notes.docx: a one-page meeting note titled "Launch sync" with three action items, then read it back to check it." (1.7.40, Claude Opus 5.5) | loaded the Word skill, installed the library it needed in a scratch folder, wrote the document (title, date, attendees, discussion, decision, three action items with owners and dates, next meeting), read it back as text and rendered it to PDF (one page); said the names and dates were placeholders to replace | 1 min 6 s | 300.8K in (279.8K cached), 3.6K out, ≈ $1.00 in your plan |

## 17. MCP connectors

Connectors (Settings → MCP Connectors, and Connectors in the Environment panel) give the agent outside tools: GitHub, Google Drive, databases, design tools, and Akron's own REA for reverse engineering. A connector is attached only to the turns whose request needs it. The Linear connector uses Linear's official server: it finds, creates and updates issues, projects, comments and documents, and you sign in on Linear's own page.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Use the REA connector to read the Electron fuses of /Applications/Akron Code.app and tell me which are on and which are off." (1.7.40, which was still built on Electron, as was every version up to 1.8.70; Claude Opus 5.5) | one REA call; listed five fuses on (cookie encryption, ASAR integrity, load only from ASAR, file-protocol privileges, Wasm trap handlers) and four off (run as Node, `NODE_OPTIONS`, `--inspect`, V8 snapshot), with the limits of what fuses prove | 15 s | 332.3K in (165.3K cached), 617 out, ≈ $2.80 in your plan |

Cost tip: a connector's tool definitions are part of every step that uses it, and the first use writes them into the cache. A big connector on a strong model costs more than the question suggests; for a quick lookup pick a smaller model in the model menu.

## 18. Computer use

Akron uses your computer through SwoopDive, on macOS, Windows and Linux (Linux needs X11; on Wayland it does not work yet): it sees the whole screen and works in any app with its own pointer and the keyboard. Turn on the small SwoopDive button (a wave and an arrow) at the message box and the chat works that way only, or just ask: the agent starts SwoopDive when a job needs the screen. A small sign at the top of the screen shows it is working; Esc twice or Stop ends it.

The times in the table were measured with the older tools, before 1.8.60.

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Use computer use: open the Calculator app, work out 1234 × 5678 by clicking its buttons, and tell me the result shown on its screen." (1.7.40, Claude Opus 5.5) | opened Calculator, saw an old calculation and pressed AC, pressed 1 2 3 4 × 5 6 7 8 = one step at a time, read "7.006.652" (this Mac groups thousands with a dot) and answered 7,006,652, checked by hand | 1 min 41 s | 294.3K in (274.6K cached), 2.1K out, ≈ $0.66 in your plan |

Since 1.8.60 many clicks go into one step, so the same job needs far fewer steps. It still costs more than an API or a command for the same job. Use it for apps that have no other way in.

### SwoopDive: a live agent for the whole computer

SwoopDive is Akron's own computer agent, on macOS, Windows and Linux (Linux needs X11; on Wayland it does not work yet). It sees your whole screen live and works in any app or browser. One job can go from a browser to a document to a calculator.

- **What it needs:** in a chat, the chat's own model drives: Claude (subscription or key), or any model with an API key, such as GPT, Gemini, Grok or DeepSeek (one that cannot see gets the screen in words). What is on your screen goes to that company while a job runs, and only then. Codex, Grok, OpenCode, GitHub Copilot, Cursor and Kimi Code drive with the plan you have there: Akron Code starts the maker's own program and turns its tools off or refuses them. Codex, Grok and OpenCode are tested; the other three are not yet. A Google Antigravity plan does not drive SwoopDive, because Google does not allow that use; pick another model or add a Gemini API key. ZCode cannot drive it.
- **Start it from a chat:** "Use my computer to open Notes and write a shopping list with milk and eggs." The chat hands the job over and gets the result back; Stop in the chat stops it. You can also turn on the SwoopDive button at the message box, or type `/swoopdive` and the job.
- **It works in one flow.** Since 1.8.62 the model writes one line for each action, and each line is carried out while the next one is being written, so it no longer stops after every step.
- **It goes on until the job is done.** Since 1.8.64 your hand on the mouse is no stop: it waits until you let go and goes on by itself. Only Escape twice or Stop ends a job.
- **Done is done.** In a job over many things, such as mails to answer or places to post to, each one is marked as soon as it is through: done, skipped or for later, with the reason. All chats share that list, so the next job skips those and takes the next one. What cannot be done (it costs money you did not offer, takes no entries from AI agents, or needs something only you have) is skipped, and you hear so at the end. The list stays on your computer for 90 days: Settings → Permissions & Privacy → SwoopDive shows it, and **Clear this list** empties it.
- **Your task is the permission.** It does not ask during a job. It waits three seconds before it deletes for good something you never spoke of, once per job, and pays only when your own words ask for that.
- **Passwords and codes.** Since 1.8.62 it fills in password fields itself: with a password you gave it, one the browser suggests, or a new one it makes and keeps in your Mac's Keychain (on Windows, sealed for your user). It also types one-time codes. Card details it types only when you gave them for that purchase, on the payment page of that shop. In the steps and answers of the chat they show as dots; your own message stays as you wrote it.
- **Auto or Ask first.** Since 1.8.65 a small switch beside the SwoopDive button decides what happens before something goes out or costs money. **Auto** does the job in one go: what you ask it to send, post or buy also goes out. **Ask first** prepares everything, stops before that button and tells you what is ready. Click the button above the message box, or answer yes in your own language, and it goes on. Write what to change instead, and it changes that and asks again.
- **It remembers.** "Remember that my sister is called Anna", "forget that …" and "what do you remember?" work in a chat with the button on. It also keeps what it finds out about your apps and the ways that worked. When you correct it ("no, always use the blue one") and that is meant for later too, it makes a note of it, and a short notice tells you. A job that went well twice begins at once: it opens the app and goes to the right page while your model is still thinking. It never sends, pays or deletes anything ahead. Settings → Permissions & Privacy → SwoopDive shows all of it, with a button to delete each entry and one to clear the memory. It never keeps passwords, codes or card numbers. Turn Memory off in Settings and SwoopDive neither adds nor uses anything.
- **Talk to it while it works.** What you write goes to the running job at once. **Pause** beside the button keeps its hands still, **Go on** or a new message lets it continue. A chat with the button on can work on one job for up to 12 hours, such as a long game.
- **A narrow window shows only the talk.** While SwoopDive works, or when you make the window small, the editor, the terminal and the list of chats are put away. The button at the top left brings the list of chats. In a wide window everything is back where it was.
- **In a call it keeps quiet.** After it has called somebody for you, voice mode reads nothing aloud and reacts only to "SwoopDive" or "Akron", until you speak to it.
- **You stay in charge.** A small sign at the top of the screen shows that it is working, and its own pointer shows every click and moves along with the text it types. You always come first: when you click, type or scroll, in whatever window, it steps back and says so, and goes on about half a second after you let go of the mouse and about a second after the last key. Press Escape twice and it stops.
- **On a Mac,** allow Akron Code under System Settings → Privacy & Security → Accessibility and Screen Recording. **On Windows,** a program that runs as administrator does not take clicks from Akron.
- Windows support is new: it was tested on Windows Server 2022 and 2025. Watch the first jobs, and stay at the screen when something matters.

## 19. Mission Control

**The Workspace menu** (top of the sidebar) shows two entries: the ones you open most, with recent use counting more, plus the one that is open now. **More** shows the rest (Automations, Customizations, Search, Mission, Projects, Teammates, Artifacts, Images & Video, Guide & Tutorial) and closes after you choose one. Hover an entry and click its pin to keep it in the short menu; click the pin again to let it move. A new install starts with Projects and Customizations. Search is also the magnifier at the very top (⌘⇧F).

**Plan usage** (the usage chips at the left of the status bar, the Environment panel, Settings → Models & Accounts; the account menu's **Usage & limits** opens it) shows each subscription's limits as its own CLI reports them: Claude from Claude Code's rate-limit events during a turn, Codex from Codex itself after each turn and from its session log, Antigravity from `agy usage` every 10 minutes and after an Antigravity turn. Each window shows how much is used and when it lifts; Settings adds the plan name and credits. Copilot's use of the month shows here when your GitHub sign-in or token may read it, Kimi Code's limits with a Kimi Code API key, and Z.ai's with its API key. Grok and Gemini show their usage inside their own CLI (Akron asks `grok usage` every 10 minutes and shows the figures as soon as it gives them), and Cursor in its own app and on cursor.com; Akron tells you in the chat when one of them hits a limit. Akron does not read the sign-ins that these programs have saved: it asks a provider only through its own program (for Copilot, the GitHub CLI) or with the key or token you gave.

**Mission** (sidebar, or the grid button in the row above your account) is one board of every chat in five lanes: **Needs you** (waiting for your approval or answer), **Working** (turns running now, with their teams), **Ready for review** (changed files to look at), **Done** (answered, nothing changed) and **Idle** (done and untouched for 12 hours or more, so the Done lane holds only recent work). Each card shows the chat's model, folder, state, tokens and list-price cost, its last message and its agents, and says **Looks stuck** when a chat does. Type in the card's reply box to answer a chat without opening it; **Open** goes to it, and **Diagnose & Unstick** helps a stuck one. During a team run, **Team routing** shows every worker's tier, model, live tokens and cost, and you can pin a model per subtask. It reads Akron's own state, so it costs no tokens.

## 20. Projects

**Projects** (Workspace menu at the top of the sidebar) are the folders you work in. Nothing on this page uses tokens.

### Add a project

1. Open **Projects** and press **Add project**.
2. Pick one of three ways: **Open a folder** (a folder you already have), **Clone a repository** (paste its address) or **Start a new project** (Akron makes the folder, starts git and makes a first commit). Every path can be typed (`~/` works) or chosen.
3. Press **Add**, **Clone** or **Create**. The folders your chats already use are offered below with **Add** and **Add all**.

Each project row has **New chat**, **New workspace…** (for a git repository), **Settings**, **Hide** and **Remove**. Remove takes the project out of Akron and leaves its files and chats alone.

### Project settings and new chats

Press **Settings** on a project row. You can set its **Name**, **Group**, **Default model** (`auto` for Auto, or a model name such as "opus 5.5"), **Swarm** (As in Settings, On or Off), **Permissions for new chats** (As in the composer, Ask before acting, Auto, Accept edits or Plan first), a **Setup script** that runs once in every new workspace (for example `npm ci && cp .env.example .env`), **Environment variables** (one `KEY=value` per line), a **Branch prefix** and a **Base branch**. Press **Save**.

A new chat started in the project, or in one of its workspaces, starts with these settings: the model is picked the way `/model` does, Swarm and the permission mode are set, and the environment variables and branch prefix apply to every command run in the project's folders. Start one from **New chat** on its row, or from the **+** on a branch card in the sidebar (its tooltip reads "New chat on" and the branch).

### Workspaces

A project can hold several workspaces: the project folder itself and git worktrees, each on its own branch with its own dev-server port and its own copy of the project's `.env` files. Use one per task, so two agents never edit the same checkout.

1. Press **New workspace…** on the project's row, or the branch button on the project's header in the sidebar.
2. Choose where it starts: **New branch** (type a **Branch name**; the preview shows the full name with your prefix, and **From** sets the starting point, the current commit by default), **Existing branch** (search and pick one; a branch already checked out elsewhere is marked "in use"), **Issue** or **Pull request** (pick an open one). Issue and Pull request need the GitHub CLI installed and signed in; otherwise their tabs say so.
3. The line under the form shows the port it will get, that the `.env` files are copied in, and the folder (next to the project, in a folder ending in `-worktrees`).
4. Press **Create and open chat**. A notice says what happened (branch, port, files copied, whether the setup script ran) and a new chat opens in the workspace.

The project's row lists its workspaces with their branch, port and the issue or PR they came from; **Open chat** starts another chat in one.

### The sidebar: machines and your own order

The sidebar groups projects by machine: a line such as "This Mac · 4" stands above the projects on this computer, and projects on another machine (an SSH host) sit under that host's name. Drag a project you added on the Projects page by its header in the sidebar, or by the handle at the left of its row on the Projects page, to put it where you want (within the same machine). The sidebar then sorts by **Your project order** (sidebar → **Group, sort and filter chats** → Sort by); the order is saved.

Each branch card in the sidebar shows what needs a look: **Waiting on you** (a chat there waits for your approval or answer), **Last turn failed** and **Unread result** (a chat finished while you were elsewhere), with a count when there are several.

### Put a worktree to sleep or delete it

Open Settings → **Worktrees**. Every worktree except the main one has **Sleep** and **Delete**.

1. Press **Sleep** (removes the folder, keeps the branch) or **Delete** (removes the worktree, keeps the branch).
2. Akron first checks what would be lost: changed files, new files and ignored files that cannot be made again (build folders such as `node_modules` and `dist` can, and are only counted). It also says how many commits on the branch are not on any remote yet.
3. When nothing would be lost, press **Sleep** or **Delete** once more. When something would, the list shows the files and the button reads **Sleep anyway** or **Delete anyway**; press **Cancel** to keep it.

Sleeping worktrees are listed under the others as "branch · asleep"; **Wake** puts the folder back.

## 21. Remote Control (your phone)

The Remote Control switch in the Environment panel lets your phone, or any browser, use this computer: the desktop keeps one end-to-end encrypted connection open through akroncode.dev's relay, so it reaches it from anywhere. Two ways to connect:

- **Sign in.** Open akroncode.dev/remote and sign in with your Akron account: your computers with Remote Control on are listed. Choose one, and Akron on that computer asks you to allow it, showing a 6-digit code that the browser shows too. The browser and the computer agree on a key through akroncode.dev, which passes only public keys and a sealed answer along. If the computer has been signed out of your account (signed out on the website, or the device removed), its Remote Control card says so and offers **Sign in**.
- **Pair.** Scan the QR code on the Remote Control card (or in Settings → Server & Pairing), or paste a one-time link (**Copy one-time link**) into akroncode.dev/remote. The code changes every minute and works once: it holds an invite, not the pairing itself, and the phone or browser that opens it is handed the pairing over the encrypted relay (the secret never reaches a server). The link works once, for 10 minutes. A photo of an old code is useless. Once a device is connected the card shows how many are connected and **+ New connection**, which shows a code again. "Unpair all" ends every pairing at once.

The chats run here, with your models, folders and plans, exactly as if you had typed them: a message typed on the computer shows on the phone at once, and the other way round. A call that did not happen says so on both: "✗ Not written …" for a declined write, "✗ Not run …" for a declined command, and an answer you stopped reads "stopped by you". In a computer's browser, Enter sends and Shift+Enter adds a line. A Remote page left open checks for a newer version when you come back to it and offers **Reload**, which brings you back to the chat you had open. No tokens until you send something.

**The Akron Remote app** (Android and iPhone, the same app as akroncode.dev/remote) does more than chat:

- **Chat settings**, from the button at the left of the message box: who answers (Auto, Orchestrator or one model, picked from the models you are signed in to, each with a small icon; the button then shows that icon too), Swarm, permissions (Ask first, Auto, Edits only, Plan) and effort. A change shows on the phone at once and in the desktop's composer a moment later.
- **+ New chat**: pick the project folder and, if you like, a model, then type the first message.
- **Settings**: the computer's Settings in sections: Appearance, Chat view, Notifications, Models & routing, Agents & tools, Security & privacy, Voice, Memory, Skills, Worktrees, Updates and System. Each change is the same as making it in Akron Code's Settings.
- **Notifications when the app is closed**: when a run finishes, or Akron needs an approval or an answer, the phone shows "Akron finished" or "Akron needs your answer", even with the app closed. The notification says only that: the chat itself never goes through it, it stays end-to-end encrypted. With the app open on screen there is no notification, since the chat shows it. Allow notifications when the app asks after pairing; *Forget this computer* stops them.

What stays at the computer: keys, sign-ins and endpoint addresses never reach the phone. A switch that lets Akron do more without asking, opens a connection or sends data off the computer (Trusted folders, Always allow everything, Chrome control, extensions, sharing Akron Tiny examples, Full access) can be turned off from the phone but only turned on at the computer. A protection (Local-only, the risky-action check) goes the other way: on from the phone, off at the computer. Each reply shows which model answered, with its logo, and how long it took. The app locks with Face ID, a fingerprint or the phone's passcode; if you cancel, it shows an Unlock button.

## 22. Automations

Automations run a prompt on a schedule (once, every few minutes, hourly, daily, weekdays, weekly or a cron line) or when files change. The Proactive tab holds briefs and tracked matters, and suggests automations for workflows you repeat. Make one from the **Automations** page (Create with Prompt, New task, Templates) or just ask in a chat. They are saved on this computer, survive restarts, and each card shows the next run, the last run's answer and its history (Runs).

| Prompt | What Akron did | Time | Tokens |
|---|---|---|---|
| "Set up an automation: in 2 minutes, check whether https://akroncode.dev answers and report its HTTP status code. Run it once only." (1.7.40, Claude Haiku) | made the one-time automation "check-akroncode-dev-status" for 00:32 (two minutes later), told you where it is saved and that it survives restarts; at 00:32:13 it ran and its card read "https://akroncode.dev answered with HTTP 200 (curl exit code 0…)", then paused itself | about 12 s to set up | 77.0K in (50.4K cached), 1.4K out, ≈ $0.03 in your plan; the run itself is a separate small turn |

An automation runs with the permission mode it was made with (shown on its card); one made from a chat in Auto runs unattended. When a subscription agent (Claude Code, Codex…) creates, changes, runs or deletes an automation in Ask mode, Akron shows an Allow card first.

## 23. Plans: Free and Pro

Akron Code is free forever, and every feature is free. You sign in with a free Akron account, with no card. There is no trial: a new account starts on Free, with everything. Prices are on akroncode.dev/pricing and can change there.

| Plan | Price | What it adds |
|---|---|---|
| Free | free, forever | Every feature: Auto mode, model ranking ("Pick best models"), failover, the second-model review, Best-of-N, language servers, the debugger, editor AI, semantic search, the Browser Bot, REA, Swarm, SwoopDive and the rest. Akron gives you no model except Akron Tiny, its small decision model, which helps decide. The models themselves come from your own keys, the subscriptions you are signed in to (CLIs), local models or free providers. |
| Pro monthly | $10 a month | Everything in Free, plus Akron's hosted decision maker: it picks the model in Auto and ranks models in "Pick best models" without a key of yours. |
| Pro yearly | $96 a year | The same as Pro monthly, for a year. |

**What Pro adds.** One thing: Akron's hosted decision maker, a DeepSeek Flash model on akroncode.dev. It reads the first 1,200 characters of your message and stores nothing. Without Pro, a key of your own does the same job, or Akron Tiny and the built-in rules choose ([the brain](#how-akron-decides-who-does-the-work-the-brain)). Nothing is locked on Free, and features have no upgrade buttons.

**Nothing renews by itself.** Each payment adds 30 or 365 days on top of the time you have left; no card is stored. Akron emails you 7 days and 1 day before Pro ends, and 3 days of grace follow before the account goes back to Free, still with every feature.

**Lifetime and earlier trials.** Lifetime is no longer sold. An account that bought Lifetime keeps it, with every feature; add Pro time on top to get the hosted decision maker, as before. A trial that is already running finishes normally.

**Your account on this computer.** Akron Code needs an Akron account; you stay signed in until you press **Sign out of Akron** in the account menu (bottom left). The account row names you by the name on your Akron account (or the start of its email), not your computer's login name, so a screenshot you share does not show it. The same menu shows your email and plan (Free, Pro monthly, Pro yearly or Lifetime) and **Manage account & billing**, which opens akroncode.dev. Without Pro it also shows **Get Pro: Akron's hosted decision maker**, which opens akroncode.dev/pricing. One account can be signed in on three computers at once: on a fourth, the sign-in screen offers **Sign out the oldest computer and continue**, and your dashboard lists your devices. Akron checks the licence at start, every 6 hours and when you sign in. It sends your email (at sign-in), a device ID and name and the app version, never prompts, code or files, and keeps the last answer on the computer, so a short outage does not lock you out.

## 24. Updates and security

**App Updates** (Settings → Runtimes & Updates) checks akroncode.dev 18 seconds after launch and then every 4 hours, or when you press **Check for Updates**. When a newer version is out you get a notification ("Akron Code v… available"); press **Download & Verify**, then **Install v…**. The same card picks the channel (Stable, or Pre-release / Insiders) and has the switch for the 4-hour check. On Windows, the copy from the Microsoft Store is updated by the Store. The Linux .tar.gz is updated by hand from akroncode.dev/download. The **Updates** item in the status bar counts what is waiting (the app, agent CLIs and plugins) and has **Check now** and **Update all agent CLIs** ([The bottom corners](#the-bottom-corners-help-row-and-status-bar)). Akron installs an update only when all three hold: the list of files carries Akron Logic's signature, the downloaded file matches its entry in that list, and its version is newer than the one you have. An older build, even a signed one, is refused, so nobody can roll you back to a version with a known fault. Your settings and chats stay as they are.

**Agent CLIs.** The app does not bundle the agent CLIs (Claude Code, Codex, Antigravity and the others) on any system, which keeps the download small. Each one downloads from its vendor the first time you use it. To get one ahead of time, open Settings → **Runtimes & Updates**: its row reads "installs on first use" and its button **Install (about N MB)**. After that it updates itself like the rest. On Windows, shortcuts read Ctrl, Alt and Shift.

**What the app itself refuses.** Akron's own windows only ever show Akron's own pages. A link in a chat, an artifact or a web page opens in your browser only when it is `https:`, `http:` or `mailto:`; `file:`, `smb:` and other schemes that can start programs are dropped. Only Akron's own top-level page can talk to the parts of the app that hold your keys and licence.

**Key files stay private.** Akron's key store (`secrets.json`, `master.key`, the sign-in and phone-link files), your SSH private keys (every file in `~/.ssh` except `*.pub`, `known_hosts`, `config` and `authorized_keys`), `~/.aws/credentials`, `~/.netrc`, the GitHub CLI and Docker sign-in files, and the release and backup keys are refused everywhere: Akron's file tools cannot read or write them, its shell refuses a command that names a usual SSH key or the AWS credentials file, the file preview shows "Access to Akron credential store is blocked", and the built-in browser and live preview show "Akron Code keeps this file private". The check follows links and `..` to the real file, so `notes.txt` that points at a key is refused too. Other files, such as `settings.json`, open as usual. Artifacts run in a sandbox: they cannot open windows, read files with `fetch`, or move the app or the preview to another page. License and Trademarks in About open as plain text windows.

**The website and server.** akroncode.dev sends a strict browser policy (no inline scripts, no framing, no camera, microphone or location), only redirects within the site after sign-in, and runs on a server that is reachable only through Cloudflare, with SSH by key only, no tunnels, sandboxed services and daily security updates. Its database is backed up every night, encrypted to a key that never leaves the owner's computer. The full list is at akroncode.dev/security.

## 25. Teammates

A **teammate** is a helper that stays: it has a name, a short description of what it does (its instructions, `SOUL.md`), a memory it keeps itself (`MEMORY.md`), a home folder, its own chat, and a numbered list of the work it owes you. Everything a teammate keeps lives in its own folder under Akron's data folder, so you can read, edit or back it up. The page [akroncode.dev/teammates.html](https://akroncode.dev/teammates.html) shows one at work.

### Getting started

1. Open **Teammates** in the sidebar and press **New teammate**.
2. Pick a template under **Start from** (below) or write your own: a name, what it does, and its **home folder** (the project it works in).
3. Choose a **check-in**: Off, Weekdays at 9:00 or Every day at 9:00. A check-in is a read-only task on the Automations page, kept in step with the teammate.
4. Press **Create**. On its **Home** board, type a first item, for example "CI is red on main: find out why", and press **Add**, or open its chat and ask.

Its chat is an ordinary Akron chat that carries its instructions and memory on every message, so pick its model in the chat like anywhere else. Teammates run inside Akron on your computer: Akron has to be open for a check-in to run or a worker to work.

### Items and questions

Each job is a numbered item (#1, #2 …) with a status: **Needs you**, **In progress**, **Waiting** (with what it waits on), **Planned** and **Done**, plus what "done" means, notes, links (branch, PR, file, test) and the workers on it. You can add an item, move it or leave a note on the Home board; the teammate does the same from its chat with its own tools.

When the teammate needs a decision it cannot make (ship to everyone or behind a setting, merge now, a sign-in it does not have), it asks with two to four short answers. The item moves to **Needs you**, you get a notification, the sidebar shows "1 needs you", and the question appears on its Home board and just above the message box in its chat. Press an answer, or type your own, and it goes to the teammate's chat as your next message.

Every change is a line in its **Activity** tab: added, moved, asked you, you answered, worker started, worker finished in 2m 5s, worked for 1m 5s.

### Memory and check-ins

A teammate keeps its own `MEMORY.md`. After a chat turn or a check-in it can add notes to a section, rewrite a section or remove one. Akron makes the change, not the model, and the reply shows a line under it such as "Memory updated: 2 notes added to Preferences". The rules:

- No secrets: a line that looks like a password, key or token is left out, and the line says so ("1 line left out (looked like a secret)").
- At most 16 KB: when it would grow past that, the oldest notes are trimmed first and a note at the top of the file says how many.
- You can still read and edit it yourself in the teammate's **Instructions & memory** tab.

A check-in result arrives in the teammate's own chat as a message marked "Check-in · 9:00 · read only" (or "Check-in did not finish"), and the chat gets an unread dot until you open it. The sidebar shows "New check-in:" with the first line of what it found, and the Teammates page shows when it last checked in, what it found and when it checks in next, for example "Checked in 2h ago: CI is green · Next check-in tomorrow 9:00". A paused teammate reads "Check-in paused".

### Workers

For real coding the teammate hands an item to a **worker**: a chat of its own, listed under the teammate in the sidebar, working in a new Git worktree on its own branch (named like `cass/12-split-cents-q7tm`), so your checkout is never touched. In Ask mode you approve each worker on a card that shows its whole task. Open a worker's chat to watch it or step in, as in any chat.

When the worker's turn ends, the item records it (finished, failed or stopped, and how long it took) and the teammate's chat gets a **worker report** with the worker's last words. The teammate checks it against what "done" means, links the branch, moves the item and tells you in a line or two. At most three workers run for one teammate at a time; a paused teammate, or one with a question waiting on you, starts none.

### Templates

**Start from** on the New teammate form fills in the name, instructions and check-in; change any of it before you press Create.

| Template | Name | Does | Check-in |
|---|---|---|---|
| CI watcher | Cass | Watches tests and CI; when something breaks, finds the cause, opens an item and hands the fix to a worker | Weekdays 9:00 |
| Review buddy | Rhea | Reviews your changes before you merge: bugs, missing tests, simplifications, each with file and line | Off |
| Release notes | Remy | Writes the next version's notes from the commits since the last tag, and asks before anything goes out | Off |
| Stand-up | Sol | Each morning, three lines: done, doing, blocked. Changes nothing | Weekdays 9:00 |
| Docs helper | Dot | Keeps the README and docs in step with the code, on a branch of its own | Off |

To write your own, say what it watches, what it does when it finds something, and how it should tell you.

### Connectors

A teammate's chat has what your other chats have: your models (subscriptions through their CLIs, API keys, local models), the MCP connectors you added in Settings (GitHub, Google Drive, databases and others, attached to the turns that need them), Git on your computer for its workers, and notifications on this computer when it needs you. Coming next: Slack, Linear and GitHub events that hand a teammate work, Gmail, Notion and Figma, each with your own sign-in; its questions and reports on your phone in Akron Remote; and its own model and limits.

### Safety

| Rule | How it holds |
|---|---|
| A check-in changes nothing | Enforced: check-ins run in Plan mode |
| Coding happens away from your checkout | Enforced: each worker gets a new worktree and branch (a folder that is not a Git repository is worked in directly) |
| You approve each worker | Enforced in Ask mode |
| At most three workers; none while paused or waiting on you | Enforced |
| Its board and memory tools never touch your project | Enforced: they write only to its own files in Akron's data folder |
| No secrets in its memory | Enforced: lines that look like a password, key or token are refused |
| It never pushes or merges | Told: in its instructions and in every worker's brief; your permission mode still decides what needs approval |
| It asks with buttons | Told: questions go through its ask tool |

Only you can give a teammate work, from your own Akron. **Pause** stops its check-in, and a paused teammate starts no new workers and gets no reports. **Delete** removes it from Akron and leaves its folder (instructions, memory and items) on disk.

### Troubleshooting

- **"you have no home folder"**: set one in the teammate's Instructions & memory tab.
- **"could not make a worktree"**: the folder's repository has a problem; `git worktree list` in that folder shows it.
- **A check-in did not run**: Akron was closed or the computer was asleep at 9:00. Its task is on the Automations page, where you can run it now.
- **A worker seems stuck**: open its chat under the teammate in the sidebar and stop it. The item records it as stopped and the teammate is told.
- **A question you answered on the board seems ignored**: the answer is queued for its chat and sent as soon as that chat is idle.
- **A usage limit**: a turn that hits your plan's limit stops as in any chat; continue when the limit resets, or pick another model in its chat.

## 26. Settings at a glance

Open Settings with ⌘, (Ctrl+, on Windows and Linux), from the account menu, or with `/config`. **Search settings…** at the top finds a setting by name. Each page ends with **Reset this section to defaults**; **Reset all settings** is under General with Akron Doctor.

| Group | Page | What you set there |
|---|---|---|
| General | General | Language, launch at login, Quick Entry, **Prevent Mac/PC sleep while autonomous agents are running** (the same as keep awake **Always**), the tray or menu bar; Akron Doctor (the account menu's **Diagnose & repair** opens it) |
| | Appearance | **Look and layout** (colour mode, look and layout, the same picker as the setup, with **Reset to default**), **From Orca plugins** (their terminal colours and fonts), **Surface Finish** (Glossy Emerald Carbon by default, or Clean, Matte Obsidian, Midnight Glass, Minimal Slate), reading width, side margins, fonts, colours and density, and **Status bar** (what the bottom bar shows) |
| | Notifications | Which events send a desktop notification, and the sound for each |
| | Shortcuts | The keyboard shortcut list, including the jump palette |
| Models | Models & Accounts | Subscription sign-ins and their plan usage, API key presets, Ollama, the FreeLLMAPI router |
| | Orchestrator & Swarm | Akron Tiny (on or off, collecting examples and **Share my examples to help train Akron Tiny**), sub-agent models, the Auto-Switch Brain (the routing key for Auto), the Orchestrator's pool, the second-model review, the Swarm budget and role pools |
| | Images & Video APIs | Keys for image and video providers |
| Agent | Memory & Notebooks | Saved facts and notebooks |
| | AGENTS.md | The global and project instructions file, with a reset to the default |
| | Capabilities & Tools | Custom tools (Creator Mode) and developer features |
| | Skills & Plugins | Skill packs and plugins, and **Import from GitHub** ([Skills and plugins](#skills-and-plugins)) |
| | MCP Connectors | Outside tools through MCP servers ([MCP connectors](#mcp-connectors)) |
| Code | Project & Budget | Per-project profile, workspace instructions and the budget for customizations |
| | Worktrees | Create and switch git worktrees, the branch prefix, and **Sleep**, **Delete** and **Wake** checked for what would be lost ([Projects](#projects)) |
| | Environments | Run on this computer, on an SSH host or on a remote server |
| | Import & Migrate | Read-only import from Cursor, Claude Code, VS Code, Codex and Windsurf |
| Integrations | Git accounts | GitHub, GitLab, Gitea / Forgejo or any git host, to push, pull, clone and publish from the IDE |
| | Browser Extension | Install and check the Browser Bot ([Akron Browser Bot](#akron-browser-bot-your-own-browser)) |
| | Server & Pairing | The local server, the bridge's health and the phone pairing QR code |
| | Voice & Dictation | Live voice typing on this computer (the speech model is downloaded once, 327 MB or 560 MB), answers read aloud, and a talk that begins with the name you give it. All of it is off until you turn it on |
| | Reverse Engineering | The built-in REA tools |
| System | Permissions & Privacy | Rules that always allow, ask or deny a tool, Auto-Review, SwoopDive, and **Network & Privacy** with Local-only |
| | Storage | Disk space by folder (chats, CLI runtimes, browser data, caches), with a safe clean-up for caches |
| | Runtimes & Updates | App Updates, the update channel, the agent CLIs (each installs on first use, or with **Install**), language servers and, on a Mac with an Apple chip, the tools fetched when needed: how much they take, **Get everything now** and **Remove fetched tools** |
| | About & License | The version, licence and trademarks, and diagnostics |
| | Give Feedback | Report a bug or an idea; secrets and personal data are removed from the report first |

**Power and memory.** Akron does little while you are not using it. A hidden or minimized window stops all animation and pauses its background checks; decorative animations move only while something works or under the pointer. These need no setting. Three things you can choose:

- **Keep awake**, from the status bar: **Off** (the computer sleeps as usual), **While agents work** (awake only while an agent is working) or **Always** (awake the whole time Akron is open, the same as the switch in Settings → General).
- **Akron Tiny** runs on Akron's server, so nothing is downloaded or started on your computer and it uses no memory here. Only its small router runs on the computer.
- **Memory and terminals**, in the status bar, shows how much memory all of Akron uses and lists terminal sessions; end one, or press **End stray terminals** for those no open terminal shows.

## 27. Keyboard shortcuts and commands

⌘/ (Ctrl+/) opens the list in Settings → Shortcuts; so does **Help** → **Keyboard shortcuts** in the row above your account. On Windows and Linux, Ctrl takes the place of ⌘, and the app's own labels read Ctrl, Alt and Shift there.

| macOS | Windows and Linux | What it does |
|---|---|---|
| ⌘, | Ctrl+, | Open Settings |
| ⌘K | Ctrl+K | Command palette (in the Agent view) |
| ⌘J | Ctrl+J | Jump to a chat, branch, pull request, port or past session (in the Agent view; in the IDE it shows or hides the terminal) |
| ⌘F | Ctrl+F | Find in this chat |
| ⇧⌘F | Ctrl+Shift+F | Search all chats (in the IDE: search the project) |
| ⇧⌘E | Ctrl+Shift+E | Switch between Agent and IDE |
| ⇧⌘D | Ctrl+Shift+D | Review pane (this chat's changes) |
| ⇧⌘B | Ctrl+Shift+B | Browser pane |
| ⇧⌘K | Ctrl+Shift+K | Background tasks |
| ⇧⌘U | Ctrl+Shift+U | Team pane |
| ⌘; | Ctrl+; | Side chat |
| ⌘N | Ctrl+N | New window |
| ⇧⌘Space | Ctrl+Shift+Space | Quick Entry (from any app while Quick Entry is on in Settings → General) |

**In the message box.** Enter sends; Shift+Enter adds a line. While the agent works, Enter queues your message for after this turn and ⌘Enter (Ctrl+Enter) tells the running agent now. ⇧Tab switches Build and Plan. `/` opens slash commands and skills; `@` mentions a file or an agent. With the permission menu open, 1 to 5 picks a mode.

**In the IDE.** ⌘P opens a file by name, ⇧⌘P the command palette and ⇧⌘O a symbol; ⌃G (Ctrl+G) goes to a line. ⌘J shows or hides the terminal and ⌘B the agent. ⌘K in the editor is inline AI edit. ⌘S saves, ⌥⌘S (Ctrl+Alt+S) saves all, ⌘W closes a tab, ⇧⌘T reopens it and ⌃Tab (Ctrl+Tab) moves to the next one.

**In the jump palette (⌘J).** Type to filter; start with `pr`, `branch`, `port` or `chat` to see only that kind, `:5173` for a port and `#12` for a pull request. ↑ and ↓ move, Enter opens, Shift+Enter resumes a past session in a new chat, Escape closes.

**In the browser.** ⌘E (Ctrl+E) opens the Browser Bot's side panel.

**Slash commands.** Type them in the message box; `/help` lists them all.

| Command | What it does |
|---|---|
| `/plan` (`/plan off`) | Plan mode: read only, then a plan for you to approve |
| `/review`, `/security-review` | Review the working tree's changes, or check them for security problems |
| `/rewind` | Put files back from a checkpoint |
| `/compact`, `/context` | Shorten a long chat; show how full the context is |
| `/usage` (`/cost`) | Tokens, model calls and list-price cost of the last run |
| `/swarm on`, `/swarm off` | Turn Swarm on or off |
| `/best-of-n <task>` | Two to four models each do the task; a judge picks one ([Teams](#teams-swarm)) |
| `/init` | Write a CLAUDE.md for the project |
| `/export md` (or `html`, `json`) | Export the chat |
| `/doctor` | Check the setup: models, connectors and permissions |
| `/tutorial` (`/guide`) | Open the in-app tour and guide |

## 28. Inbox, Cmd+J and session search

Three ways to find your way back when several chats run at once. None of them uses tokens.

### The activity inbox

The **Inbox** button sits at the top right, beside the notification bell. Its badge counts unread entries (amber when something needs you).

1. When a chat starts waiting for your approval or answer, or a turn finishes or fails while you are in another chat, an entry is added: **Needs you**, **Finished** or **Last turn failed**, with the chat's name and when it happened.
2. Press **Inbox**. Entries that need you come first, then finished ones, then **Earlier** (the ones you have read).
3. Click an entry to open its chat; that marks it read. Opening the chat any other way marks its entries read too. The check mark on a row marks it read without opening it.
4. **Mark all read** reads everything; **Clear read** removes the read entries. With nothing unread the panel says "You're all caught up". Escape closes it.

Entries stay until you read them, unlike notifications, which go away by themselves. A chat you delete leaves the inbox. The inbox keeps the latest 120 entries on this computer.

### Jump anywhere with Cmd+J

Press ⌘J (Ctrl+J) in the Agent view. A box opens: "Jump to a chat, branch, PR or port…".

1. Type a few letters of what you want. The list holds your chats (most recent first), the branches your chats' folders are on, the open pull request of a branch (with a GitHub or GitLab account in Settings → **Git accounts**), and the local ports your project folders serve (a dev server on `:5173`, say).
2. Narrow it with a word first: `pr 12`, `branch fix`, `port 5173` or `chat login`; `:5173` alone means a port and `#12` a pull request.
3. Press Enter. A chat opens; a branch opens its chat, or **New chat here** starts one in that worktree; a pull request or a port opens in the browser.

### Find an old session by its words

Every saved session is indexed by its words, also chats that are no longer loaded in the window.

1. In the Cmd+J box, type at least three characters. Under **Past sessions** you see one row per session, with the best matching line, its folder, its date and how many messages matched.
2. Press Enter to open a session that is still in the sidebar (one that is no longer loaded is resumed instead). Press **Resume in new chat** (or Shift+Enter) to pick it up again: a new chat opens in that session's folder with a short summary in the message box (the task, where it stood and the last exchange). Read it, change it if you like, and send.
3. The Search page (Workspace menu → Search, or ⇧⌘F) shows the same results in a group **Past sessions (full text, also chats no longer loaded)**, each with **Resume in new chat**.

Resuming sends the summary, not the whole old history, so the new chat starts small.

## 29. The bottom corners: help row and status bar

### The row above your account

Four small buttons sit above the account row at the bottom of the sidebar:

- **Settings** opens Settings.
- **Help** opens a menu: **Keyboard shortcuts** (⌘/), **Take the tour**, **Guide**, **Send feedback**, **Changelog** (the changelog on akroncode.dev), **Check for updates** (Settings → Runtimes & Updates) and **Restart Akron**. If agents are working, Restart asks first, because their turns stop.
- **Show current chat** unfolds the open chat's project and branch in the sidebar, scrolls to it and flashes it. If the chat is filtered out or archived, a notice says so.
- **Mission board** opens [Mission Control](#mission-control); press it again to close it.

### The status bar

The bar along the bottom of the window shows, from left to right:

| Item | What it shows | What you can do |
|---|---|---|
| **Plan usage** | One chip per signed-in agent with the fullest of its limits, for example "42%". Amber at 80%, red at 95%; a dimmed chip marked "not recent" was read more than 6 hours ago, and "no data" means the agent has no official usage source | Click a chip for every limit and when it lifts, with **Switch account** and **Details**. The **Used** / **Left** button beside the chips switches between how much is used and how much is left; the refresh button reads usage again |
| **Needs you** | "1 needs you" whenever an agent waits for your approval | Click it to go there. It always shows when needed and cannot be hidden |
| **Agents working** | "2 working", or "idle" | |
| **Keep awake** | Off, While agents work or Always | Pick one. While agents work keeps the computer awake only while an agent is working |
| **Memory and terminals** | Memory used by all of Akron (amber above 3 GB, red above 6 GB) and the number of terminal sessions, with stray ones counted | End a terminal with its X, or press **End stray terminals** for sessions no open terminal shows |
| **Ports** | Dev servers listening in your projects, grouped by project | Open one, copy its address or stop it; **Refresh** looks again |
| **Updates** | How many updates wait: the app, agent CLIs and plugins | **Check now**; **Open** for the app, **Update** for a CLI or plugins, **Update all agent CLIs** |

**Choose what it shows.** Right-click the bar for a list headed **Show in the status bar** and tick or untick each item. The same list is in Settings → Appearance → **Status bar**, together with **Plan usage shows**: **How much is used** or **How much is left**.

## 30. Questions and answers

### Plans and buying

**Do I need an account?**
Yes. Akron Code asks you to sign in with an Akron account from akroncode.dev. Creating one costs nothing and needs no card, and the account starts on Free, with every feature.

**Is it really free?**
Yes, forever, and every feature is free: Auto, model ranking, failover, Swarm, the IDE tools, the Browser Bot and the rest. There is no trial and no card. Akron gives you no model except Akron Tiny, its small decision model; the models come from your own keys, your subscriptions or free providers ([the brain](#how-akron-decides-who-does-the-work-the-brain)).

**What does Pro add?**
One thing: Akron's hosted decision maker. It picks the model in Auto and ranks models in **Pick best models** without a key of yours. Everything else is the same on Free. More under [Plans](#plans-free-and-pro).

**I started a trial before. What happens when it ends?**
It finishes normally. Nothing is charged, and the account moves to Free, with every feature and your chats, settings and projects as they were.

**What do the plans cost?**
Free costs nothing. Pro is $10 a month or $96 a year. akroncode.dev/pricing always has the current prices.

**Does Pro renew by itself?**
No. Each payment adds 30 or 365 days to the ones you have left, and no card is kept. You get an email 7 days and 1 day before Pro ends, then 3 days of grace; after that the account is on Free, still with every feature, until you pay again.

**Which plan should I buy?**
There is one paid plan, Pro, monthly or yearly. Buy it only if you want Akron's hosted decision maker; every feature is already free. Lifetime is no longer sold. An account that has it keeps it, and Pro time on top adds the hosted decision maker.

**Is model usage part of the price?**
No. Pro pays Akron Logic for the hosted decision maker only. Your Claude, ChatGPT, Gemini and other plans keep their own limits, and each API provider bills you for what you use through its key.

**How do I pay?**
From your dashboard on akroncode.dev: in the app, account menu → **Get Pro: Akron's hosted decision maker** or **Manage account & billing**. Payment goes through Akron Logic's secure checkout by card, mobile wallet or internet banking. Prices are set in US dollars and charged in Bangladeshi taka, and every payment gets an invoice in both. Enter a coupon code on the billing page before you pay.

**Can I get a refund?**
Pro: unused days are not refunded, and nothing renews, so there is nothing to cancel. How to ask is on akroncode.dev/refund.

**How many computers can I use?**
Three at once with one account. On a fourth, the sign-in screen offers **Sign out the oldest computer and continue**. Your dashboard lists your devices, and **Sign out of Akron** in the account menu frees the computer you are on.

**Can I buy for a team?**
Yes. Create an organisation from your dashboard and buy a seat for each member at the personal price ($10 a month or $96 a year per seat). One invoice covers every seat; the pricing page lists what organisations add.

### Models and subscriptions

**Which subscriptions work?**
Claude through Claude Code, ChatGPT through Codex, Gemini through Antigravity's `agy`, Grok, Kimi Code, GitHub Copilot and Cursor Agent, each through its maker's own CLI, and the Z.ai GLM Coding Plan with its key. OpenCode runs in the chat and in the Terminal view, with the providers you connected in OpenCode. Sign in under Settings → Models & Accounts ([step 8](#your-first-hour-with-akron-code)).

**Do I have to install those CLIs myself?**
No. Akron downloads each CLI when you first need it and keeps it up to date; the setup shows **Installing…** while it does. Node.js, Git and Python are inside the app on Windows, Linux and Macs with an Intel chip; on a Mac with an Apple chip Akron fetches them the first time something needs them.

**Does Akron see my subscription password or sign-in?**
No. You sign in on the vendor's own page and the vendor's CLI keeps that sign-in; Akron starts the CLI and works with what it answers. [Your plans, and the makers' rules](#your-plans-and-the-makers-rules) says it in full. API keys you paste are stored encrypted on your computer and go only to that provider.

**Can I use API keys or local models instead of a subscription?**
Yes. Press an entry under **Unconfigured API Presets** in the model menu (OpenAI, DeepSeek, OpenRouter, Groq, Mistral and others) and **Save key & use**. Ollama and LM Studio run on your computer, and **Custom** takes any OpenAI-compatible server. Steps 9 and 10 of [the tutorial](#your-first-hour-with-akron-code) show where.

**Can I use only free models?**
Yes. Pick **Free models** in setup or **FreeLLMAPI (local router)** in the model menu, and add free keys in the FreeLLMAPI card ([step 11](#your-first-hour-with-akron-code)). Expect slower and weaker answers than from a paid model.

**Does it work offline?**
With a local model (Ollama, LM Studio or another server on your computer), your chats run on the computer. You need the internet to sign in the first time; after that Akron keeps your licence on the computer, so a short outage does not lock you out. Web search, updates and cloud models need a connection. On a Mac with an Apple chip, Git, Python, Node, ffmpeg and the IDE's language servers are fetched the first time something needs one your computer does not have (2 to 51 MB each). Without a connection Akron says which one is missing; chatting, reading and editing files go on without them. If you will be offline, press **Get everything now** in Settings → Runtimes & Updates first. **Remove fetched tools** there gives the space back: what a running program uses stays, packages you installed with pip or npm are kept, and a tool comes back when a job needs it.

**Which mode should I use?**
Start with Auto. Pick one model when you want exactly that model on every turn, the Orchestrator for changes across many files, and Swarm for a large build with independent parts. The table is in [Choose a mode](#how-akron-decides-who-does-the-work-the-brain).

**What happens when my plan hits its limit?**
On every plan, the next healthy model you allowed finishes the same reply. When every model in the turn is at its limit, a bar offers **Continue at** the reset time, and Akron then continues the chat by itself; **Not now** lets you pick another model instead.

**Can I use OpenCode in Akron's chat?**
Yes. Connect a provider in OpenCode (`opencode auth login`), press **Sync CLIs** in the model menu and pick a model from the **CLI · OpenCode** rows, or **OpenCode default model**. Follow-ups continue the same OpenCode session; Plan mode uses OpenCode's read-only plan agent ([OpenCode in the chat](#how-akron-decides-who-does-the-work-the-brain)).

**Is Akron's hosted decision maker part of Free?**
No. It is the one thing Pro adds (and Lifetime with Pro time on top). Without Pro, Auto and **Pick best models** use your own DeepSeek, OpenRouter or FreeLLMAPI key, or a model you are signed in to. Without one, Akron Tiny and the built-in rules pick and Akron says so once, with an **Add a key** button.

**What is the little clock beside the context ring?**
The prompt-cache timer. On Claude and OpenAI models the start of the chat stays cached for about five minutes after each call. Send your next message before it reaches 0:00 and that part costs a fraction of the normal price.

**How do I see how much of my plan is left?**
Look at the usage chips at the left of the status bar (click one for every limit and when it lifts), the Environment panel, or Settings → Models & Accounts under each account. They show each subscription's limits as its own CLI reports them: how much is used and when it lifts. [Mission Control](#mission-control) explains where each figure comes from.

<a id="your-plans-and-the-makers-rules"></a>

### Your plans, and the makers' rules

When you use a plan such as Claude, ChatGPT or Kimi, Akron Code starts that maker's own official command-line program. You sign in through the maker's own sign-in, with your own account, and what you use counts against your plan there.

Akron Code does not use the sign-in that program has saved for calls of its own, and does not send it to us or anyone else. It opens it only to delete it: when you sign out in Akron Code, it runs the program's own sign-out and removes that saved sign-in from your computer. If you give Akron Code a GitHub token for Copilot, it is stored encrypted and handed to GitHub's own Copilot program.

SwoopDive does not run on a Google Antigravity plan, because Google's rules do not allow that use. It works with a Gemini API key or another model.

Each maker sets its own rules, can change them, and decides about your account. This is what the makers publish about using their programs with other apps: [Claude](https://code.claude.com/docs/en/legal-and-compliance), [Codex](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server), [Antigravity](https://antigravity.google/docs/faq), [Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server), [Cursor](https://cursor.com/docs/cli/acp), [Kimi](https://www.kimi.com/code/docs/en/).

Akron Code is made independently and is not affiliated with these companies.

### Privacy and your data

**What leaves my computer?**
Your prompts, the files you attach and the files the agent reads go to the model providers you set up, and to no one else, apart from the short texts Akron Tiny gets (below). For the licence, akroncode.dev gets your email at sign-in, a device ID and name and the app version; an update check sends only the app version. On Pro, in Auto with no routing key of your own, akroncode.dev receives the first 1,200 characters of what you wrote or said (no attached files) and the names of your connected models to pick a model, and does not keep the text. Unless you switch it off, Akron Tiny on Akron's server gets a scrubbed copy (keys, emails, home folders and phone numbers removed) of short texts: the one small-talk sentence you wrote, or a reply with the message of yours that it answers, the names of the files it changed and of the programs it ran, for the recap. Akron does not keep that text either, and a chat on a model on your computer is not sent. Switched off (Settings → Orchestrator & Swarm → Akron Tiny, or Network & Privacy), signed out or offline, a greeting or a thank-you gets the built-in reply, and your own models answer other small talk and write the recap. Akron collects no usage telemetry; crash reports are sent only if you turn them on (Settings → Give Feedback), and Help → Report a Problem uploads its scrubbed report only when you click Send. Settings → Permissions & Privacy → **Network & Privacy** lists the connections Akron itself makes, with what each one sends and when.

**Can I turn off every optional connection?**
Yes. **Local-only** in Network & Privacy turns off update checks, model-list refresh, web search, link previews, connector icons, the keyless image fallback, connector auto-connect and the other optional connections at once. Each also has a switch of its own. What you start yourself has no switch: the download of a speech model, for example, or of an AI command-line tool the first time you use it.

**Where are my chats, settings and keys?**
In the `.autobot` folder in your home folder (`~/.autobot`; on Windows `%USERPROFILE%\.autobot`), with keys encrypted. Settings → **Storage** shows how much space each part takes and opens each folder.

**Can the agent read my SSH keys or other key files?**
Not with Akron's own file tools. Akron's key store, SSH private keys, `~/.netrc` and the sign-in files of AWS, the GitHub CLI and Docker are refused to them, to the file preview and to the browser, even through a link, and Akron's shell refuses a command that names a usual SSH key or the AWS credentials file. The other agent CLIs run commands under their own rules. The list is in [Updates and security](#updates-and-security).

**How do I control what the agent may do without asking?**
With the permission menu in the message box: **Auto**, **Manual**, **Accept edits**, **Plan** or **Bypass permissions**. In Auto, Auto-Review still stops a risky step you did not clearly ask for and says why ([When something looks wrong](#when-something-looks-wrong)). Plan only reads and proposes. Commits and pushes happen only when you ask for them.

**Can I undo what the agent changed?**
Yes. A reply that changed files has a checkpoint: press **Rewind** on its "files changed" bar, choose **Rewind this turn** in the Review pane's menu, or type `/rewind`. A chat you delete stays 30 days in **Recently deleted** (sidebar → **Group, sort and filter chats** → Show).

### Platforms, install and updates

**Which computers does it run on?**
macOS 13.3 or later on Apple chips and Intel, Windows 10 and 11 on x64 or ARM64, and 64-bit Linux on x64 or ARM64 (Ubuntu 22.04 or later, Debian 12 or later, Fedora 38 or later and similar). You need at least 8 GB of memory, 4 processor cores and 6 GB of free disk space; the full list is under [System requirements](#system-requirements).

**My computer warns me the first time I open Akron.**
macOS asks once whether you want to open an app from the internet: press **Open**. From 1.9.1 on the app is signed with an Apple Developer ID and checked by Apple (notarized). Versions up to 1.8.70 were not; if one of those will not open, install the newest version instead. On Windows there is no warning: Akron Code comes from the Microsoft Store and is signed by Microsoft. You can check any download against `SHA256SUMS.txt` from the download page.

**How do updates work?**
Akron looks for a new version every 4 hours and tells you when there is one. Open Settings → Runtimes & Updates, press **Download & Verify** and then **Install**. Only a newer version signed by Akron Logic is installed, and your settings and chats stay. On Windows, the copy from the Microsoft Store is updated by the Store. The Linux .tar.gz is updated by hand ([Updates and security](#updates-and-security)).

**Why does Akron download Claude Code or Codex the first time I use it?**
The app does not bundle the agent CLIs on any system, which keeps the download small. Each downloads from its vendor on first use. To get one ahead of time, press **Install** on its row in Settings → Runtimes & Updates.

**What happens if my computer is below the system requirements?**
Akron still runs. A few seconds after it opens it shows one notice saying what is low (memory, processor cores or free disk), and it may be slow. The minimums are 8 GB of memory, 4 cores and 6 GB of free disk. The exception is a macOS older than 13.3: there it does not start, says so and offers 1.8.70, the last version for those Macs (it needs an Apple chip).

**Does Akron use power or memory when I am not using it?**
Very little. A hidden or minimized window stops all animation and pauses its background checks. Akron Tiny runs on Akron's server, so it uses no memory on your computer.

**How do I keep my computer awake while agents work?**
Click **Keep awake** in the status bar and pick **While agents work**. **Always** keeps it awake the whole time Akron is open; **Off** lets it sleep as usual.

**How do I uninstall?**
Sign out first (account menu → **Sign out of Akron**) to free the device, then quit. On macOS, drag Akron Code from Applications to the Trash; on Windows, uninstall it from Windows Settings → Apps; on Linux, delete the AppImage or the unpacked folder. Your chats, settings and keys stay in `~/.autobot` until you delete that folder. Remove the Browser Bot on your browser's extensions page.

### Phone, teammates and automations

**Can I use Akron from my phone?**
Yes. Turn on **Remote Control** in the Environment panel, then open akroncode.dev/remote in your phone's browser and sign in; you can add it to the home screen. Android and iPhone apps are on their way to the stores. The chats run on your computer, so it has to be on with Akron open ([Remote Control](#remote-control-your-phone)).

**Do automations and teammates run while Akron is closed?**
No. Both run inside Akron on your computer. Settings → General can keep Akron running in the tray or menu bar when you close its window. A run that was missed can be started from the Automations page ([Automations](#automations), [Teammates](#teammates)).

**What is a teammate?**
A helper that stays: it has a name, instructions, a memory and a list of the work it owes you, and it hands coding to workers in their own git worktrees. [Teammates](#teammates) shows how to make one.

**Does a teammate remember what I tell it?**
Yes. It keeps its own `MEMORY.md` and can add, rewrite or remove sections after a chat or a check-in; the reply then shows "Memory updated: …". Lines that look like secrets are never kept, and the file stays under 16 KB. You can edit it in its **Instructions & memory** tab.

**Where do I see what a teammate's check-in found?**
In the teammate's own chat, as a message marked "Check-in", with an unread dot until you open it. The sidebar and the Teammates page show when it last checked in, the first line of what it found, and when it checks in next.

**Can I bring over my Claude Code chats and settings?**
Yes. An empty chat offers to import your Claude Code conversations ([Import](#import-your-claude-code-conversations)), and Settings → Import & Migrate does a read-only import from Cursor, Claude Code, VS Code, Codex and Windsurf.

### Projects, inbox and the status bar

**What is a workspace in a project?**
A git worktree of the project with its own branch, its own dev-server port and its own copy of the project's `.env` files. Make one with **New workspace…** on the project's row; a new chat opens in it, so each task has its own checkout ([Projects](#projects)).

**Can I start a workspace from a GitHub issue or pull request?**
Yes, when the GitHub CLI is installed and signed in: pick **Issue** or **Pull request** in the New workspace form. Without it those tabs are greyed out and say why; **New branch** and **Existing branch** always work.

**How do I make new chats in a project use its own model and permissions?**
Press **Settings** on the project's row and set **Default model** and **Permissions for new chats** (and Swarm if you like), then **Save**. A chat started from the project's **New chat** button, or the **+** on one of its branch cards, starts with them.

**How do I change the order of projects in the sidebar?**
Drag a project by its header in the sidebar, or by its handle on the Projects page. The sidebar then sorts by **Your project order**, which is saved. Projects stay under their machine ("This Mac", or an SSH host).

**Is it safe to delete a worktree?**
Akron checks first. **Delete** or **Sleep** in Settings → Worktrees lists any changed, new or ignored files that would be lost and any commits not on a remote; you only remove it with **Delete anyway** when something would be lost. The branch always stays, and **Wake** brings a sleeping worktree back.

**What do "Waiting on you", "Last turn failed" and "Unread result" on a branch card mean?**
A chat on that branch waits for your approval or answer, ended its last turn with an error, or finished while you were elsewhere and you have not opened it yet. A running chat shows the working ring instead.

**What is the difference between the inbox and notifications?**
Notifications go away by themselves. The **Inbox** (top right, beside the bell) keeps every "needs you", "finished" and "failed" entry until you read it, so nothing that happened while you were in another chat is missed.

**How do I get to another chat quickly?**
Press ⌘J (Ctrl+J) in the Agent view and type a few letters of its name, branch or folder, then press Enter. The same box finds branches, open pull requests and local ports.

**Can I find a chat from weeks ago?**
Yes. Type at least three characters of something you remember from it in the ⌘J box or on the Search page: **Past sessions** searches the full text of every saved session, also ones no longer loaded. **Resume in new chat** picks one up again.

**What does "Resume in new chat" send?**
Nothing until you press Enter. It opens a new chat in the old session's folder and puts a short summary in the message box (the task, where it stood and the last exchange). You can edit it before you send.

**How do I choose what the status bar shows?**
Right-click the status bar and tick or untick the items, or use Settings → Appearance → **Status bar**. "Needs you" always shows when an agent waits for you.

**How do I stop a dev server an agent left running?**
Click **Ports** in the status bar. Your projects' dev servers are listed by project, each with open, copy and stop buttons.

**Where do I change the look after the setup?**
Settings → Appearance → **Look and layout**: the same colour modes, looks and layouts as the setup, applied as you pick, with **Reset to default**. **Surface Finish** on the same page changes the texture of the panels.

**Can I use Orca themes and plugins?**
Yes, their data parts. Add Orca's catalog under **Plugin marketplaces** in Customizations, or install one from its repository under **Orca plugins**. Looks, terminal themes, fonts, syntax highlighting, file icons and MCP servers (off until you turn them on) are added; plugin code never runs ([Skills and plugins](#skills-and-plugins)).

### When something does not work

**A subscription says "Not signed in".**
Open Settings → Models & Accounts and press **Sign in** (or **Reconnect**) on that provider, then finish on the vendor's page; if the page shows a code, paste it into the box in Akron. If the browser does not open, use **Open Login Link** or **Copy Terminal Command** in the sign-in box. Then press **Sync CLIs** at the bottom of the model menu. `/doctor` in a chat checks models, connectors and permissions, and the account menu's **Diagnose & repair** checks the app.

**The Browser Bot does not connect.**
The Browser Bot runs on every plan, so check three things. Akron Code has to be open. In Settings → Browser Extension, "Listening for extension" means the browser has not connected yet: make sure the extension is turned on in the browser's extensions page, reload it there, then press **Refresh** on the card. "Shared with another Akron Code window" means a second copy of Akron holds the connection: close it. "The bridge is not running" is fixed by the account menu → **Diagnose & repair**.

**Auto says it is using built-in rules.**
Auto has no decision maker to ask, so Akron Tiny and the built-in rules choose. On Pro, make sure you are signed in. Without Pro, add a key in Settings → Orchestrator & Swarm → **Auto-Switch Brain**: an OpenRouter or DeepSeek key, FreeLLMAPI, or any model you are signed in to.

**How do I report a problem?**
Use **Help → Report a Problem…** in the menu bar, **Help** → **Send feedback** in the row above your account, or the account menu → **Send feedback** (Settings → Give Feedback), which removes secrets and personal data from the report before it is sent.

**How do I open the setup or the tour again?**
Account menu → **Set up Akron again** reopens the setup. **Help** → **Take the tour** in the row above your account, or `/tutorial`, opens the in-app tour, `/help` lists every slash command, and ⌘/ (Ctrl+/) lists the shortcuts.

