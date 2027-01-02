# Changelog

All notable changes to **Akron Code** are documented here.

## [1.9.1] - 2027-01-02

1.9.0 was never published; what it held is in here.

**Akron Code is a Rust app now**

- **No Electron any more.** The windows, menus, dialogs, notifications and the browser pane are written in Rust, and the pages are drawn by the web view your computer already has. The app no longer brings a browser of its own. The chat, the agents and the tools do their work with the same code as before.
- **Your chats, settings and keys stay.** The update puts the new app in the place of the old one and goes on with what is there.
- **A notebook cell that never ends no longer stops the app.** JavaScript cells run in a process of their own, and Stop ends them.
- **Windows: the server of a project is found** also when it starts with a plain `node dev.js`, and the JavaScript debugger installs whichever `tar` your computer has.
- **Files are found and searched in Rust,** also in very large projects.
- **A smaller download for Macs with an Apple chip.** Git, Python, Node.js, the language servers and the video tools are fetched the first time something needs them. On Windows, Linux and Macs with an Intel chip they are still in the package. The one for PHP (Intelephense) is in no package any more, because its licence forbids passing it on: Akron fetches it from its maker, through npm, the first time you open a PHP file.
- **New video tools.** Cutting, converting and recording use FFmpeg 9.1 now. We build it ourselves for every system from its makers' unchanged sources, and [the recipe and the sources](https://github.com/faysaliteng/akron-code/releases/tag/sources-1) are public. The ready-made programs before were years old. Windows on ARM64 has them in the package now, too.
- **The licence texts are in the package.** Those of the programs, libraries, fonts and icons inside lie in one folder: Settings, About, **Open-source licences**.
- **Two skills are written anew:** reading PDF files, and drafting a design system from what a brand already has.
- **The Mac app is signed and notarized by Apple.** It opens like any other app; no line in the Terminal is needed any more. There is a package for Macs with an Intel chip too.
- **What it needs has changed.** Mac: macOS 13.3 or later. On an older Mac with an Apple chip, stay on 1.8.70 and do not take this update. If you did, the app says so and offers 1.8.70 for download; your chats and settings stay. Windows 10 and 11: WebView2, which is there on almost every computer. Linux: for example Ubuntu 22.04 or later; the AppImage brings its WebKitGTK and GTK along, the .tar.gz needs WebKitGTK 4.1 and GTK 3 of your system.
- **Very long chats are light.** Messages far from what you read cost no time any more, so typing beside a chat of 2,000 messages is quick, and such a chat stays at its end while its beginning loads.
- **On a small screen the window fits.** On a laptop at 150 %, for example, it opens no taller than the screen has room, so the message field is not below the edge.
- **A file you changed is not lost by accident.** Akron asks before a window with unsaved files closes, loads again or the app quits.
- **Two helpers of a Swarm that start at the same moment both start.** Git could trip over the folder that it was just making for the other one; then one helper did nothing, and the reason was not shown. In our test that was 2 of 240 times. The folders are made one after the other now: 240 of 240.
- **A mouse that only lies there chooses nothing.** The list of commands could open under the pointer, and Enter then ran the row under it: `/diff` became `/review`. The same held for the @ list, the command palette, the search for files and the question whether a tool may run. Now the pointer counts when it moves. And a command typed whole comes first: `/mcp` and `/plugin` used to pick another one.
- **Speech that comes out garbled is not sent.** When the listening part repeats one sound without an end, it hears the sentence once more; what stays garbled goes nowhere.
- **The kit for reverse engineering (REA) can be put in again.** In the Rust app it ended with "npm ENOENT", because the Node that the app brings has no npm. Now the Node of your computer does it, or Akron fetches one. "Run REA Doctor" now answers in sentences and says which programs are only extras.
- **Nothing is fetched twice.** A connector that names the Python on your computer with its full path made Akron fetch its own copy as well. It no longer does.
- **Documentation is read once, and Stop and Remove work from every window.** While the app was reading a documentation site for @docs and you used the `akron` command, the command took the reading for broken off and began it a second time. Stop and Remove did nothing to a reading that another window or the command had begun, and a source removed meanwhile could leave pages behind. Stop at the last known page no longer counts as finished. And no page is lost any more when the network goes away in the middle, when Akron is quit or ends by force, or when the site asks for a pause: the reading goes on by itself, after a minute and then less and less often for about a day, and until then the earlier index stays. Docs with a very long name can be used and removed.
- **Spreadsheets on macOS 13.** The Python that Akron brings held a number library made for macOS 14, which the tools for tables need. Every program and library in the Mac packages is checked for macOS 13.3 now, the oldest that Akron runs on.
- **The version before stays.** On Windows, after a Reinstall of an AI program that was still running, the version to go back to could be thrown away by mistake.
- **The sign beside the clock always has its name and its menu.** On Windows they could be missing.
- **Reading aloud says what is missing.** On Windows a computer without a loudspeaker or a voice got "powershell stopped with code 1"; now Akron says what to look at. On Linux a speech program that you install while Akron is open is found without a restart.

**Beside the chat**

- **Further folders.** A chat can work in more than one folder. Claude Code, Codex, Grok, OpenCode and the AIs with an API key all get them, also when you add one in the middle of a chat.
- **Instructions and memory** of the project can be opened from the panel.
- **Stop all** ends everything that runs in the background for this chat.
- **"Continue in terminal" knows what was said in the chat** also after an ordinary coding turn with Claude Code (it opened a new, empty session then) and after quick questions, which every agent answers outside its session: they go along with your first message. Where nothing can go along, it says so.
- **"Continue in terminal" works with the Codex that comes with OpenAI's extension for VS Code.** Codex 0.180 ended there with "this CLI has no complete local package". The terminal now also opens the same Codex as the chat: the newest one on your computer.
- **A deleted chat takes both of its Claude Code sessions with it** from Akron's own list. One of them stayed there, with the beginning and the end of its messages.
- **A message that goes into the terminal with you waits its turn.** When the program there first asks you something (whether you trust the folder, which hooks may run, a sign-in with its code), your typed message no longer answers that, also when the program is slow to start, and goes in once you have. When the program ends before that, the message does not go to the shell: Akron shows it to you, Restart takes it along, and when you close the terminal or open another chat it stands in its own chat's box again.

**On your phone (akroncode.dev/remote)**

- **A turn that fails ends there too,** with its reason. "Akron is working…" stayed for good before, now and then also after an answer that had long come.
- **The computer notices when its line is dead.** After sleep or a change of network it could go on believing that it was connected, while the phone read "Your computer is offline". Now it connects again by itself, about 20 seconds after waking and about 40 seconds after any other break. The line for reviews of pull requests does the same.
- **Models of your own can be chosen:** those on your computer (Ollama, LM Studio) and services with a key, also with `/model`.
- **What you wrote stands there once, as you wrote it.** After an answer that had used a tool it stood there twice, the second time with a note meant for the AI.
- **A command you said No to reads "declined",** not "failed", on the phone and on the computer.
- A message sent right after you choose a model goes to that model, and one that waits stays with its own chat. Coming back to the page connects at once. Where a long chat or answer is cut, the page says so.

**Voice**

- **Live typing.** Press the microphone or Command+Shift+M (Ctrl+Shift+M on Windows) and your words appear in the message box while you speak. Esc or a second press stops it and keeps the text.
- **Read aloud.** Every answer has a small speaker. A switch reads each new answer while it is still being written. It falls silent when you speak or press stop.
- **Talk.** Say "Hey Akron", or start a voice conversation: it listens, sends, reads the answer and listens again. You can cut in. You can give it another name. "Akron, what is new in this project?" is enough, too.
- **It lets you finish.** In a talk it waits two seconds after your last word, and three and a half when the sentence is clearly not finished. "Stop" counts at once.
- **It hears its name while others talk.** In a train or beside a television the nearer voice counts: it is heard when it calls, and its message ends when it ends.
- **English with an accent stays English.** The precise model could write an English sentence with a strong accent in the letters of another language. Such a sentence is read once more as English.
- **Bengali and its neighbours.** Voice typing writes Bengali in its own letters: choose Bengali under Settings, Voice, and the precise model. Answers in Bengali, Assamese, Kannada, Malayalam, Marathi, Nepali, Punjabi, Tamil, Telugu and more can be read by a natural voice, one download of 117 MB. The voices were recorded in India by AI4Bharat, IIT Madras (CC BY 4.0).
- **Older processors.** The precise model wrote nonsense on processors without a function called VNNI: most Intel ones from before 2020 or so, AMD's from before Zen 4, nearly every Intel Mac. Akron Code now writes the numbers of that model another way there, once, in a few seconds; it stays the same model. The name of a language no longer stands in front of a sentence either.
- **On your computer.** The speech models run on your own computer: 327 MB for the quick one, 560 MB for the precise one, fetched once when you choose it. Everything about voice is off until you switch it on, and the microphone opens only then.
- We tested voice with recorded and computer-made speech, not yet with many people in a noisy room.

**You decide**

- **Report a Problem sends nothing when you say "Don't Send".** The contact page that opens then shows your version, your system and a few cleaned error lines. They stood in the address of that page before, so our server got them with it. Now they stay in your browser until you send the mail yourself.
- **Akron's own small model gets small talk and recaps, nothing else.** Akron Tiny runs on our server. When you were signed in, versions 1.7.78 to 1.8.70 also sent it things our privacy policy did not name:
  - the short texts of some helper commands: `/compact`, `/recap`, `/brief`, `/btw`, `/advisor`, side questions, questions about past chats, memory clean-up, learned skills, reviews by a second model, the check before a scheduled task and the choice of a model in Auto;
  - together with small talk, the last few lines of the chat (also where a command, a skill, a hook or an event had written them), the note of the steps before it (tools, file names, commands and the beginnings of their results), the rules file of the project, files you had mentioned, and a teammate's instructions and memory;
  - in the recap, the commands themselves; and recaps and small talk of some chats with a model on your own computer, when your default model was another one or the Orchestrator had one.

  Keys, mail addresses, home folders and phone numbers were taken out before, and we did not store the texts. Now a command's text goes only to your own models. Of small talk Akron Tiny gets the one sentence you wrote, without the chat before it, and for the recap a reply with the message of yours that it answers. What a command, a skill, a hook, an automation or another agent put into the chat does not go, nor does a text that the app put into the message box. The recap names the changed files and the programs, not the commands.
- **Auto on Pro and shared examples hold what you wrote.** The text that Akron's decision maker reads could begin with the same note of the last steps, or reach into an attached file. So could an example you chose to share, and recaps and messages sent during a running task were shared as well. Now only the words you wrote or said yourself go. Examples that an older version recorded do not say whose words they are, so they stay on your computer.
- **On Pro, Auto asks Akron's decision maker again.** From 1.8.47 on the built-in rules answered first in an ordinary chat, so the one thing that Pro adds was not used there. Now it chooses whenever no rule of yours and no key of yours has decided.
- **A Swarm asks each account whether it works.** The short question at its start could be answered by Akron Tiny in the account's place, so an account that no longer answered got work all the same.
- **A switch for the icons of connectors.** The lists of connectors and plugins load each icon from its maker's website, or from DuckDuckGo or Google. Settings, Permissions & Privacy, Network & Privacy names that now and can turn it off; Local-only does, too.
- **Commands that wipe a whole computer are asked three times instead of being refused:** whether it is a mistake, whether you mean only a folder or a certain part, and one last time. Stopping is always the first answer, and closing a card stops it too. This holds in every mode, also for Claude Code inside Akron Code when it asks Akron before a command.

**Short orders**

- **"Publish it", "send it" or "wipe it, please" always reach the AI with its tools.** A small helper model could take such a short order for small talk, above all in other languages, and then the AI could only answer in words. Now only greetings, thanks and plain praise are answered without tools, and "ok" or "sounds good" to something the AI offers counts as a yes: it does the work.

**Questions with a picture or a file**

- **A short question about a picture is answered by looking at it.** Short questions take a quick way, without tools. With a picture, a PDF or another file that was the wrong way: Claude Code said "I can't open the image with the tools available in this reply", and from Grok came an empty answer. Now such a question takes the ordinary way with every AI program, also when it is about a picture you sent earlier, or when you name a file, with @ or in plain words.
- **When the quick way is not enough, Akron goes on by itself.** Where an AI used its one quick step to look something up and said nothing, you read "sent back an empty reply". Now the same question goes the ordinary way at once. Nothing that may have changed something is done twice; then Akron says so.

**More AIs**

- **Perplexity.** With one Perplexity API key you can work with the models it offers: Claude, GPT, Gemini, Grok, DeepSeek, GLM and Kimi. It is built by Perplexity's own documentation; we had no key to try it with.

**SwoopDive, with the engine of 0.15.6**

- **It waits while you use the computer.** Click, type or scroll, in whatever window, and it steps back and says so. It goes on about half a second after you let go of the mouse, and about a second after the last key.
- **Stop ends a job at once,** also while the AI is thinking or an app is being opened. Before, it could go on saying that it works for seconds.
- **It no longer waits.** After typing, keys and scrolling the AI is asked in the same moment, and everything on the screen is looked at at the same time.
- **"Again and again until I say stop" goes on until you say stop.** Some AIs did it once and then waited for that word, which goes to SwoopDive's hands and never to them.
- **A long text goes in at once** on the Mac, instead of letter by letter, and your clipboard holds afterwards what it held before.
- **Live eyes.** What moves is followed on your computer while the AI thinks, and the click lands on the thing that was meant. A mark that has leaped to another row is not run after.
- **A text field called "Post text" is no "Send" button,** so nothing stops there any more when you said "don't send it".
- **A draft stays a draft.** After "write a post, but let me see it first" you can have it changed as often as you like, and it is not posted. "Yes" or "post it" lets it go, also when SwoopDive had asked nothing.
- **When it is not sure whether you want a text sent, it leaves it open and says so.** Your yes lets it go, in any language. A bare "OK" never sends a text that you wanted to see first or to send yourself.
- **"It is posted" is not believed when nothing was pressed.** SwoopDive then does it, or tells you that it is not sent yet.
- **The panel with macOS's two switches opens only when SwoopDive is wanted.** Until now it also opened while you typed in a chat that does not use SwoopDive, as long as macOS had not allowed it.
- **"Ask first" also stops at a send button without a name,** such as a paper plane, when something is written beside it.
- **Windows: "Open Notes" opens Notepad,** and a text in the Start menu is no longer taken for an app.
- **Shorter waits before that, too.** It goes on as soon as a page is ready, instead of sitting out the time it meant to wait. In SwoopDive's own test a written plan with 15 things to check took 138 seconds instead of 289.
- **Fewer lost clicks and letters:** in a list that has just opened, and in a field that the page draws anew while you change to it.
- SwoopDive's phone calls, dictation, scrolling by itself and "listen only to my language" are in SwoopDive's own app, not in Akron Code yet.

- **It draws on your screen:** "Explain this chart to me", "Show me where I have to press". Arrows, circles, boxes and short notes on top of what is there; "Clear the drawing" takes them away.
- **A screenshot or a short film for a mail or a document:** only the part you mean, in the clipboard and in Pictures/SwoopDive.
- **Chess against the computer,** to the end of the game. Where people play each other it refuses.
- **"Done" is not believed when nothing was done.**
- It no longer waits a guessed time between two acts when the page is there already, and after a new address it looks at the new page, not at the one it is leaving.
- Buttons whose name also holds their keys, and a field with the same name as its heading, are found at once.
- **It keeps up with things that move.** The AI writes a short program, and SwoopDive's hands run it on every new picture while the AI thinks on.
- **What the computer itself asks, SwoopDive answers:** whether an app may use something, or the password for an installation, if you gave it one. A tick in the settings, on from the start, turns that off.
- **Three seconds instead of a refusal** for Force Quit, the browser's tools for programmers and lines in a terminal that wipe a lot, when you did not order them.
- **Letters stay in the window they began in,** when another window comes to the front while SwoopDive types.
- **"Don't send it"** counts, also when you say it while a job runs. After "wait" and "go on" nothing of the open steps is forgotten.
- **A result that it could not see on the screen** is no longer reported as done: it says that it did not see it.
- **Every AI program on your computer is found,** also where the makers' newer installers put them.
- **Linux: SwoopDive's own helper is in the package.** It needs X11; on Wayland it does not work yet.

## [1.8.70] - 2026-12-26

- **SwoopDive 0.12.3: fewer wrong turns, real brush strokes.** It waits for slow pages, looks at the right window and tells the AI everything that lights up for a moment.
- **SwoopDive starts again after a crash.** After a crash or a power cut in the middle of a job it could say "Another SwoopDive is working on this computer right now" for hours, although none was.
- **Every AI's way of writing is understood better.** Lines that DeepSeek, Qwen or GLM wrap in a function call or in JSON are read, and a line that cannot be read no longer ends a job.
- **Windows: shapes on web pages are seen.** Balls, tiles and pieces without a name were left out on every page there, because the page was taken for one big text field.
- **A window behind hides nothing in front.** A button in a covered window could make SwoopDive leave out a shape or an icon at the same spot.
- **The arrow keys follow the right piece.** Steering finds the head of what moves by itself, also when the AI pointed at its body.
- **Slow web pages.** While the server says nothing, the old page stands there unchanged. SwoopDive now sees that the browser is still loading and waits; before, it gave up after two and a half seconds.
- **Two windows of the same browser.** A text that SwoopDive waits for has to stand in the window in front. Until now the same words in a window behind could count, and the job went on too early.
- **A notice in the corner no longer takes the clicks.** On a Mac, a click was refused as long as a system notice stood on the screen.
- **Painting programs.** Brush strokes with a time of their own, also over fresh paint. Krita is worked by the picture, because reading its windows could end the program.
- **Your keyboard stays yours.** Control and Space inside a program no longer switches the language of your keyboard on a Mac.
- **Lists that scroll.** "Scroll down" without a place moves the window in front; before, the wheel could turn beside it when that window stood to one side. At the end of a list the AI is told that it is the end, so it stops trying.
- **An address meant for the browser** is no longer typed into another app when the browser is still starting.
- **An answer of nothing but empty lines** is broken off, instead of holding up the job for minutes.
- **The programmers' tools of a browser stay closed,** and no code goes into a page, unless your order is about them.
- **Card fields are black** in every picture SwoopDive sends to an AI, and what stands in them is told to no AI. They are known by their words in 17 languages.
- **Windows:** sliders in the newest Edge, which goes on telling the old value after a pull. The small window of Akron Code stays on top while SwoopDive works.
- **A click made ready also arrives after you change to another app.** On a Mac it was lost then, and SwoopDive still took it for done.
- **What lights up for a moment** was sometimes lost, and the job began again. Now it is always told. A second window of the same browser behind no longer makes SwoopDive refuse a right click.
- **On a Mac, SwoopDive can follow a moving thing** and watch places for a signal, as long as the program it works in is in front. It is not reliable while you work in another window. We tried it in SwoopDive's own app, not inside Akron Code yet.

**The first start**

- **"Set up later" now really works.** Whoever skipped the welcome steps got "no AI model is connected yet" as the first answer, although Claude Code, Codex or another account was signed in on the computer. "Auto" now picks from what you are signed in to, as long as you have no free models of your own.
- **Codex starts on the best model of your plan.** The welcome steps wrote down gpt-5-4, which ChatGPT plans refuse, and the smallest model answered instead. The tiles now name a model from your account's own list, where the agent gives one.
- **"Free models" says that it needs a key.** It was called ready, without an account, although it has no model before you add a free key, for example from Groq or Google.
- **No red dot beside "auto"** on a first start: no key was rejected, there just was none.
- **The tour comes only when you ask for it.** If you finished the welcome steps without it, it still opened over the whole window at the next start.
- **A plan without the agent is called that.** Kimi's "your subscription does not have access to Kimi Code" was shown as "out of credit".

**The chat**

- **"Edit" keeps what you were writing.** The old message comes into the message box, and Undo brings your half-written text back. Until now it was gone.
- **The line over the steps speaks your language.** "Ran 2 commands, read 1 file" and "Used SwoopDive" were English in all seven other languages.

What is new in SwoopDive's own app (the wallet, hearing while it works, the floating bar that goes when nobody uses it, Linux) is not part of Akron Code. Versions 1.8.68 and 1.8.69 were built but not published; this one took its place.

## [1.8.67] - 2026-12-25

**SwoopDive 0.11 is in, the newest Codex is found by itself, and the chat, the settings and the IDE were looked at in every width.**

- **SwoopDive 0.11: faster, and it learns.** On a Mac a click below a floating window no longer waits 0.8 seconds. Orders with "show me" go the quick way. A job that began in the same way twice starts at once. Correct it once, and it notes that for the next time; the note stands in SwoopDive's settings and can be removed. In 107 programs it knows the shortcuts and the menus from a guide.
- **SwoopDive leaves password managers alone.** The windows of 15 password managers are black in its pictures, and nothing is clicked or typed there.
- **SwoopDive works underneath Akron's window.** Akron Code can stay open over the program that SwoopDive works in: SwoopDive does not see it, and its clicks and letters reach the program below. It has a pointer of its own, so your mouse does not stop it. On Windows there is only one keyboard for both: while you type in Akron Code, SwoopDive waits. During a job Akron's window is also missing from screenshots and shared screens there.
- **The newest Codex.** Chats, the sign-in check, usage and SwoopDive take the newest Codex on the computer, also the one that comes inside the VS Code or Cursor extension of OpenAI. When a plan refuses a model, the chat says so in a sentence and a model from Codex's own list answers.
- **Errors in words.** What Codex, Claude Code, Kimi Code, Gemini CLI, GitHub Copilot and OpenCode report as raw data stands in the chat as a sentence: a limit with its reset time, a lost sign-in, a session that is gone. A lost session is answered afresh with the whole chat. An empty or filtered reply, or a program that ends without a word, is said too. Tried with made-up programs, not with real accounts.
- **Stop works at once,** also while Codex hangs at its start; that took up to 30 seconds. A stopped turn no longer breaks the next answer.
- **The chat.** No step runs on for ever, an error stands there once, pictures stay inside the edge, and Arabic and Hebrew are written from the right.
- **Settings and side panes in every width.** Rows make room, texts of plans are read whole, and quiet text reads at a contrast of 4.5:1 in every look. Where there is no room for the list of chats, the talk and a side pane, the list folds; before, the pane ran past the edge of the window.
- **Large projects show all their folders.** With more than 20,000 files, the tree showed only the first folders. Now the top is there first, and a deep folder is read when it is opened.
- **Shortcuts that are shown are the ones in use,** and texts name settings pages that exist.
- **Long chats open at once:** a chat with 400 messages in 0.02 to 0.04 seconds instead of 0.3 to 0.5. A folder with 20,000 files stands still for 0.12 seconds instead of 1.1.
- **Nothing unsaved is lost at sign-out.** Signing out or reloading with an unsaved file open closed the window; the file keeps its tab now.
- **Seven languages in the IDE too:** the find bar, the editor's toolbar, the search results, Mission Control, plan limits and the first start.
- **A calmer narrow window.** Below 760 pixels there is one row under the text: +, SwoopDive, …, the model, Ask first or Auto, the microphone and Stop. The rest is behind the three dots. A waiting message takes one line, steps are told in words instead of numbers of pixels, and the title of the chat has room.
- **The end of an answer stays in view.** When the window goes back to its full size after a SwoopDive job, or you change its size, the chat stays at its last line; before, the last line could lie behind the message box. Whoever scrolled up stays where they are.
- **"Change" and "Clone…"** for the folder are quiet until the pointer is there, and beside the editor the row takes one line less.

## [1.8.66] - 2026-12-25

**The plan stands under the reply, as a quiet list, and nothing in the chat counts steps.**

- **You see the plan.** For a job that changes files or takes several steps, the agent's plan stands under its message: a tick for what is done, a moving dot for the step it is on, a ring for what is still open. No "2/2", no bar and no box. When the reply is finished, the plan folds to one line, **Plan**, that opens with a click; if something was left undone, it stays open.
- **The words describe the work.** Between the steps the agent says in plain sentences what it found and what it does next, as before.
- **With every engine.** The newer versions of Claude Code and Codex have no list of their own any more; Akron Code gives them one, sent together with the next action, so it costs next to no time. The lists of Cursor, Grok, Kimi Code, Gemini CLI, GitHub Copilot and OpenCode are read in their own forms. Tried in the running app with Claude, with GPT through Codex and through Cursor, and with Grok. One small model in OpenCode wrote no plan in its only try; Kimi Code, Gemini CLI and GitHub Copilot are covered by tests, not tried.
- **No inner names in the chat.** A step reads "Checked the page", "Clicked in the page" or "Used github · create issue", where it said "verify_ui" or "browser_click".
- **`/todos` shows the same plan**, also for engines whose list it could not read before. On the phone page the plan stands under the running turn.
- **The first message after the start has all of Akron's tools.** They come up a few seconds after the window. A message sent before that ran without them: no plan, no SwoopDive, and no question before a risky step from Claude Code. It waits for them now.

## [1.8.65] - 2026-12-25

**Answers read like a conversation now, the first change to the IDE no longer holds the window, and SwoopDive can use the plan of Codex, Grok or OpenCode.** It brings SwoopDive 0.10.1.

- **Natural answers.** No plan card, no list of steps and no checklist in the chat. The agent says in plain sentences what it does and what came out of it. What it ran stays as one short line that opens with a click.
- **A running command is shown once**, with its time. Before, the same command stood there twice, with a size that was only its own length.
- **The first change to the IDE is quick.** Akron Code looked for language servers and asked Git one thing after the other while the window waited: 13,951 blocking file calls at the first click, now 48; nine Git starts, now two. The editor is loaded ahead while nothing else happens. Measured on a Mac.
- **SwoopDive with other plans.** GPT through Codex, Grok, and the models of OpenCode can drive SwoopDive, each through the maker's own program and your own sign-in. GitHub Copilot, Cursor and Kimi Code are built the same way from their makers' documentation and not tried yet. A Google plan stays out: Google's rules for Antigravity do not allow this use.
- **SwoopDive asks before it sends, if you want.** A small switch beside the SwoopDive button says **Auto** or **Ask first**. With Auto, as before, what you ask for is also sent, posted or bought. With Ask first it prepares everything, stops before Send, Submit, Post or Buy, and the answer tells you what is ready. A button above the message box says yes, and so does any yes of yours, in the language you write in. The switch also stands in Settings → Permissions & Privacy → SwoopDive.
- **SwoopDive remembers.** Write "remember that I sign with Best, Sam" and its next jobs know it. It also keeps what it finds out about your apps and the ways that worked, so the same job is quicker to find again. Settings shows every entry; you can delete one or all of them. The memory stays on your computer, encrypted where the system offers it. Passwords, codes and card numbers never go in.
- **A small window shows only the talk.** While SwoopDive works, Akron Code makes room for the app it works in. The narrow window now holds the chat alone: what SwoopDive does at the moment, Pause and Stop, the conversation and the message box. The editor, the terminal and the list of chats are put away and come back as they were when the window is wide again. The same holds for a window you make narrow yourself, down to 360 pixels. The settings follow: their list of pages becomes a strip on top, and each page uses the whole width.
- **No address and no card number is guessed.** When the chat's agent starts SwoopDive, an email address in its task has to come from you, from the memory or from something that was read in this chat. Otherwise the job does not start and the agent is told to ask you. A card number that differs from the one you gave is refused too.
- **You can talk to a running job.** What you write while SwoopDive works goes to the job at once, also when the chat's agent started it. It can say a sentence in between, and **Pause** keeps its hands still until you let it go on. A job of a chat with the button on may take up to 12 hours; one that the agent starts runs in parts of nine minutes.
- **Quiet during a call.** When SwoopDive has called somebody for you, voice mode reads nothing aloud and listens only for its name, and no notification sounds, until you speak to it again.
- **Secrets are covered.** Passwords, codes and card numbers that you give for a job show as dots in the steps and answers of the chat. Your own message stays as you wrote it. After typing a password, SwoopDive counts the dots in the field and types lost letters again before it sends anything.
- **SwoopDive in Edge on Windows.** Edge's question "Save your password?" and its list of earlier entries lay over the page after signing in and typing, and the next click was refused. SwoopDive puts both away now and goes on. A new address replaces the old one instead of being written behind it. On every system, a password is typed only while a field has the keyboard, never a button.
- **SwoopDive on lively pages.** Where something always moves on a page, SwoopDive took every movement for a new page and threw good answers away. One kind of test page took 27 seconds on average and takes 5 to 6 now.
- **An AI program that hangs or is signed out is asked once.** SwoopDive gives up on it after 45 seconds and goes on with the next one, instead of waiting more than three minutes for each of its models. An answer that goes round in circles is broken off.
- **Claude Sonnet 5.6** is in the list of models. On a Claude plan, Auto and Swarm take Sonnet 5.6 and Opus 5.6 first.
- **The problem count of the IDE** no longer counts mere hints, such as a plain `require()`.
- **49 faults repaired**, each with a test. Among them: text typed in one chat stays in that chat; a reader is not pulled down when a turn ends; Retry asks before it deletes later messages; Copy takes the words selected in that message; a blank or late reply reaches the chat once; a fault in one message, page or pane no longer takes the window with it; sidebar and dividers follow the pointer in right-to-left languages.
- **No more standstill on Windows after a new AI program.** Windows checks a program it has not seen before while it starts, and Akron Code's window waited along: 5.5 to 9.2 seconds in our test, now at most half a second. The first answer of a new program still takes those seconds; the window goes on working.
- **Quicker first start on Windows.** The browser extension is put in place beside the window now; the window used to wait 1.2 to 1.5 seconds for it. The longest standstill at a first start fell from between 0.9 and 1.4 seconds to between 0.5 and 0.7 seconds: six starts of the packed app before and six after, on a virtual Windows computer.
- **Windows commands.** A command that fails is reported with its real exit code and in plain words. Before, code 3 came back as 1, and errors came as XML. PowerShell reads and writes UTF-8, and logs it wrote as UTF-16 can be read.
- **Searching files on Windows** finds the text also where neither ripgrep nor grep is installed. Before, it said "no matches".
- **A project outside your user folder** can be written to with the sandbox on. Folders that belong to Windows stay closed, and Akron Code says why.
- **The strip behind the window buttons** on Windows follows the light or dark theme.
- **Icons.** The signs of the AI makers in Akron Code are drawn by us now. They are not the makers' logos, and Akron Code is not affiliated with the makers.
- **Plan usage** says in words where a plan's figures are, such as "type /usage in Grok".
- **Akron Browser Bot 1.6.22:** its side panel shows no plan card either.
- Windows comes from the [Microsoft Store](https://apps.microsoft.com/detail/9PHLPQRTBXDP). There is no setup file to download any more.

## [1.8.64] - 2026-12-24

**SwoopDive goes on until the job is done, and skips what is done already.** It brings SwoopDive 0.10.0.

- **It knows what is done.** In a job over many things, such as places to post to, mails or files, SwoopDive marks each one as soon as it is through: done, skipped or for later, with the reason. Every chat shares that list, so the next job skips those and takes the next one at once. You find it in Settings → Permissions & Privacy → SwoopDive, and can clear it there. It stays on your computer, encrypted where the system offers it, for 90 days.
- **One closed door does not end the job.** What costs money you did not offer, takes no entries from AI agents, or needs something only you have is skipped, and SwoopDive says so at the end. When you ask for a number, it goes on until that many are done or there really are no more.
- **Your hand on the mouse is no stop.** SwoopDive waits until you let go, however long that takes, and goes on by itself. That time does not count for the job. Only Escape twice or the Stop button ends it.
- **Quicker in real apps.** Waits end as soon as a window can be used, the pointer goes the whole way to each place, and things can be dragged by name, also in Finder and File Explorer.
- **It stays in the browser you are in.** When you name a browser, that one is used; without a name it is the one in front, and only then your usual one.
- **Long lists.** An entry that lies past the edge of the screen is brought into view before it is chosen.
- **67 faults repaired** in the engine, each with a test. The menus of Windows 11's File Explorer and the controls of Store apps are read now, and a job that ran out of time is no longer reported as done.
- **The permissions of macOS.** The card names the right list, and its button makes macOS put Akron Code into it.
- The button at the message box keeps its name in a narrower chat.

## [1.8.63] - 2026-12-24

**The SwoopDive button is easy to find now, and SwoopDive works better with the AIs of other companies.** It brings SwoopDive 0.9.2.

- **The button at the message box has its name and its color.** It stands right of Swarm. Before, it was only a small gray sign while it was off, and easy to miss. In a narrow window the sign stands alone, in color.
- **Less thinking with every model.** GPT, Gemini, Grok and other models over an API key are asked for little thinking too, as Claude already was. A model or service that does not know this setting still works.
- **"New" is no longer taken for the browser's "New Tab".** The control with exactly the name that was said comes first, and so does an entry of the list that is open.
- **A link that goes on in the next line can be clicked.** SwoopDive takes the link's own words now, not the middle of the box around both lines.
- A stray line-break mark that some services put behind an answer no longer spoils a step.
- Microsoft Store: the German and Chinese texts say "you" the same way all through.
- SwoopDive itself is open source under the MIT licence now: [github.com/faysaliteng/swoopdive](https://github.com/faysaliteng/swoopdive). Akron Code keeps its own licence.

## [1.8.62] - 2026-12-24

**Deepdive is now called SwoopDive, and it works in one flow instead of stop and go.**

- **One flow.** The chat's model reads the screen as a text that goes on and writes one line for each action. Each line is carried out while the next one is still being written, so SwoopDive no longer stands still after every step. Moving targets, the right moment and simple board games it does by itself after one line.
- **Less thinking.** It always uses the lowest effort of the model.
- **Measured with the same engine in its own app** (Mac, Claude plan, 24 December): Sonnet 5.6 26 of 26 random pages in 148 s, Opus 5.6 26 in 174 s and 25 in 271 s, Haiku 5.5 26 in 280 s and 25 in 415 s; the missing two are the sliding puzzle, out of time. **Through Akron Code itself**, Opus 5.6: 26 of 26 in 173 and 181 s, no wrong click; an office page with seven tasks 7 of 7 in 44 s.
- **A small button.** The SwoopDive button at the message box is only its sign now, a wave with an arrow; "On" or "Working" stands beside it when it is. `/swoopdive <task>` does the same, and `/deepdive` still works.
- **More models.** Any model with an API key can drive it, also one that cannot see pictures, such as DeepSeek: it gets the screen in words.
- **It fills in passwords itself**: one you gave it, one the browser suggests, or a new one that it makes and keeps in your Mac's Keychain (on Windows, sealed for your user). It also types one-time codes and works on "I'm not a robot" checks. How often it gets past one has not been measured, and many sites do not allow programs to answer them; you decide where you use it. Card numbers stay yours.
- The pause of 3 seconds before deleting something you never spoke of comes once per job, not at every single thing. Sending has no pause any more. It still pays only when your own words ask for it, after such a pause.
- What you write while it works goes into the job, a paused chat sends no step to the screen, and Stop ends it at once, also while the model is still thinking.
- Your permission rules and hooks on the computer's steps are still checked, also those that use the old name, those with a wildcard, and when the chat's model is Claude Code. A rule, or a hook that has a say before each step, makes SwoopDive take the older, slower way. A hook that only wants to be told, such as one that plays a sound or sends a notice, no longer slows it down: it is told of the job. A rule for SwoopDive as a whole covers every one of its steps, what a hook adds at the start or to your message reaches it, and your Stop hook runs after its answer. An organisation's policy counts here too.
- When the connection to the model breaks in the middle of a job, nothing is done a second time: the chat says how far it came.
- The switch-off holds everywhere: turned off in Settings, on the phone or at the button, a running job ends at once.
- The temporary mailbox SwoopDive can use for a sign-up has its own switch in Settings › Network & Privacy and is off in Local-only mode.
- Akron Server's Docker image starts again: it was missing the SwoopDive folder.
- The chat shows what the hands did, and the usage meter counts the tokens of the job.
- Your settings, the switch and the chats with the button on are taken along from Deepdive.
- The engine has its own repository: [github.com/faysaliteng/swoopdive](https://github.com/faysaliteng/swoopdive).

## [1.8.61] - 2026-12-23

**Deepdive has its own pointer now, so you can go on working, and it does not ask in the middle of a job.** Times are without the model's own thinking time.

- **Its own pointer.** Your mouse stays yours. On a Mac you can go to another window at any time: Deepdive carries on behind it, waits only while you click or type in the very app it works in, and comes back to the front when you have not clicked or typed for ten seconds. On Windows it borrows the mouse for about 0.03 s per click and puts it back; there the app it works in has to be in front, so your click or key pauses it.
- **You see what it does.** The app it works in comes to the front. The pointer goes to every place it clicks, presses the buttons of a calculator one by one and runs along with the text it writes. The sign stays at the top of the screen.
- A click with the picture after it takes about 0.24 s on a MacBook Air (before 0.35 s) and 0.16 to 0.22 s on GitHub's Windows servers. Six clicks in one go take 0.5 to 0.6 s, and 495 typed characters 1.3 s (before 10.5 s).
- Web pages in Chrome, Brave, Edge and similar browsers are read by the names of their buttons, links and fields on a Mac too.
- It waits until something it started is finished, such as a build on a web page, instead of ending the job at once.
- "Done" is checked against the screen, also when the same result stood there before, and bold or italic is looked at, not assumed.
- Only one Deepdive works at a time on a computer; a second one says so and does not take over.
- Menus, pop-up lists and switches are found by their names, and a switch that is already on is not switched off again.
- Clicks by name: the model can say "click Save" without looking first. Deepdive waits for the button to appear and lists similar names when it is not there.
- It waits for a text to appear or to go, and can enlarge a part of the screen to read small print.
- No question cards during a job. Before it sends a message or deletes something for good there is a pause of 3 seconds in which Esc twice stops it. It pays only when your own words ask for that.
- Passwords, one-time codes and "I'm not a robot" checks are yours: the sign says "Your turn: …", and the job goes on by itself when you have done them.
- "Open the browser" opens your default browser. An address goes where it was meant to: what the browser adds from its history is taken away before Return.
- Menus are shown while Deepdive chooses in them, and a check mark counts only when the app has had the time to set it.
- "Show me how": ask to be shown something and Deepdive only points and explains, step by step. You do the clicks; it cannot click or type in such a job.
- The sign stays for four seconds after every job, also a stopped one, so you can always see that it was Deepdive.
- A step that changed nothing twice is not repeated a third time; the model is told to try another way.
- Apps that tell nothing about their text (some games and drawing apps) are read from the picture, on your Mac.
- Windows: a browser that does not start at the first try is started again. A small window is read in one question, long texts arrive in larger pieces, and shortcuts work with keyboard layouts that are not Latin.
- More commands that can destroy files count as dangerous, in every spelling we know, and the guard reads more languages.

## [1.8.60] - 2026-12-23

**Deepdive is now Akron's only computer use, with a button at the message box.** Turn it on and the chat works only by using your computer: it sees the whole screen and uses the mouse and keyboard. Leave it off, and the agent starts Deepdive by itself when a job needs the screen; the button lights up while it works.

- The older tools (screenshot, click, type and the rest) are gone. Workflows you recorded yourself can still be replayed. Linux has no computer use for now.
- Settings has one switch for it, Deepdive, in place of four.
- `/deepdive <task>` turns the button on and does the task with the chat's own model.
- The chat's own model drives, for example your Claude subscription. No OpenAI or Gemini live key is needed.
- While it is on, the chat has no file, shell, web or Swarm tools, and nothing asks for approval at each step: your message is the permission. Payments, passwords and other sensitive steps stay guarded as before.
- Models that can drive: Claude (subscription or key), and models that see pictures with an API key (GPT, Gemini, Grok and others). Command-line agents other than Claude Code cannot be held to Deepdive alone, so the chat says so and asks for another model.
- macOS: after an update the switches for Akron Code could look on and still not count, because macOS ties them to the exact version. The Deepdive button now shows what is missing, clears the old entry, opens the right page in System Settings, and can reopen the app.
- While it works, a small sign at the top of the screen says "Deepdive is using this Mac" (or "this PC"), over every app, and Deepdive has its own pointer that makes a wave where it clicks. Press Esc twice to stop.
- Fixed: Deepdive pressing Esc in an app stopped its own job.
- Fixed: opening another chat, or another chat finishing its answer, could end a job that was still running.
- Fixed: a long Deepdive job or video started by a Codex or Claude chat could be given up after a minute.
- The chat shows what each Deepdive step does, in words.

## [1.8.59] - 2026-12-23

The first public build of the changes listed under 1.8.52 to 1.8.58. New here, found by whole jobs on Windows machines:

- Deepdive finds a button or field by the name the model gave, also when the model placed its click roughly.
- Deepdive no longer takes the model's word for "done": a file the task names has to exist, the words have to stand on the screen, an open "Save as" window is not the end, and a value the model made up is caught.
- Deepdive stops a model that only looks and never acts, and turns line breaks a model wrote out as `\n` into real ones.
- Deepdive draws faster: several drags run in one go, and Paint renaming its canvas no longer stops a drawing.
- Deepdive works faster in large apps: typing and shortcuts in one group run without a new picture in between, and apps that are slow to list their controls (LibreOffice on Windows) are read in short.
- The macOS helper also builds with older Swift versions.

## [1.8.58] - 2026-12-23

- Linux: on Ubuntu 26.04, two starts of the same background server at the same moment could give two servers. Now it is one.

## [1.8.57] - 2026-12-23

- Settings → Browser Extension: newer macOS versions let no app write into a browser's folder. The page now names the browser and says how to add the Browser Bot by hand. Before, it left the browser out and named others that are not installed.
- Deepdive: when it cannot start, the message is shown as a warning. Before, it had a green tick.

## [1.8.56] - 2026-12-23

Fixes found by using the installed app.

- macOS: the app quits also while macOS is still asking whether it may read the Documents folder. Before, the window closed but the app stayed in memory, and an update could not finish. If anything else ever holds the app up when it quits, it ends after 15 seconds.
- Test and demo copies of the app no longer register the Browser Bot in your browsers, and Akron Code clears the dead entries they left where macOS lets it.
- Windows: Deepdive no longer sees an app as empty when that app answers slowly the first time.
- Deepdive: when a macOS permission is missing, a button opens the page in System Settings where you turn it on.
- Settings search opens the page right at the words you searched for. Enter opens the first result.

## [1.8.55] - 2026-12-23

Fixes found by installing the finished app on Windows.

- Windows: Edge no longer opens with "Extensions that are not supported are turned off" after Akron Code is installed. Chrome and Edge accept extensions from their own stores only, so the app no longer registers the Browser Bot there and takes its old entries back. If you loaded the extension by hand, it stays.
- Settings → Browser Extension says how to add the Browser Bot to Chrome and Edge by hand, and opens its folder.
- Akron Browser Bot 1.6.21: a one-time task that came due while the browser was closed runs if the browser opens within 12 hours. After that it is shown as missed. Before, it vanished without a word.
- Removing a permission rule that comes from another settings file says which file it is in. Before, it said "removed" and the rule stayed.

## [1.8.54] - 2026-12-23

Fixes found while trying the installed app.

- Deepdive is now also on for people who update: a settings file from an older version did not name it, and that counted as off. If your settings already say off, it stays off; the switch is in Settings → Permissions & Privacy.
- `/deepdive` opens Settings right at the Deepdive card, and the settings search finds it.
- macOS: when Screen Recording or Accessibility is missing, Deepdive says so before it starts, names the switches to turn on and has macOS ask. Before, it ended with macOS's own error text.
- The window comes back to its size four seconds after a Deepdive run ends, with the result in view. Before, it stayed small for a minute.

## [1.8.53] - 2026-12-23

- macOS: after an update the app no longer stops responding while macOS asks whether Akron Code may read the Documents folder. It keeps working, and a refusal only skips the old Browser Bot folder there.

## [1.8.52] - 2026-12-23

Deepdive on Windows and in every chat, and a review of the whole app: more than 170 fixes, each area with tests.

- Deepdive works on Windows as well as macOS, with its own helper for the live screen, clicks, typing and the sign at the top. New on Windows: tested on Windows Server 2022 and 2025, not yet on many PCs.
- Ask for it in any chat ("use my computer to …"): the chat hands the job to Deepdive and gets the result back. Stop in the chat stops it.
- Deepdive sees the whole screen, takes your prompt as the permission, waits three seconds before it sends, deletes or signs in, and asks before a payment you did not ask for. A small sign stays on top while it works, and its own wave pointer shows every click.
- It is on by default and does nothing until you add an OpenAI or Gemini key. With both keys you choose the live model in its panel.
- Agent and providers: Claude Opus 5.6 and the newer Claude models work without errors about temperature; prices for cached tokens follow the official list; a wait time given in seconds is read as seconds.
- Chat and panels: the model picker stays inside narrow windows; many small faults in the chat, settings, plugins, review and terminal panels are fixed.
- Documents: PDF files print every script, also Bengali, Hindi, Arabic and Chinese.
- Automations, sync and the phone page: a pull-request review stops when the commit is missing instead of reviewing the wrong code; fewer lost or doubled runs.
- Akron Browser Bot 1.6.20.

## [1.8.51] - 2026-12-19

Hunt 60: 51 fixes for Windows, Linux, the Microsoft Store copy, plans, updates and the agent, each with a test.

- Windows: file permission rules written with backslashes or `~\` now apply; `2>$null` no longer asks; stopping a shell ends the programs it started (dev servers free their port); worktrees, git views and rewinds work in folders with short (8.3) names or `subst` drives, and a rewind can no longer overwrite uncommitted edits; Gemini, Kimi, Cursor and Codex launch again from Akron's terminal.
- Linux: Launch at login works; Restart, akron:// links and autostart work from an AppImage; a tar.gz install is offered the tar.gz update; passwords saved by older versions are read again; the Quick Entry shortcut works on Wayland; mouse control works with Ubuntu's ydotool.
- Tray icon in colour on Windows and Linux, visible on dark taskbars.
- Microsoft Store copy: keeps its own identity for notifications; Settings points to Windows Settings › Apps › Startup for launch at login; never updates itself.
- Plans: a Free account with a wrong computer clock stays Free (no sign-in loop); a damaged account file no longer signs you out; Pro shows within a minute after buying; a paying Pro user whose licence cannot be checked sees "Couldn't confirm your Pro licence", never an upgrade offer.
- Updates: a copy run from the disk image gets the disk image; a captive-portal page no longer breaks the check; a portable .exe gets the portable build; checking again keeps a downloaded update.
- Agent: an empty answer is retried; patches keep "no newline at end of file"; DeepSeek and Kimi thinking models keep working after a tool call; one chat can no longer see or stop another chat's helpers or background jobs.

## [1.8.50] - 2026-12-19

New plans, Deepdive, and hunt 59 (about 130 fixes with tests).

- Plans: Akron Code is free forever with every feature: Auto mode, model ranking, failover, Swarm, the IDE tools, Browser Bot, REA, Deepdive and the rest. Nothing is locked and there are no Upgrade buttons. Free users get Akron Tiny from Akron's server; models run on your own keys, subscriptions or free providers.
- Pro, $10 a month or $96 a year, adds one thing: Akron's hosted decision maker (DeepSeek on akroncode.dev) picks the model in Auto and ranks models without a key of yours. Without Pro the app never calls it. The account menu shows Free, Pro (monthly), Pro (yearly) or Lifetime, and "Get Pro" opens the pricing page.
- No trial and no Lifetime for new buyers. Lifetime licences and trials already running keep working as before. A Free licence never shows a renewal notice.
- Deepdive: Akron's own computer-use agent for macOS (masking, per-app grants, an audited action log, push-to-talk, a stop that always works).
- Hunt 59: Deepdive and 262 renderer files no earlier round had reached: mind-map script injection closed, IME Enter guards, stale answers dropped across panels, confirmations for one-click destructive actions, locale-aware dates and numbers, RTL fixes, shortcuts that follow the typed key, the phone can no longer loosen permissions.
- macOS: the native file watcher is no longer loaded (it corrupted memory together with Node's watcher); quitting waits for watcher calls in flight.
- Microsoft Store: the package carries the reserved Store name ("Akron Code App").
- Docs: the knowledge base describes the new plans and where Akron Tiny runs (on Akron's server, with a scrubbed copy of short texts).

## [1.8.49] - 2026-12-19

Five more hunt-and-fix rounds (hunts 53–57) across the app, the website, the browser extension and the phone app: about 200 fixes with tests, plus the Microsoft Store build.

- Microsoft Store: `npm run dist:store` builds the Store package (AppX, signed by the Store after certification, so no certificate of ours); a Store copy takes its updates from the Store and says so in Settings.
- Providers: an Anthropic rate limit backs off and fails over again instead of crashing the turn; Gemini cached tokens are counted once; streams that only send pings time out; a reply cut by the server is never saved as complete, and a cut reply resumes mid-word without an inserted line break.
- Agent loop: the reviewer's model no longer takes credit for the answering model; plan mode checks every path a tool accepts; compaction archives the real tool outputs and the system prompt no longer grows every step.
- Tools and sandbox: reading `/dev/zero`-style devices no longer hangs the app; Seatbelt and bwrap deny lists expand `~`, globs and symlinked paths; Linux Bash is sandboxed with bwrap when the sandbox is on; external CLIs through the bridge obey deny rules and plan mode.
- Swarm: a worker's second round keeps its first round's work; killed workers' branches are named instead of orphaned; a failed worktree never falls back to editing your checkout; a merge already in progress in your repo is left alone; routing never picks a dead account or a model the provider does not offer.
- Storage and git: chat checkpoints are fsynced before the old log is dropped; renamed files show under their new name; detached HEAD and unborn branches are labelled; zero-context patches land at the right line; created files end with a newline.
- Runtimes: a disk failure mid-download fails cleanly instead of hanging every later install; a checksum file that did not answer is retried and named; prereleases sort below their release.
- Sign-in and secrets: Cancel really stops a CLI sign-in and the pasted code reaches it; signing out of Copilot removes only Akron's own keychain items and mirrors; MCP OAuth refuses http endpoints and escapes its result page; the secret store locks across processes and tells the truth about its encryption.
- Scheduler and environments: moving a task off cron works; a time-zone change recomputes the next run; a run that could not be recorded is saved later (no double run); devcontainers are recreated when their config changes and secrets never appear in the log.
- Permissions and MCP: a relative allow rule applies only inside its project; an ask rule beats a broader auto rule; a broken settings.json is never overwritten; MCP schemas keep `$ref`/`anyOf` shapes; servers are not shared across projects with different folders or env; long HTTP tool calls get the same 5 minutes as stdio.
- Website: timing oracles closed on sign-in and code requests; IPv6 clients are limited by /64 everywhere; an unverified sign-up can no longer be overwritten; licences carry a 30-day lease with a 7-day offline grace (refunds and seat removals take effect offline too).
- The phone app: a 20 000-character message limit with a counter; no reconnect storm; the pairing secret never falls back to the URL; "Forget this computer" also forgets synced chats; a notification tapped on a cold start opens the right chat.
- Chat: attachments dropped while switching chats land in the right chat; the image hover preview closes when its image is replaced mid-stream.
- Performance budgets: the macOS CI runner gets its own documented budgets (the product budgets are judged on real Macs).
- Memory and skills: a project's saved facts stay with that project (user-wide facts are shared, nothing from another project); memory text is newest first; near-duplicates with opposite meaning are both kept; a skill's `allowed-tools` is enforced for the rest of the turn; `>-`/`|-` descriptions parse; repo packs skip oversized files and symlinks; the embedding cache is pruned.
- Browser Bot: the extension and Akron now authenticate each other (a local impostor on the bridge port gets nothing); bridge HTTP calls need the secret and pass the same checks as the tool; commands without a tab never touch your active tab; reading cookies, storage or password fields always asks; hidden form values are masked; the page can no longer forge console or network logs; extension 1.6.19.
- IDE: stopping an attached debug session detaches instead of killing your server; Python breakpoints really set (or say they did not); a long-running program no longer gets debugger text typed into it; files under `scripts/release` or `src/build` show in the tree; search columns are right with non-ASCII text; terminal and debugger text shown to the agent is scrubbed of secrets; debug IPC checks the sender.
- Approval cards: keyboard answers ignore Settings and other overlays, modifier chords, held keys and IME composition; Esc inside a question keeps your draft; a reload mid-turn keeps the reply so far; the microphone is released when voice setup fails; reused tool ids open a new card.
- Core: deep objects and camelCase keys are scrubbed from the debug log; two API keys on one gateway cool down independently; limits restore after a restart and expire without a reset time; a context-window demotion wins over a saved window; the model cache keeps only live lists; `$ARGUMENTS` with `$` characters and shell quoting are safe in commands.
- Tiny and media: local-model chats are never recorded or shared as examples; the router keeps the newer file; the media library sends thumbnails instead of whole images; a failed check on one provider does not block the model on another; SVGs render in a sandbox; provider URLs are fetched with host and size guards.
- Releases: the mirror verifies the Ed25519 signature of the checksum list, resumes broken downloads and requires every asset by exact name; the tag must match the package version; the Store build fails loudly without its identity; the test harness seals the home folder even when a shell exports `AKRON_TEST`.
- CLI runners and background servers: a normal reply that mentions a limit is not mistaken for a usage notice; `akron-bg` servers are per project, locked against double starts, verified by start time, with rotating logs; the second-opinion reviewer sees scrubbed diffs and a non-answer is reported, not counted as clean; chat exports include archived messages and hide home paths.
- Website: slow phones are dropped instead of filling memory; a forgotten relay room cannot be taken over; push registration is rate limited; shield tables are bounded; routing-key switches are audited.

## [1.8.48] - 2026-12-19

Akron Code is now fully open source in a fresh public repository, plus three hunt-and-fix rounds (hunts 50–52): about 100 fixes with tests.

- Open source: every part of the app, including the agent core, is public at github.com/faysaliteng/akron-code. The brand stays protected.
- Notebooks: a missing Python says so clearly, a kernel stops when its tab closes or after 30 minutes idle (never right after a long cell finishes), and huge or never-ending output can no longer fill memory.
- IDE: debuggers, language servers and terminals end their whole process tree; a language server can't start twice after a quick restart, and a closed terminal ends at once.
- Imports and auto-start: imports back up what they change (keeping the newest three copies) and never overwrite a broken config; background service files are escaped correctly on macOS, Linux and Windows.
- Linear automations never delete or build on uncommitted work; the run says why it needs attention.
- Settings fields keep what you typed when you close the window; the side chat, document preview and message queue are steadier.
- Account security: changing your email or turning on two-factor needs your password again; wrong tries from a signed-in browser sign out only that browser and never lock your account.
- Webmail: a message refused by every recipient stays a draft, counts are right, and attachments are only real attachments.

## [1.8.47] - 2026-12-18

Eight hunt-and-fix rounds (hunts 41–48) across the app, the website and the phone app: about 400 fixes with tests.

- Windows and Linux: tools, CLI runners and MCP servers that ship as `.cmd` files start correctly; the Linux sandbox is probed before use.
- Safer approvals: writing to your shell, git or agent config files (by the file tools or a shell command) now asks in a clear dialog, with far fewer false alarms; Stop also cancels remote and SSH tool runs.
- Sign-in and licence: a few wrong passwords can no longer lock you out (an emailed code is asked for instead); a paid licence is never dropped to Free by a secure-storage hiccup; one update checker, no repeated update notices.
- Chats: storage repairs a damaged tail, keeps new messages after a sync, and phone-synced replies update when they finish.
- Hooks and skills: frontmatter parses with Windows line endings; your own hooks keep their environment; project hooks run with a scrubbed one.
- Akron Tiny: nothing from a local-model chat goes to the Tiny server, and all text sent is scrubbed of keys, emails and paths first.
- Website and teams: secret codes are never kept in the mail log; refunds, seats and admin roles are race-safe; SSO and SCIM membership changes are enforced (removed members can't slip back in).
- The phone app: pending approvals reload after a reconnect, a repeated message is never dropped, and a tighter content policy.

## [1.8.46] - 2026-12-13

Clearer output for small and custom models, and the composer lists every model your own endpoint offers.

- Plain OpenAI-compatible models run on a compact prompt when Swarm is off, and their thinking shows in the Thought panel instead of leaking into the answer.
- A finished reply reads clean: one "Thought" line you can open, each run of tool steps on a single line, and the line's counts match the files-changed bar.
- The model picker lists every model your custom endpoint offers, not just the one you typed; the key stays in the app.
- Even, roomier spacing between the Thought and tool lines.
- Notebook and Akron Tiny timeout tests, and the language-server resolver test, are deterministic, so the release build is reliable.

## [1.8.45] - 2026-12-13

Thirty-fifth and thirty-sixth zero-if-none re-hunts: 18 reviewers; the approval gate, Linux updates, the Bash and Edit tools, web fetching, website payments, the phone app, startup recovery, language servers and provider keys came back clean; ~16 fixes with tests.

- Rewind restores files outside your project that a turn edited, even when the same turn also ran a shell command; very large files are no longer copied into checkpoints (over 50 MB is listed as skipped), and old checkpoints are pruned past 200 turns or 2 GB per chat.
- Notebooks: raw cells, pasted images and cell ids survive editing; a cell that times out is interrupted, and the kernel restarts if it is stuck.
- Helper agents: a worktree whose "has work?" check fails is kept, never deleted with its branch.
- Screenshots the agent takes are private to you, deleted after use, and an app screenshot captures only the exact window.
- Shared chat HTML files can't run script from an attachment name.
- Website: single sign-on links only finish in the browser that started them.
- Command line: `akron remote start` keeps running until you stop it, and `akron update --apply` fails when the update was not applied.
- Extensions: alarms can't fire faster than every 30 seconds, very long delays no longer fire at once, and `when` is honoured.

Thirty-seventh and thirty-eighth re-hunts (in the same release): 18 reviewers; checkpoints, screenshots, sign-in, the command line, SSH, installs and proxy settings came back clean; ~17 fixes with tests.

- Notebooks: stopping a cell keeps your variables; errors show their real message; Run All runs what you see now.
- Voice: the microphone always turns off after a double-click or closing the panel mid-prompt.
- Akron Tiny: a slow Tiny server is skipped after two timeouts and the stalled request is cancelled.
- Organization policy: blocked MCP servers and tools stay blocked through every route, and switching a connector off disconnects it.
- Organization API keys stop working when the person who made them leaves or loses admin rights.
- Artifacts the agent saves follow your write sandbox and ask in ask mode.
- Tasks: a helper agent can't take over a task another one owns, and stopping a task never stops a different agent.
- Skills you turned off can't be loaded by name.
- Code editor: Discard always asks first; Accept Hunk stages exactly that hunk; autocomplete never reads .env or other secret files, including in split and merge views.

Thirty-ninth re-hunt (in the same release): 9 reviewers; the window's access to the app, compaction, model providers, organization policy and the website's public pages came back clean; 6 fixes with tests.

- Quitting while an agent is working asks first (also from the tray with no window open); closing the last window, shutting down or logging out never waits on it. Cancelling a quit (for example at "Save changes?") no longer kills your terminals.
- Notebooks: Interrupt stops Run All, Run All stops at the first failing cell, JavaScript cells say when they can't be interrupted, and a timed-out cell keeps its output.
- Swarm: a subtask retried on another worker moves to that worker on the task board.
- Scheduled tasks: when several Akron windows or the command line start at the same moment, only one runs the schedule (a rare race let two take over an old lease).

## [1.8.44] - 2026-12-13

Thirty-third zero-if-none re-hunt: 9 reviewers (5 re-checks of round 32 plus scheduled tasks, chat storage, website API keys and HTML safety in the chat); chat storage and API keys came back clean; ~13 fixes with tests.

- Scheduled tasks set to "ask" now run read-only when nobody is there to answer, instead of making changes without asking.
- Chat: a button inside a reply can no longer pretend to be a code block's Apply button and write a file; writing outside your project or to files like package.json, .env or CI scripts now asks first.
- MCP servers: tools that only read (get, list, search…) no longer ask in ask mode; ones that change things still do, and a hook's "ask" shows one prompt, not two.
- Plan mode: a helper agent can't leave plan mode for the whole run.
- Extensions: tab events hide addresses from extensions without access; session storage is cleared on restart and managed storage is read-only; older saved extension data is moved over correctly.
- Memory: saving to project memory can't escape through a linked folder, and tells you when it saved only to your user memory.
- Windows: installing language servers in the installed app uses a real Node, not a second copy of Akron.

Thirty-fourth re-hunt (in the same release): 9 reviewers; scheduled runs, Apply buttons, project settings, the terminal and website admin came back clean; 5 fixes with tests.

- A tool call can no longer skip its approval prompt by claiming in its own arguments that it was already approved.
- Extensions: each extension's alarms are its own, and tab-closed events go only to extensions allowed to see them.
- Linux: on a .deb or .rpm install, "Install update" downloads the matching package and tells you how to install it, instead of running the new version from a temporary folder.
- Switching the app between two non-English languages now changes every label.

## [1.8.43] - 2026-12-13

Thirty-first zero-if-none re-hunt: 9 reviewers (3 re-checks of round 30 plus the code editor, voice and attachments, settings sync, push alerts, website billing and first-run setup); compaction, voice and attachments, billing and setup came back clean; ~12 fixes with tests.

- Code editor: a project's `.vscode/launch.json` that runs a pre-launch command now shows you the exact command and asks first, and is never picked automatically. Replace-all skips files that are not UTF-8 or are read-only instead of damaging them, and editor search and replace follow the same file protections as saving.
- Extensions: running scripts in a page or taking a screenshot needs that site's permission, and acts only on the tab the extension named; tab updates and messages go to the right tab.
- Push alerts: tokens and passwords in a command are hidden before an alert leaves your computer; approval codes from an alert work once and expire after 15 minutes.
- Settings sync: clearing the browser allow-list on another computer is held for your review instead of removing the limit here.
- Hooks: a permission hook that rewrites a sub-agent's command is held to that sub-agent's allowed commands; one hook failing to start no longer blocks every tool.

Thirty-second re-hunt (in the same release): 9 reviewers; push alerts, MCP servers and the website forum came back clean; ~16 fixes with tests.

- Tools from MCP servers now follow your deny rules and ask before changing things, the same as built-in tools.
- Plan mode: the browser can only look (read, snapshot, screenshot), not click or type; leaving plan mode always needs your approval; only the real plan file can be written.
- Code editor: every launch.json field that picks a program to run (Python path, runtime, debugger path, environment) is shown and confirmed first; replace-all tells you which files it skipped and why.
- Extensions: cookies need that site's permission, each extension keeps its own storage, and tab lookups work without the full "tabs" permission while hiding addresses.
- Memory: saving to project memory refuses linked folders and files and stays inside your project.
- Windows: installing language servers works when your user folder has spaces or symbols; PowerShell PATH setup handles `$` in folder names.

## [1.8.42] - 2026-12-13

Twenty-ninth and thirtieth zero-if-none re-hunts: 18 reviewers; chat storage, licensing, provider streaming, file editing, website admin and four re-checks came back clean; ~18 fixes with tests.

- Browser tool: tab numbers mean what the list shows (1 is the first tab). Before, "switch to tab 2" went to tab 3, and a wrong or missing number quietly used the current tab.
- Git: opening a project no longer runs programs named in that project's git settings; remote addresses no longer show tokens.
- Confirms: scheduled tasks that would run unattended in auto mode, installing or turning on a plugin, and changing a gateway address or key now ask you first, and only Akron's own window may make these changes. Cancelling no longer shows "turned off" or a broken token.
- Kill switch: open phone pairing links stop working at once, and no new ones can be made while it is on.
- Website: sign-up and sign-in no longer reveal whether an email has an account.
- CLI: answering an approval in the interactive `akron` no longer sends your answer to the agent as a new message; `akron review --ci` fails when no review could run.
- Hooks: a hook that blocks a tool but prints `null` (common with `jq`) now really blocks it; a hook that rewrites a sub-agent's command is held to that sub-agent's allowed commands; a very large hook timeout no longer fires at once.
- Long runs: when a long tool run is compacted, your latest request is kept in full instead of being cut to a short note.
- Extensions: `chrome.tabs.remove` closes the tab the extension named, never your current tab.
- Terminal: a slow shell start-up no longer leaves a start-up marker at the top of the first result.

## [1.8.41] - 2026-12-13

Twenty-seventh and twenty-eighth zero-if-none re-hunts: 18 reviewers; Glob/Read, the sandbox re-check, the updater and export/import came back clean; ~29 fixes with tests.

- File protection: on Windows, other spellings of a protected file (a trailing dot or space, `\\?\` paths, 8.3 short names, `:stream` names) are refused too; on macOS, accented names typed in either Unicode form are matched; a linked Akron folder no longer hides the folder-trust file.
- Web fetch: a domain on your allow-list still gets the private-address checks; only names that are local by nature (localhost, *.local) or private addresses you listed yourself skip them.
- Confirm dialogs: hidden direction and zero-width characters are removed; long commands, arguments and addresses are never cut without saying how much is left out; the server's host is shown on its own line; the most dangerous setting changes are listed first.
- Kill switch: turning it on now also stops tasks started from the phone or the remote API and closes their live streams.
- MCP: a server that restarted and forgot the session is reconnected once by itself; large error replies are read only in part.
- Sub-agents: if a SubagentStop re-run fails, the finished answer is kept; usage from every re-run is counted.
- Confirms: starting the remote host server, pointing the phone relay at a new server, and loosening a saved permission rule now each ask you first, and only Akron's own window may ask for them.
- Terminal: commands ending in `&` or a `#` comment, heredocs and trailing newlines no longer hang; a prompt or banner from your shell setup no longer appears in results; a command stuck in an open quote or a chain that keeps going after a timeout restarts the shell instead of blocking every later command.
- MCP: when a server restarts, parallel calls share one reconnect; confirm dialogs show environment values, not just names.
- Downloads site: unpublished (draft) releases and their notes cannot be downloaded by guessing the address; checksum, signature and update files are never cached for a day.

## [1.8.40] - 2026-12-13

Linux build fix. The release builds for 1.8.32 to 1.8.39 stopped at their Linux test step, so none of them were published; 1.8.40 carries all of their fixes.

- Terminal on Linux: commands run through bash (the usual Linux shell) now return their real output. Before, bash echoed each typed command back and Akron took that echo as the end of the command, so the Bash tool came back at once, showing only the command line.
- Tests: a permissions test no longer leaves the temp folder setting broken on machines that never set it.

## [1.8.39] - 2026-12-13

Twenty-sixth zero-if-none re-hunt: 9 reviewers (2 re-checks of round 25 plus Glob, Bash permission rules, write sandboxing, web fetch, sub-agents, notebooks and website billing); Bash rules and billing came back clean; ~9 fixes with tests.

- Web fetch: IPv6 addresses such as `http://[::1]/`, link-local, private and IPv4-in-IPv6 forms are refused like their IPv4 counterparts.
- File protection: on macOS and Windows, a different spelling of a protected path (`~/.SSH/id_rsa`, `~/.autobot/SECRETS.JSON`) is refused too, and folder rules (deny and allow) ignore letter case there.
- Sub-agents: a sub-agent never gets tools its parent does not have, and a definition that allows `Bash(git diff:*)` gives exactly that, not the whole shell.
- Glob: folders that are blocked from reading (~/.ssh, ~/.aws, denyRead) are not listed, and neither are links that point into them.
- Read: very large PDFs, office files, archives and databases are refused with a hint instead of freezing the app.
- Hooks: a Stop hook's "keep going" is honoured even after repeat-call nudges, and a SubagentStop hook can keep a sub-agent working, as in Claude Code.

## [1.8.38] - 2026-12-13

Twenty-fifth zero-if-none re-hunt: 9 reviewers (4 re-checks of round 24 plus MCP sign-in, hooks, file edits, search and website admin); 7 of 9 areas came back clean; 2 fixes with tests.

- Search: Grep now checks every file it matches the way Read does, so a search of your home folder can no longer show lines from ~/.ssh keys, cloud credentials or folders a policy keeps unreadable.
- Hooks: a Stop hook now follows Claude Code's rules: `decision: "block"` or exit code 2 keeps the agent working (with the hook's reason), and `continue: false` ends the turn.

## [1.8.37] - 2026-12-13

Twenty-fourth zero-if-none re-hunt: 9 reviewers (4 re-checks of round 23 plus model providers, the browser bot, memory, phone pairing and import/export); compaction, website accounts, the browser bot and phone pairing came back clean; ~8 fixes with tests.

- Provider keys: an API key taken from your environment (ANTHROPIC_API_KEY, OPENAI_API_KEY and so on) is only sent to that vendor's own servers, never to a custom gateway or proxy address.
- Memory: a damaged memory file is copied aside instead of being replaced by an empty one, and edits or deletes made while memories are being curated are no longer undone.
- Terminal: a terminal whose shell ended (or was stopped after a timeout) starts a fresh shell on the next command instead of staying broken; output from a stopped command no longer leaks into the next one.
- Automations: deleting a task while it runs no longer leaves a "failed" chat or sends a failure alert.
- Claude Code import: importing a few chats no longer reads your whole history first, and the scan no longer freezes the app.

## [1.8.36] - 2026-12-13

Twenty-third zero-if-none re-hunt: 9 reviewers (4 re-checks of round 22 plus IPC trust, compaction, scheduled tasks, the chat UI and website account security); IPC trust, worktree/crash and the chat UI came back clean; ~11 fixes with tests.

- Scheduled tasks: one long run no longer delays every other task (up to 4 run at once); deleting a task while it runs stops it.
- Compaction: every turn taken out of the working history is archived and counted, and a chat keeps getting background summaries after a compaction that did not use one.
- Agent loop: checking for real file changes after a command no longer freezes the app.
- Windows: a save is retried when antivirus or the indexer holds the file for a moment; a timed-out terminal command ends that shell instead of blocking every later command.
- Website: a password-reset link stops working after a password or email change, account closure or suspension, and a reset clears any pending email change.

## [1.8.35] - 2026-12-13

Twenty-second zero-if-none re-hunt: 9 reviewers (4 re-checks of round 21 plus the updater, terminal, attachments, settings storage and website signature checks); permissions, the updater, attachments and signature checks came back clean; 7 fixes with tests.

- Settings: a damaged settings file is copied aside every time before anything is saved over it, and nothing is saved over it if the copy cannot be made; settings and other saved files are flushed to disk so a power cut cannot leave them empty.
- Worktrees: if the check for unsaved work fails (slow disk, a held lock), removal is refused instead of going ahead.
- Agent loop: a repeating failing batch is still stopped when the test run rewrites logs or coverage files each time.
- Terminal: background commands find the bundled Node and npm like foreground ones; a timed-out terminal command is stopped and leaves no timer running.
- Website: a full crash table frees itself as old rows age out, and a person's problem report always gets in.

## [1.8.34] - 2026-12-13

Twenty-first zero-if-none re-hunt: 9 reviewers (5 re-checks of round 20 plus website routes, chat rendering and git); chat trash, MCP/key file and chat rendering came back clean; ~10 fixes with tests.

- Git: Pull, Push, Fetch, Sync and Publish no longer let a downloaded folder's own git settings run a program, and a saved sign-in is sent only to that repository's host; removing a worktree with unsaved or unpushed work is refused unless you confirm.
- Agent loop: after an edit, re-running a command that was stopped for repeating works again; a batch that repeats with edits in between is never stopped.
- Tool permissions: an allow rule for a folder no longer covers a call that also names a bare file outside it (`to: "id_rsa"`).
- Website: signing the app in survives a failure after the device was added; deleting a forum reply keeps page counts right and an emptied topic disappears; odd download links no longer error; crash reports are capped so they cannot fill the server's disk.

## [1.8.33] - 2026-12-13

Twentieth zero-if-none re-hunt: 9 reviewers (6 re-checks of round 19 plus the agent loop, chat storage and the website server); editor files, skill scrubbing and Orca/vault came back clean; ~9 fixes with tests.

- Chats: deleting an older chat from the list without opening it no longer replaces its saved history with a two-message preview; restoring it brings back every message, even after a crash.
- Agent loop: a model that keeps repeating the same failing calls in turn (A, B, A, B) or the same failing batch is stopped instead of running up to 1,000 steps; calls that make progress and status polling are never stopped.
- Tool permissions: keys like `layout` or `url` are no longer read as file paths, so path-scoped allow rules work for tools that have them; deny and ask rules also check file-like values under any other key.
- Website sign-in from the app: a link refused for the device limit or maintenance can be retried with the same link instead of starting over; a link still signs in only one device.
- MCP: an SSE server listed twice connects once; a server with both a url and a command still needs an explicit type.
- Key file: a good key moved aside is never written over a key another process placed.

## [1.8.32] - 2026-12-13

Nineteenth zero-if-none re-hunt: 9 reviewers (6 re-checks of round 18 plus MCP, updater/licence and editor files); sync, phone server and updater/licence came back clean; ~17 fixes with tests.

- MCP: scheduled and unattended runs now mark MCP tool output as untrusted, the same as chats; `streamable-http` and other remote-server spellings connect over HTTP instead of failing; long tool, prompt and resource lists are read past the first page.
- Editor files: a file-watcher error can no longer crash the app; two windows on one folder both keep live updates; renaming into a protected folder is refused; creating a file never writes through a dangling link; duplicating never overwrites.
- Tool permissions: an MCP rule with a path now checks every path-like argument (`filePath`, `destinationPath`, `cwd` ...), and an allow does not match when another argument looks like a path; `file://` paths are decoded properly.
- Saved skills: words like `task-testing-utils` are no longer mistaken for keys, and "I am Done" is no longer taken for a name.
- Key file and approvals: two processes that both find a damaged key end with one key; a stale approval lock is taken over by one waiter at a time, with no stray files.
- Plugins and vault: an Orca reinstall whose installed copy is busy stops untouched; a vault fill that failed in the browser says why and is not reported as a success.

## [1.8.31] - 2026-12-13

Eighteenth zero-if-none re-hunt: 9 reviewers (8 re-checks of round 17 plus tool permissions); 2 areas came back clean; ~14 fixes with tests.

- Tool permissions: an allow rule now matches only where a file really is, so a symlink inside the project can no longer carry an allowed edit outside it; shell output redirected through a symlink to outside the project now asks; an MCP rule with a path, such as `mcp__fs__write_file(src/**)`, now applies to that path only.
- Phone control: a client that resets right after a refused connection can no longer crash the app; an upload cut off halfway no longer leaves its request waiting forever.
- Settings sync: turning sync off during a passphrase change, or syncing during "Delete synced data", can no longer turn sync back on or upload the deleted data again; two passphrase changes at once are refused.
- Model calls: long-context errors are recognised from the error message only and only when the long-context option was sent; saved skills keep product names ("by Webpack") and hide the whole of a token ending in `=`, `.` or `-`.
- Browser vault: a fill that stops now says why.
- Plugins: an Orca reinstall copies the installed version's editor parts before anything is moved, and stops untouched if it cannot.
- Key file and approvals: a key file another process is still writing is waited for, not taken as damaged; a stale approval lock is replaced in one step, never removed first.

## [1.8.30] - 2026-12-13

Seventeenth zero-if-none re-hunt: 9 reviewers (re-checks of round 16 plus the phone control server), ~22 fixes with tests.

- Phone control: turning on the kill switch now also closes terminals that are already open; a malformed message can no longer crash the app; one message is capped at 1 MB.
- Remote (SSH) files: a delete that cannot reach the trash is refused instead of deleting for good; branch names that look like options are refused; `Key=value` lines in the SSH config are read.
- Settings sync: Apply takes exactly the changes you saw, merges into newer local settings, and a sync in progress no longer brings back what you dismissed; changing the passphrase can no longer be undone by a sync running at the same moment.
- CLI: stopping while the reply is being saved no longer stores the reply twice.
- Scheduler: a detached or dirty worktree is never reused; a reused one is moved up to the source branch first.
- Plugins: a failed Orca reinstall keeps the old version's editor parts; different ports or case-sensitive local paths are no longer the same source; a damaged clone is re-cloned.
- Model calls: one bounded retry loop handles thinking, output-cap, context and long-context errors in any order; saved skills now hide many more token formats and secret pairs.
- Browser vault: a hidden or checkbox field before the real login box is skipped, and a saved value with no field on the page is reported.
- Key file and approvals: on drives without hard links the key is created exclusively; a project-approval lock renewed at the last moment is never broken.

## [1.8.29] - 2026-12-13

Sixteenth zero-if-none re-hunt: 9 reviewers, ~45 fixes with tests.

- Security: the window can no longer read internal secrets (browser vault passwords and 2FA seeds, licence, OAuth records, provider slots); settings pulled from another computer never loosen safety silently (held under Settings sync for Apply / Keep mine); device-only settings (launch at login, keep awake, tray, downloads folder) no longer sync; an organisation can only install plugins from a remote source.
- Browser vault: values are remembered per site (filling a second site no longer un-hides the first one's password), kept while a tab is still on the site, fields are checked before a username or 2FA code is typed, promo/zip/card-code fields are never taken for a 2FA field, and bare host names are saved as https.
- Remote (SSH) files: an empty path can no longer delete the remote home; deletes go to a remote trash folder; relative paths use the project folder; renames never overwrite. A failed control-server start no longer shows as running. `cmd1 || cmd2` no longer runs in the home folder when `cd` fails; git status handles spaces, renames and subfolders; SSH `Match` blocks no longer leak into the host above; a saved remote token is never sent to a changed address.
- CLI inbox: turns sent after you delete messages in the app are no longer lost; retries survive restarts; quarantine only after 20 tries over 24 hours.
- Scheduler: pending saves are finished on stop, stale "done" claims expire, old schedule branches are reset or left alone when they hold commits, only the task's own worktrees are cleaned, and at most 8 kept worktrees per task.
- Plugins: annotated tags and short pinned commits update correctly, ssh and https addresses of the same repo count as one source, crash leftovers are restored or swept, a non-git folder is not deleted before the new clone works.
- Model calls: Claude 3.5 Sonnet no longer gets a thinking request, Vertex/Bedrock model ids get the right output cap (and the learned cap is remembered), budget and context-overflow errors are fixed the right way, and a cut-off tool call with half-written arguments is retried instead of run.
- Sync: "forget" keeps your keys when the server cannot be reached; a passphrase change saves the new passphrase before clearing the server copy; devices show a key fingerprint to compare.
- Key file and approvals: a key that exists but cannot be read is never replaced; the project-approval lock waits longer than a lock can live and never removes another process's lock; a merge that could not restore files says so first and in full.

## [1.8.28] - 2026-12-13

Fifteenth zero-if-none round: 9 reviewers (seven re-checking round 14's new code, two on areas never read: plugin install and update, and the model request layer). About 40 bugs, each fixed with a test. It also fixes the two Linux test failures that stopped 1.8.26 and 1.8.27 from publishing.

- **Saved secrets:** if the encryption key is lost, a save no longer puts the unreadable old secrets back. Two Akron processes can no longer make two different keys at once. The window can no longer change the browser vault, Google Drive or git account entries. If sync keys can't be saved, sync is turned off cleanly instead of leaving a half-registered device.
- **Plugins:** a marketplace can no longer point an install at a folder on your computer, or escape its own folder through a link. Pinned versions are honoured. A failed refresh or update no longer deletes the working copy. One source can't silently replace another source's plugin. Cleaning up one plugin no longer deletes another's skills. Double-clicking Install no longer races.
- **Model requests:** older Claude models with a smaller output limit no longer fail every message. A stalled stream can no longer run a tool with empty arguments.
- **Multi-agent merge:** links an agent retargeted stay links. Undoing a failed merge restores read-only files and your own outside links, and says when it could not.
- **Scheduled tasks:** a run is never repeated every 30 seconds while the tasks file is busy. A live run's claim can no longer go stale mid-run. Leftover work folders no longer block a task for good.
- **Command line and app:** a chat in Recently deleted no longer holds up other chats' turns. A lost or damaged slice no longer drops messages silently. One command-line session's turns always import in order.
- **Learned skills:** IP addresses after words like "server" and card numbers followed by other digits are now removed. Dotted card numbers and JCB, Diners and UnionPay cards are covered too.
- **Patches:** a big file whose backup can't be made is never changed. Moving a file onto another name of itself keeps both names, like the system's own rename.
- **Swarm:** Gemini Flash, Llama, Mistral and subscription workers are no longer charged five times over. Your own SWARM.md is kept, whatever its format.
- **Project approvals:** approvals made from the app and the command line at the same time are no longer lost.

## [1.8.27] - 2026-12-13

Fourteenth zero-if-none round: 9 reviewers (seven re-checking round 13's new code, two on areas never read: how secrets are stored, and model routing and the multi-agent swarm). About 55 bugs, each fixed with a test.

- **Saved API keys and tokens:** if the encryption key file is briefly unreadable (antivirus, backup), Akron waits and tries again instead of making a new key that would lock every saved secret away. If the key can't be written, saving fails honestly instead of pretending. If the key is truly gone, the unreadable secrets are kept in a backup file and new saves work again. The window can no longer overwrite or delete Akron's own internal secrets.
- **Tool server sign-in:** two tool servers on the same website no longer share, overwrite or sign out each other's sign-in.
- **Model routing:** Akron's local router key and your main AI key are never sent to an address that only looks local, or to another website a pool model points at. A quick reply no longer switches a local or proxy model to a different one. The AI can only lower your swarm spending limit, never raise it, and very small limits work. A resumed swarm uses the stricter of its saved and current approval mode and never another chat's settings. The autoresearch preset works in its own work folder and never resets your project.
- **Multi-agent merge:** an agent can no longer write outside your project through a link it planted. Your file permissions, executable bits and staged work are kept. The limit on work folders is enforced again.
- **Scheduled tasks:** quitting or updating Akron mid-run no longer skips that run for a day. The background service now honours the work-folder and approval settings. Editing a task no longer keeps pushing its next run later. A busy tasks file on Windows is no longer mistaken for a damaged one. Server tasks keep least privilege.
- **Command line and app:** a title or folder change made while a new command-line chat runs is kept. A chat that was deleted and later re-created accepts command-line turns again. Turns made while a chat sits in Recently deleted wait until you restore it.
- **Learned skills:** words after "by" are no longer replaced, version numbers and timestamps are kept, and skills save on drives without hard links. The model can no longer overwrite a skill you wrote.
- **Terminals:** terminals are released only after a page really reloads. The terminal's private marker stays private even with `set -a`. Very long lines no longer slow down link detection.
- **Updates and patches:** a missing `tar` on Linux reports an error instead of crashing. Very large files in a patch are backed up on disk, not in memory. A move onto a hard link rolls back correctly.

## [1.8.26] - 2026-12-12

Thirteenth zero-if-none round: 9 reviewers (six re-checking round 12's new code, three on areas never read: the self-updater and licence, scheduled runs and the multi-agent merge, learned skills and the Tiny router). About 45 bugs, each fixed with a test. The updater's signature checks and the licence gate held up: no way to install unsigned code was found.

- **Command line and app together:** a command-line run on a chat that is open in the app now adds its new messages instead of replacing the chat, so the app's own newest messages are never lost. Titles, pins and edits you make in the app while a command-line run works are kept. Chats you deleted forever stay deleted. A chat too big to save says so instead of vanishing.
- **Learned skills:** passwords, card numbers and anything Browser Bot typed are never written into learned skills or chat archives. A learned skill never overwrites one you wrote, and odd skill names can't write outside the skills folder.
- **Scheduled tasks:** a schedule can't run twice when two copies of Akron are open or after the Mac sleeps. A crash while saving can no longer erase every schedule (a backup is kept). If a task's separate work folder can't be made, the task stops instead of editing your real project. An unknown approval mode is treated as the strictest, never the loosest.
- **Multi-agent merge:** Markdown heading underlines are no longer mistaken for merge conflicts. Links, executable files, Windows line endings and missing final newlines survive the merge. A check that couldn't run says "not fully verified".
- **Tool servers:** a connector named like a built-in tool gets one fixed name, so turning it off works and reconnecting replaces it. Saved sign-ins carry over from the previous version. Same-site redirects are followed safely.
- **Terminals:** reloading a window keeps your running terminal. Windows network paths and `~/` links open the right file. The terminal's private marker no longer reaches programs your zsh or bash startup files launch.
- **Updates:** a full disk stops a download with an error instead of freezing it. On Linux, the unpacked update goes to a lasting folder and you're told to finish the install there. Old installer copies are cleaned up on the Mac.
- **Phone and patches:** the phone's anti-replay record is saved at most once a second instead of on every message. A patch that fails part-way puts every file back.
- **Settings:** "off", "no" and "disabled" switch a feature off. A refused mode no longer blocks a later, safer request without asking.
- **Website:** two teams verifying the same domain at the same moment can't both own it.

## [1.8.25] - 2026-12-12

Twelfth zero-if-none round: 9 reviewers (five re-checking round 11's new code, four on areas never read: the tool-server client and its sign-in, terminals, Git features, and the website's accounts and billing). About 40 bugs, each fixed with a test; Git features and website billing each had only one. 1.8.24 was stopped before it published because its new first-start profile copy could bring back old files, so this release also carries 1.8.24's fixes.

- **First start after updating:** the profile copy from the old "Akron Bot" folder now runs only for a fresh or interrupted copy. An install that already has its own data is left alone, so deleted files and old sign-ins never come back. Caches are skipped, and a file that can't be copied never makes it repeat.
- **Command line (`akron`):** it no longer writes the app's chat database at all. It saves its chats into a private inbox that the app imports (and shows at once), so the app and the command line can never overwrite or bring back each other's chats. `-p "-x"` takes the text as the prompt, and a flag missing its value is a clear error.
- **Browser Bot:** a script written as `x?.["click"]?.()` is no longer treated as read-only on a payment page. A redirect to a payment provider no longer drops the memory of filled values.
- **Tool servers:** sign-in tokens are kept per exact address (scheme and port), never sent over plain http to another machine, and never follow redirects. Sign-in pages must be https. Image results are marked as untrusted like text, and a server can't take the name of a built-in tool.
- **Safety settings:** feature switches sent as text (`'false'`, `0`) are checked like real ones. A project's setup script, environment or looser approval mode asks first. File names with a colon work again on Mac and Linux. Picking a mode no longer prompts at start-up.
- **Terminals:** one window can't type into another window's terminal. Printed text can no longer fake the terminal's folder or command results. A pasted resize code no longer freezes input. File links work for Windows folders.
- **Phone and remote:** remote search can't reach Akron's key store. A phone with a slow clock works after a restart. The remote off-switch turns back on. Approval codes never collide.
- **Patches:** binary files are refused instead of damaged. A failed rename puts the name back. Appending to an empty file adds no blank line.
- **Projects you clone:** Windsurf rules and project skills that link out are refused. A project cloned inside `~/.claude` or `~/.autobot` gets the strict project rules, while your own config links (dotfile managers) still work.
- **Git:** unstaging a file whose name has `*` or `[` no longer touches other files.
- **Website:** an unverified team domain claim no longer blocks the real owner. The team that proves the domain through DNS gets it.

## [1.8.24] - 2026-12-12

Eleventh zero-if-none round: 9 reviewers (five re-checking round 10's new code, four on areas never read: phone Remote Control, the `akron` command line, voice and server tasks, languages and start-up). Every area found something, about 43 bugs, each fixed with a test. 1.8.23 did not finish building (three Browser Bot tests on Linux waited on a timer that was allowed to end the process), so this release also ships 1.8.23's fixes.

- **Browser Bot, payment pages:** the check now fails closed. On a page that has card fields, a payment frame (Stripe, Adyen, Braintree, PayPal, Klarna, Square and others) or a payment-like address, every click, Enter, Space, drop-down choice and page script asks you first; only typing into fields, clicking into fields and read-only scripts go ahead. Batches are checked step by step against the page as it is at that moment, so "go to checkout, then press Pay" asks. Filled-in values are masked in every result the agent sees. A late "Yes" after the tool timed out never runs the action, and runs with no one present decline at once.
- **Safety settings:** connecting a tool server now uses the saved definition, so a copied web address can no longer start a program; "back to the old mode after planning" can't switch on bypass; emptying an allow-list asks; feature switches set to "yes" or "1" ask; more start-up and credential files (Git, SSH, npm, Docker) can't be written from the app window, including Windows path tricks. The approval mode you pick is saved as your default, so you are asked once, not in every chat after a restart.
- **Projects you clone:** more readers now refuse files that link to key files or outside the project: a skill fallback path, a `.claude` folder that is itself a link, chains of links on save, the review prompt, the project memory page, rule folders, token counting, the importer and hooks.
- **Command line (`akron`):** the default mode asks before any tool that changes things (and refuses when there is no terminal to ask in); `auto` runs the same Auto-Review as the app; `-c` continues the latest chat of this folder and keeps its history; an unknown `--resume` id is an error; the command line no longer overwrites chats you made in the app meanwhile; prompt files are private; `--flag=value`, `--` and piped input work.
- **Phone Remote Control:** a relay approval follows the "phone must have seen the whole request" rule; old messages can't be replayed after a restart; the remote off-switch also stops the phone link; the webhook route refuses large unsigned bodies; a phone message for a deleted chat no longer goes to the open chat.
- **Server tasks:** a result is not marked collected when saving it failed; a slow reply can't create a duplicate task; encrypted records check their full tag; plain-http pairing to another machine is refused.
- **Patches:** renaming a file only by its capital letters no longer deletes it on Mac and Windows; Windows line endings are kept; a removed `-- comment` line no longer cuts the rest of a change; two changes to one file in one patch both apply.
- **Attachments:** a sent screenshot no longer comes back in the next new chat; an image still loading when you switch chats stays with its own chat; transparent PNGs keep their transparency.
- **Languages and start-up:** code, terminals and paths stay left-to-right in Arabic; a file named like a built-in word no longer shows program text in other languages; a second launch exits cleanly; an interrupted first-start profile copy is finished next time; a link opened while the app starts is not lost.

## [1.8.23] - 2026-12-12

Tenth zero-if-none round: 9 reviewers, five re-checking round 9's new code and four on areas no one had read yet (markdown rendering, attachments, startup data, background processes). Every area found something, about 25 bugs in all, each fixed with a test. 1.8.22 did not finish building: on the Linux build machine, tests that run at the same time shared one test home folder and wiped each other's trust records, so this release also ships 1.8.22's fixes.

- **Browser Bot:** the final Pay / Place order step now also asks you when the agent works in your own browser through the extension, when a page can't be checked (it no longer lets the click through), and for Enter in a text box, Space on a pay button or a payment drop-down. After the vault fills in a password, every page script asks you first, an address that contains a filled value is refused, and error messages can't carry it out. Pages with words like "discard" or "scorecard" are no longer mistaken for checkout. A payment question no one answers declines after 2 minutes.
- **Projects you clone:** commands, agents, skills, settings and tool-server files in a repo's `.claude` folder that link to a key file or outside the project are not read. Instruction files saved as UTF-16 (Windows Notepad) load and save correctly; dotfile-manager links above the project work again.
- **Safety settings:** restoring a settings backup, resetting features, turning on Remote Control, a more permissive approval mode for a chat, and connecting a tool server that isn't in your saved list now ask first.
- **Plugins:** a tool server that runs the plugin's own code is switched off after any plugin update until you turn it on again (servers that only fetch a named package or connect to a URL keep running). This replaces the file hashing, so updates no longer read plugin folders at launch.
- **Attachments:** images are shrunk to at most 1568 px and lose their location data before sending; only the latest images are sent again on later turns; a large PDF no longer freezes the app; an attachment stays with the chat it was added to.
- **Agent edits:** a whitespace-tolerant edit next to brackets, commas or semicolons applies again.
- **Long chats:** when a prompt is too long for the model, the optional extras (project notes, skills list, memory) are dropped from the second retry on, so a project with a large notes file no longer runs out of retries just over the limit.
- **Smaller fixes:** the dev-server button works on Windows and reports a failure right away; long replies full of `[` or `<` no longer freeze the chat; a chat-database save on a full disk no longer leaves a partial copy behind.

## [1.8.22] - 2026-12-12

Eighth and ninth zero-if-none rounds: 18 reviewers. Six areas came back clean (swarm, external coding CLIs, model routing and cost, SSH saves after the round 8 fixes, deep links and startup, artifact windows and previews); the rest found about 27 bugs, all fixed with tests. 1.8.21 did not finish building (the personal-data check mistook the SSH extension name `posix-rename@openssh.com` for an e-mail address), so this release also ships 1.8.21's fixes.

- **Projects you clone:** a repo's `AGENTS.md` or `CLAUDE.md` that is a link to a key file (for example `~/.ssh/id_rsa`) or to a folder outside the project is no longer read, so it can't send that file to the model. A huge or binary instruction file no longer freezes the app.
- **Browser Bot:** a password or code the vault filled in is hidden from anything the agent reads back with page JavaScript, in the app and through the browser extension. On a checkout page the final Pay / Place order click, Enter in the card form, or a script submit now stops and asks you; it runs only after you answer "Yes, pay now". Other checkout steps (address, shipping) work as before.
- **Plugins:** when a plugin's automatic update changes the command a tool server you enabled runs, or the files that command runs, the server is switched off until you turn it on again, and the plugin list says why. A marketplace can no longer replace or update a different plugin that has the same name.
- **Safety settings:** turning off the sandbox, a more permissive approval mode, new allow rules, removing block/ask rules, auto-approving agent tools, turning off auto-review, leaving local-only mode, or a custom rule that runs commands without asking now shows a native confirmation. Akron's window can no longer write shell start-up files, login items, Git hooks or Akron's own config, and can no longer choose which settings file a permission rule goes into. The project-trust confirmation shows every command on one clean line and approves only the items it showed.
- **Agent edits:** a whitespace-tolerant edit can no longer land in the middle of a word, keeps Python indentation correct, and no longer turns a mostly-LF file with blank lines into CRLF. Write tells the model when it kept Windows line endings or a byte-order mark. Reading `Foo.js` and then writing `foo.js` works on Mac and Windows; two files that differ only in case on a case-sensitive disk are kept apart.
- **Terminal:** program output can no longer break out of the block that marks it as untrusted in the agent's context.
- **SSH and server tasks:** saving over SSH to a server without atomic rename no longer loses the file when the rename fails, keeps links as links, and keeps a UTF-8 byte-order mark. A server task's result is no longer lost when the server's clock is behind.
- **Smaller fixes:** a code span inside a forum link label shows as code instead of "0"; output from an external coding CLI can no longer grow memory without limit.

## [1.8.21] - 2026-12-12

Seventh zero-if-none round: 9 reviewers. Four re-checked round 6's new code; five read the agent's file tools, swarm workers, chat storage and the website's org and admin pages for the first time. All 9 found bugs, about 26 in total. Every fix has a test. 1.8.20 did not finish building (a test file had an e-mail-like string), so this release also ships its fixes.

- **Chats:** opening Akron or a new window no longer replaces a full chat with the short copy kept when storage was full; the one-time import really runs once. An older or shorter copy (another window, a server task, a re-import) can no longer overwrite a newer chat, and pin/archive sync state is kept.
- **Agent file tools:** a link in the project that points at a protected Akron file that doesn't exist yet can no longer be used to create it. A whitespace-tolerant edit keeps the file's indentation and doesn't add a blank line. Write keeps Windows line endings and the BOM. A wrong edit on a 50 MB file no longer freezes the app. Write refuses to replace an existing file the agent never read.
- **Swarm:** a resumed or failed worker keeps the branch with its work instead of deleting it. A slow spare worktree is cleaned up. A kept sub-agent lane gives back its port and databases.
- **Editor:** confirming "changed on disk, overwrite?" no longer saves over a read-only file; read-only files get their own question. A full disk no longer leaves a half-written file. SSH saves are atomic, and a file that only had its time changed is no longer reported as changed.
- **Cloned projects:** worktree setup commands like `npm run setup`, `./setup.sh` or `make setup` ask again when the script, Makefile or package.json scripts change. Git config comments ending in `\`, setting names containing `=`, and helpers in your own included config files are handled.
- **Approval rules:** abbreviated and bundled git options (`--exe`, `-ix`, `-qu`), `git clone -c`, `git config` writes that install a program, `archive --exec`, and more program settings are checked. A huge cmd command no longer slows decisions.
- **Scheduled tasks:** `*/2` in the day fields follows standard cron, the 30-minute Lord Howe DST change no longer skips a day, and a saved schedule that is no longer valid says so instead of silently never running.
- **Licence:** a valid server-signed device id is adopted only when the computer lost its own.
- **Website:** signing in through SSO or SCIM to an account someone pre-registered with your e-mail now removes their password and 2FA and signs them out. The device limit can no longer be passed by signing in on two devices at the same moment.

## [1.8.20] - 2026-12-12

Sixth zero-if-none round: 9 reviewers, 5 of them on areas never reviewed before (sign-in and licensing, the phone remote, hooks and scheduling, website billing, and a re-check of round 5's new code). All 9 found bugs, about 25 in total, fewer and smaller than before. Every fix has a test.

- **Sign-in screen:** "Create an account", "Forgot password?", Privacy, Terms and the browser (SSO) sign-in link work again while signed out. A code comment had switched them off.
- **Licence:** a damaged `account.json` no longer gives the computer a new identity and signs a paying user out for good. The bad file is kept aside, and the device id has its own file.
- **Cloned projects:** worktree setup scripts (`.akron/worktree.json`, `.superset`, `.cursor/worktrees.json`) need "Allow for this folder" and run without Akron's keys in their environment. A repository's own `core.sshCommand`, `credential.helper`, gpg program, editor, remote upload-pack, submodule `update=!cmd` and trailer commands no longer run when Akron uses git, and a same-line `[include] path =` can no longer hide a filter. Your own global credential helper and ssh settings still work.
- **Approval rules:** PowerShell `( … )`, `$( … )` and `@( … )` sub-expressions, cmd `if`/`for`/`else` bodies, and git `-c` program settings, `rebase -x`, `bisect run`, `submodule foreach` and `--upload-pack` are all checked.
- **Phone remote:** Allow on the phone only works when the phone was shown the whole command; a long one says "Open Akron on the computer to allow it". The phone's file access can't reach Akron's key files.
- **Editor:** a file that grew past the size limit is no longer blanked in its tab and saved over. Read-only files ask before saving, hard links stay linked, and the file mode is kept. Saves over SSH check for outside changes and refuse to re-encode non-UTF-8 files.
- **Stop and compaction:** finished HTTP tool calls no longer get cancel messages on Stop. A compaction that overlaps a rewind or edit is dropped instead of losing a message.
- **Hooks:** a prompt hook that can't run says so, and blocks the tool when it's marked fail-closed. Approving or revoking hooks, or switching folders mid-chat, takes effect at once.
- **Scheduled tasks:** cron `0-7`, `1-7`, `5-7`, `MON-SUN` and `?` work. Impossible dates like Feb 30 no longer loop, DST edges fire once, and a task's time zone is used for daily, weekday, weekly and hourly schedules.
- **Updates:** installing never forces past running chats without your yes. On Linux, the new AppImage starts only after the old one has quit.
- **Browser bot:** "please solve the CAPTCHA" pages and pages that ask for the code just sent to you hand over to you again.
- **Website:** one free trial per mailbox, kept when the account is deleted and shared by `+tag` and Gmail-dot aliases.

## [1.8.19] - 2026-12-12

Releases 1.8.12 to 1.8.18 did not finish building: the release machine runs Linux, where three tests failed. This release ships all of their fixes.

- **Search without ripgrep:** when ripgrep isn't installed, a bad search pattern now returns grep's error instead of "no matches", and patterns use the same regex flavour as ripgrep.
- **Tests:** the HTML-to-text speed limit fits slower machines (it still catches the old minutes-long case), and the stream-stall test no longer ends early on Linux.

## [1.8.18] - 2026-12-12

Fifth zero-if-none round: 9 reviewers, five of them on areas never reviewed before. Every area still had real bugs, most of them smaller. About 40 fixes, each with a test.

- **Rewind:** no longer writes through a link the agent put in place of a file, keeps Windows line endings and LFS files byte for byte, keeps edits to skip-worktree and assume-unchanged files, and never treats a git timeout as "nothing changed".
- **Code editor:** saving a file that changed on disk asks first (also in folders like `dist` or `build` and on remote hosts), Latin-1 and UTF-16 files are saved back in their own encoding, saves are atomic, and a case-only rename works.
- **Model replies:** an "overloaded" error sent as a normal response now retries instead of showing an empty reply, and a reply cut off mid-stream continues instead of being saved as finished (a half-written tool call is never run).
- **Stop:** cancels MCP tool calls on the server; a full disk while saving a big tool output no longer ends the turn; a message sent while the chat is compacting is queued instead of erased.
- **Cloned projects:** a dev container needs one "Allow for this folder" for its whole setup (host variables, Dockerfile, compose files and build context included); a project's own language-server binaries, TypeScript and Python environments need their own approval; every Akron git call ignores the repository's filter, merge and diff programs.
- **Approval rules:** PowerShell `-ec`, `iex`, `Start-Process`, script blocks, cmd `^` escapes, `call`, `start`, `%COMSPEC%`, `wsl` and git aliases are checked; command names match in any case on macOS and Windows; PowerShell aliases (`ri`, `del`, `iwr`…) are covered by rules for the full name and the other way round.
- **Chat rendering:** math displays correctly again (rendered after the safety pass), markdown artifacts get the click-to-load image button, SVG and diagram previews can't load remote addresses.
- **Private data:** crash logs and tool-server configs moved out of the shared temp folder (owner-only, scrubbed, size-capped, removed after use); session logs are scrubbed, mask typed passwords and card numbers, and are deleted with the chat; exports are scrubbed.
- **Updates:** installing waits for running chats (or asks), the Mac swap waits for the old app to exit, and a blocked Windows installer no longer leaves you with no app.

## [1.8.17] - 2026-12-12

Fourth zero-if-none round: 9 reviewers, four of them on areas never reviewed before. Every area still had real bugs. About 35 fixes, each with a test.

- **Your work is safe:** rewind no longer deletes files the agent only moved or files over 2 MB, and it restores uncommitted edits. Edits in a subfolder, or to files with spaces or accents in their names, are now backed up. Typing a file name into the branch box no longer throws away that file's changes.
- **Opening a cloned project:** `AGENTS.md`/`CLAUDE.md` imports and project slash commands can no longer read files outside the project (like `~/.ssh`). A dev container's host command, privileged mode, extra mounts, run arguments or compose files wait for "Allow for this folder". Language servers from the project's own `node_modules` start only in a trusted folder. Akron's own git calls never run a repository's fsmonitor, diff drivers or textconv programs.
- **Chat rendering:** slides can't run script, remote images in replies wait for a click (so a reply can't leak data through an image address), model-written CSS can't hide or cover the Allow card, and previews can't fake app notices.
- **In-app browser:** websites no longer get camera, microphone, location or clipboard access without asking. An `akron://open` link asks before opening a folder, and a broken link no longer throws.
- **Approval rules:** deny rules can't be skipped through `parallel`, `strace`, `chroot`, `pkexec` and other wrappers, through `trap`, or on Windows through `cmd /c`, `powershell -Command` or `-EncodedCommand`. Windows command names match in any case.
- **Browser Bot:** card forms aren't mistaken for two-factor checks, fields like "passport" are no longer hidden, a month that doesn't match is reported instead of picking the first option, and typing into rich-text fields works.
- **Web fetching:** a crafted page can no longer freeze the app, slow large pages keep what arrived, `<pre>` code keeps its indentation, and pressing Deny on a sign-in page ends it at once.
- **Parallel agents:** projects without pytest or jest are no longer marked failed (shown as "not verified"), two runs no longer share a Redis or Postgres database, and background commands no longer report finishing twice.
- **Website:** deleting the last owner's account closes the org and revokes its invites, a hidden review stays hidden after delete and re-post, and settings sync no longer loses an update when two machines save at once.

## [1.8.16] - 2026-12-12

Third zero-if-none round: 9 reviewers; every area still had real bugs, fewer and mostly smaller than round 2. About 45 fixes, each with a test.

- **Approval rules:** a cloned project's own `.claude/settings.json` could pre-approve every command (`Bash(*)`); its allow rules and default mode now need "Allow for this folder" (its deny and ask rules always apply). Heredocs no longer hide commands or make `git commit` messages ask; `>|`, `$HOME/...` redirects, links and `~/` rules are caught; a shell fed from stdin asks.
- **Sandbox:** sandboxed commands can no longer write Akron's trust, hooks, MCP, plugin or settings files (or Claude's); symlinked project folders get the same protection. The agent's own Write tool can't change the folder-trust record.
- **Browser Bot:** typed passwords and card numbers are no longer echoed back to the model, card and code fields are hidden in page reads (even after a show-password toggle), typing works in React and Vue fields, a blocked site can't be reached through `example.com.`, and "protected by reCAPTCHA" or a page mentioning two-factor no longer stops the run.
- **Other coding tools:** a message starting with `-` is no longer taken as a command option; non-English chats are measured correctly, so compaction comes on time; a repeated "continue" is kept.
- **Web and tool servers:** WebFetch reads the page's real character set, keeps line breaks, has a hard deadline and stops with Stop; MCP calls no longer hang on servers that keep the stream open or accept a reply meant for another call; sign-in callbacks ignore stray local requests.
- **Chats and parallel agents:** sync no longer stalls when 500+ chats changed at the same moment; the swarm cost meter counts the right figure; a test run with huge output or tests that couldn't run no longer passes verification; lanes give their Redis database back.
- **Background and scheduled work:** quitting stops background commands for real, non-English output isn't garbled, a task you disabled during another run doesn't fire; notebooks with an unknown cell id or a BOM are handled.
- **Phone sign-in:** no more waiting five minutes after a restart or a dropped request.
- **Website:** deleting an account no longer leaves an org without a working owner; AWS Cognito works for single sign-on; the sign-in provider check can't be tricked by DNS changes; a held coupon order isn't re-checked every minute; an owner's admin invite stays admin after an ownership transfer.

## [1.8.15] - 2026-12-12

Second zero-if-none re-hunt: 9 reviewers on areas not re-checked before. Every area had real bugs; about 40 fixes, each with a test.

- **Browser Bot (owner rule):** may type the emails, passwords and card details you give it; a checkout page no longer stops the run, only the final Place order / Pay click asks first.
- **Saved logins:** the vault fills only the site the open tab is really on (never a page address a caller claims), fills all fields in one step that rechecks the site, puts passwords only in password fields, and hides filled values from the model's page reads.
- **Sandbox:** Akron's own key files are unreadable to sandboxed commands; "strict" also hides SSH, cloud and browser credentials; a home folder can no longer be the writable root; shell start-up files and LaunchAgents are write-protected; a missing sandbox says so (strict refuses to run); `.git` can't be renamed to plant hooks.
- **Approval rules:** comments with quotes, very deep nesting, `case`, functions, `alias`, `coproc`, `flock`, `watch`, `su -c`, `script`, `env -S` and `git -C/-c` no longer slip past deny rules; a crash in the check asks instead of allowing; "Allow for this folder" approves only what the card showed.
- **Chats and settings:** two chats saved at the same moment no longer lose one; sync no longer brings back deleted chats; long chats sync completely; a busy or damaged settings file is never replaced with defaults (a damaged one is kept as `.corrupt-…`).
- **Phone remote:** a link can no longer silently re-pair your phone to another computer (it asks after unlock); relayed messages can't be replayed; the sign-in pairing code can't be forced by anyone in between (keys are committed first; computers need 1.8.15); the link no longer dies after Reset pairing; no doubled messages after re-pairing.
- **Website:** only the owner can set up single sign-on, SCIM and admins (an admin could take over the owner's account); single-use coupons can't be used twice; seat changes start a fresh period; the sign-in provider check can't reach private addresses. These went live on akroncode.dev at once.
- **Also:** a browser (SSO) sign-in works before a license exists; a trial license carries the trial's end date; a detached worktree with commits isn't removed silently; a renamed file from a parallel agent no longer leaves the old copy; MCP tools never get unparsed arguments.

## [1.8.14] - 2026-12-12

Re-hunt of the riskiest areas, with reviewers allowed to report zero: 9 reviewers, 29 real findings, all fixed with tests. The tool bridge and lane proxy came back clean, and app window trust had only one (git).

- **Opening a project:** a folder's own `.mcp.json` servers and `.claude/settings.json` hooks no longer start by themselves; a card lists exactly what would run and asks "Allow for this folder" (a changed command asks again). A project can't pick an environment variable to send to its own server, and MCP servers no longer inherit every key in the app's environment.
- **Approval rules:** `(rm x)`, `bash -c "rm x"`, `eval`, `xargs`, `find -exec`, `sudo -u`, `timeout`, `env -u`, `r""m`, `$(echo rm)` and similar now hit deny/ask rules; a command whose name is only known at run time asks; an allow rule no longer covers `> ~/.bashrc`-style writes.
- **Website:** an encoded address (`/%61dmin/…`) got past the admin gate (deployed the fix at once); changing the account email now signs out other sessions and devices and asks for the 2FA code.
- **Local servers:** the bot bridge needs its token and refuses web pages; browser-bridge replies only count from the socket that was asked, and only the shipped extension may connect; the GitHub webhook sends its token only to api.github.com; a malformed address no longer hangs the remote server.
- **Keys:** a saved key follows its provider's real address, not just its name; Anthropic/Gemini keys are not resent on a redirect to another host; the log scrubber catches keys in escaped JSON; look-alike local-router addresses get no token.
- **Agent tools:** Bash output keeps characters split between chunks; NotebookEdit no longer overwrites the first cell when the cell id is missing; the window's git calls are limited to read-only commands with repo programs switched off.
- **Updates and CLIs:** a failed reinstall puts the old CLI back; a failed macOS update reopens the old app and cleans its temp copy; a download must end on an allowed host; ad-hoc signed binaries are refused; Grok must carry X.AI's signature on macOS.

## [1.8.13] - 2026-12-12

Bug hunt, 100 rounds: 20 reviewers looked for 5 bugs each; about 95 fixes, each with a test.

- **Security:** web pages can no longer use the local browser bridge (port 8766), the extension host or the local free router (any site could drive the extension's tools or spend your keys); the free router no longer forwards its own token upstream; the Google Drive token goes only to Google; a Veo download sends the key only to Google's own host; the local-router key is only given to real local addresses; `TaskOutput` reads only task files; a plugin repo's symlinks can't copy files from outside it; renderer plugin installs can't choose folders or set commands; slide bodies can't run scripts with the artifact bridge; `printToPdf` runs without scripts or network; the agent browser can only control its own webviews and URL rules match the exact host; Paradev status no longer returns the raw key; `~/.codex/config.toml` can't pollute objects; open-app on Windows and Linux no longer runs shell text.
- **Website:** a stranger who signed up first with your email no longer keeps a password on your account; desktop device tokens die on password reset, password change and suspend; parallel code guesses can't pass the 5-try limit; wrong 2FA codes in the desktop sign-in now lock the account.
- **Chat and settings:** Enter while typing Japanese/Chinese/Korean no longer sends; pasting cells with text keeps the text; another frame can't overwrite a saved artifact; the API key field is masked; settings fields no longer lose letters while saving; two runs ending together both get their cards; search highlight turns off.
- **Remote and tools:** SSH branch list, `~` folders, killed commands, idle disconnects mid-command and unsafe edits of non-UTF-8 files fixed; Windows typing/clipboard keep non-ASCII text; Linux F-keys and nested macOS menus work; worktree enter/exit report the truth; Search stops on huge folders; a broken `mcp.json` or `plugins.json` is never overwritten.
- **Code index and IDE:** quotes, regexes and Rust lifetimes no longer break symbol ranges; multi-line Python signatures; real `.gitignore` matching; long minified files are split instead of cut; the dense pass no longer freezes on big repos; failed LSP/debugger starts no longer leave stray processes.
- **Models and media:** Codex app-server ignores a late compaction "turn completed"; Duet review keeps the reviewer's fix and drops rejected findings; failed OpenRouter loads retry; media deadlines abort the late job; subtitles keep audio and speed; Tiny sharing stops when turned off; docs re-index keeps the old index when offline and follows robots.txt redirects; runtime rollback goes to the next older version.

## [1.8.12] - 2026-12-12

Bug hunt, 50 rounds: 10 reviewers looked for 5 bugs each; 51 fixes, each with a test.

- **Security:** the agent's approval rules could be slipped past (`git status && rm -rf ~` under an "auto" rule, `$'…'` quoting hiding a `;`, `/bin/rm`, `FOO=1 rm`, `then rm`; `src/../../etc/hosts` matching `src/**`; `config.js` matching `webconfig.js`). The Grep tool's fallback no longer runs through a shell. The window's git call no longer uses a shell. Saved provider keys and the phone relay token are only sent to the address they were saved for (relay needs `wss://`). Agent-made pages no longer get clipboard and other permissions. OAuth tokens for connectors are no longer written into the CLI's temporary config file.
- **Agent tools:** `$name` in file names (Remix routes) is kept; Latin-1 files are refused instead of damaged; one CRLF line no longer turns new text into CRLF; notebooks stay valid; a bad Grep pattern shows the real error.
- **Models:** a changed API key or Copilot token no longer reuses the old CLI process; split UTF-8 characters in CLI output no longer become "�"; "proof-of-concept" no longer sends coding turns to the largest model; image and long-context turns keep their model; ChatGPT and Antigravity quick replies use models those accounts have; disabled image providers are skipped.
- **Connections:** a dropped or reset stream is now an error that fails over (it was an empty answer); gateways that start with a keep-alive comment stream again; the last streamed line is no longer lost; a stalled stream frees its connection; MCP tokens refresh after expiry and on a 401, two refreshes no longer collide, and a server's ping is no longer taken as a tool reply.
- **Long chats:** the summary no longer claims turns it never read; compaction keeps the step that just ran; the "compacted to" number is the new size; a continued long reply no longer leaves a stray "[continue]" in history.
- **Git, sync, schedules, updates:** a branch named `-f` is refused (it threw away unsaved work); discarding `app/[id]/page.tsx` no longer touches other files; accented file names show in Review; pinning or archiving a chat syncs; a failed scheduled task waits 1/5/15 minutes before retrying (it re-ran every 30 s); an update download stops with an error on a full disk (it hung); a failed app swap on macOS puts the old app back; `akron update --apply` checks versions like the app; an `akron://` link opens a window when none is open.

## [1.8.11] - 2026-12-12

Twenty bugs found and fixed in a bug hunt (each with a test).

- **Security:** a saved OpenRouter, DeepSeek or Z.ai key went only to an address *containing* that name (e.g. `openrouter.ai.example.net`); now only to the provider's own host. Dev container logs no longer show `-e TOKEN=value` values.
- **Swarm:** a worker's merge no longer overwrites your own uncommitted edits; Windows line endings no longer turn every merge into a conflict; file names with accents are no longer dropped; a conflicted file over 60,000 characters is left for you instead of coming back cut short.
- **Tests after a change:** related tests really run in the installed app (they reported "pass" without running).
- **Terminal:** a big paste no longer freezes a macOS/Linux terminal; cancelling a test run stops the whole test process tree; an idle terminal no longer shows as "running"; a remote terminal that cannot start says why instead of leaving a dead tab.
- **Sync:** turning sync off or changing the passphrase during a sync now sticks; the newer theme/font wins (an unrelated save no longer makes an older one win); a first chat sync sends every chat, not just the newest 500; collecting server results no longer undoes an automation you just pushed.
- **Dev containers:** create-time commands no longer run again on the first reuse; an already-running compose container does not run its start command again; Windows commands with quotes reach cmd.exe intact.
- **Pull requests:** a review with only file comments posts them instead of failing on GitHub.
- **Tools bridge:** non-English text in large tool calls is no longer garbled.

## [1.8.10] - 2026-12-12

- **Windows: your dev servers show in the status bar even after a slow start.** If the one small PowerShell lookup timed out, every listening program was remembered as unknown until it stopped; now a failed lookup is simply tried again a minute later.
- **A failed step is visible without opening the group.** The closed "Ran 3 commands" line now says "1 failed" when a step inside it failed (declined or blocked steps keep their own label).

## [1.8.9] - 2026-12-12

Carries 1.8.8 (its build was stopped to add two fixes from a review).

- **A question first, then "fix it", works on every provider.** The look-only setup no longer tells the model to never change files: Codex and OpenCode keep a chat's first instructions, so a later change request in the same chat would have been refused.
- **The clean-up of old downloads never touches one still running** (a slow 600 MB download can take over an hour).

## [1.8.8] - 2026-12-12 (not released: see 1.8.9)

- **"Update all agent CLIs" works on Windows.** Windows refused to move a freshly downloaded CLI into place while antivirus was still scanning it ("EPERM: operation not permitted, rename"), so Grok failed every time and half-finished downloads piled up. Akron now waits and retries, then copies the folder if it has to, and clears old leftovers at start-up.
- **The updates list refreshes itself.** When Akron updated a CLI in the background, the list kept offering the same update until you checked again. It now refreshes as soon as an update finishes. A click on Update while that CLI is already updating waits for it instead of failing, and the list shows progress ("claude-code: downloading 40%").
- **Kimi Code updates again on Windows.** Its version was read from an address in its output ("127.0.0"), so Akron thought it was newer than any release. Versions are never read from an address now, and an install recorded wrongly reads as its real version.
- **Fewer tokens on Claude Code turns that run commands.** One command's output is capped at 12,000 characters (one `ls -la` of 280 files was 13.3K tokens, re-sent with every later step; now 1.5K). A first message that only asks to look ("list the files…", "where is X?") gets a read-only setup: 3.2K fewer tokens on every step.
- **Settings search finds "Boxed Tool Cards".**

## [1.8.7] - 2026-12-12

Carries 1.8.5 and 1.8.6 (their builds were stopped to ship everything together).

- **3.4 times fewer tokens on short requests through Claude Code.** Short, simple requests now get Akron's lean instructions and only the coding tools, as ordinary coding requests already did. Measured with the same question on the real Claude Code CLI: 24,898 input tokens before, 7,408 after, same answer.
- **All-day coding on a 1 million-token context.** Opus 5.5, Fable 5.2 and Sonnet 5.5 run with their 1,000,000-token window (checked with Akron's bundled Claude Code). Auto-compact now runs at 60% full (it was 80% in Akron's own loop and 70% inside Claude Code and Codex). A background summary starts at 50%, so compaction is instant, and every compacted turn stays saved word for word for the agent to read back.

## [1.8.6] - 2026-12-12 (not released: see 1.8.7)

- **Windows: no more PowerShell every minute.** The status bar's port list started PowerShell each minute and listed every process through Windows' WMI service, which loads the PC. It now reads ports with the built-in `netstat`, and uses PowerShell only once for a new server process (asking about that process alone). The Doctor's leftover-process check runs at most every 10 minutes, and its Stop button always re-checks first.

## [1.8.5] - 2026-12-12 (not released: see 1.8.6)

- **Plain answers, like the Claude and Codex apps.** No more boxes around every step: the answer is plain text, each run of tool steps is one quiet line ("Ran 3 commands ›") that opens on click, live progress is a line instead of a panel, and the summary and next-prompt ideas are plain text under the answer. The list of changed files keeps a thin outline. Your theme and background are unchanged. Settings › Appearance › "Boxed Tool Cards" brings the old look back.
- Release publishing sends the upload again after a network drop.

## [1.8.4] - 2026-12-11

The remaining plan features, finished and tested.

- **Community.** akroncode.dev/community is Akron's own forum (help, ideas, show & tell, plugins, bugs, announcements) with reports and moderation, plus a beta-tester program (testers-only category, feedback form). In the app: Help › Community… and "Join the beta" next to the update channel.
- **Notepads.** Project and global markdown notes in the sidebar; attach one to a message with `@notepad:<name>`; the agent can read them (read-only).
- **BugBot with no open port.** Pull-request reviews now arrive through akroncode.dev: your own webhook URL and secret, GitHub's signature checked twice, repeats refused, an encrypted 24-hour queue while Akron is closed. The review still runs on your computer.
- **PR loop, tested on real GitHub:** a new review comment now holds auto-merge until the agent answers it; checks that never ran (CI billing, no runner) are no longer sent to the agent; auto-merge merges only the commit it saw pass.
- **Team admin, tested end to end** (SAML with Okta/Entra-style sign-in, SCIM as Okta and Entra send it, org policy in the app): browser sign-in for organisations that require single sign-on; the org's provider and tool policy now also covers ghost text, Cmd-K, helper calls and subscription CLIs; people deactivated in the identity provider can no longer come back through SSO; SCIM DELETE answers 404; sign-in started from an Okta/Entra tile restarts cleanly; Copy buttons on the SAML and SCIM page.
- **Website for 1.8:** new numbers (memory, first answer, start-up), token comparison, the 1.8 features, a "coming from Cursor, Windsurf or Claude Code?" section, and the header's Docs link opens the docs site.
- The last flat-grey surfaces wear the carbon finish (model family headers, the Accounts key button, pasted-code answers).

## [1.8.3] - 2026-12-11

1.8.2's build stopped on three tests that fail only on Linux; this release carries all of 1.8.2 with them fixed.

- **VS Code import on every platform.** The importer looked for VS Code's settings in this computer's place even when asked about another platform.
- **Phone app build:** two builds running at once no longer delete each other's files.

## [1.8.2] - 2026-12-11 (not released: see 1.8.3)

A test round of every 1.8.1 feature, the bugs it found fixed, and a much lighter app.

- **About 40% less memory.** After a chat turn Akron uses about 650 MB instead of 1.1 GB: the code editor and mind map load only when you open them, replies stream without rebuilding the whole message, document libraries load on first use, and the reverse-engineering tools start only when a turn asks for them. Start-up is faster too (first paint 734 ms, was 1038 ms).
- **Window errors reach crash reports** (only when you turned them on), scrubbed and rate-limited like the rest, and a crash inside the window shows a recovery card instead of a blank screen.
- **Dev containers, fully.** Every lifecycle command, devcontainer features (verified downloads, cached, offline copies in Local-only mode), `remoteEnv` that reads the container's own environment, and the image's PATH kept for every command. Pick a dev container or a WSL distro per chat from the environment picker.
- **Settings sync:** a QR code for the sync invitation, a clear prompt when the passphrase was changed on another computer, and "Delete synced data" now really stops the other computers from uploading again.
- **Slack slash commands** answer in the channel; Slack mentions sent while Akron was closed are no longer lost; a Linear issue assigned twice links the existing pull request instead of failing.
- **@docs** carries on after a quit, and nested rule folders (`packages/web/.cursor/rules`) apply to their own files. VS Code `-command` removals in imported keybindings now remove Akron's shortcut, and `files.exclude` also hides files from project search.
- **Security fixes from the test round:** a symlink inside a project can no longer attach a folder outside it to @folders; @docs refuses cloud-metadata addresses and hosts that switch to private addresses; terminal Cmd-K no longer sends keys or passwords from your command line to the model, warns before destructive commands, and strips control characters from the suggestion; the window can no longer read stored media or router keys; a typed Orchestrator key no longer stays whole in window memory after saving.
- **Fixes:** Resume on a swarm whose chat was deleted, rejection reports staying under their hourly limit across restarts, a keyboard-unreachable link now flagged by the accessibility check.

## [1.8.1] - 2026-12-11

Everything left on the plans, then a test round of every 1.8.0 feature (with the bugs it found fixed).

- **Mention more with @.** Folders, git changes, commits and branches, past chats, the web (searched before the model answers), indexed documentation sites (@docs) and project rules. Akron attaches a capped summary of each. Add a docs site from "+ Add docs" or Settings; Akron indexes it on your computer and follows the site's robots.txt.
- **Project rules apply by themselves.** Rules in `.cursor/rules` (and Akron's own `.akron/rules`) are attached when the files they cover come up, instead of being imported once.
- **Cmd/Ctrl-K in the terminal.** Say what you want in plain English: Akron writes the command for your shell and types it in for you to check, never running it.
- **Your shortcuts, your way.** Change every keyboard shortcut in Settings › Shortcuts, or bring yours over from VS Code. The VS Code import now also copies your theme, cursor, rulers, auto save, excludes and terminal settings.
- **Dev containers and WSL.** A project can open in its dev container (Docker or Podman) or, on Windows, in a WSL distro; the agent and the terminals run inside.
- **Settings sync** (you turn it on): settings, shortcuts, skills and commands stay the same on every computer, encrypted with your own passphrase so the server only ever holds ciphertext.
- **Provider keys never reach the app window.** It only ever sees "••••abcd"; the main process looks up the real key when one is needed, and the old copy kept in the window's storage is moved out and deleted.
- **Slack and Linear.** Slack webhook automations reply in the thread and answer "@Akron do X" mentions. Assign a Linear issue to Akron and it works on it in the linked repo, comments its progress and opens a pull request.
- **More in 1.8.1:** resuming a stopped swarm after a restart answers in its own chat with the chat's tools; CyberHunt can use Akron's tools under the usual permission prompts; synced chats can be read in the phone app; Settings › Harness › Coding checks switches related tests and relevant code on or off; unhandled errors can be sent as opt-in crash reports too.
- **Keyboard and screen reader.** Every button, menu and dialog can be reached and closed with keys, focus returns where it was, and replies are read aloud in whole sentences. Every panel shows the same clear "nothing here yet", "something went wrong — Retry" and "loading" states. A check in the test suite keeps it that way.
- **The carbon finish everywhere.** Settings fields and dropdowns, Your server, your organisation's settings, Network & Privacy, Give Feedback, the Team & Routing board, the IDE terminal tabs and debugger, pull-request review, ratings, badges and the message-box chips now match, in dark and light.
- **Fixed by the 1.8.0 test round:**
  - A test run cut off by its time limit no longer counts as a pass; secret files (.npmrc, keys, .ssh) never reach the relevant-code block.
  - A Swarm worker change that could not be merged is now told to you, with its branch, instead of showing "done".
  - The built-in Node debugger stops pausing on a cleared breakpoint, and shows the right stack and local variables.
  - Akron Server: the default port is 9478 again (it changed after every restart), refused tools show in the task log, a restart marks running tasks "interrupted" (not "cancelled"), "every N minutes" automations no longer run twice when the Mac hands over to the server, and the newest chat title wins in sync.
  - Privacy: more secret shapes are scrubbed from logs and reports (`export OPENAI_API_KEY=…`, `x-api-key:`, `--token`), plan mode also blocks connector tools that change things, Remote Control off and the model-list refresh honour their Network & Privacy switches, organisation policy also covers project `.mcp.json` servers, Auto routing and Akron's hosted models, and slow project tool servers get time to start instead of being skipped for the session.
  - A masked key sent back from the window keeps the stored key.
  - Website: SCIM errors come back in SCIM's format, long shared-item names are no longer skipped, a stable release marked as a test build no longer hides the previous stable one, and a SAML sign-in response only works in the browser that started it.

## [1.8.0] - 2026-12-11

The 10/10 roadmap release: everything on the roadmap that needs no paid account was built.

- **The first chat after a start answers much sooner.** It waited 13–27 seconds for every tool server to start, one after another, before the model was even asked. Servers now start side by side, the security-research tools (REA) start in the background unless you asked for them, and a reply waits at most 8 seconds.
- **Computer Use drives macOS through a small native helper.** Typing works on any keyboard layout, and clicking a control by name presses it through Accessibility (also on Windows and Linux) before falling back to a pixel click. Every click, typed text and key is checked for a visible change, retried once, and reported plainly when nothing happened. Controls deep in large windows are now reachable, and a 50-task desktop benchmark measures success and speed.
- **Coding turns run the tests they touched.** After a coding turn, the tests related to the changed files run and their result is in the "Verified" notice. The code index stays current as you edit, answers callers, callees, references and importers, and gives each coding turn the most relevant code to start from. Models that fail checks or get their turns undone rank lower in automatic model choice, and every Akron tool now reaches Claude Code, Codex, Antigravity and OpenCode.
- **Swarm merges, budgets and resumes.** Workers that edit the same file are merged automatically (a real 3-way merge, then one checked fix-up by the Supervisor's model). Stop or resume any single worker from the Team & Routing board, resume a stopped swarm later (even after a restart), and set a dollar limit per run. Each worker's changes are checked before it counts as done.
- **IDE.** Terminals keep running after Akron quits and come back with their output (you can turn this off), and tabs can be coloured. The agent can drive the debugger and see what runs in your terminals. Review other people's pull requests inside Akron; the test runner supports node:test and mocha; more language servers ship with the app, and the large native ones install with one click on first use.
- **Your own Akron Server.** Run Akron headless on any VPS with the Docker image, pair it in Settings › Environments › Your server, and hand it a chat with the server button: it keeps working with the lid closed and the result lands back in the chat. Keys go to the server sealed to its own key, automations you push run there while the Mac is off (never twice), and opt-in chat sync between your devices is end-to-end encrypted.
- **Teams and enterprise.** Organisations can sign in with SAML, provision people with SCIM, set app policies Akron Code enforces ("Blocked by your organisation's policy"), share skills, plugins and automations with every member, choose a data region, or self-host the server. New: Akron CyberHunt, a security-research model only for verified cybersecurity companies.
- **Your phone knows when Akron is done.** Akron Remote now notifies your phone when Akron finishes or needs your answer, even with the app closed; the notification says only that, and the chat stays end-to-end encrypted. Plugin marketplaces show star ratings and reviews you can add when signed in, and akroncode.dev has a docs section with a menu, search, troubleshooting and a plugin authoring guide.
- **Crash reports you choose to send.** Off by default; when on, only the error type, stack, app version and OS are sent. Help › Report a Problem asks before sending, shows exactly what goes, and gives you a reference. Network & Privacy lists and can switch off Remote Control, push alerts, light-installer downloads and the crash collector.
- **Keys out of settings files.** Provider API keys, push-alert tokens and the phone pairing secret move once, automatically, into Akron's encrypted secret store. Logs and reports strip many more key formats, plan mode refuses every change outright, and one security contact is published at akroncode.dev/.well-known/security.txt.
- **Beta channel fixed.** Publishing a test release no longer removes the stable release from akroncode.dev.
- **Checked on every build.** Start-up time, time to the first word, memory, scrolling smoothness and installer size each have a limit (`npm run perf:budgets`). The test robot now runs on Windows and Linux too, and builds are ready for real signing (macOS notarization, Windows signing, GPG-signed Linux .deb/.rpm with apt and rpm repositories), each switched on by adding its certificate.

## [1.7.85] - 2026-12-09

- **Thinking no longer runs out the clock on providers that cut replies.** A model thinks before it writes, so on a gateway that ends every reply after about 60 seconds a big request with High thinking was cut three times before a word appeared. On such a provider thinking is now capped at Low, and a reply cut before anything was written is retried with thinking off, so the model starts writing in time.
- **No more endless "Waiting to retry".** When the retries for a cut-off reply are used up, the turn now ends with a plain message saying what happened, instead of retrying as a "transient connection issue" for minutes.

## [1.7.84] - 2026-12-09

- **A short nudge keeps the work going.** "??", "retry", "go on" or "status?" later in a chat was treated as a new quick question with no tools, so after a cut-off build the model said it had no file or shell access and offered a script to paste. A bare nudge now continues the earlier request with all its tools, planned like that request (a build gets a coding model).
- **The progress card ticks off steps the model forgets to.** When a model writes a checklist and never updates it, a step that names files is marked done once those files are written, so the card no longer says 0/11 while the work is nearly finished.

## [1.7.83] - 2026-12-09

- **Replies a provider cuts off now carry on.** Some third-party gateways end every reply after a fixed time (one Claude gateway stops each reply at about 60 seconds, however much is still coming), so a real project failed with "terminated". Akron now keeps what was already written, retries on the same model and continues from where it stopped (up to 3 times), and remembers that provider's limit. From then on it asks the model to work in steps short enough to finish in time (one file per step, big files built in parts), so long tasks still get done. The chat says when this happens.

## [1.7.82] - 2026-12-09

- **Less disk used by the AI tools.** Each tool (Claude Code, Codex, Gemini, Kimi and the rest) keeps the version you use plus the one before it, so you can go back after a bad update. On Windows the old copies often could not be deleted while a tool was running, and Akron never tried again, so they piled up (4.4 GB on one PC). Akron now retries, cleans up at every start, and drops the previous version once the new one has worked for 7 days.
- **Codex outside Akron is left alone.** Akron used to add itself to your global Codex settings, so Codex run on its own tried to reach Akron and failed when Akron was closed. Codex inside Akron gets Akron's tools for each turn without that entry, so Akron no longer writes it and removes the one it added before.

## [1.7.81] - 2026-12-09

- **The window no longer jumps up by itself on Windows.** Every 10 minutes Akron checks whether Kimi is signed in. On Windows that check started a whole second copy of Akron, which then brought the open window to the front and took the keyboard away from what you were typing. The check now runs on the Node.js that ships with Akron, and a stray launch like that can never bring the window forward again. Opening Akron from the Start menu, the taskbar or a link still shows the window as before.
- **Old update files are cleaned up.** Downloaded installers for older versions (about 3 GB on one PC) were kept for ever. They are now deleted once a newer update is downloaded and checked, and at startup. The installer of the version you run is kept so the next update downloads only what changed.

## [1.7.80] - 2026-12-09

- **One row per CLI account.** Settings → Models & Accounts showed Claude twice ("Claude · max (you)" and a red "Claude CLI · session expired"): both were the same official Claude CLI. A status check that could not read the account name had saved a second, nameless row. Now a CLI signed in as one account shows one row, and the stale extra is removed (Cursor and Copilot had the same).
- **New providers show up at once.** A custom provider added while Akron is open now appears in the chat's model picker the next time it opens (and on Refresh), instead of after a restart.

## [1.7.78] - 2026-12-09

- **Akron Tiny now runs on Akron's server.**
  - **Nothing to download.** Your computer no longer downloads the 1.56 GB model or installs a runtime, and saves about 2 GB of memory while chatting. The old model files are removed on their own.
  - **Same free replies.** Small talk and the recap under each reply still cost you no tokens.
  - **One shared router.** The model that picks the right plan for each request is now trained once, from the examples people choose to share. Every app downloads the latest version.
  - **Fallbacks when it is off.** Settings → Permissions & Privacy lists the connection and can turn it off. Signed out, offline or switched off: small talk gets the built-in reply and your selected model writes the recap.
  - **Kept safe every day.** What Tiny has learned is copied to akroncode.dev once a day (the newest 30 copies are kept), so a new Tiny machine starts from the latest copy.

## [1.7.77] - 2026-12-09

- **Smoother on Windows.** Measured in a Windows 11 PC (a virtual one), the window froze for 1 to 2 seconds at a time after launch:
  - Finding Node.js for the reverse-engineering tools stopped the whole window while Node answered. It now runs in the background.
  - Agent CLI updates, unpacking and installs now run at lower priority than the window, so typing, scrolling and moving the window come first.
- **Plain look when there is no graphics card to help.** On a PC or virtual machine that draws the window without the GPU, glows, shimmering text, pulsing shadows, blur and the striped carbon texture are turned off, because the processor would redraw them on every frame. Spinners and working dots still move, so nothing looks stuck.
- A single graphics-driver hiccup no longer leaves Akron in slow software drawing for ever: it tries the GPU again after an update or after 3 days.
- The debug log now names any slow process start or blocking call on the main thread, with the line that made it, so the next freeze can be found at once.

## [1.7.76] - 2026-12-07

- **Gemini CLI and Kimi Code CLI update on Windows.** After a download, Akron starts the new CLI to check it works. On Windows these two printed only a Node.js deprecation warning instead of their version, so every update was rejected ("the new … binary does not run") although the CLI started fine. Akron now ignores Node's warnings, and a checksum-verified CLI that starts cleanly is accepted at the version that was downloaded.
- A CLI that is newer than the latest release is no longer offered as an "update" (that would have been a downgrade).

## [1.7.75] - 2026-12-07

- **"Update all agent CLIs" really updates on Windows.** An update wrote down the new version and then switched a Windows folder link to it; when that switch failed, Akron kept running the old copy and still said "done". Akron now runs the version the update recorded. And if any CLI does not update, the Updates panel names it and says why, instead of "done".

## [1.7.74] - 2026-12-07

- Same app as 1.7.73 (scrolling stays put, "update?" answered at once, waits named). The 1.7.73 release build stopped on a timing-sensitive test; the test now waits for what it checks instead of a fixed delay.

## [1.7.73] - 2026-12-07

- A note or an "update?" you send while scrolled up brings you down to the answer.

## [1.7.72] - 2026-12-07

- **Scrolling up stays where you put it.** While Akron worked, every live update (a new step, the line under a quiet command every 3 seconds, an instant answer) pulled the chat back to the bottom. Now the chat stays where you scrolled, "Jump to live" brings you back, and a message you send takes you to the end. In Swarm, the team board no longer scrolls the whole chat when a post arrives.
- A status question sent with a plain Enter ("update?") is answered without saying the agent will read it later, because it never goes to the agent. Found in the hand test of 1.7.71; 1.7.71 is not published on its own, and this release carries all of it.

## [1.7.71] - 2026-12-07

- **"update?" works with a plain Enter too.** While Akron works, a status question (update, status, progress, how long, are you stuck, "?") sent with Enter is answered at once and is not queued as a new task. Any other message sent with Enter gets an instant answer too: what is running now, and that the message is queued and starts when the job ends (Cmd/Ctrl+Enter tells the agent now instead).
- **Waits are named, never a bare "Thinking…".** When a provider rate-limits or has a short outage, the activity line says "Waiting to retry… rate limited — retrying in 8s" and counts down; when the conversation is compacted it says "Compacting…". This covers Akron's own models and Claude Code.
- The instant answer names the right moment the agent reads your note even before its first step.

## [1.7.70] - 2026-12-07

- **Every message you send while Akron works gets an answer at once, whatever model or mode you use.** Claude Code, Codex, Antigravity, Cursor and OpenCode get a whole job as one step, so they read a mid-work message only when the job ends. Akron's own models read it at their next step. Swarm and the orchestrator answered nothing in between. Now Akron replies to every message straight away, with no model and no tokens:
  - what is running and for how long, and what is growing, with the real command (not just "Bash");
  - in Swarm, what each team member is doing;
  - the agent's latest sentence and how many steps are done;
  - when the agent itself will read your message (at its next step, or when the job ends; press Stop to make it answer now).

## [1.7.69] - 2026-12-07

- **You can follow every step while Akron works, as in the Claude app.** A long step used to show only "Running tool… 7m 4s", and a whole turn folded into one "Ran 13 commands" line.
  - Before each step the agent writes one short sentence saying what it is doing and what the last step showed, and each step's commands fold into their own "Ran 5 commands" line under it, so the turn reads as a running story.
  - A step in progress names itself ("Running npm test…") in its folded line and in the status at the top.
  - A command that prints nothing for a while (a model download, a quiet build) gets a live line under it: how long since its last output, which folder or file named in the command is growing and how fast (for example "models/Qwen4-35B 4.20 GB, +31.0 MB/s"), and, in Akron's own agent, how much CPU it uses. This works in chats run by Claude Code, Codex, Antigravity, OpenCode and Cursor too.
  - The whole command is shown, not cut at 70 characters.
  - Progress bars from pip, Hugging Face, curl or npm show as one updating line, as in a terminal.
- **A message you send while the agent works gets an answer at once.** A note sent mid-turn is read at the agent's next step, so during one long step (a two-hour download) "what is the update?" got no reply at all. Now, when one step has run for more than 20 seconds, Akron answers right away from what it sees: the step, how long it has run, what is growing and how fast, how many steps are done, and that the agent reads your note when the step ends (or press Stop). No model is asked, so it costs no tokens.

(1.7.67 and 1.7.68 were tagged but never released: each was replaced while building by what the owner asked for next.)

## [1.7.66] - 2026-12-07

- **Switching between Agent and IDE is instant.** Each switch used to close one whole view and build the other from scratch (the editor, the file tree, git, the terminal and the whole chat). On Windows that froze the window for one to two seconds ("Not Responding") in a long chat. Both views now stay open once you have used them, and the hidden one does no work until you come back. Your editor tabs, terminal and scroll position stay as you left them.

## [1.7.65] - 2026-12-06

- **The Environment panel no longer shows an "Akron Desktop VM" row in every chat.** It appears only in a chat whose agent is driving an Akron Desktop VM.

## [1.7.64] - 2026-12-06

- **Akron Tiny works from the moment Akron starts.** Akron told Tiny where Node is only when Settings › Akron Tiny was opened, so after every start each Tiny reply failed silently and your selected model answered small talk and wrote the reply summaries, using tokens. Tiny now finds Node itself on first use.
- **A Tiny reply shows 0 tokens.** The token meter estimated about 150 tokens for a reply made on your computer.
- **Tiny no longer introduces itself when you ask "how are you?".** Its "I'm Akron Code, this reply came from Akron Tiny" line is given only when you ask who it is or which model it is.
- **"Hi" or "thanks" later in a chat costs nothing.** Only a chat's first message was treated as small talk, so a "hi" in a chat with history went to the chat's own model with its whole session (27,600 tokens on Claude Sonnet). Now small talk anywhere in a chat is answered by Akron Tiny when it is installed (it sees the last few messages), otherwise, or when Tiny fails, by Akron's built-in reply, both with zero tokens. Small talk that needs a model ("how are you?") goes to the cheapest fast model with a short prompt, no tools and only the last few messages: about 250 tokens. Under Auto, Akron no longer asks a model to classify "hi" in a long coding chat or lifts it to the coding tier. A bare "ok", "sure" or "yes" after Akron offers something still means "go ahead" and does the work.

(1.7.63 was tagged but never released: the fixes above were found in its test rounds.)

## [1.7.62] - 2026-12-06

- **A new version opens straight away, also with chats in Documents.** A one-time repair at startup looked at every chat's folder, and a chat kept in ~/Documents made macOS ask for Documents access before the window could appear. That repair now looks only inside Akron's own projects folder; macOS asks only when you open such a chat.

## [1.7.61] - 2026-12-06

- **A new version opens straight away.** After an update, Akron waited with no window until macOS's "would like to access files in your Documents folder" was answered: at every start the Browser Bot looked at its old copy in ~/Documents, and a check there holds the app until macOS gets an answer. On macOS nothing at startup touches Documents or Downloads now; the old Documents copy of the Browser Bot is still kept up to date, in the background, and refusing only skips it.

## [1.7.60] - 2026-12-05

- **No more black window on a new version's first start.** One old secret still sealed with the macOS keychain made Akron ask the keychain on its main thread, so the whole app waited (black window) while macOS's password prompt was open. Akron no longer reads the keychain on its main thread or lets Chromium use it; an old record is moved in the background, and refusing the prompt only leaves that one secret locked.
- **Only one Akron Code in Spotlight.** A build made on this Mac now sits in a folder Spotlight skips, so it no longer shows up next to the installed app.

## [1.7.59] - 2026-12-05

- 1.7.58 was never released: its release build stopped on Akron's own privacy check (a home-folder path in a note). 1.7.59 is that release with the note fixed.

- **Continue in chat (agent terminal).** After working in an agent's own terminal (Claude Code or Codex), "Continue in chat" in the terminal bar brings the turns you typed there, with the tools the agent ran, into the chat, tagged "From the … terminal". The chat's next reply continues that same session, so the agent still knows what it did. A second click brings only what is new; if nothing was typed yet it says so.
- **Low-resource notice on a fresh install.** The "This computer is below Akron Code's minimum…" notice is no longer lost when the sign-in screen is still showing: it appears once you are signed in.
- **The chat stays at the newest message.** After a reply that also auto-compacted earlier messages, the chat could stop scrolling part-way and stay in the middle of the conversation. If you were following the chat, it now settles at the newest message; if you had scrolled up to read, it leaves you there.
- **Pick best models states who ranks.** It said Akron ranks the models through akroncode.dev on every plan; that ranking comes with Pro. The card now says so, and that other plans use your own DeepSeek key or Akron's built-in ranking.
- **OpenCode works without signing in.** OpenCode runs its own free models and any provider set in its config file with no stored credential; Akron now treats it as ready when it lists models, instead of showing Sign in and a placeholder row. Sync CLIs also reads OpenCode's model list afresh, so a model you just added shows at once.
- **OpenCode costs what OpenCode says.** A turn on a free OpenCode model, or one OpenCode has no price for, showed a made-up cost (≈ $32.87 for a local test model). Akron now uses the cost OpenCode reports for each turn, $0 included, in the Last run panel, the token chip and Usage.
- **A used-up free allowance says so.** When a model's usage limit is reached (OpenCode's free models: "Free usage limit reached"), the error now reads "The usage limit for this model was reached", not "The provider is rate limiting this key" (there is no key, and waiting a minute will not help).
- **A chat's terminal opens the chat's own agent.** The terminal beside an OpenCode chat opened Claude Code (the default agent); it now opens the agent the chat runs on, then the default agent.
- **An agent's terminal says Ready.** Once its screen is drawn and waiting for you, the status reads Ready instead of staying on Starting.
- **Skills from the open skills CLI are found everywhere.** A skill added with `npx skills add … -g` (vercel-labs/skills, skills.sh) for any agent Akron runs (its folders under ~/.config/agents, ~/.config/opencode, ~/.cursor, ~/.gemini, ~/.copilot, as well as ~/.agents and ~/.claude) is now an Akron skill too, symlinks included. The `find-skills` skill lets any agent search skills.sh and offer to install one when a task needs it.

## [1.7.57] - 2026-12-05

- Two merges started together (a double click on Merge, or two chats on worktrees of one repository) now always run in the order they were asked for: the first merges, the second says it is up to date. Before, the second could run first (seen on the v1.7.56 release runner, which failed on it).
- The branch chip beside the chat folder now appears when the folder becomes a git repository after the chat opened (for example the agent ran `git init`): it reads the worktrees again when a turn ends and when the window gets focus (46k hand round 1 on 1.7.56).

## [1.7.56] - 2026-12-05
- A Claude (or other CLI) sign-in no longer starts when Akron's home folder has no macOS login keychain (a test copy): before, macOS showed "Keychain Not Found … Reset To Defaults" boxes and the sign-in failed with "Couldn't save your login"; now the sign-in window says why and points to your normal Akron Code or an API key.
- "Make default" and the "Free models" label work when the free router is reached at 127.0.0.1:3001 or :31415, not only localhost:3001 (item 62).
- Dragging the sidebar past the window's left edge stops at the 240 px minimum instead of jumping to the 256 px default (item 67).
- Cursor, Windsurf and VS Code MCP settings with comments or trailing commas import; commas inside quoted values are kept (item 46h).
- A double click on a worktree's Merge no longer leaves merged files staged as deleted: the second merge waits and answers "up to date" (item 46k).
- Website tour: the arrow keys move from the focused tab, not the one the tour advanced to (item 51).

## [1.7.55] - 2026-12-05
- `akron -p --model auto` (and `--model orchestrator`) start from a signed-in account like `--mode auto` instead of failing with "No signed-in OAuth account…" on a fresh data folder; a named model no account lists (an alias like `opus`, a newer `gemini-…` id) runs on the signed-in account of its own family.
- A CLI child (Claude Code, Codex, Antigravity…) killed by a signal or exiting non-zero before its result / end-of-turn event now fails the turn with "The <CLI> process stopped before finishing (signal X)", in the app and in `akron -p` (it ended `ok: true` with a mid-work last message); a CLI that fails before doing anything still fails over as before.
- `akron -p` saves the conversation (the question and its id) when the turn starts, and on Ctrl+C / SIGTERM saves the reply so far and its tool calls marked as interrupted before exiting, so `--continue` / `--resume` pick up a stopped run.
- Cache-write tokens are summed per model call on Claude-route turns and kept in the turn usage (`cache_creation_input_tokens`), so long runs no longer report 0 cache writes and usage history prices them at the write rate.
- The tool bridge that `akron -p` starts no longer offers verify_ui or the in-app `browser_*` tools (they need the Akron app window and only failed in the CLI); a direct call answers that it needs the Akron app window.
- Swarm run records, workflows and PICKER.md follow AUTOBOT_HOME like every other data file; a test or demo copy (or `akron -p` with its own home) wrote them into the real ~/.autobot.
- A CLI warm-up (`grok --version`, also kimi and gemini) whose spawn fails no longer crashes `akron -p` or the app with an unhandled 'error' event (found when an image run ended in ENOENT after the image was made).
- `akron -p`: Akron's own tools (image and video generation, image editing, memory, Automations, verify_ui…) now reach Claude Code, Codex and Antigravity runs. The CLI starts its own tool bridge for the run (never as the primary copy, no computer control) and stops it after; before, a request for an image found no image tool (item 74d showcase run).
- `akron -p --json`: one record per tool call (each was listed twice, the second stuck at "running"), with the call's full arguments; `mutatedFiles` counts changes when the end event has no name; `toolCount` is the calls made (`toolsOffered` is the tools offered); `response` is the final answer, not the progress text before the last tool; debug logs carry the real version instead of 1.6.0 (items 74d–74g showcase runs).

## [1.7.54] - 2026-12-05
- Usage history names an MCP server the way Settings › MCP Connectors does ("stub-46g", not its internal id "stub_46g") (46g round 1 on 1.7.54).
- An MCP server over HTTP or SSE that cannot be reached no longer stays listed as connected with 0 tools, and a retry no longer adds a second row (46g on 1.7.54).
- find_mcp_tools finds a server by the name the user knows ("fs-demo" finds `fs_demo`), and a server filter that names no connected server searches them all. ToolSearch, which never searches MCP tools, now says to use find_mcp_tools when nothing matches (46g round 8 on 1.7.54).
- **Names from the window or the agent can no longer reach files outside their folder (security audit, 5 Dec).** A chat id of `..` would have made emptying the trash delete the whole Akron data folder; it is now refused, and every delete checks the folder is the chat's own. The same guard now covers the session logs (whose pruning could have removed the audit logs), Workflow run ids, Google Drive local saves, runtime rollback, checkpoints, skill loading, chart files and IDE extension imports. Shared checks live in `electron/safe-path.js`, with 15 tests in `test/path-traversal.test.js`.
- MCP servers connected without an id are named after themselves ("fs-demo" -> `fs_demo`) instead of a counter id ("srv3"), so find_mcp_tools by server, the Usage page's By MCP server and permission rules use the server's own name (46g round 8 on 1.7.53).
- A second automatic compaction merges the earlier digest instead of quoting it with its header; long items are cut at a word boundary (46g, 1.7.53).
- Dev: the mock model server can load skills ("use skill a, b") and call MCP tools ("call mcp <server> <tool>", through find_mcp_tools) for hand tests of the Usage page.
- **A double click on Import Selected keeps the first result (item 46h rounds on 1.7.53).** 1.7.53 ignored a press while an import ran, but the import is quick: when the second press came it had finished, its rescan had ticked every row again, and the second import replaced "Added 2" with "Added 0, skipped 22". Rows that were just imported now stay unticked after that rescan (they are up to date), so the second press has nothing to do; Rescan still ticks everything.
- **A notebook name can no longer reach files outside the notebooks folder (security, item 46e rounds on 1.7.53).** The name was joined into a file path as given, so a notebook called "../mcp", from the Notebooks page or from an agent's NotebookEdit call with a name and cells, wrote Akron's own mcp.json (the list of MCP servers it starts) without the write sandbox seeing it, and Delete could remove any .json file in Akron's data folder the same way. A name is now a plain file name: no leading dot, no / or \\; anything else is refused with that reason, and the agent gets an error. Delete also asks first and moves the notebook to the Trash; before, one click removed the file for good.
- **"+ Add Manual" clears the Memory page's last message (item 46e rounds on 1.7.53).** After Clear Manual, adding two notes left "Hand-added notes cleared." above them. The line now goes when a note is added.
- **Settings search finds a section by any of its words, in any order (item 46g rounds on 1.7.52).** "OpenAI-compatible" found nothing, although Models & Accounts is where such an endpoint is added, and "openai compatible" or "base url" did not work either. Every typed word now has to appear in a section's name, keywords or line, and a hyphen counts as a space; Models & Accounts also lists "OpenAI-compatible", "custom endpoint", "base URL", LM Studio and vLLM.

## [1.7.53] - 2026-12-05
- **The Memory page's area pills show only that area (item 46e rounds on 1.7.52).** Picking "lessons" still listed every saved note, for example one about the project's architecture, because the pills sorted only curated facts. Under a pill the page now shows that area's facts and says how many saved notes are listed under All Areas. A project file under 1 KB also shows its size in bytes, not "1 KB", and the AGENTS.md page no longer counts the final newline as a line.
- **Escape closes Settings (item 46e rounds on 1.7.52).** Only Done or Back closed it. Escape now does too, unless a dialog above Settings, a pop-up inside it, or a text editor with your draft is using the key.
- **Buttons that do nothing yet look disabled (item 46e rounds on 1.7.52).** In Settings › Memory & Notebooks, Notebooks Save and Delete with no notebook open, and "Back up & reset" when the reset would change nothing, were disabled but looked like every other button. They now show dimmed.
- **A note or name asked for from inside Settings now shows (item 46e rounds on 1.7.52).** Settings › Memory & Notebooks › "+ Add Manual" opened its text box behind the Settings page, so nothing seemed to happen and the window stopped answering until Escape. The text box now opens above every other window layer.
- **A double click on Import Selected imports once (item 46h rounds on 1.7.52).** The second press ran a second import, and the page then showed "Added 0" in place of what the first press had added. A press while an import runs is ignored.
- **Import & Migrate says up front that ~/.claude/CLAUDE.md needs no import (item 46h rounds on 1.7.52).** The row was ticked like the others although importing it does nothing (Akron already reads that file in every chat), and the result named an internal file, "CLAUDE.global.md". The row now says so before anything is imported, starts unticked, and the result names ~/.claude/CLAUDE.md.
- **Import & Migrate leaves out MCP servers from Cursor and Claude Code that can never start (item 46h rounds on 1.7.52).** An entry with no command and no address in ~/.cursor/mcp.json or ~/.claude.json was copied into Akron's MCP list as written; Codex and Windsurf entries were already checked. All four now go through the same check, and the row says which entries were left out and why ("points at Akron itself", "no command or address"). Entries that work are still kept exactly as written.
- **Rescan in Import & Migrate clears the last import's result (item 46h rounds on 1.7.52).** The "Added 1, skipped 12" summary stayed on the page after Rescan, under a list that had changed, so it read as if it described the new list. Rescan now removes it; an import still shows its own result.
- **A Browser Bot folder that misses a file is written again.** Since 1.7.52 the folder counts as up to date when its version and package match, so it is not rewritten at every check; a folder missing a file (a copy cut short, a file deleted by hand) then stayed broken, and the extension loaded without its desktop link. Every bundled file is now checked too (about 1 ms). Found by the first public CI run on Linux.

## [1.7.52] - 2026-12-05
- **Requests in other languages are read by the dispatcher too (item 60 rounds).** Its rules read only English, so "Zbuduj kompletny sklep internetowy …" (Polish) and "Erstelle eine komplette Buchungsplattform mit …" (German) went to a fast model, not even a coding one. Builds in German, Spanish, French, Polish, Arabic, Bengali, Hindi and Chinese are now recognized like English ones: a complete or complex app, shop or platform goes to a Supervisor and a team with Swarm on, a simple build to one coding model, and a "how do I build …" question stays with one model. Other text that may be work (long, or in a script the rules cannot read) gets a coding model at least, and Akron Tiny cannot lower it; a short greeting or question in any language may still use a fast model.
- **More ways of asking for a complex build reach a Supervisor and a team with Swarm on (item 60 rounds on 1.7.52).** "I want a full e-commerce website", "I need a complete booking system" (which even went to a fast model), "Generate / set up / put together / spin up / bootstrap a complete …", and builds naming a library such as "a complete Next.js app" stayed with one model. They now go to a team; a question such as "How do I build a full-stack app with Next.js?" stays with one model. The plan line also no longer names the model twice ("One coding model: a demanding task: one strong model." now reads "One coding model: a demanding task.").
- **An automation's "finished" phone alert quotes its own answer, not a sub-agent's, and never sends a full folder path (item 46f rounds on 1.7.52).** An automation that started a sub-agent sent "Sub-agent (mock) here: … report.Done (mock model)…" because the sub-agent's words were added to the run's answer (also in the saved run); and a reply naming "/Users/someone/project/src/app.js" sent that whole path to the push service. The run's answer now leaves sub-agents' words out, and the alert line keeps only the file name ("app.js").
- **The Browser Bot status no longer rebuilds the extension package each time it is asked (item 70).** Every check (at each start and on the settings page) zipped and signed the whole extension again, about 350 ms of a frozen window; it is now built only when the extension folder is written or the file is missing (an up-to-date check takes about 1 ms).
- **No more one-second freeze a minute after start (item 70).** The start-up clean-up looked for Akron's old worker worktrees by reading the whole temp folder at once (38,000 entries on a test Mac): the window stopped for 0.8–1.5 s after every start, and again before each new worker. It now reads the folder a little at a time in the background (the longest pause measured fell from 1,473 ms to 2 ms).
- The Ruflo study (docs/teardown/ruflo/STUDY.md) no longer says Akron lacks a SubagentStop hook: it has fired since the typed sub-agents (11 hook events), so only SessionEnd is left to add; a test keeps the study's claims about Akron's files and hook events true.
- **Helper calls on a Gemini (Antigravity) account use the small model again, and a page check through a subscription is counted.** Commit text, PR summaries, suggestions, memory notes, the scheduler's check and verify_ui kept running on the chat's own Gemini Pro, Carbon or Orchestrator model, because "gemini" contains "mini" and was taken for a small model; they now use Gemini Neon Low first, with the chat model as the fallback. A verify_ui check through a subscription CLI now appears in the side-call meter (/usage) like every other side call.
- **A small update that falls back to the full download closes the answer it gave up on.** When a server or proxy sent the whole installer (or another range) to a part request, the update stopped using parts but left that answer open, half-read, beside the full download. It is now closed at once.
- **Free and local models cost $0 everywhere (item 61).** A model running on this computer, such as the free model router, was priced like a top model in the token chip, the Environment panel, Usage history and the Swarm cards; it now shows $0. The free router also has an offline end-to-end test, and `scripts/dev/free-llm-check.mjs` checks your own router provider by provider.
- **Make any model your default (item 62).** The model menu has Make default; new chats start with the default agent and model once you have chosen one (Settings → General can keep the last chat's model instead), and skipping the setup tells you what new chats will use.
- **The agent terminal continues your chat (item 63).** Opening the terminal for Claude Code, Codex or OpenCode resumes the session the chat used (New session starts fresh), takes the task you typed, titles the tab from it, and shows Working, Needs you, Done or Exited with a notification.
- **The sidebar edge answers Home, End and Esc (item 67),** and keeps its width when you let go of the mouse outside the window.
- **An automation's "finished" phone alert quotes its answer, not its progress note (item 46f hand round).** An automation that ran a 32-second command sent "finished in 53s. Waiting for sleep 32 to finish." — the line written before the command. The alert now takes its line from the text written after the last tool call (the answer), and the saved run output is unchanged.
- **A demo or test copy keeps its global instructions in its own data folder (item 46h hand round).** Akron's global AGENTS.md followed the home folder, not the copy's data folder, so a copy started with its own data folder read the normal copy's ~/.autobot/AGENTS.md as memory, and its Import & Migrate wrote imported Codex and Windsurf rules into it. It now lives in the copy's own data folder.
- **Usage history counts MCP servers and skills used by Antigravity and Codex turns (item 46g hand round).** An Antigravity automation that called Akron's memory and Skill tools was saved with no MCP server and no skill: Antigravity reports such a call as `call_mcp_tool` with the server and tool in its arguments, and Codex's exec mode dropped the server name. Both are now read as `mcp__<server>__<tool>`, and Akron's Skill tool reached through its tool server counts as a skill.
- **An automation runs on the account model you picked for it (item 46f/46g hand round).** The Automations page saves a signed-in account's model as `account:<provider>:<account>::<model>`, but the runner only understood a provider name without a colon, so the choice was dropped and the run used the default model (asked Gemini 3.8 Flash, ran Gemini 4 Neon). Both the run and its attention check now read it.
- **Usage history shows usage by skill (item 46g hand round).** The item asks for a breakdown by model, skill, sub-agent and MCP server, and every saved record already noted the skill a run loaded, but Settings › Usage history had no skill table, so a skill's tokens could not be seen. It now has "By skill": the runs that used each skill, their tokens and estimated cost.
- **Agent update cards stay while you read them (item 50).** A card in the corner no longer disappears while the pointer is on it, and a finished agent's card shows the first line of its reply.
- **Plugins from a marketplace can be updated (item 52).** Refresh now checks installed plugins for newer versions; one that has one shows "Update ready" with an Update button, and there is Update all. The check downloads nothing.
- **More sidebar controls (item 54).** Group chats by branch; open a chat in a new window; run a chat on another computer (an SSH host, VM or server) from its menu; move sections up and down and start a chat inside one; folded groups stay folded after a restart.
- **A message sent to a working agent is never lost (item 59).** If the agent finished before it saw your Cmd/Ctrl+Enter message, the message now waits in the queue and is sent as its own turn instead of vanishing.
- **Big builds reach Swarm in more wordings (item 60).** With Swarm on, "a full e-commerce website", "a complete booking platform", "a full-stack blog" and similar requests now go to a Supervisor and a team on every model; small and scoped jobs still stay with one model.
- **The Memory page in Settings shows the open chat's project and notes saved since the app started (item 46e hand test).** Settings → Memory & Notebooks gave the page no project folder, so "This project" said "Open a chat with a project folder…" inside a project chat; a note an agent saved with memory_add after start was missing until a restart; and a per-note Delete did not refresh the list. The page now gets the chat's folder, re-reads memory each time it opens and after a delete.
- **A side-pane tab opened on a new chat stays when its first message is sent (item 46c hand test).** Specs opened on a new chat, Implement sent the first message, and the Specs tab was gone: the new chat's id had no saved panel, so it went back to Environment and Review. The draft's panel now becomes the new chat's own.
- **The carbon finish on every surface, second sweep (item 108).** In Emerald Carbon about 150 more surfaces were still flat grey: Mission Control's panel and posts, the Media Studio composer, cards and drawers, the question dock, Usage history's chart and tiles, Automations' schedule form and items, the desktop recorder, the new-workspace panel, the IDE's dialogs, quick open, notebook cells and SCM/debug bars, both status bars and their pop-ups, the Security drawer, and many fields and plain buttons. Each now uses the same carbon card, item, pop-up, bar, inset or chip as the rest (`src/styles/carbon-everywhere.css`). In Carbon Pearl, Media Studio, the CLI sign-in, toasts and code-review pop-ups no longer drop to plain white, and the permission dock and stage key now use the pearl card instead of the dark one. A test now scans every stylesheet, so a new panel that has no carbon rule fails unless it is listed with a reason to keep its own look (`test/carbon-everywhere.test.js`, 13).
- **Documents made with no folder no longer land where Akron was started.** `generate_document` with no output path and no project folder wrote `.akron-studio/doc-….pdf` into the folder Akron was started from: a checkout when started from a terminal, `/` from Finder, where the write failed. It now uses the temp folder; with a project open the file still goes into the project. The tool sweep in the end-to-end test runs in a throwaway folder too.
- **Durable automations are copied into their project folder again.** The list of durable automations was written to `.claude/scheduled_tasks.json` in whatever folder Akron was started from: from Finder that write failed and stopped the copy in each automation's own project folder too, and from a terminal it wrote into that folder. The list now lives in Akron's data folder, and each project folder gets its copy even if one write fails.
- **Filtering models in a new automation no longer blanks the window.** In Automations › New task, a model filter that matched nothing (for example "opencode") left the picker button without a model and the whole window went blank; it now says "No models match" and keeps the chosen model.
- **System requirements give the real install size.** The README, the guide and the download page still said the installed app is about 3.3 GB (measured before 1.7.50 left the agent CLIs out of the Mac and Linux builds). Measured on 1.7.51: the app is 1.3 GB, and each agent CLI adds 50 to 610 MB the first time you use it (2.4 GB for all eight).
- **The Swarm's pre-flight check is a short ping.** Before a team starts, Akron asks each account to reply "ok". That ask carried Akron's full instructions, about 6,300 input tokens per account on every Swarm start, and no token count included them (found on the Windows 11 check). The ping now goes with the short prompt and no tools (`test/swarm-preflight-lean.test.js`).
- **Sign-in with an emailed code says what went wrong.** A code used twice (for example a double click on Verify) or replaced by a newer one was reported as "expired"; the account server now says it was already used, or that there were too many wrong codes, and older apps show the same words.
- **Usage history counts every skill a turn loads (item 46g).** A turn that loaded two skills was saved with only the first, so the second skill's runs and tokens were missing from "By skill".
- **A spec can have a name in any language (item 46c).** A name with no Latin letters, such as "Экспорт" or "导出", was refused; it is now kept as the spec's title (folder `spec`, `spec-2`, …).
- **Switching between Requirements, Design and Tasks no longer drops unsaved edits (item 46c).** The pane asks to save or discard first, as the "‹ Specs" button already did.
- **"Clear Manual" on the Memory page clears only hand-added notes, and asks first (item 46e).** It used to wipe every note, including the ones an agent remembered, at one click.

## [1.7.51] - 2026-12-05
- **The test suite passes 40 runs in a row (plan item 47a); its flaky tests are fixed at the root.** The `akron review` test let the CLI sign in the Grok CLI it found on PATH and write that account into the home every test file shares, so the Auto-router test then chose grok-4.5 for a proof instead of Opus; the CLI runs now get a home of their own and the router test uses only its own roster. A lane's free port was checked on 127.0.0.1 only, so a port another server held on all addresses was handed out and the dev server started there died (the keep-server test, while another suite ran on the Mac); a port is now free only when both can be bound, and that test takes a port the system picks.
- **1.7.50 never shipped; this is its release.** Its build was stopped when a hand test found the token fix below was only half done.
- **The Environment panel's token count is right during and after a team run (owner's Windows 11 screenshots).** While a Swarm ran, Now running · Tokens read "0 in · 0 out" although the Supervisor and workers had used over a million tokens: the panel was never given the team's figures. Now it is, and the row adds the Supervisor, the workers and the sub-agents to the main agent. After the run, Last run counted the team twice (133.8k against the answer's 68.3k) and kept the previous answer's cached count; it now reads the saved answer itself, so the panel, the answer's token chip and Mission Control show the same total.
- **Two Akron copies on one Mac no longer steal each other's Codex and Antigravity tools.** Each Codex turn now points its "akron" tool server at its own copy's bridge for that run only (`-c` overrides, token kept in an env var), so ~/.codex/config.toml is no longer rewritten per turn; only the normal copy (default data folders) ever writes the global Codex / Antigravity entries, and a demo or test copy's Antigravity turns block the akron tools rather than reach the other copy (Antigravity has no per-run MCP option).
- Open-source preparation (item 46o): a stronger personal-data guard: the test suite now also fails if a tracked file holds a personal mailbox address (Gmail, Outlook, iCloud and others), the login, computer name or git identity of whoever runs it, or the real server address and key name from the untracked deploy file. No value is ever written into the test or printed.
- **A mock model server for testing without an AI account** (developers): `node scripts/dev/mock-llm.mjs` answers like an OpenAI-compatible model so a normal turn, a sub-agent and a whole Swarm (plan, two workers, review) finish, and it reports token usage on every reply, so the token counters can be checked on a Windows or Linux VM where nothing is signed in (`--host 0.0.0.0`, then `http://10.0.2.2:8799/v1` in the VM). How to use it: docs/dev/mock-llm.md.

## [1.7.50] - 2026-12-05

- **About 850 labels no longer show in English when Akron is in another language.** The list of UI text had fallen behind the app, so newer screens (the sidebar, first-run setup, teammates, the Mission board, Usage history, Remote Control and more) stayed in English in all 7 languages. Every label is now translated, the text scanner no longer picks up icon names, commands or sample text, and a new test fails as soon as a label is missing from the list or from any language.
- **A test can no longer touch your real files, even when run on its own.** Every test file now gives itself a sealed temp home (Akron's data folder, ~/.claude, ~/.codex, git config) when it is not run through `npm test`. Before, only the full run did that, and a single test run by hand overwrote the saved plan-usage figures.
- **Settings has a Usage history.** Every finished answer, sub-agent run and automation run is now saved (tokens, model, project, the MCP servers it called and its estimated cost) on this computer, for the last 12 months. Settings → Usage history adds them up for the last 7 days, 30 days or this month: tokens per day as a bar chart, and tables by project, by model, by sub-agent and by MCP server.
- **Voice conversation: talk, and hear the answer.** Turn on Voice conversation in the composer's answer tools (or send `/voice`) and just talk: when you pause, what you said is written down and sent, the answer is read aloud, and Akron listens again. It now listens inside the app (your provider's Whisper, whisper.cpp if it is on this computer, or the built-in offline Whisper) instead of a browser service that stayed silent, and reads answers aloud on Windows and Linux as well as macOS. A small pill beside the mic shows Listening, Hearing you, Waiting for the answer or Reading the answer; talk over the answer or press its Stop to cut it short, and its X turns voice off.
- **Get a "finished" alert for every run, not just long ones.** A bell beside the context ring in the message box means "Tell me when this finishes": while it is on, every run in that chat ends with an alert on your push channels (ntfy, Telegram or webhook) naming the chat, saying whether it finished or failed, how long it took and its first line. The bell is remembered per chat, and you can set it on a new chat before the first message. Settings → Notifications → "Finished" alerts sets the default for all chats: Off, Long runs only (30 s or more, as before) or Every run. An automation's "Send a finished alert after every run" option does the same for that automation (Quiet Hours hold only the successful ones). A run you stop yourself sends no alert.
- **Record a workflow in any Mac app once and keep it as a skill.** Customizations › Installed › Skills › Desktop workflows › "Record a desktop workflow": do each step in your app and press ⌃⌥⌘C on the control you click or ⌃⌥⌘T after typing in a field (⌃⌥⌘↓/↑ for a scroll, ⌃⌥⌘S to stop; keys are added with a button). Akron keeps the app, the window and the control's accessibility name, and never records what you type into a password field. Then rename it, edit or delete steps, turn typed text into a parameter like {{customer}} and save it; the agent can run it, or press Run. Replay asks for the parameters and any password first, asks for Computer Use permission, finds each control by name and stops at the first one it cannot find. Akron cannot watch every click on its own, so a step is recorded only when you press the shortcut. macOS only for now.
- **Smaller downloads and smaller updates.** The Mac and Linux installers no longer carry the agent CLIs (like Windows already did), so they are about 0.5–0.6 GB instead of 1.3–1.6 GB. Each CLI installs the first time you use it, straight from its maker (npm, x.ai, Google or GitHub): the chat and the sign-in window say "Installing Claude Code… (from npm)", and without internet you get one plain sentence and a Retry button. App updates now download only the parts that changed since your last update when they can, and the website's admin page shows this month's server traffic and disk, with a warning at 70% of the plan.
- **VS Code editor settings now really change Akron's editor.** Import & Migrate maps VS Code's code font, font size, ligatures, tab size, word wrap, line numbers and minimap into Settings › Appearance › Typography, which gains tab size, word wrap, line numbers and minimap controls of its own. A value you already changed in Akron is kept and listed as skipped, other VS Code settings are listed as not used by Akron, and a settings.json with comments is read too.
- **Import & Migrate brings over Codex, Windsurf and your skills in one step.** Settings › Import & Migrate now also finds Codex's MCP servers and AGENTS.md, Windsurf (or Devin Desktop) global rules, project rules and MCP servers, and the skill folders in Claude Code, Codex and this project. Each group shows what was found, by count and name, with its own checkbox; one Import button brings them in and a summary says what was added and what was skipped. Imported MCP servers now join Akron's own MCP list, marked with the tool they came from, and start like any other; imported rules now reach the agent: global ones in Akron's global AGENTS.md, project ones (Cursor and Windsurf too) in the project's AGENTS.md, each under an "Imported from" heading, never added twice. Skills you already have in Akron are kept as they are, Akron's own "akron" server is left out, MCP server keys are never shown, and the other tools' files are only read, never changed.
- **The Memory page shows what each project keeps, and Auto-Curate really runs.** Under the long-term notes, "This project" lists the open chat's project memory: preferences, work notes, facts the agent remembered, AGENTS.md and CLAUDE.md. Open, edit or start each file, and delete a single remembered note. Every hand-added or remembered note has its own Delete. With Auto-Curate on, Akron now curates in the background at most every 6 hours from your own messages since the last run, replaces notes they make obsolete, prunes replaced notes after 90 days, and the page says when it last ran and what it did.
- **Automations can start on an event.** Two new triggers on the Automations page: "Webhook" gives the automation a secret address on this computer that Slack (events or a slash command), GitHub (a repository webhook, signed or not) or any app can post to, and the automation runs with what was sent; "GitHub event" checks the project's GitHub or GitLab every few minutes for new issues, pull request comments or failed CI runs and runs the automation with them, with no public address needed. Old events never fire, the same event never fires twice, and a run within 10 seconds of the last one is refused.
- **Specs: requirements, design and tasks as files, built with the agent.** A new Specs tab in the chat's side pane keeps each spec in the project's `.akron/specs/<name>/` as requirements.md, design.md and tasks.md. Edit them in place or press "Draft with agent" and "Review" for each file; on Tasks, "Implement next", "Implement all" or a task's own Implement button has the agent build it, and the agent ticks each task as it finishes (you can tick by hand too).
- **The pull request card keeps watching and can hand failures to the agent.** While a pull request is open the card checks it every 30 seconds while checks run (every 2 minutes otherwise). "Fix with agent" sends the failing checks (with their file-and-line notes) and the review comments to this chat's agent, which fixes them on the same branch and pushes. An Auto-merge switch squash-merges once every check passes and nobody asks for changes (while Akron is open).
- **A chat can switch worktree and merge back from its composer.** A branch chip beside the chat's folder lists the repository's worktrees: pick one to move the chat there, or start a new worktree for it. From a worktree, "Merge into main" says how many commits it would bring, asks first, and makes a merge commit in the main checkout. It refuses while either side has uncommitted work, stops a conflicting merge at once (naming the files and leaving main as it was), and never pushes; the worktree and its branch are kept.
- **Mission cards show their whole title.** With all five lanes in one row a card is narrow, and titles were cut to about ten letters; titles now wrap to two lines, the model and folder wrap below, and hovering a title shows it in full.
- **The featured card's Details button is readable in Light.** The featured integration card stays dark green in every theme, but Light gave its Details button a white chip, so the word vanished; it now keeps the card's own translucent chip and light text.
- **An Orca plugin's install note says where its parts live.** Looks in Settings › Appearance; terminal colours and fonts under Appearance › From Orca plugins; editor themes and file icons in the IDE's Themes panel.
- **A plugin look made for dark stays readable in Light.** Picking Light (or System) with a dark-only Orca plugin look goes back to the Akron look, instead of leaving its white accent on light surfaces.
- **Projects › Open chat opens the worktree's chat.** It used to start an empty chat every time; now it opens the latest chat there and starts a new one only when there is none.
- **Cmd+J "#12" says when there is no such pull request.** Past sessions that merely hold "12" still show, under a line saying no pull request matches.
- **Cmd+J "prs" means pull requests.** A lone kind word no longer pulls in chats that merely contain its letters in order.
- **Details opens where you can see it.** In Customizations › Marketplace, Details drew its panel at the very end of the long page, so it looked as if nothing happened; the page now scrolls to it.
- **Instruction sets say what they are.** On the Projects page the instruction-set form asked for a "Project name" and said "Create project"; it now says "Create instruction set".
- **The chat list keeps its room.** With several teammates on a short window the sidebar's chat list shrank to a sliver; the teammate list now stops at about four rows and scrolls (All opens the full page).
- **Cmd+J stays put.** The palette sits near the top instead of in the middle, so results that load later grow downward and nothing jumps under your mouse.
- **Cmd+J opens what you typed for.** If the mouse rested over the palette, results that loaded under it could take the selection, so Enter opened the wrong chat. The selection now follows the mouse only when you move it.
- **Cmd+J explains an empty list.** Typing "ports", "prs" or "branch" when there are none now says what is missing (for example "No local ports are being served by a project right now.") instead of "Nothing matches".
- **Back to the chat, back to its end.** Leaving the chat for the Mission board (or another page) and coming back showed its very first message; it now opens at the latest one, as opening a chat does.
- **The current chat shows inside its branch card.** In an open branch card the current chat had the card's own background, so "Show current chat" scrolled to the card without marking the chat; it now stands out. Chat titles in the sidebar also keep their room: the short model name shrinks first, and "default" is no longer shown.
- **Each settings section has its own icon.** Appearance and Images & Video APIs drew the same palette, and three other pairs shared one; Images & Video now shows a picture, Environments a cloud, Git accounts a link and Reverse Engineering a shield with a magnifier.
- **A file removed by a shell command counts.** When an agent deleted a file with `rm` (OpenCode does), the turn said "Deleted oc-note.txt" but showed no "1 file changed" row, and Review for that turn showed an unrelated file from git. Plain `rm` and `git rm` of named files now show in both places, marked Deleted; when git has no change for the file (it was not tracked, or it was put back), Review says there are no old lines to show (wildcards and `rm -r` are left to git).

## [1.7.49] - 2026-12-05

- **1.7.47 and 1.7.48 never shipped; this is their release.** The Linux build check stopped 1.7.48 too: a clean-up timer that runs a minute after start tripped over a test's stand-in chat store. The timer now checks first and can never throw.
- **Installed plugins show on Customizations › Installed.** An Orca plugin installed from a repository was listed only on the Marketplace tab; it now appears under Installed too.
- **Settings › Shortcuts says which view ⌘J belongs to on both rows** (jump in the agent view, terminal in the IDE view).
- **Cmd+J finds your branches.** The jump palette did not know the folders of chats whose folder was set in the chat, so it listed no branches for them; it does now, and typing just "branch" (or "prs", "ports") lists every one.
- Everything listed under 1.7.48 and 1.7.47 below ships in this version.

## [1.7.48] - 2026-12-05

- **1.7.47 never shipped.** The Linux build check stopped it: the `akron` command line printed "Downloading Electron binary..." before its JSON answer. The command line no longer loads Electron at all.
- **Every icon draws.** The Guide item in the Help menu, and five other places (location, note, reorder, prompt and break), named icons the app did not have and showed a blank space; they draw now, and a new check stops a missing icon name from shipping again.
- **Review shows the files a ChatGPT (Codex) turn wrote.** Codex names a file it wrote without its contents, so "For Turn" showed a new file as "+0 −0" with nothing to read; it now shows that file's real change.
- **Settings search finds plugins by "orca"** (and "marketplace"), and says "No settings match" instead of going blank.
- **Inbox entries saved before 1.7.47 show math as plain text too** (12 × 13 = 156, not raw TeX).
- Everything listed under 1.7.47 below ships in this version.

## [1.7.47] - 2026-12-05

- **A rescued turn is a warning, not an error.** When the chosen model could not run and the chat went on with another account, the notice showed as a red error even though the answer came; it is now a yellow warning.
- **Mission Control shows all five lanes.** The board keeps Needs you, Working, Ready for review, Done and Idle in one row (scroll sideways when the window is narrow), so Idle no longer hides under Done; card previews show math as plain text (12 × 13 = 156).
- **New workspace form fixes.** The Branch name field is one line again, and the safety check before deleting a worktree (its new and ignored files, and the branch that stays) is no longer cut off.
- **Teammates keep their own memory.** After a chat or a check-in, a teammate can add to, rewrite or remove sections of its MEMORY.md (never secrets, capped at 16 KB with the oldest notes trimmed first), and the chat shows a "Memory updated" line. Check-in results arrive in the teammate's chat with an unread mark, and the Teammates page and sidebar show when it last checked in, what it found and when it checks in next.
- **Project workspaces.** A project can hold several workspaces (its own folder, a worktree or a branch) with a setup script; new chats start inside a chosen project and workspace, the sidebar groups projects by machine, and projects can be dragged into any order.
- **One looks picker.** Settings and the first-run screen now share the same looks picker, and looks added by Orca plugins appear in the same grid.
- **Inbox, Cmd+J and session search.** An activity inbox keeps every "needs you" and "finished" event until you read it; Cmd+J jumps to any chat, branch, pull request or local port; every past session can be searched by its words and resumed in a new chat. Branch cards flag waiting, failed and unread chats, Mission Control has an Idle lane, the message box shows how long the prompt cache stays warm, and worktrees can be deleted or put to sleep safely after a check of what would be lost.
- **OpenCode in the chat.** OpenCode now works in Akron's chat as well as in the Terminal: pick any model from your connected OpenCode providers (or OpenCode's own default) in the model picker. Answers, thinking and every tool call stream live with token and cost counts, follow-ups continue the same OpenCode session, Plan mode uses OpenCode's read-only plan agent, and Stop ends the run cleanly.
- **Lighter Windows app.** The Windows app is about 1.9 GB lighter: it no longer bundles the agent CLIs (Claude Code, Codex, Antigravity and others); each one downloads the first time you use it or from Settings → Runtimes & Updates. Symbols no longer show as empty squares, shortcuts read Ctrl/Alt/Shift, and several startup and background tasks that froze the window now run in the background.
- **Bottom corners.** A quiet row above your account gives Settings, a Help menu (shortcuts, tour and guide, feedback, changelog, check for updates, restart), "Show current chat" and the Mission board. The status bar shows a usage chip for each signed-in agent (amber at 80%, red at 95%, reset times one click away), keep awake (Off, While agents work, Always), memory and terminal sessions with a way to end stray ones, your projects' dev servers to open, copy or stop, and pending updates. Right-click the bar, or go to Settings → Appearance, to choose what it shows.
- **Akron's routing model is for paid plans.** Akron's own routing model (Auto and Pick best models) is now only for paid Pro plans. On the trial, Free or Lifetime, Auto and ranking use your own DeepSeek, OpenRouter or FreeLLMAPI key, or a model you are signed in to; without one, the built-in rules pick, and Akron says so once with an "Add a key" button.
- **Less spent on calls you don't see.** Commit messages, PR summaries, reviews and other helpers run on the small fast model with hard size limits, and see every file in a diff. Every such call is listed in docs/SIDE-CALLS.md and counted in `/usage`. With your own Anthropic key the prompt cache survives pauses of up to an hour and attached files are sent once (about 45–60% less for a 10-turn chat in our offline measure). Cost estimates now use each Claude model's own price (Opus 5.5 was shown at the old $15/$75).
- **Orca plugins.** Add Orca's official or community catalog under Plugin marketplaces, or install a plugin from its GitHub repository: its themes become new looks and editor themes, and its terminal themes, fonts, syntax highlighting, file icons and MCP servers (off until you turn them on) are added. Plugins that run code are listed with the reason they aren't supported yet; Akron never runs plugin code and refuses a plugin without a licence.
- **Far less power and memory when idle.** A hidden or minimized window stops all animation and pauses its background checks; decorative animations move only while something works or under the pointer; Akron Tiny starts when first needed and frees its memory (up to about 2 GB) after 10 minutes unused (Settings → Akron Tiny).
- **Our own type and icons.** The interface is set in Inter (SIL Open Font License) and every icon is an outline from Lucide (ISC) or drawn by us, in the same sizes and colours; a check stops any other company's font or icon from being bundled again.
- **System requirements.** Listed in the README, the guide and the download page, from measurements: 8 GB memory, 4 cores, 6 GB free disk; macOS 12 on Apple silicon, Windows 10 or 11, 64-bit Linux; Akron Remote on Android 7.0 or iOS 15. Below the minimum, Akron says once at startup what is low and still runs.
- **Tests never read your files.** The test suite runs in its own temporary home folder and passes on a clean machine; Auto-Review now always sends writes to files in your home folder (such as `~/.zshrc`) to the reviewer.
- **Ready to open-source.** Personal details and server addresses left the code; deploy and release read them from a local file kept out of git, and a test stops them coming back.
- **Pressing Enter in the browser runs the search.** When the agent typed into a search box and pressed Enter through the Browser Bot, nothing happened: the key name came through in capitals and a simulated Enter never submits a form. Enter now submits the form the way a real key press does (unless the page handles Enter itself), and typing without naming a field goes into the field that has focus.
- **Claude chats no longer stop on a status line.** Partway through a long run, Claude Code asks the model to say what it is doing; the model's one-line reply ("I'm writing up the result now") ended the turn, and the answer never came. Akron now notices and asks Claude, once, in the same session, to finish.
- **Browser Bot clicks by CSS selector.** Clicking, typing, filling or hovering with a CSS selector (not only an element reference from reading the page) now works; before, it failed with "Unknown or stale ref" and the agent had to read the page again first.
- **Browser tasks go straight to work.** Asked to read or click something in your browser, the agent now drives the Browser Bot step by step (open, read, click, check) instead of handing the job to the side panel's own agent, which could sit for half a minute with no answer. It also stops looking for Akron's skills as files on disk. And when another browser plugin is installed in a CLI (an "akron-web-bot" add-on, say), the agent still uses Akron's own Browser Bot, so the work happens in the browser this Akron is linked to.
- **The Browser Bot links up again by itself after Akron restarts.** Brave and Chrome put an idle extension to sleep after 30 seconds, and its timer for trying again went with it, so after Akron restarted the Browser Bot stayed unlinked until you touched a tab, and a request for it in that time used Akron's own browser. The Browser Bot (1.6.16) now looks for Akron every 30 seconds with a browser alarm, which wakes it.
- **Codex chats show their steps.** In a chat on a Codex model, the agent's file edits, Akron tools (the Browser Bot among them) and web searches never appeared as steps; only shell commands did. They now show like every other model's.
- **"Use a routing key" in the model menu opens the right page:** Settings → Orchestrator & Swarm, where the Auto-Switch Brain card is, instead of System.
- **Codex can use Akron's tools again, the Browser Bot among them.** Asked to use the Browser Bot on a Codex model, the agent answered that "its code-mode host executable is missing". Codex now runs every tool through a small helper program, `codex-code-mode-host`, and looks for it beside the `codex` it was started from; Akron's own copy of Codex kept it one folder deeper, so every Akron tool call from Codex failed. Akron now puts the helper beside `codex` when it installs Codex and fixes copies already on your computer the next time it uses them. With that fixed, Codex stopped each Akron tool with "requires approval, but approval policy is never"; Akron now tells Codex its own tools are approved, as it does for Claude, and still asks you itself before the ones that need your yes. The chat steps before a Browser Bot call also read "Loading tools · Browser Bot" and "Loading skill · akron-browser-bot" instead of ToolSearch and Skill.
- **The Browser Bot opens pages in your browser even when Akron is in front.** Asked to use the Akron Browser Bot, the agent could get "No current window" from the extension and read the page in Akron's own browser instead: a tab opened without naming a window goes to the browser's current window, and there is none while you are working in Akron. The Browser Bot (1.6.15) now opens it in your browser's last used window, or any open window, or a new one. Naming the Browser Bot also loads its skill now, and its steps in the chat read "Browser Bot · open tab · news.ycombinator.com" instead of an internal tool name.
- **Claude no longer trips over Akron's skills.** Asked to use the Browser Bot, a Claude Code turn could first call Claude Code's own Skill tool, which does not know Akron's skills, and show a red "Unknown skill: akron-browser-bot" row before carrying on. Claude turns now name Akron's skill tool (`mcp__akron__Skill`) and are told to go ahead with the tools they have when skills are not offered for that request.
- **The Browser Bot keeps one ID in your browser.** A second Akron copy on the same computer (another profile, a demo copy) and every run of Akron's own tests wrote their own key into the Browser Bot folder your browser loads, and that key sets the extension's ID, so the Browser Bot could turn up in Brave or Chrome as a new extension and lose its settings. Only your main Akron writes that folder now; a copy with its own data folder keeps its Browser Bot inside it.
- **The free router is listed once.** Searching the model picker for "free" showed two identical "auto · router" rows, because Akron's router answers on two local ports. While the main one is up it is listed once, and with two Akron copies on one computer the other copy's router is no longer offered.
- **A second copy of Akron on the same Mac no longer uses the first copy's free-model router.** A second copy (another profile, a demo copy) found the first copy's router on its port and its :31415 listener, was refused with "invalid router token", and still used them, so every free turn failed. It now asks the router there whether its own sign-in works (without running a model); when it does not, it starts its own router on the next free port, which serves its own free-model keys and says plainly when there are none.
- **The Linear connector says what it can do.** Linear's official server finds, creates and updates issues, projects, comments and documents; the connector's card now says so, and you sign in on Linear's own page.
- **File links in the IDE's chat open the file.** Clicking a file link in the agent's answer in the IDE (for example "report.js", line 2) did nothing: it opened a preview that only the Agent view shows. In the IDE it now opens the file in the editor at that line.
- **Gemini through Antigravity can use Akron's tools in Ask first.** Asked "What error did I just get in my terminal?" in Ask first, a Gemini turn tried to read the IDE's terminal and stopped with no answer: Antigravity refuses, without asking, every tool it would have to ask about when it runs inside Akron. Akron now lets Antigravity call Akron's own tools for that turn only; Akron still asks you before anything risky, as it does for the other models.
- **The account row names your Akron account.** The sidebar's account row showed your computer's login name (say "jdoe · Akron 1.7.46") even when you were signed in under another name, so a screenshot or recording you shared showed it. It now shows the name on your Akron account (or the start of its email), and the login name only in a build without sign-in.
- **Settings shows the real version.** Opening Settings showed "Akron Code v1.6.0" for a moment before your real version. It now shows no number until the real one is known.
- **The empty sidebar lines up.** On a fresh install the sidebar's "No conversations yet" sat against the window's edge; it now lines up with the Recents label, and the collapsed sidebar no longer shows it.
- **The Skills page's import buttons match the dark panel.** Import, Remove and Save skill in Settings > Skills & Plugins drew as plain white buttons; they now use the panel's own colours, with the accent for Import and Save skill.
- **"~" means your home folder.** A folder such as /Users/Shared/app showed as "~/app" on the Projects page, the Teammates page, the folder pill and three other places; "~" now stands only for your real home folder.
- **The carbon finish on every surface.** In the Emerald Carbon look only the sidebar, the title bar, the message box and some Settings cards had the carbon fibre texture; Settings > Notifications and Shortcuts, the Settings side list, the right pane, the Projects, Teammates, Skills, Automations and Environment cards, the IDE's side panes, and every menu, pop-up and dialog were flat grey. They all wear the carbon card now, rows inside a card get a matching carbon inset, plain buttons on a card are carbon chips, in dark and in light. Two things that broke the look in every theme are fixed too: the switches in Settings lists were always indigo (they use your look's accent now), and "Add project", "New teammate" and "Open chat" drew as white browser buttons (they use the accent).

## [1.7.46] - 2026-12-05

- **The Remote Control code changes every minute and works once.** The QR code used to hold this computer's lasting pairing, so a photo of it worked for ever. It now holds a one-time invite that changes every minute ("New code in 42 s · each code works once"): the phone or browser that opens it is handed the pairing over the encrypted relay, and the code is used up. **Copy one-time link** gives a link that works once, for 10 minutes. Phones and browsers already paired stay paired.
- **A used or old code says so at once.** Opening a code that was already used or has run out now tells you within 3 seconds ("That code has run out or was already used") instead of waiting 15 seconds and blaming your computer, and a code opened in a tab that already shows the Remote page now pairs too.
- **Connected means no code on screen.** Once a phone or browser is connected, the Remote Control card shows "2 devices connected" and **+ New connection**, which brings the changing code back until the new device joins. While Akron is still connecting (for a moment after it starts) the card says so and shows no code, since a code works only once the connection is up.
- **The phone app ships the whole Remote page.** Its build copied only part of the page's code, so the next app build would have opened a page that could not start; every part is included now.
- **Plan usage for every subscription, not only Claude.** The meters at the bottom left, Plan usage in the Environment panel and Settings now show Codex and Antigravity next to Claude, each with its logo. Codex's figures come from Codex itself (after each turn, and from its own session log), Antigravity's from `agy usage` (every 10 minutes and after an Antigravity turn): the 5-hour and weekly windows, how much is used and when each lifts. Grok, Gemini, Kimi, Copilot and Cursor keep their figures inside their own CLI, so Settings says so instead of guessing.
- **Every provider in Plan usage, not only three.** Z.ai shows its 5-hour, weekly and monthly tool-call figures and your plan, read with your own Z.ai API key; a Moonshot (Kimi) API key shows its balance. Grok, Cursor, Copilot, Kimi Code and Gemini keep their figures inside their own window, so their rows say where to look (`/usage` in grok or kimi, `/stats` in gemini, Cursor's app, github.com for Copilot) and turn into "at its limit · lifts …" when Akron sees one of them hit a limit.
- **More real figures in Plan usage.** A Kimi Code API key (sk-kimi-…) shows its 5-hour, weekly and monthly use, read where Kimi Code's own `/usage` reads it. Copilot shows this month's premium requests (and anything paid beyond the plan) from GitHub's billing API, with a GitHub token you gave Akron or the GitHub CLI's own sign-in; if that sign-in can't read it yet, the row says to run `gh auth refresh -h github.com -s user` once. Grok's row comes from Grok's own `grok usage --json` as soon as Grok gives it to other programs; until then it says so. A Moonshot key's balance, which was never kept, now shows. Cursor and Gemini CLI give no figures to other programs, so their rows still say where to look. Right after Akron starts, Grok's and Copilot's rows already say what their last check found, instead of a general hint for the first minute.
- **An answer's buttons and details on one line.** Copy · Fork · Retry · Share and the model, time, tokens and clock no longer split over two lines beside a side panel: in a narrower chat the details shorten ("10s", "16.7k", "09:38"; the full words are in the tooltips), then the buttons show as icons, then the model shows its logo only.
- **Agent Workers show each helper's model.** A helper that Claude Code starts with its Agent tool now shows the model it really ran on, its tokens, its time and how many calls it made, from what Claude Code reports; before, a card showed a model only when the call named one, and every card read "1t". Two helpers given the same task in one chat each get their own card.
- **Each provider's limits in Settings → Accounts.** Under every signed-in provider: each window with a bar, the percent used, when it lifts ("lifts Thu 18:00 · in 6d 8h"), the plan name and credits where the CLI gives them. The old rings in Settings, which counted chat messages rather than any real limit, are gone.
- **No stale plan row.** Last week's copy of a subscription ("claude · weekly · reset · resets Thu 18:00" under the live one) no longer shows, and a reset that has passed reads "reset" without a time in the past.
- **A shorter sidebar menu that learns.** The Workspace menu shows two entries: the ones you open most (recent use counts more), plus the one that is open. **More** shows the rest in place and closes after you choose. Hover an entry and click the pin to keep it in the short menu. A new install starts with Projects and Customizations.
- **Remote Control by signing in.** Turn on **Remote Control** in the panel on the right (or Settings → Server & Pairing), then open akroncode.dev/remote in any browser and sign in with your Akron account: your computers are listed, you choose one, and Akron on that computer asks you to allow it, showing a 6-digit code that the browser shows too. Everything stays end-to-end encrypted: the browser and the computer agree on a key through akroncode.dev, which passes only public keys and a sealed answer along and never sees your chats or the pairing.
- **The question closes when nobody waits for it.** If the browser cancels, the request runs out after 5 minutes, or you turn Remote Control off, Akron's question on the computer closes by itself.
- **Paste a pairing link.** akroncode.dev/remote also takes the pairing link pasted in, for a computer without a camera nearby.
- **Claude chats in Ask first and Edits only ask you.** Claude Code's own commands and edits used to be refused without a question (it cannot show a prompt when Akron runs it), and Claude then asked you to "approve the write when prompted", a prompt that never came. Akron now shows its Allow card for them, on the computer and on your phone, with your permission rules and "Allow for this chat" as for every other model.
- **An answered question leaves your phone.** A question you answered on the computer stayed on the phone page with a working-looking Allow button. It now goes away there too, and the Remote page always loads its newest version when you open it. On a phone, a running command shows once instead of twice, and the message box keeps its room: Send and Stop are round buttons.
- **Starting a chat from the phone.** The new chat sheet now opens on what you need: the project folder, your message and **Start chat**, with the model folded underneath ("Same as the computer"). Folders show as `~/…` instead of the computer's full home path.
- **Enter sends in a computer's browser.** On akroncode.dev/remote with a keyboard and mouse, Enter sends and Shift+Enter adds a line; on a phone, Return still adds a line.
- **Sign in with a code in one step.** On akroncode.dev, "Email me a one-time code" sends the code to the address you typed instead of asking for it again, and a sign-in started from the Remote page comes back to it.
- **A Sign in button where Remote Control needs it.** If akroncode.dev no longer knows this computer (signed out there, or the device removed), the Remote Control card says so and offers **Sign in**, which opens Akron's sign-in at once. After you sign in, the card turns green straight away instead of saying "signed out" for up to a minute.
- **The phone sees a message typed on the computer at once.** A message sent on the computer showed on akroncode.dev/remote only when its answer had ended; the answer streamed under the previous one. The phone now shows the message as the turn starts. In a Swarm chat, a worker finishing no longer ends the turn on the phone while the rest of the team works.
- **One live terminal per agent.** The chat's Terminal panel (the terminal button above the chat) now opens on **Agents**: one live terminal for the chat's agent, one for the Supervisor and one for each Swarm worker, each showing its commands and their output as they run, with its name, model and state. The box under a terminal steps in for that agent only: a worker gets the note at its next step, and its card in the chat shows it too. **Your terminal** is the chat's agent in a terminal of your own, as before.
- **The agents' terminals start from the chat.** After Akron restarts, the chat's agent terminal starts from the chat's saved messages (the last 40) instead of empty, and a stopped turn says "── stopped ──" there. Commands run through Antigravity show as themselves instead of "(a command)", the last column of a terminal is no longer cut, and a long result that did not stream shows whole up to 64 KB.
- **The team's terminals come back after a restart.** The Supervisor's and each worker's terminal now starts from what the chat saved of it: its name and model, each command (failures marked), the end of what it wrote and how long it took. A worker on Antigravity shows its commands there and on its card in the chat (they read "(a command)"), and its text no longer starts with "using run_command" glued to its first words. While the workers run, the Supervisor's box takes a note for its answer, and a call shows with its file or command instead of a bare "› Write".
- **"A team of two workers" gets a team.** With Swarm on, a request that names a team ("a team of two workers, in parallel") went to one agent when it also said how each worker should go ("one file at a time", "after each file"). A team you name now always gets a Supervisor and workers; steps you ask for in order, with no team named, still stay with one agent.
- **Each team run starts on clean terminals.** A second team run in the same chat wrote its workers onto the first run's terminals (the workers reuse their places), with no new header. Each run's Supervisor and workers now start on clean terminals, and the earlier ones, with the agents of earlier turns (Claude Code's helpers of an earlier answer, earlier team runs), fold under **Earlier in this chat** at the end of the panel instead of sitting among the working agents, after a restart too. Going back from one agent to all returns to that agent's card.
- **The Supervisor's plan reads as a plan.** Its terminal opens with its name, and the plan shows as one line per task (its size and brief) and how the answers combine, instead of a block of JSON.
- **Claude Code's own helpers get their own terminals.** When Claude Code splits a job with its Agent tool, each helper's card in the Terminal panel now shows that helper's reads and commands as they happen, instead of Akron's terminal showing them all. The cards are there from the moment each helper starts (they used to come only when the answer ended), a helper with no type of its own reads "general-purpose" as Claude Code runs it, and its card has no note box: notes go to the chat's agent.
- **An agent's words read cleanly in its terminal.** The agents' terminals printed an answer's markdown as written ("a count of **5**", backticks, rows of pipes and dashes). Bold now shows in bold and code in colour, without the marks, and a table is drawn with its columns lined up, the header in bold. In a card too narrow for the table, each row is listed as its column names and values instead, and the table is drawn again when the card gets wider. Sentences break between words at the card's edge, never in the middle of one, and are laid out again when the card changes width.
- **Tables in the chat keep their words whole.** A table's short columns were squeezed until words broke in the middle ("Lin" over "es", "tip.j" over "s"). Words now stay whole, and a table wider than the chat scrolls sideways in its own box.
- **The Terminal stays open when a team starts.** A Swarm run switched the right panel to Environment as soon as you sent the message, even with the chat's terminals open. It now opens Environment only when the panel is closed.
- **A team whose first model fails still runs as a team.** With Swarm on and a team chosen, if the first model could not answer (Auto's router refused it, an account was out of credit) and a model that works through its own CLI took over, that CLI did the whole job alone. Akron now starts the Supervisor and the workers itself, as it does when you pick a CLI model.
- **"Now running" shows the running turn.** In a turn's first seconds the Environment panel showed the previous turn's provider and tokens beside the new model.
- **A file the phone was asked about is named.** An approval card for a Claude Code write said "Write undefined" on the phone; it now names the file. A write you declined no longer counts as a changed file on the progress card.
- **A declined write says so.** The chat's row for a write you declined (on the computer or the phone) read "Wrote …" beside its warning. It now reads "Not written" (or "Not edited", "Not created"), in plain text instead of the success green. An Antigravity command in the chat now reads "Ran ls -la" instead of a bare "run_command". On the phone too: it reads "✗ Not written …" (or "✗ Bash failed …") instead of looking like a write that was done, and Antigravity's commands show there by name. A command you declined reads "Not run" on both, since it never ran; one that ran and failed keeps "Ran" with its warning.
- **A stopped answer says so.** An answer you stopped (on the computer or the phone) looked finished, cut off mid-word. It now reads "Stopped by you" beside its time, and "stopped by you" on the phone.
- **An open Remote page tells you when it has an update.** A phone page left open (or kept on the home screen) kept the code it loaded and silently missed what a newer Akron sends. When you come back to it, when your computer comes back online, and every half hour, it checks for a newer page and offers **Reload**, which brings you back to the chat you had open.
- **Live events keep their order on the phone.** Two events from the computer could reach the phone in either order, so text pieces could swap or a failed call could be marked before its row appeared. They are now sent and read one after another.
- **A Claude Code helper is never "subagent-17".** Until its task's words arrive, a helper's card reads "Helper 1", "Helper 2", numbered among the helpers, instead of a made-up name numbered by its place among all the chat's tool calls.
- **Tables on the Remote page.** A table in an answer (say, a comparison of two files) showed on akroncode.dev/remote as its raw lines of pipes and dashes. It is now drawn as a table, and a wide one scrolls inside its answer. The chat's settings button no longer reads "Auto" for a moment before showing the chat's own model. It also shows that model at once: it used to wait two to seven seconds while the computer read every provider's model list again (now the list it has is sent at once and read again behind it).
- **The Remote page fits a computer's screen.** On a wide window akroncode.dev/remote is a centred column instead of lines stretched across the whole screen.
- **One Remote Control.** The panel's Remote Control switch used to start a local server for scripts, which never reached akroncode.dev. It now turns on the real link and shows the code and how to connect; the local server is under Details & controls as "Local control server".
- **Black and green carbon fibre is the default look again.** A new install, and anyone who had not picked a look, gets the Emerald Carbon weave behind the chat, as before. Clean draws no pattern and Settings says so ("Background Pattern (none with Clean)"); a pattern you turned Off yourself stays off, and the phone shows the same look as the computer.
- **The background task count means what it says.** A reply's footer counted every command, helper and checkpoint ever made in the chat, declined ones included ("108 tasks" in a chat where nothing had run in the background). It now counts only work you started in the background ("1 background task"), and a chat with none shows no count.
- **A helper's report reads as its words.** A Claude Code helper's row showed its report wrapped in the frame meant for the model (tags, an id, usage numbers and every line indented). It now shows just the report, and a helper started in the background reads "Started in the background; it reports back when it finishes."
- **The chat stays at its end when a card opens.** When an Allow card or a question card appeared, the chat could stop short of it, so the card sat below the window. The chat now scrolls to the card whenever one opens or closes, and the "Jump to live" bar no longer repeats the last line.
- **Claude Code's questions come as Akron's question card.** When Claude Code asked you something with its question tool, Akron showed an Allow card full of raw text. It now shows Akron's own question card, with the options, a box for your own words and Skip; your answer goes back to Claude Code exactly as you picked it.
- **A change's line count matches the change.** A one-line insertion read "+3 −2". The count is now worked out as git does (only the lines that differ), in the live bar and in Review, and a real diff is never replaced by the estimate.
- **One group for one run of calls.** A run of calls in a Claude Code reply split into separate rows when an empty thinking block came between them. Parts that show nothing no longer break a group.
- **A group counts every question.** One call that asked two questions read "asked 1 question". It now reads "asked 2 questions".
- **A group says when an edit was not made.** An edit you declined, or one that failed, was counted as "Edited 1 file". It now reads "1 file not edited" (or "editing 1 file" while it waits), and a file edited twice, or missed and retried, counts once.
- **A task list reads as a task list.** "- [x] Done" items showed a list dot beside each box on the computer and raw brackets on the phone. They now show a tick box in the dot's place in the chat, in a helper's report and in previews, and on the Remote page.
- **A long group line wraps.** A group's summary that did not fit its row was cut with "…" ("asked 2 questio…"). It now wraps onto a second line so all of it can be read, with a mouse or on a touch screen.
- **The check says how many code files it checked.** After a turn that changed notes.txt and tip.js, the notice read "no problems in the 1 changed file" beside "2 files changed". It now reads "… in the 1 changed code file", since only code files are checked.

## [1.7.45] - 2026-12-04

1.7.44 was tagged but not published: its macOS package arrived without the bundled language servers (Pyright, the TypeScript server), because the newer packaging tool it moved to skips a folder's own node_modules; the release check stopped it. They are bundled again, with a test. Everything in 1.7.44 ships here.

- **Code is readable in the light theme.** A code block without a language (a `git diff` command, a log) showed pale grey text on the light block. Plain code text now follows the code theme, the Akron code colours have a light set that keeps every colour readable, and a dark code theme picked in the light app (or the light one in the dark app) keeps its own ground.
- **Every teammate has its own bot.** Each teammate gets a small robot of its own (colour, head, antenna, eyes and mouth), chosen so no two of your teammates look alike, with colours far apart round the colour wheel, in the Teammates list, on its page, in the sidebar, above the message box when it asks you something and in its chat's header. Hover its picture on its page and click the arrows for a new look.
- **Opening a chat shows its latest message.** Switching back to a long chat could stop part-way up, at an older message. It now opens at the end.
- **The progress card shows only what the turn did.** A turn that only asked a question or called one tool showed "Write & update project files ✓". Its steps now appear as the work happens: reads, files written, commands run, other tools.
- **A teammate remembers in its own memory.** "Remember this" in a teammate's chat could land in Akron's shared memory instead of the teammate's MEMORY.md. On a longer turn the teammate's instructions were also cut from what Claude Code and the other CLIs received, so it answered as plain Akron. Its instructions now always arrive whole, "remember this" goes to the teammate's own memory, and Akron's shared memory is used there only when you ask for it by name.

## [1.7.44] - 2026-12-04

- **Teammates.** A teammate is a helper that stays: a name, what it does (its instructions), a memory it keeps itself, a home folder, its own chat and a numbered list of the work it owes you. Open **Teammates** in the sidebar, start from a template (Review buddy, CI watcher and others) or write your own, and pick its model in its chat. Each job is an item with a status (Needs you, In progress, Waiting with what it waits on, Planned, Done), notes, links and an Activity log. When it needs a decision it asks with two to four answers shown as buttons above your message box, and the sidebar says "1 needs you". For real work it starts a **worker**: a chat of its own on its own branch and folder, on the teammate's model, which reports back when it is done. Workers ask first in Auto mode.
- **The terminal always has the right size.** A new terminal could keep its starting size (100 columns) while the panel showed about 50, so Claude Code and other agents drew broken, wrapped lines into it. The size the panel asks for now always reaches the shell, and while you resize the panel only the final size is sent, so an agent redraws once. The last column is no longer hidden under the panel's edge, and a command's "✓ 2.2s" badge no longer covers a long command.
- **Security hardening.** Updates are signed: the app refuses an unsigned, altered or older build before it downloads anything. Windows that can reach the app's internals load only the app's own pages, links open outside only for web and mail addresses, and the licence check answers only the app's own page. Key files are private on every computer, and the website's server is locked down further with nightly encrypted backups.
- **New plans: Free, Pro and Lifetime.** Every account starts with 30 days of every feature. After that Akron Code keeps working as **Free**, with everything rivals such as Orca also give away: your own subscriptions, keys and local models, chat, terminal, editor, git, worktrees, Swarm when you ask for it, the in-app browser, computer use, automations, the phone app, skills, plugins and MCP. Free leaves out the features only Akron has, and each one says so with an Upgrade button: Auto mode, failover in the middle of a reply, the second-model review, Best-of-N, language servers, the debugger, tab completion, semantic search, the Images & Video and document studios, the Browser Bot, Desktop VM, lanes, the verification tools, preview deploys, the prompt enhancer, Proactive, REA, Workflow scripts, the mind map and memory curator, and the agent reading the IDE. Akron's safety, privacy and token-saving engine stay in every plan. **Pro** costs $3 a month, $8 a quarter or $24 a year and adds Akron's routing key, so Auto needs no key of yours. **Lifetime** is $49 once: every feature forever, with your own keys. Lifetime bought before today keeps Akron's routing key. A Free account is never locked out any more; only a suspended one is.
- **Mission Control counts a CLI agent's own workers.** Workers Claude Code starts with its Agent tool show on the card ("Agents: 2 done"), as they do in the side panel. A reply sent from a card while its chat is still answering says "Queued: it goes to the chat when this turn ends", and waits its turn.
- **DeepSeek's new model names.** DeepSeek's API no longer lists deepseek-reasoner and deepseek-chat. Team rows saved with those names now run on deepseek-v4-pro and deepseek-v4-flash (said once), and the DeepSeek preset and the Auto router's model picker offer the new names.
- **Settings… in the app menu (⌘,).** On Windows and Linux it is in the File menu (Ctrl+,).
- **Theme toggles work with Auto (System).** `/theme`, the command palette's toggle and the footer switch to the opposite of the theme on screen; the footer says "System".
- **Archiving a chat says how to find it again:** the filter button by Recents → Show → Archived chats.

## [1.7.43] - 2026-12-03

- **Akron's routing model is part of the paid plans.** On Monthly and Lifetime, Auto mode picks models with Akron's own routing model, with no key needed. During the free trial, Auto routes with a key of your own (DeepSeek, OpenRouter, FreeLLMAPI or a model you are signed in to, in Settings → Auto router); if there is none, it uses its built-in rules and tells you once.
- **Mission Control no longer runs away with memory.** Opening it started a refresh loop: every pass sent the recent messages of up to 60 chats to the health check, and memory grew without limit while the window stayed open (on 3 Dec it froze a 24 GB Mac). The check now runs every 10 seconds, one at a time.
- **Mission Control is a board of every chat.** Lanes Needs you · Working · Ready for review · Done (the same rule as the Recents Status grouping), each card with its model, tokens and cost so far (marked "in plan" on a subscription), what it is doing, its team workers and background agents, a reply box that answers the chat without leaving the board, and Open. The old "$ saved vs single-vendor" estimate is gone: it was not measured.
- **Long Claude Code and Codex chats are compacted before they fill up.** At 70% of the model's window Codex compacts its thread between turns, and Claude Code compacts as the next request starts. A notice says so, the chat's earlier turns are saved word for word on this computer, and the model is told where. **Pictures reach Claude Code and Codex.** A picture pasted into a chat used to be dropped on the way to the CLI. It is now saved once and passed as a file (Codex also gets it as a picture), so later turns carry only its path. A chat deleted for good takes its saved turns and pictures with it.
- **Point at the page and say what to change.** In Akron's browser, Inspect (the eye button) picks an element. Its card now opens with a box: type "make this button green" and press Enter. The instruction goes to the chat with the element's page, selector, text, HTML and a cropped screenshot. Without a note, the element waits in the message box as before. The browser's buttons no longer slide off the edge of the narrow side pane, one Escape does one thing, and a page that is already open is shown again instead of in a duplicate tab.
- **Preview deploys.** Ask Akron to deploy a preview: the `preview_deploy` tool publishes the project through the official Netlify CLI (or Vercel) with your own account and puts the link in the chat. If the CLI is not signed in, Akron tells you the one command to sign in.
- **Summaries you can trust.** The Summary under a reply now always says what really happened. A turn that did work gets one, at least a plain line of the files changed and commands run. It no longer contradicts the tools, restates your request, or misses Antigravity's tools. Chips that only repeat a command just run, talk about "the user", or are vague or statements are dropped. A Summary starts with what was done ("Updated the Tip % field…"), not "The assistant updated…", and drops empty clauses ("listed no actions taken") and sentences about what you asked.

- **Your phone can change Akron Code's Settings.** The Akron Remote app (Android, iPhone and akroncode.dev/remote) shows the computer's Settings in thirteen sections: appearance, chat view, notifications, models and routing, agents and tools, security and privacy, browser, voice, memory, skills, worktrees, updates and system. From a chat, a button at the left of the message box changes who answers (Auto, Orchestrator or one signed-in model), Swarm, permissions and effort. **+ New chat** starts a chat in a chosen folder. Keys and sign-ins never reach the phone. Anything that lets Akron do more without asking can be turned off from the phone, and turned on only at the computer.
- **Akron Remote has icons and model logos.** Every button and every Settings section has an icon, drawn for Akron and readable in light and dark. Models in the phone's list show their maker's logo, the same marks as the desktop's model picker. Each reply shows which model answered and how long it took.
- **A question about work just done keeps its tools.** "Is this ok?" after a change used to get a quick answer with no tools, and the reply said it could not open the file. A follow-up question about the work in the chat now looks at it. "Thanks, that's all" still gets a quick reply.
- **Phone changes show at once.** The phone used to wait two or three round trips before showing a change. Now it shows the change immediately, and the computer's answer confirms it. The computer keeps the list of models for a minute instead of reading every provider on each request.
- **Akron Auto stops picking stopped local servers.** Before it chooses a model served on this computer, it checks that the server is running. It also lifts only team-planned turns to the Supervisor model when Swarm is on. The model the dispatcher plans for a turn is now the least the Auto router may pick.
- **Akron Remote on iPhone starts on iOS 27.** The app now uses the scene lifecycle that iOS 27 requires. It has Akron's own launch screen, and a cancelled Face ID or passcode shows an Unlock button instead of a blank page.

- **Akron Tiny now helps choose who does the work.** It learned from 200 checked requests, plus your own recorded turns if recording is on. It may change the plan the rules chose, but only when it is sure enough for that kind of change. On 54 new requests it had never seen, the rules alone chose right for 27; with Tiny, 40. Tiny changed 13 plans and none was wrong. It never removes a team you asked for and never overrides the strong model for maths. The chat line says when Tiny changed the plan and why. It trains in the background in under two seconds, on your computer, without a GPU.
- **A full-stack request with a framework-named API gets its team.** "An Express API with SQLite and a React frontend" counted as one part. A server named by its framework or its database now counts as the backend.
- **Repositories imported as plugins can be removed again.** Settings › Skills & Plugins › Import from GitHub lists them, each with Remove.
- **The IDE terminal starts even when the Mac's developer tools cannot run.** It opened the shell through the Mac's `python3`. Right after Xcode is installed, and before its licence is accepted, that `python3` exits at once, so the terminal never started. The terminal now uses Akron's own Python first. Akron's Git and Python also stand in for the Mac's own in that state.
- **`/cwd ~/project` opens in the IDE.** The folder was kept with its `~`, so the IDE's file list showed "Empty folder". The full path is now stored, and every IDE action expands `~` as well.
- **Importing Claude Code chats brings only your own chats, with real titles.** Sessions that Akron itself started through the Claude CLI (team workers, best-of-N candidates, older chats) are no longer offered. A title is the first thing you typed, not the hidden instructions in front of it. Chats imported before this fix get their proper title the next time Akron opens.

## [1.7.40] - 2026-12-03

- **The Browser Bot works with Claude, Codex and the other CLI models again.** It asks Akron Code for one step at a time. Behind a CLI model, the step's instructions were cut at 12,000 characters, in the middle of the 38-tool list, so the model never learned how to call a tool. The result was the "Tool 'navigate' is not available in this environment" replies, or a panel that spun for four minutes. The call format now comes first, each tool takes one line, and the model makes one call per reply and waits for the real result. A reply that stalls moves to the next model after 25 seconds, and closing the panel's request stops the model behind it. Tested in Brave: the Bot opened akroncode.dev in its own grouped tab, then clicked through all five demonstrations, one line each.
- **Send to Agent works in the terminal beside the chat.** The selection, or the recent output, goes to the chat's agent with the folder it came from.
- **Deleted chats can be brought back.** A deleted chat goes to "Recently deleted" for 30 days (Recents view menu → Show). Restore one or all, or empty it. After deleting several chats at once, an Undo bar stays for 10 seconds, and deleting every chat asks you to type the number first.
- **Long chats keep their history.** When a chat outgrows the model's window, the turns that leave are saved word for word in `~/.autobot/transcripts/<chat>/compaction/` and the model is told where, so it can read them back. Before that point a small model summarises the older turns in the background, and that summary replaces them. `/autocompact <tokens>` now really keeps the chat under the number you set, and no message is cut in the middle for it.
- **Goals keep going.** `/goal <objective>` now keeps working after each turn until the reply proves the objective is done ("GOAL COMPLETE:" with the evidence). It pauses when you press Stop, when a turn fails, or after three turns in a row that did no work. A chip above the message box shows the goal with Pause, Resume and Clear.
- **Notes to a working team reach every worker.** A message you send while a team works reaches each running worker at its next step, and the chat says where it went.
- **Auto-Review in Auto mode.** Ordinary work still runs at once. A push, an upload, a password or key, a delete outside the project, a global install or a message sent for you is first checked by a small fast model against what you asked. It runs only when it is clearly what you asked for; otherwise you get the Allow card with the reason. Settings → Security, on by default.
- **Akron started from a Claude Code terminal no longer passes that session's private settings to its agents.** About 30 variables of the parent session (its id, account and connection details) used to reach every agent and terminal Akron started.
- **Best-of-N with a judge.** `/best-of-n <task>` (with any model, Claude Code and the other subscriptions included) has two to four models (`/best-of-n 4 <task>`), from different vendors where you have them, each do the whole task in their own worktree. Akron then runs the project's own tests in every candidate's worktree (`npm test`, pytest or unittest, `go test`, `cargo test` or `make test`, found from the project's files), and a judge from a vendor none of them use reads every diff with those measured results and picks one, with its reasons; the summary shows each candidate's test result. The judge is a full model rather than a light one, it is never one of the candidates' vendors even when it has to fall back to another model, and the summary names the model that really judged. Nothing reaches your folder until you choose: `/best-of-n apply winner` (or c1 … c4) brings that candidate's changes in, uncommitted. The others' worktrees are removed and their branches kept. Without git it refuses, because the candidates would share one folder. Asking for it in words ("Use best-of-n with three models: …") starts it the same way, with any model; with an API key the agent can also start it itself (Swarm preset "best-of-n").
- **Team work is tracked as tasks.** Every part of a team run becomes a task on the "swarm" board, with its worker as owner, its status, links to the worker and its branch, and what the worker reported (files, checks, blockers). A part that fails goes back to To do. A worker card shows its task number. Boards can have their own statuses, each with a description of when a task belongs there. A task can link to a PR, a document, a branch or a web page, and a PR can be the proof that the task is done.
- **Workers report back in a fixed shape.** A worker ends with Files, Checks and Blockers, and the team no longer re-runs workers that went quiet.
- **Project memory with one writer.** `.akron/context/preferences.md` in a project is read on every turn. Only the main agent writes it, after asking whether a preference holds just this time or always. Team workers cannot save preferences. The chat says "Memory updated" when a file there changes.
- **Cursor's permission modes are used properly.** Plan mode sends Cursor `--mode plan`, and Auto mode sends `--auto-review`. `--force` is sent only in Bypass, or in Auto with Auto-Review turned off.
- **Skills from the other agents' folders and from Claude plugins.** Skills in a project's `.agents`, `.codex`, `.grok` and `.cursor` folders, in your own `~/.agents`, `~/.codex` and `~/.grok`, and in the Claude Code plugins you have enabled now load in Akron. A plugin installed for one project counts only in that project.
- **Sub-agent models in Settings.** Settings → Orchestrator → Sub-agent models picks Fast, Strong, Inherit or Off for Explore, Plan, Bash, the verifier and the code reviewer. The code reviewer now only reads. Claude Code chats get Akron's code reviewer and verifier too (they used to answer "Agent type 'code-reviewer' not found"), with the models you picked; Off cannot remove Claude Code's own Explore and Plan.
- **Hooks: cost, fail-closed and loop limits.** A Stop hook gets the model, the token counts and an estimated cost. A new SubagentStop hook runs when a sub-agent ends. A hook marked `failClosed` blocks when it times out or fails, and `loopLimit` caps how many times a Stop hook can send the agent back.
- **Worktree limits.** Akron keeps at most 25 of its own worker worktrees and 50 GB, and removes the oldest unused ones first. A spare worktree whose repository is gone is removed at once. It never removes one in use or one with uncommitted changes, and it never touches your own worktrees. Branches stay, so committed work is kept. Repositories set up for Cursor work unchanged: `.cursor/worktrees.json` setup scripts run, with `ROOT_WORKTREE_PATH` set. Workers are told to stay inside their worktree.
- **No more repeated rows in the model picker.** GitHub Copilot showed 1,962 rows ("Copilot Auto" 327 times): a catalog read turned list positions into model ids, and every refresh added the list again. Router catalogs listed the same model twice and many identical "auto" rows; now each model is one row, "electronhub/auto" keeps its prefix, and a router's own rows (auto, auto:fast) are labelled "router" and listed first, so searching "unified" or "freellmapi" finds them.
- **Auto mode reviews reads of key stores.** Reading `~/.ssh`, `~/.aws`, `.netrc`, private keys or saved browser passwords with the Read, Grep or Glob tools ran at once while `cat` of the same file was checked; both are checked now. A project's own `.env` and public keys stay ordinary reads.
- **The Allow card says why Auto mode stopped.** Auto-Review's reason now shows on every card (commands, file reads and edits, MCP tools), not only on the generic one, and Settings search finds Auto-Review and "Always allow everything".
- **`/cwd` works in a new chat.** It used to create the chat without the folder and give it a folder named after the notice; the folder now waits for the first message.
- **The Send button runs slash commands.** Clicking Send with `/goal …`, `/best-of-n …` or any other command sent it to the model as plain text; only Enter ran it. Both run it now.
- **Claude chats keep their session, and carry on after a restart.** Ordinary coding turns used to start a new `claude` for every message and send the whole chat as text each time; only the rarer full turns had a kept process. Now each chat keeps a session for its ordinary turns (Akron's short instructions and the coding tools) beside the one for full turns, and later messages send only the new text: in the hand test a follow-up read 19.4K tokens with 18.4K from cache, against 24.9K with 16.4K before. When Akron restarts within five minutes of the last reply (while the model's cache is still warm), the next message resumes the session (`--resume`), and the notifications say "Resumed this chat's Claude session". After a longer gap it starts fresh with the chat as text, which is cheaper than re-reading a cold session. Turns one session missed (a quick answer, or a turn on the other session) go along as a short recap. Akron's own sessions no longer show up in "Import your Claude Code conversations", and one-off helper turns leave no session behind.
- **Codex chats keep one thread.** A Codex chat now runs on one long-lived `codex app-server` per chat instead of a new `codex exec` for every turn. Later messages go to the same thread with only the new text; after a restart within five minutes the saved thread is resumed ("Resumed this chat's Codex thread"), and after a longer gap a new thread starts with the chat as text. If the app-server cannot start, the turn runs with `codex exec` as before.
- **The Codex model list comes from Codex.** The ChatGPT account's models (for example GPT-6-Luna and GPT-5.6-Luna) are read from Codex itself; the old built-in list offered models a ChatGPT account cannot use ("The 'gpt-5-4' model is not supported").
- **The run panel names the provider that answered.** After a failover the Environment panel showed the new model beside the provider that had failed.
- **`/cwd ~/…` works.** A folder typed with `~` was taken literally: the run said the folder was "not available (is its drive unplugged?)" and worked in a backup folder instead.
- **The Summary under a reply says what really happened.** A host action (a best-of-N run, its apply, a refusal) is summed up by its own report, word for word; a short reply that changed nothing gets no Summary; guesses about "the user's next step" are dropped; and suggestion chips that only repeat the request just done, or start with "Next step:", are left out or tidied. Before, a small recap model wrote "committing changes" for an apply that committed nothing, and "the worktrees were removed" before anything was applied.
- **Code without a language is shown as plain text.** Program output in an unlabelled block used to be coloured by a guess (a row of `#` became a comment).
- **The sidebar shows every model a chat used.** A chat where several vendors worked (a team, best-of-N) showed only the last model's logo; it now shows one logo per vendor (up to three, then "+N"), and hovering lists every model.
- **One picker row per model family.** A subscription that lists every effort and speed as its own model (Cursor lists 274) now shows one row per model, with chips for effort and Fast. The costliest choice asks for a second click.

Workspace view in the style of Orca (owner's request, with Orca's MIT source as the reference):

- **Sidebar: project → branch → agents.** Chats are grouped by git repository; each worktree gets a card with its branch name ("primary" for the main checkout), and the agents working on it sit inside with the model's logo, a short model name (opus-5.5, gpt-6-astra) and how long ago they ran. A spinning yellow ring shows how many agents are working on that branch; "+" starts a new chat on it.
- **Status bar along the bottom.** Each subscription's plan meters the way Orca shows them ("42% 2h 48m · 59% 4d 6h"), how many agents are working, how many need you, and Akron's memory. Click a meter for the Environment panel. The figures are kept between runs.
- **Agent cards in the corner.** When a chat you are not looking at finishes, fails or waits for your approval, a card says so with its title and model; click it to open the chat.
- **Sidebar controls like the Claude desktop app.** A Group / Sort / Show menu on Recents (group by project, section, status or none; sort by last updated, created or name; show archived chats, sub-chats and each status), New section, Reset to defaults, View all. The chat menu has Open in split view, Pin (P), Mark as unread (U), Rename (R), Fork (F), Move to section, Nest under (search the chats), Detach to top level, Archive (A) and Delete (D); the letters work while the menu is open. Folders are now called sections.
- **Menus are never cut off.** A chat's menu near the bottom of the list used to open under the Workspace section; menus now float above everything.
- **Chats sit in their real project.** The sidebar reads each chat's folder from its session, so chats group by project and branch instead of one "Conversations" list; the done / review / needs-you state is a small mark at the start of the row, so titles keep their room.
- **Claude Code plugin marketplaces.** Customizations → Marketplace can add a marketplace (owner/name or a git URL; Anthropic's official one is a click away), search and filter its plugins by category, and install or remove one. Skills, agents and commands go into Akron only; MCP servers stay off until you enable them. Nothing is downloaded before you click.
- **Complex builds use Swarm again.** With Swarm on, a build you call complex, full, complete, multi-page, full-stack or production-ready goes to a Supervisor, who splits it into parts that workers build in parallel ("make a complex 3d astrology website with full content" went to one model before). A single page, a few named files or a fix stays with one coder. The plan line no longer repeats itself.
- **The message queue is back as the default.** A message sent while the agent works is queued again (the tray above the box) and sent as its own turn when the current one ends, so it always gets an answer. Cmd/Ctrl+Enter, or Send now on a queued message, still tells the running agent at once, and it now replies to it first.
- **Projects page.** Add a project three ways: open a folder, clone a repository, or start a new one (Akron makes the folder, starts git on main and makes a first commit with a README). Every path can be typed (~/ works) or chosen; the last folder is remembered. The folders your chats already use are offered with Add / Add all (only those that still exist). Each project has settings (name, group, default model, Swarm, a setup script, environment variables, branch prefix, base branch), can be hidden and shown again, and can be removed from Akron (its files and chats stay). New chat starts in the project's folder.
- **Set up Akron.** The first launch opens a five-step setup: chat or terminal; your default agent (Claude Code, Codex, Gemini / Antigravity, Grok, Kimi Code, GitHub Copilot, Cursor Agent, Auto or the free models, each marked Ready / Not signed in / Installing, with sign-in in place); how much agents may do without asking; a look and a layout; and when to be told. Nothing is picked for you silently. "Set up later" puts everything back; open it again from the account menu → Set up Akron again.
- **Looks and layouts.** Eight looks (Akron, Graphite, Nord, Catppuccin, Solarized, Gruvbox, Dracula, Tokyo Night), each in dark and light and applied live; four layouts (Classic, Focus, Terminal-first, IDE).
- **A chat can be its agent's terminal.** ⋮ → Open in terminal shows the agent's own command-line screen, exactly as it ships, started in the chat's folder; pick the agent above it, Restart, or switch back to Chat.
- **Windows: no more "spawn ENAMETOOLONG".** Windows allows a command line of at most 32,767 characters, and Akron passed each agent's instructions and the task as command-line arguments, so a team worker or a long chat could stop with this error before it started. Long text now goes the way each agent's CLI documents: Claude Code reads its instructions from a file and the prompt from standard input, Codex the prompt from standard input, Grok from a prompt file, Gemini from standard input, and Kimi, Copilot, Antigravity and Cursor from a file they are told to read. The files are deleted when the agent exits. Agent processes also no longer flash a console window on Windows.
- **No DeepSeek key needed for Auto.** When you are signed in, Settings → Auto-Switch Brain says "Ready · by Akron (akroncode.dev)" instead of "Not Configured", and your own key is marked optional. Pick best models (the live test) is ranked by akroncode.dev too: only anonymous ids, model names and reply times are sent, and the answer is the tiers, nothing else. Akron's key on the server only picks models; the work itself always runs on your own.
- **Fewer Opus workers.** When the only model on your Claude plan is Opus (or Fable), team workers now implement on the same plan's Sonnet and Opus keeps the critical parts, instead of every worker running on Opus.
- **Chats keep saving with hundreds of chats.** Every chat that changes is now written to Akron's database (before, only the open one), and when the window's storage is full, older chats are kept as a short stub that loads in full from the database when you open it. A chat that finished in the background could be lost after a restart once storage was full.
- **Automations from any agent.** Asked in a chat to "set up an automation", Claude Code used its own timer, which vanished when its process ended and never showed on the Automations page. Akron's Automations now reach every subscription agent (with an Allow card in Ask mode), and the cards show the last run's answer as plain text.
- **Artifacts show what the agent made.** The pages, drawings and Markdown files written in a chat are listed first on the Artifacts page (with Open in IDE); one-line shell commands are no longer artifacts.
- **The chat keeps its folder.** A helper script the agent wrote in its own scratch folder moved the whole chat (IDE, Environment panel, next turn) into that temp folder; scratch and temp files are now ignored for the chat folder, the outputs list and project suggestions.
- **No more badges wrapping into tall ovals** (Mission Control's savings badge and others in Settings); the Project & Budget list keeps skill names whole.
- **Lighter database saves.** The database file (about 90 MB on a busy computer) was rewritten on the main thread 30 seconds after every burst of activity; it is now written in the background, at most every 5 minutes, with every change kept safe in its log meanwhile.
- **The terminal opens beside the chat.** A terminal button in the chat's top bar (and ⋮ → Open in terminal) opens the chat's agent (Claude Code, Codex, Gemini, Grok, Kimi, Copilot, Cursor or OpenCode) in a terminal in the right pane, next to Environment and Review; the chat stays in the middle and the same button closes it.
- **Settings search** finds Auto-Switch and Pick best models; the suggested next prompts under a reply no longer read like notes to itself.

## [1.7.39] - 2026-12-02

### A developer face for the name
- **"Akron Code" is set in JetBrains Mono** in the app's title bar and on every page of akroncode.dev, with "Code" in Akron green and a terminal caret; in the app the caret blinks while an agent is working (it stays still if you turn on Reduce motion). The font ships with the app (open font licence), so it looks the same on every computer.

### A team only when the work really splits
- **One app is one job.** With Swarm on, a big build used to go to a Supervisor and a team as soon as it named enough features, even when every worker would edit the same app (the costly runs on record: 44 minutes and 2.3M tokens with no answer). Akron now follows the rule Cursor's agents use: a team only for clearly separate parts (a frontend and a backend, an app and its API, separate services, deployment) or a list of parts you wrote, or when you ask for parallel agents. Everything else, however big, goes to one coding model. The Supervisor also plans the fewest workers that keep separate parts apart (most builds 2–3), and the model's own Swarm instructions say the same.

### Chats keep their session longer
- **Up to 6 chats keep a live Claude or Antigravity session for an hour** (was 3 for 15 minutes; 2 on a Mac with under 8 GB). A chat you come back to within the hour continues in its own process with its whole history and a warm cache, instead of re-sending everything, flattened, to a fresh one.

### Very long chats still start
- **A prompt over 400 KB goes to Claude Code through standard input.** A long chat flattened into one message could pass the command line's size limit, and the CLI never started. (Long tool output was already kept in a file with its start and end shown.)

### Hand a task to another model
- **⋮ → Hand off to another model.** The whole chat is saved to `.akron/handoff/<time>.md` in your project, a new chat opens with a short start (who worked on it, the goal, where it stands, the file) and the model picker opens. The model that takes over starts from a few hundred tokens instead of the full history, and can read the file when it needs a detail.

### At a limit: wait for free, or go on now
- **When every plan in a turn is at its limit, Akron says until when, and offers to continue then.** A bar above the message box reads "Every plan in this turn is at its limit until 14:20 (in 38 min)" with "Continue at 14:20" and "Not now". If you choose to wait, Akron sends "continue" to that chat by itself once the limit has reset (once, and only when the chat is idle), instead of you switching to a pay-per-token key or coming back to type it.

- **Plan usage before you send.** The Environment panel shows how much of each plan's limit is used ("claude · weekly · 61% used · resets Thu 09:00"), read from Claude Code's own rate-limit events. No sign-in token is read and no private service is called.

### Gemini through Antigravity is no longer cut off while it thinks
- **Ten minutes of quiet before Akron calls Antigravity stuck.** Gemini 4 Carbon High can think for several minutes without printing anything; after 240 s of silence Akron took it for a hung CLI and handed the task to another model (seen on a normal coding task). The other CLIs keep their 4-minute limit; `AKRON_CLI_IDLE_MS` still sets your own.

### From an issue to a merged pull request
- **Pull request & issues in the Environment panel.** For a project on GitHub or GitLab (signed in under Settings → Git accounts) the panel shows the branch's pull request with its CI checks ("3 passed · 1 failed"), a Merge button that asks once more before it squashes and merges, and Create PR when there is none yet. Under Open issues, "Work on it" opens a new chat that tells the agent which issue to fix, on which branch, to run the tests and to commit with "Closes #N".

### Parallel agents start at once
- **A worktree is ready before it is needed.** Every Swarm worker and every sub-agent that works in its own copy of the project used to wait while git checked out the whole project. Akron now keeps one copy prepared in advance per project and only switches it to the new branch, which rewrites just the files that changed; a new spare is made in the background and all spares are removed when Akron quits.
- **Isolated sub-agents can run the project.** A sub-agent in its own worktree now gets what Swarm workers already had: dependencies linked from your checkout, a private .env and database, its own server port, and your project's setup hook; and its git calls no longer block the app.

### Background agents report back
- **A sub-agent started in the background now comes back to the chat by itself.** Before, it only showed a notice and the model had to keep checking on it, so a chat that had already answered never used the result. When it finishes, its result arrives as the chat's next message (right away if the chat is idle, after the current reply if not), unless the model already read it. The model is told it does not need to wait or poll.

## [1.7.38] - 2026-12-02

### Half the tokens per request on API keys
- **The main agent sends 16 tools instead of 129.** On an API-key model every request carried all of Akron's tool definitions, about 62,000 characters (~15,500 tokens), most of them never used in a coding turn. It now sends the coding core (read, write, edit, search, shell, web, sub-agents) and one short list naming everything else. ToolSearch finds any of them ("word document", "image", "select:GenerateImage") and it is callable on the next step, so nothing became unreachable. Seen in the installed app on the same document request: 128 tool definitions and 98,307 characters per request on 1.7.37, 17 and 52,257 on 1.7.38 (about 11,500 tokens less on every request; the context meter went from ~25.1K to ~13.6K). Tools from MCP servers you connected are found the same way (find_mcp_tools names their servers) instead of riding along in full: in the installed app with four connectors the first request carried 128 definitions (60,169 characters) on 1.7.37. With Swarm switched on, Swarm stays in the list. `AKRON_FULL_TOOLS=1` or the `toolSurface: "full"` setting brings the full list back.
- **ToolSearch understands several words.** "word document" used to find nothing because the whole phrase had to appear in one description; each word now counts, and "select:Name1,Name2" picks tools by exact name.
- **Helper calls through a subscription CLI are lean.** The second-model review, commit and PR text, inline AI in the editor and prompt enhance ran through Claude Code with its whole default prompt and tool list (~22,000 tokens) for a reply that needs none of it. They now get Akron's short instructions and no tools, like the reply summary already did. They still go to a real model, never to the small local one.

### What four other agent apps cost, measured
- Orca, Emdash, Paradev and Cloudroom were taken apart from their shipped Mac builds and sources (docs/teardown/). All four run Claude Code underneath, so every call costs what Claude Code alone costs (33,113 prompt tokens on an empty project) plus what they add: Emdash and Orca's terminal about 500 fewer (their hooks), Orca with its skills +140 to +1,820, Paradev +2,137, Cloudroom +2,481 and a summary call after every reply. `evals/real/overhead.mjs` measures this with one real call per setup.

## [1.7.37] - 2026-12-02

### Edit your pictures through Grok
- **"Add a red awning over the door" now edits the picture.** EditImage asks your Grok subscription's image_edit first, on a copy of your file, and keeps everything else as it was. The API providers it used before mostly drew a new picture from the words.
- **A failed edit is never faked.** When nothing could edit the picture, Akron used to tint a box, draw a green frame and write your instruction on the image, and save that as the result. It now lists each provider's reason and saves nothing. Annotating a picture (drawing a labelled box on purpose) works as before.

## [1.7.36] - 2026-12-02

### Images from the subscriptions you already pay for
- **Grok makes your images.** Media Studio now asks your Grok subscription first: the Grok CLI has Imagine built in, so "make an image of…" works with no image API key (tested: a 1248×832 flat illustration in 43 s). A ChatGPT subscription is used the same way through the Codex CLI's image generation once it is signed in on a plan that includes it. API-key providers come after. Claude has no image model; it can draw an SVG, and Akron calls that a drawing.
- **No card for an image that was never made.** "I couldn't create ~/…/shop.png" showed a card with Copy, Edit and Upscale for a file that did not exist; a failed tool call or a path named in a sentence no longer makes a card.

### Images and video: a hung provider no longer sinks the request
- **One silent image API used to cost five minutes and the whole request.** Each provider now gets its own time limit (90 s for an image, 4 min for a video); one that does not answer is skipped and the next is tried. Before, GenerateImage gave up after 300 s with "The operation timed out." although other providers were set up.
- **Plain reasons.** A provider that answers with an image instead of an error message (Pollinations' "payment required") now reads "HTTP 402: payment required (no credit on this account)"; 401, 403, 404 and 429 are spelled out the same way.
- **A provider that hung or does not have the model is skipped for half an hour,** so the next request goes straight to one that works.
- **Claude Code waits for Akron's slow tools.** It gave up on an image tool call after about a minute while the image was still being made; the agent then could not say what it had made or who made it. The CLI now waits up to 10 minutes (Akron's own tools keep their own limits).
- **No fake images.** When real providers were tried and none could make the image, nothing is saved: the answer lists each provider's reason and how to fix one. (A simple offline drawing used to appear in the chat like a result.) The offline studio is still used for SVG, when you ask for it, or when no provider is set up at all.

## [1.7.35] - 2026-12-02

### Grok answers again
- **Every Grok turn came back empty.** The Grok CLI (1.0.x) writes its answer, its thinking and its tool calls in a format Akron did not read, so a chat on a Grok subscription showed no reply and no error. Akron now reads it: the answer streams in, tool calls show with their results, and tokens are counted.
- **Only models your CLI really has.** For a subscription whose CLI lists its own models (Grok, Antigravity, Cursor, Kimi), the picker and `/model` now offer exactly that list. Akron used to add ids from the vendor's API catalogue, such as "grok-4-fast", which the Grok CLI rejects; quick turns on a Grok account now use the CLI's own fast model.
- Whenever Akron answers with another model than the chat is set to (the model left the provider's list, the provider rejected it, or a CLI answered with its default), the chip says so, e.g. "grok-4-fast → grok-4.7-build-fast", with the reason on hover.

## [1.7.34] - 2026-12-02

### The model chip says where a chat really ran
- When the model a chat is set to cannot run (its account signed out or out of credit), Akron continues on another account and shows a notice. The chip used to keep showing the model that could not run; it now reads "grok-4-fast → claude-fable-5-2" in amber, with the reason on hover, until that model runs again or another one is chosen.
- **The real cause of "chip says grok-4-fast, Claude answers"**: the Single Model button kept the chat's model but took the account from the first model in your Orchestrator team when that model was not in the team. A model and its account now always go together: your own pick stays on its own account, and a team row is used whole, never mixed.
- Diagrams and SVG pictures in answers are shown at their own size instead of stretched to the full width of the chat.

## [1.7.33] - 2026-12-02

### Charts and diagrams in the chat
- **Drawn where you read them**: a ```mermaid block in an answer is shown as the diagram and a ```svg block as the picture, right in the chat, with Code to see the source and Copy. Both are shown as images, so an answer cannot run anything through them. A diagram is drawn once its answer has finished.
- **Agents answer that way**: asked for "a chart" or "a flowchart", Claude Code and the other agents put it in the reply instead of writing a web page and opening it in the browser pane; a file is written only when you ask for one.

## [1.7.32] - 2026-12-02

### A supported Electron, and the code index in native SQLite
- **Electron 43** (Chromium 150, Node 24) replaces Electron 33, which stopped getting security fixes in 2025. Console messages, extension loading and the offscreen UI check follow the newer APIs.
- **The code index lives in its SQLite file**: Node's built-in SQLite replaces sql.js for the index, so a project's index is no longer held in memory and an update writes only what changed, in one transaction, into the same file. Indexes made by earlier versions open as they are; a damaged index file is moved aside and rebuilt.
- **Icons are back**: since 1.7.22 every icon (Send, Add Context, the sidebar, the Environment panel) showed as an empty square, and the app's own typefaces fell back to the system font. Splitting the stylesheet into `src/styles/` left its font paths pointing at a folder that does not exist; they point at `src/assets/fonts/` again, and a test now checks that every font and image a stylesheet names exists.
- **Claude Code and other CLI agents can search the code index**: `codebase_search` is offered through Akron's tool bridge when a request asks for it, and bridge tools now run in the chat's own project folder instead of the folder the app started in.
- **A missing tool is installed or built, not a dead end**: every turn (Akron's own and the CLI agents') now follows one rule: use an equivalent tool, install what the job needs (project-local first, and say what was installed), or build it, including database clients such as psql, sqlite3 or DuckDB. It asks first only when you said not to change anything, or when an install needs a password, a payment or an account.
- **Notifications on unsigned Mac builds**: macOS now refuses native notifications from an app without a developer signature; when that happens Akron shows the same title and text through macOS's own notification instead of showing nothing.

## [1.7.31] - 2026-12-02

### UI checks that use the page
- **Flows before the verdict**: `verify_ui` can type, click, press Enter, pick an option, tick a box, wait for an element and go to another page before it judges the screen, so "sign in and check the dashboard" is one call. A step whose element is missing, or a wait that never comes true, fails the check and says which step and at which size.
- **Failed network calls**: every request that came back 400 or worse, or never came back, is listed with its method, address and kind (script, stylesheet, API call). The vision model is told about them, and without a vision model a failed call fails the check on its own.
- **One close-up of the failure**: on a FAIL the model marks where the problem is, and that part of the screenshot is saved as `failure.jpg` next to the others, so you open one small picture instead of the full set.
- Each check runs in its own private browser session that is cleared afterwards, so your own cookies never reach the page and one check's sign-in never leaks into the next.
- A call that fails at every screen size is listed once.

### One copy of the speech model in the repository
- The ONNX Runtime files that run Whisper (about 19 MB) were stored twice, once for the app's voice input and once for the Browser Bot extension. The repository now keeps one copy (`public/whisper`); the extension's copy is placed by `scripts/sync-ext-wasm.js` at install, start and build, byte for byte the same. The extension itself is unchanged: Chrome still finds the files in its own folder.

## [1.7.30] - 2026-12-02

### The blind tester, finished
- **It sees what it may call, not how it was written**: the exported signatures of the changed files and their schema statements (tables, Prisma models), never the code itself.
- **A mutation score for the change**: small, plausible bugs are put into the changed lines only, one at a time, in the throwaway copy, and the project's own tests run against each. Changes the tests do not notice are reported ("Tests miss 2 of 2 small changes to the new code").
- **"Send [falsify] to the writer"**: one click sends every blind finding and every missed change, each with the command that shows it, back to the chat, with the rule not to weaken or delete tests. In testing, the writer added boundary tests and the mutation score went from 0% to 100%.

## [1.7.29] - 2026-12-02

### Lanes for real databases
- **Each team worker gets its own copy of a local Postgres database** (`CREATE DATABASE … TEMPLATE …`); its private `.env` points at the copy, and the copy is dropped when the worker is done. If your dev server is holding the main database, the worker gets an empty one and is told to run the migrations: your connections are never cut. A remote database is never copied or touched, and the worker is told it is shared.
- **Its own Redis database** (a separate index per lane) when `REDIS_URL` is local.
- **Its own address**: `http://lane-<n>.lane.localhost:<port>` reaches that worker's dev server through one small local proxy, WebSockets included.
- **The Database Impact Card**: before a worker's changes are merged, new migrations and schema changes are named in a notice.
- In a team run on a demo project with a local Postgres: three workers got `shop_lane_0`–`2`, each dropped when its worker finished; the main database was unchanged.

### Fixed
- **"In ~/my-project, fix …" now works in that folder.** Only "work in …" was understood, so a request that named its folder the everyday way ran in the chat's previous folder: a team's worktrees and lanes never started and the IDE showed another project. An existing folder inside your home folder counts (not Downloads, Desktop and the like, and never a path that is only mentioned).

## [1.7.28] - 2026-12-02

### Tripwires
- **An edit that switches off a safety check is reported at once.** Turning off TLS certificate checks, accepting unsigned or expired tokens, letting requests skip auth in "test" mode, allowing any origin with credentials, pasting a test secret into app code, or removing a webhook signature or token check: Akron's own edit tools return a TRIPWIRE note with the result, so the model must undo it or say it was asked for, and a CLI's edits (Claude Code, Codex, …) raise a notice in the chat. Test files are left alone.

### The free Akron command line (packages/akron-cli)
- **A SaaS twin** for testing without real accounts or money: Stripe-style webhooks signed exactly like Stripe, with chaos (duplicates, out-of-order events, delays, bad signatures, stale timestamps); an OAuth 2 / OpenID Connect provider (PKCE, RS256 ID tokens, JWKS, refresh); an email/SMS code outbox; a test clock that expires tokens and codes.
- **`akron mcp serve`** offers the twin as MCP tools, and **`akron mcp install`** registers it with Claude Code, Codex, Antigravity, Cursor and Windsurf (only the "akron" entry is touched; each file is backed up once; `--dry-run`, `uninstall`). Checked with Claude Code as the client: it started the twin, read the sign-in discovery URL and moved the clock.

## [1.7.27] - 2026-12-02

### Every connection listed, Auto without a key verified
- **Network & Privacy lists "Share Akron Tiny examples"** with where it goes and what it sends; its switch and Local-only stop it, like every other connection Akron makes.
- **Auto mode without a key of your own**, checked end to end: a signed-in Akron Code with no routing key gets its Auto decision from akroncode.dev, which asks DeepSeek with the key set in the admin panel; signed out or offline, the built-in rules decide and nothing waits. Chats sent from your phone run through the same Auto on your computer.
- Settings search finds Network & Privacy ("network", "local-only").

## [1.7.26] - 2026-12-02

### Help train Akron Tiny, if you want to
- **"Share my examples to help train Akron Tiny"** (Settings → Orchestrator & Swarm → Akron Tiny → Training data). Off unless you turn it on, and only while recording is on. It sends the same records Akron already keeps on your computer, with keys, emails and home folders removed, to akroncode.dev under your Akron account, a few at a time; the server removes any key that slipped through again. They are used only to train Akron Tiny on rented GPU time, never on the website server. The panel shows how many were shared and how many are waiting, **Send now**, and **Delete what I shared**, which removes everything this account sent and turns sharing off.
- Settings search finds Akron Tiny ("tiny", "training data").

### Fixed
- A request without a body was sent with a JSON content type, which the server refuses; "Delete what I shared" failed that way in testing. Akron now sends the app version with its account requests too.

## [1.7.25] - 2026-12-02

### Use Akron from your phone
- **Your chats on your phone, end to end encrypted.** In Settings → Server & Pairing, turn on "Keep a connection open for my phone" and scan the QR code: akroncode.dev/remote opens your chat list, shows replies as they stream, lists the tools each step ran, lets you send a message, stop a run, and allow or deny an action. Every message is encrypted with a key that exists only on your computer and your phone (it travels in the part of the link after #, which browsers never send); akroncode.dev passes the frames along and cannot read them. Add the page to your home screen to use it like an app. "New pairing…" unpairs every phone at once.
- Tested end to end: a message sent from a phone screen ran on the computer, the reply streamed back with its tool rows, Stop ended the run, and the phone reconnected by itself after the app restarted.

### Work on your own server
- **A chat on an SSH host or remote server now works there.** With a server picked in the environment menu, a Claude turn wrote its files on this computer instead: Claude Code brings its own shell and file tools, and those act locally. Now Claude Code runs with none of its own tools and gets Akron's remote tools instead (command, read, write, edit, find, search), which run on the server in the folder you opened. API models already used Akron's routed tools; their commands now run in the server's folder too, not in a path that only exists on this computer. CLIs that cannot be limited this way (Codex, Antigravity, Grok, Kimi, Copilot, Cursor) are left out of a remote turn, with a notice.
- No more "Project folder: /home/… is not available (is its drive unplugged?)" when the folder is on the server.
- A command that fails on the server reports its exit code even when it printed something, and a folder given as `~/…` works.

### Token counts you can trust
- **Claude turns showed almost twice the tokens they used.** A turn's usage was normalized twice on its way to the token chip, and the second pass added the cache reads again: a Claude Code turn of 204,363 tokens (18,745 input, 180,460 read from cache, 5,158 output) was shown as 384,823. Every Claude turn through the subscription was affected, and so were the estimated costs. Fixed and covered by a test; the CLI's own figures and Akron's now agree.

### Folders and selection in Recents
- **Select several chats from the Recents header.** A Select button next to "Recents" turns on checkboxes; then Delete, or Move… to a folder, for all of them at once (the row menu's "Select…" and ⌘/Shift-click still work).
- **Your own folders.** "New folder" in the Recents header, drag chats onto a folder, or ⋮ → Move to folder…. Folders sit above the project groups, can be renamed or deleted (deleting a folder keeps its chats, back in their projects), and stay after a restart.
- A chat's ⋮ menu near the bottom of the window opens upward instead of running off the screen.

### `/model <name>`
- **Switch model by name, as in Claude Code:** `/model opus 5.5` or `/model claude-opus-5-5` puts the chat on that signed-in model (Single Model). `/model` alone still opens Models & Accounts. The phone link can start a new chat on a named model the same way.

### Fixed
- The phone page showed the menu and composer when they should be hidden, and an old copy of its style sheet could be served for hours after an update; its files are now versioned by content.
- On an SSH host or remote server, the folder shown in the message bar and the Environment panel is the one on that host, not a scratch folder on this computer.

## [1.7.24] - 2026-12-02

1.7.23 was tagged but not published: the Linux x64 build server ran out of disk while compressing the 1 GB package (it now frees space first). Everything in 1.7.23 ships here.

### Windows: the same protection as on macOS and Linux
- **Commands run in a sandbox on Windows.** Akron's shell commands ran unsandboxed on Windows (only Akron's own command checks). They now run at low integrity, the mechanism behind Chrome's and Internet Explorer's sandboxes: a command can write in its project folder and its own temp folder, and nothing else of yours — tested on Windows 11 ARM64, where a write to Documents is refused and a write in the project works. The helper is compiled once with the .NET compiler that ships with Windows; until it exists, commands run as before. The network is not blocked on Windows.
- **Your keys are protected by Windows.** The key that encrypts your saved API keys was a plain file on Windows, where file permissions mean little. It is now wrapped with Windows' DPAPI, so only your Windows account on this computer can unwrap it; an existing key moves under DPAPI on the first start and the plain copy is erased.
- **The dev-server button finds your own server on Windows.** Akron could not tell which program owned a port on Windows, so another app on a common port looked like your project's server. It now reads each listening program's command line and counts a server as yours only when it runs from inside the project folder.

## [1.7.23] - 2026-12-02

### A fix stays with one coder
- **Bug fixes no longer go to a team.** In our real coding evals a request to fix a failing test ("the tests fail … find the bug and fix it …, make sure free slots … are offered, and run the tests") was sent to a Supervisor and two workers with Swarm on: 84 s and 710K tokens for a one-character fix that Claude Code alone did in 23 s with 139K. A request to fix existing code now stays with one coding model unless it lists three or more separate parts or asks for a team.

## [1.7.22] - 2026-12-02

### Teams build screens that show the data
- **One API contract for every worker.** In a recorded clinic build the frontend worker read `upcomingCount` while the backend worker sent `upcoming_count`, so the doctor dashboard showed zeros with 15 appointments in the database; all 97 tests passed because they only called the API. The plan now writes the routes, exact JSON field names, login token and error codes once and gives the same text to every worker that touches them.
- **The review looks at the screens.** The Supervisor now opens each main screen with the seeded data, signed in as each role, and compares it with what the API returns before saying the job is done.
- **Worker tokens count up live.** A team worker's card showed its tokens only when it finished; it now counts up while the worker runs, like the main turn.
- `/usage` counts every model call inside a CLI turn (it said "1 call").

### Fixed
- **/context works again, with the right figures.** It read a variable that did not exist and stopped with an error; it now shows the model that actually ran and the measured context, the same figure as the Environment panel (it had said `grok-4.7` and 0.1% from a character count). `/cost`, `/usage` and `/insights` price this conversation's last run with cached tokens at their own rates.
- **Copying an image or file from a message shows its confirmation.** The copy worked, but the "copied" notice threw an error instead of appearing.
- **Dragging a file from the IDE's file tree into the message box attaches it.** The drop failed silently (it measured the file with a Node-only API that the window does not have).
- **"+ Add Manual" in Memory and "+ New" in Notebooks ask for the text in the app.** They used the browser's prompt box, which the desktop app does not have, so the buttons did nothing.

### Under the hood
- **No source file over 3,000 lines** (Gemini audit, claim 12): the agent loop moved out of `llm.js` (4,709 → 1,728 lines) into `agent-loop.js` and `agent-loop-parts.js`; slash commands out of `App.jsx` (3,472 → 2,636); the stylesheet into four parts; `ipc-features.js` and `WorkspaceViews.jsx` into two parts each. Behaviour is unchanged.
- **New checks catch two kinds of slip before release**: a name used in the window's code that is never defined (how the four bugs above were found), and a name imported from another file that the file does not export.

## [1.7.21] - 2026-12-02

1.7.17 to 1.7.20 were tagged but never published, each stopped by the build server: 1.7.17 and 1.7.20 by tests that need the external REA engine (it could not start there; those tests now skip with a reason on such machines) and a background-process test that raced on a slow machine; on Windows, 1.7.18 extracted Node with Git's GNU tar (which reads "C:\" as a remote host) and 1.7.19 unpacked Python on drive C: and could not move it to the repository on D:. All are fixed; everything below ships in 1.7.21.

### Fewer tokens on UI work, true context on long runs
- **Akron's own tools are sent by group.** A website or UI request gets only the UI check and in-app browser tools (21 definitions instead of 66, about 4K fewer tokens on every step); memory, media, skills, computer use and the IDE come only when the request needs them.
- **The context figure stays measured.** After a long, screenshot-heavy build the panel said "99% of the window used" because a rough estimate of the stored chat replaced the measured last-call context; the measured figure now always wins, and an estimate never triggers automatic compaction.
- **The side browser follows the build.** The page opened when index.html was written and kept showing it without its styles; it now reloads when files beside it change, without switching panes.

### Ordinary jobs in the app: about 3x fewer tokens, measured
- **Solo turns carry only what they can use.** The sub-agent roster, the skills catalogue, the team note and the lean-code rule are left out of a one-coder turn (it has no Task or Skill tool); they were about 13K of the 29K characters the first in-app solo turn still sent.
- **A folder path no longer pulls in all of Akron's tools.** "~/akron-showcase/…" matched the word "akron", which attached 133 tool definitions (about 16K tokens a step) to a two-line job.
- Same request in the installed app ("write a small script, run it, tell me the result"): 176K tokens and about $1.50 at list price before, **59K and about $0.60** after.
- **The team's review checks every requirement**, including each stated way to open the result (a forced team build of a 3D site passed its own review over a dev server but did not open directly from disk).

### Honest cost
- **Cached prompt tokens are priced at their own rates** (a cache read at a tenth of the input price, a cache write at 1.25x) in the token chip and the new cost line under "Now running"; a 146K-token turn that was mostly cache reads had been shown as "est. $2.23". On a subscription the line says the plan covers it.
- **What the context is made of**: each turn reports its instructions, project memory, skills, folder, tools and conversation sizes for the Environment panel.

### About three times fewer tokens on ordinary coding jobs
- **Lean solo turns.** When one coding model does the job through a subscription CLI, Akron's short instructions now replace Claude Code's own and the agent carries only the coding and web tools; project memory, the folder, skills and your directives are all kept. Measured with the same CLI and model: "write fib.py, run it, tell me the 20th number" 71.7K → 22.2K tokens; a small HTTP server with a passing test 73.8K → 24.5K. Cursor on Auto used about 41K for the same fib job. Requests that need Akron's own capabilities (browser, computer use, images, slides, teams, memory) keep the full instructions.
- **Team planning is cheap.** The Supervisor's planning step had no real cap on the Claude CLI (175K tokens to plan a small notes app). It now sees the folder listing, plans an empty folder in one turn with no tools, and gets at most four rounds of reads otherwise.

### See who is working and what it costs, live
- **"Now running" in the Environment panel**: the model, the provider (for example "Claude subscription · Claude Code CLI"), the brain's plan, tokens in (and how many were cached) and out, and the time, updating while the turn runs; afterwards it shows the last run.
- **True token totals for CLI turns.** Akron kept only the last model call of a Claude CLI turn: a 13-minute build was saved as 232K tokens with 1,169 output. Every call is now added up.
- **No more false "almost out of room".** The summed tokens of a turn were compared with the context window ("102% of the window used" at about 15%); the context is now the last call's size, and old figures no longer trigger an automatic compaction.
- **Cursor runs are counted in full**: cache reads, cache writes and reasoning tokens were dropped (a 41K-token turn showed as about 10K).

### Import your Claude Code conversations
- **New, as in Grok Build:** a banner on the empty chat finds Claude Code sessions on this computer and brings them into Recents with one click; they open with their turns, tool steps and their own project folder, and you continue them in Akron. Importing again updates the same chat when the session changed. Also in Settings → Import & Migrate. Claude Code's files are never changed; very large sessions keep their latest 300 messages within a size budget.

### Faster code search
- **The code index is no longer rewritten on every search** (Gemini audit, claim 9). Each search used to read the whole index from disk, re-scan the project, write the whole index back even when nothing had changed, and read it again. Indexes now stay open in memory, are written only when files changed, and one index pass runs at a time per project. An index rebuilt by the command-line tool is picked up automatically.

### Everything a new computer needs ships inside the app
- **Node.js (with npm), Git, Python and the core language servers are now in every installer.** Tested with nothing on PATH but `/usr/bin:/bin`: the bundled Gemini and Kimi CLIs used to die with "env: node: No such file or directory", the IDE could neither install nor start Pyright or the TypeScript server, a Windows PC had no Git for team worktrees and checkpoints, and the Word, PowerPoint, Excel and PDF skills had no Python. All of that now works on a computer with none of these installed.
- **What ships:** Node.js 22.23.5 with npm, Git 2.56.1 (GitHub Desktop's portable build), Python 3.12.16 with the packages the Office skills import (lxml, defusedxml, pypdf, openpyxl, python-pptx, pdfplumber, Pillow, pandas, reportlab, pypdfium2), and the TypeScript/JavaScript, Python (Pyright) and HTML/CSS/JSON language servers. Each download is checked against its publisher's checksum at build time, and every build checks that each one runs.
- **Your own tools still win.** The shipped Node goes last on PATH; the shipped Git and Python are used only when the computer's own cannot run (Windows without them, or a Mac without the developer tools, where `git` and `python3` are stubs that open an install dialog). A language server you installed is used before the shipped one.
- The installer is larger (about 700 MB more unpacked); nothing has to be downloaded or installed on first use.

### UI checks that cost almost nothing (`verify_ui`)
- **New tool: `verify_ui { url, expect }`** (Gemini audit, module 3). Checking that a page looks right used to be a loop of screenshots on the agent's own model; every picture stayed in the conversation and was sent again on every later step. `verify_ui` opens the page in a hidden window at desktop and phone sizes, catches a page that did not load, a blank page and console errors without any model, and only then shows the screenshots to the cheapest model on your subscription that can see images (Haiku on Claude). The agent gets a few lines back: PASS or FAIL, what is wrong and where, console errors. A model that is out of credit or signed out is skipped for the next one. Claude, Gemini and Codex agents reach it through Akron's tool bridge.

### A brain that decides who does the work
- **New: the dispatcher** (`electron/dispatch.js`). For every request it picks one plan: a quick reply, one fast model, one coding model, one strong reasoning model, or a Supervisor with a team. It also picks how hard to think and which tools to carry. Hover the model name under a reply to see the plan and why. Tested on 30 requests from "hi" to "prove the Riemann hypothesis", including websites, Android and desktop apps (`test/dispatch.test.js`).
- **Maths, proofs and research go to one strong reasoning model, never the fast tier and never a team.** "Prove or disprove the Collatz conjecture" used to score as a simple question for the fast model; a long pasted maths problem went to six agents for 25+ minutes.
- **Reasoning turns are lean.** For those requests Akron's short reasoning instructions replace Claude Code's own, and the agent carries only shell, files and web search. Measured on the same proof: 8.8K input tokens instead of 36.8K (3x cheaper), with a better-organised answer: verdict first, sections, rendered math.
- **Auto mode follows the brain's floor**: whatever the model classifier says, a proof or open problem goes to the strongest reasoning tier ("Prove that the square root of 2 is irrational" went to Haiku).
- **Simple questions get quick answers**: a question with nothing to do on the computer ("What is 17 × 23?") goes to a fast model with a short prompt and no tools, instead of carrying the full agent's instructions (a one-line reply cost 52K tokens). Anything that asks to find, make, remember, open or run something keeps the full agent.
- **A team is formed only for a real multi-part build**: several features or deliverables, with Swarm on. One page in a few named files stays with one coder (workers would collide on the same files).

### You are in charge of a running team
- **One page in a few named files stays with one coder, however long the brief** ("Three.js" and other library names are not counted as files).
- **Messages you send while a team works now reach the team.** "stop", "enough" or "give me what you have" ends every worker at once and the Supervisor writes the answer from what is done; anything else goes on the team's board and into the Supervisor's brief. A stop while the Supervisor is still planning ends the run at once (nothing was built). Before, "stop and give me what you got" and "i said stop now" appeared in the chat and reached nobody.

### Small jobs stay with one agent when Swarm is on
- **A short job over a few named files no longer starts a team.** "Write fib.py, sieve.py and wordcount.py and run each" was sent to a Supervisor and three workers: 455K tokens and 66 seconds for three small scripts. Akron now forces a team only for big multi-part work; steps you ask for "one at a time" or "in order" are never split across parallel workers. Research, maths and analysis are never split across a team either: a long pasted maths discussion took six agents over 12 minutes, where one agent answers in about two. Ask for a swarm or parallel workers by name and you still get one.

### Every conversation is isolated, like a session in Claude's app
- **Each conversation keeps its own side panel and its own browser tabs.** A new conversation used to show the website another conversation had open on the right. Now a new conversation starts with the Environment tab; switching back to a conversation brings back the panel tab and the browser pages it had. A link you click opens in the browser of the conversation you clicked it in.
- **Open tabs survive quitting.** The app now writes its saved state to disk when it quits; open conversation tabs sometimes came back empty after a restart.

### Clean, detailed answers
- **Math renders** in answers (inline and block LaTeX, through KaTeX), as in Antigravity and Claude. Code and dollar prices are left alone. Square roots, wide hats and other drawn symbols now show: the chat's link filter had a regex slip (an unescaped hyphen made a range over the digits) that stripped SVG drawing data, so √ came out blank. Script links stay blocked.
- **Finished work gets a full write-up**: a short summary first, headed sections, bullets with bold lead-ins, exact numbers and paths, rendered math, and a Sources list when the web or papers were used. Short questions still get short answers. Team (Swarm) answers follow the same shape.

### Team workers cost less
- **Claude workers and the planner use Akron's short instructions instead of Claude Code's own** (their file and shell tools stay), and are told to work in as few steps as they can. Measured with the same isolated setup: about 5.6K tokens a step instead of 11K, 35% cheaper on a small job and more on long ones. `AKRON_FULL_WORKER_PROMPT=1` keeps the old prompt.

### Fixed
- **Pause and Resume are gone; Send and Stop stay.** Tested in the app: with a subscription CLI agent, Pause only held Akron's own steps while the CLI went on and finished the whole job "while paused". Rather than a button that looks like it works, the composer now has the two that always do: **Send** (while the agent works, your message goes into the running turn and it reads it at its next step) and **Stop**.
- The shell guard that keeps agents away from your SSH keys, cloud credentials and Akron's secrets now also knows Windows paths (PowerShell `$env:USERPROFILE`, `%USERPROFILE%`, `C:\Users\…`) and saved browser passwords and cookies (Chrome, Edge, Brave, Firefox).
- A team no longer plans a "final write-up" or "merge the results" task for a worker: every worker starts at once, so that task ran with nothing to merge (it finished in 84 seconds while the work it should summarise ran for 25 minutes). The Supervisor writes the final answer after everyone finishes, as intended.
- The combined Windows installer (x64 and ARM64 in one 1.6 GB file) is no longer published: nothing offered it (the site and the updater use the per-architecture installers), and with everything now bundled it would pass GitHub's 2 GB file limit.
- A test file run on its own no longer writes into your real debug log (it goes to a temporary folder).
- **Finished tool rows read in the past tense.** A failed command showed "Running cd …" next to its warning icon after the turn had ended; it now reads "Ran cd …" with the warning ("Failed").
- **The Summary under a reply says what was done, not what was asked.** After a run was stopped having written one file, the recap said it had created two files, run the script and added the result. The recap now reads what the tools really did; a stopped run gets a plain line ("Stopped before finishing. Changed so far: primes.py."), and a summary that names a file nobody touched is dropped. After a team run it also counts the files and commands of every worker (it said "no files were changed").

## [1.7.16] - 2026-12-02

### Team runs use far fewer tokens
- **Workers get short instructions.** Each Swarm worker, the planner and the review step carried Akron's full instructions (about 9,000 tokens) on every step. They now get a few lines saying where they work and how to finish; the task itself comes from the Supervisor. `AKRON_FULL_WORKER_PROMPT=1` restores the old prompt.
- **Workers get only the tools their job needs.** On Claude, a worker gets the file and shell tools (Bash, Read, Write, Edit, Glob, Grep) and the planner read-only tools; on API-key models, workers get the coding core instead of all 132 tool definitions.
- **Measured:** the same two-agent job (a module and its tests) went from 266K tokens to about 57K, in 1.5 minutes, tests passing.
- **Small team jobs get a mid-tier Supervisor.** A short request that touches one area (a module and its tests, say) is planned and reviewed by a mid-tier model at medium thinking instead of a frontier model at high thinking. Big, security or architecture work keeps the frontier Supervisor; a Supervisor you pinned is always kept. Plans of one or two tasks are reviewed by a mid-tier model too. The model is picked only from subscriptions that passed the live check before the run and are usable at that moment. `AKRON_FRONTIER_SUPERVISOR=1` turns this off.

### Fixed
- The live progress checklist no longer floats over the reply: text scrolled underneath it and was hidden.
- A file-watch test could miss its first event on a busy machine.

## [1.7.15] - 2026-12-02

### The team board is back as cards, beside the chat
- **The Environment tab shows the full live team board**: one card per agent with its model, tier, tokens, skills and what it is doing right now, plus the stages, the live feed and the team's messages — the board that used to fill the chat, now in the side panel. The short list from 1.7.13 is gone.

### Simpler live status in the chat
- The status line ("Supervisor is planning the work · run python3 · 42s") stays on one line; a long detail is cut at the edge instead of wrapping onto three lines. The chat shows only the last three team updates, one line each; the full feed is on the board.

### Where links open
- **Choose where web links open**: beside the chat in Akron's own browser (the agent can see and act on the page) or in your default browser. Asked once, the first time you click a link; change it in Settings → General. ⌘-click (Ctrl-click) opens a link the other way.

## [1.7.14] - 2026-12-02

### Swarm workers get lanes that can run the project
- **Each worker's worktree now has what the project needs to run** (Gemini audit, claims 1–3): dependency folders (`node_modules`, `.venv`, `vendor`) linked from the main checkout, a private copy of the project's ignored `.env` files and SQLite databases, its own free port (written into its private `.env` and told to the worker), and the project's `.akron/worktree.json` setup hooks. Before, a worker got only the tracked files: it could not run the app, or ran it against your real database on the same port as everyone else.
- Only files git already ignores are linked or copied, so a worker can never commit them. Where `.gitignore` says `node_modules/` (folders only), a link would have looked like a new file; a rule in the repository's local `.git/info/exclude` covers it, and `.gitignore` is never changed.
- **Swarm's git calls no longer block the app**: all of them (worktree create, commit, merge, apply, cleanup) now run asynchronously with a time limit.

### Blind test in Duet Review
- **A second model can now test the change by running it, without seeing it** (Gemini audit, claim 13). Tick **Blind test** in Duet Review: the reviewer's model gets a throwaway, runnable copy of the project (uncommitted work included, dependencies and a private database through Lanes) and your request, never the diff, and tries to show the request is not met: it runs the tests, starts the app on its own port, sends requests, tries edge cases. Each failure it reports comes with the exact command that shows it. It fixes nothing and cannot touch your project; the copy is removed afterwards. Before, the reviewer only read the diff and ran nothing.

### A promised local URL keeps working
- **"Start the dev server and tell me the URL" now gives a URL that answers.** An agent often starts the server with its own CLI's background shell, which dies when that CLI exits at the end of the turn (in testing: a finished clinic app on port 3003 stopped answering a minute later). When a turn ends and its answer gives a local URL in the project that nothing answers, Akron starts the project's own dev/start script on that port with `akron-bg`, which outlives the turn, and says so.

### Fixed
- **A new folder named in the request is used from the start.** "Work in the folder ~/akron-clinic. Build…" only took effect if that folder already existed; otherwise the run stayed in the conversation's previous folder (once, inside another project) and the IDE never showed the new project. A missing folder inside your home folder is now created and becomes the conversation's folder.
- **The account menu keeps its width with the sidebar collapsed.** It was squeezed into the narrow rail, with every label wrapping word by word.
- **The summary under a reply always belongs to that conversation.** After switching conversations, the previous conversation's summary and suggested prompts stayed on screen until a new one arrived.

## [1.7.13] - 2026-12-01

### A clean look, and a chat that reads like a conversation
- **New default finish: Clean.** Flat neutral surfaces, no carbon weave, no rim light, no glow, no shimmering text, nothing that moves on its own. An install still on the old default moves to it once; Emerald Carbon and the other finishes stay in Settings → Appearance.
- **The team's cards are out of the chat.** A Swarm run used to fill the chat with stage tabs and a grid of worker cards. The chat now shows what is happening in plain lines and one "Team of 5 · 2 done" link. The cards, stages and message board are in the **Team** tab of the right panel, which opens once when a team run starts.
- **The Environment tab has a Team section**: the supervisor and each worker with its model, tokens and what it is doing right now, the count done, the total tokens, and a link to the full board. A team run brings that tab up once.
- **The IDE follows the folder the run really works in.** When a request named a folder ("Work in the folder ~/my-app"), the agent worked there but the IDE, the Environment tab and the composer kept showing the conversation's previous folder, so the new files were nowhere to be seen.
- **Each conversation opens its own project in the IDE.** A conversation that starts a new project inside its folder ("make a small website" writes `small-website/index.html`) moves into that project, so the IDE, terminal and Environment tab show only the website. The folder that holds every project (`~/Akron Bot`) is never used as one conversation's folder; a conversation pointed at it gets a folder of its own. Checked by hand: switching between conversations keeps each one in its own project.
- **A missing Python (or other) language server installs itself** the first time a file needs it, instead of the IDE showing "No Pyright found… run Install from the command palette". Servers Akron cannot install still show how to get them.
- **An older conversation whose files are elsewhere is put right too.** When a conversation is opened, its folder is checked against the files it actually wrote; if they are all in another project folder, the conversation moves to that folder (once, so a folder you pick by hand afterwards is kept).
- **A web app's page is previewed at its server address.** The built-in browser opened a freshly written `index.html` as a bare file, so an app with its own server showed unstyled text. A page inside a project with a dev/start script now opens at the running server, or not at all until one is up; plain static pages open as before.
- The team's final answer is asked for as plain prose and ends with what was skipped or not checked.

### "Send now" no longer stops the work in progress
- **Pressing "Send now" on a queued message cancelled the running turn** — in testing, a five-agent Swarm four minutes in — and then showed "The provider rejected this run." The message now goes into the running turn, exactly like typing and pressing Enter. A queued message with files stays queued until the turn ends.
- **A turn you stop is not an error.** A cancelled run was reported as "The provider rejected this run."

### Akron Tiny is part of the app and learns from every turn
- **No Remove button.** Akron Tiny is a fixed part of Akron Code; it can still be switched off.
- **Example memory.** Each recorded turn is an example of what a request needed (tools or not, a team or not, how big). A new request is compared with the most similar past ones, with no training run and in under a millisecond. Measured on one real history, newest 60 requests predicted from the older 137: "needs tools" right 92% of the time when it answers (it answers 50 of 60), against 67% for always guessing the usual answer and 72% for the untuned model. On a smaller, older slice it only tied the usual-answer guess, so for now it **only watches**: its guess is saved beside what really happened, and Settings shows the running score. Nothing is routed by it yet.
- **"Learn from my past chats"** imports the turns already in your history on this computer as examples.

### Fixed
- A slow start of the bundled REA binary on a busy build machine failed two release builds; that check is now skipped when the binary does not start in time.
- A test that timed the parallel sign-in check in milliseconds failed the 1.7.12 release build on a busy machine; it now checks that the probes overlap. 1.7.12 was never published; its changes ship here.

## [1.7.12] - 2026-12-01

### Akron Tiny: collecting the examples it will learn from
Akron Tiny is the stock model today; it has not been trained on Akron's work. This release adds the first step: an optional recorder that writes down what each request turned out to need.
- **Settings → Orchestrator & Swarm → Akron Tiny → Training data.** Off until you press "Start collecting". The block shows how many examples there are and their size, opens the folder, exports a training file, and deletes everything (with a second click to confirm).
- **What one record holds:** your request (first 2,000 characters, with keys, tokens, emails and home folders removed), which model answered, which tools it called, whether a team was used, any switch to another model, tokens, time, and whether it finished. A message sent into a running turn is recorded as "steer"; one queued with Cmd/Ctrl+Enter as "queue"; a summary a cloud model wrote under a reply is kept as an example to imitate.
- **Where it goes:** `~/.autobot/tiny-dataset`, readable only by you. Nothing is uploaded; the module has no network code. It stops at 50 MB.
- **What is recorded:** chat turns and automation runs. Swarm workers, sub-agents, model checks and the parts of a split message are not.
- "Export training file" writes chat-format lines for four jobs (routing, tool picking, mid-run messages, summaries). Failed and stopped turns are left out of the routing examples. No training run exists yet.

### Fixed
- **Akron Tiny suggested prompts from its own instructions.** Under a reply about listing a folder it offered "Add a password reset link to the login form", copied from the worked example it is given. Such suggestions are now dropped, and when fewer than two remain the selected model writes the recap.
- A timing check in the tests (`under 20 ms`) failed the 1.7.11 release build once on a busy machine. It now only rules out a network wait.
- The release build asked akroncode.dev which version it serves immediately after uploading; the answer is cached for 60 seconds, so the 1.7.10 run was marked failed although the upload had succeeded. It now asks again for up to three minutes.

## [1.7.11] - 2026-12-01

### Akron Tiny — a local helper model, zero tokens
- **Settings → Orchestrator & Swarm → Akron Tiny.** One click downloads a small model (1.56 GB, from Hugging Face, checked by SHA-256) and a small runtime. Nothing is added to the installer. It runs in its own helper process and uses about 0.5 GB of memory.
- **What it answers, on your computer, at no token cost:** greetings and small talk, and the summary and suggested prompts under each reply. If it is missing, off, slow or fails, the message goes to your models exactly as before.
- Measured untuned on an Apple-silicon Mac: 0.4–0.9 s per answer once running. Routing (7 of 10 right) and tool picking are not good enough yet, so it does not do those; that waits for fine-tuning.
- Base model: MiniCPM5-2B by OpenBMB (Apache-2.0). Needs Node.js 20 or newer on the computer.

### Lean code rule
- Coding turns now carry a short rule set (about 650 tokens): make the smallest complete change, reuse what the project already has, add nothing nobody asked for, and still keep tests and safety checks. From Ponytail by DietrichGebert (MIT). Turn it off with the `leanCode` setting or `AKRON_LEAN_CODE=off`.

### Automations: you can see a run, and the page hears when it ends
- **A running automation shows what it is doing.** The card shows "Running", a clock, and one plain line (for example "Reading src/app.js" or "Running npm test"). Before, the only sign was a greyed "Running…" button and "Runs (0)" until the run finished, which looked stuck.
- **Scheduled and file-triggered runs now update the page.** The scheduler's "finished" signal reached the window under the wrong name, so the Automations page only refreshed after a manual "Run now". The run list was also cached and did not grow until reopened.
- **A long scheduled run no longer undoes your changes.** The scheduler wrote back the copy of the list it had read before the run, so an automation created, edited or deleted during a run was lost when the run ended.
- **A run now finishes its job before it answers.** An automation runs with nobody watching, but the model was not told so: a test run answered "the scan is still running in the background, I'll report once it finishes" and stopped. Every run now starts with a note that it is unattended, must not leave background work or ask questions, and (in Plan mode) is read-only with the reply as the report.
- **Saved runs show the real model and the tools used.** The runner listened for event names nothing sends, so every run recorded 0 tools and the default row's model name instead of the model that answered.
- **A file-watch automation cannot start itself in a loop.** Files the run writes into its own folder, and Akron's own `.autobot` bookkeeping, no longer count as a change for 5 seconds after the run ends.
- **The edit form shows the automation's real folder.** For a folder that was not the current workspace or a project, the picker displayed "Current Workspace"; it now lists the folder and shows the full path under the picker. Opening a finished run and typing a follow-up works in the folder the automation ran in.
- **One copy at a time.** "Run now" on an automation that is already running (from its schedule or a file change) is refused instead of starting a second copy, and the status survives leaving the page and coming back.

## [1.7.10] - 2026-12-01

### Cost: every message is smaller
- **"hi" costs nothing.** A bare greeting or thank-you at the start of a chat is answered by Akron itself: no model call, zero tokens, instant.
- **Short conversational messages use a lean turn.** The prompt is under 100 tokens instead of Akron's full instructions, no tools are attached, and under Auto or the Orchestrator the message goes to the model with the least overhead (an API-key model first, then Claude's CLI started without its own instructions and tools). Measured on the real Claude CLI: 22,700 tokens before, 656 after; first words in 1.2 s instead of 2.4 s.
- **Normal requests carry about half as much.** Measured on a real coding request: instructions 126,000 → 35,000 characters, tool definitions 190 → 130 (80,000 → 60,000 characters). The list of sub-agent personas is now names plus a few descriptions (83,000 → 4,000 characters); a project's standing instructions are capped at 10,000 characters with a pointer to the file; duplicate and housekeeping tools are no longer advertised (they stay callable by name and through ToolSearch).
- **Helper calls are lean too.** The reply summary, suggested prompts, titles and commit messages used a full model call each; through a subscription CLI that was about 20,000 tokens per reply. They now send only their own short instruction, and none is made after a short reply such as a greeting.
- **More small talk is recognised** ("how are you today?", "what can you do?", "which model are you?", thanks and acknowledgements), so it takes the lean path. Nothing that asks for work does.
- **Cost guard.** One Swarm worker is stopped at 3,000,000 tokens and one team run at 12,000,000 unless you set your own budget; the Supervisor continues with what is on disk. In testing a single worker had used 34 million tokens with nothing to stop it. `AKRON_WORKER_TOKEN_CAP` / `AKRON_RUN_TOKEN_CAP` change the limits (0 = off).

### Speed
- **One live CLI process per conversation (Claude and Antigravity).** Follow-up turns write only your new message to the conversation's `claude` / `agy` stream-json process instead of spawning a fresh CLI and re-sending the whole history and system prompt. Editing, retrying, forking or compacting the history, or changing model, folder, permission mode or MCP servers starts a fresh process with the full history as before. Idle processes stop after 15 minutes, at most 3 stay alive, and Stop, deleting the chat and quitting kill them (`electron/cli-runner.js`, `electron/cli-session-history.js`). - **The warm CLI pool never refilled after the first turn.** Its in-flight marker was cleared before it was set, so every later pre-warm returned the worker the first turn had already used and the next turn spawned cold.
- Measured on the real CLIs, 2nd/3rd turn, ~12K-char system prompt (`node scripts/bench-cli-sessions.js`): Claude Haiku 1.49 / 1.47 s before → 1.13 / 1.09 s with the pool fixed → 1.14 / 1.04 s with the conversation process; Antigravity Flash 4.89 / 4.85 s → 3.78 / 3.16 s → 2.23 / 2.30 s. With 40K chars of earlier conversation: Claude 1.35 / 1.65 s (pool) → 1.27 / 1.32 s (process), Antigravity 2.69 / 3.23 s → 2.40 / 2.43 s.

### Auto-router
- **The Auto-router ("ignition") can be any connected model**: Settings → Auto router → *Option D — Any connected model* lets you pick a subscription (Claude, Antigravity, Codex, Grok, Copilot CLI or OAuth) or API-key model. It is called through the same path as a chat turn, with the same 3.5 s budget and offline heuristic fallback, and also picks the Swarm supervisor. Only the model's identity is saved, never its credentials.

## [1.7.8] - 2026-12-01

### The work never stops when a subscription runs out
- **A spent subscription is skipped as a whole.** When Claude (or another subscription) reports its weekly or session limit, Akron now sets the whole account aside until it resets and continues on your next account at once. Before, it tried that account's other models one after another.
- **Limit messages no longer appear as the answer.** "You've hit your weekly limit…" and "There's an issue with the selected model…" were printed into the chat, once per model tried. They are now shown as a short switch notice.
- **A busy agent is no longer cut off after 5 minutes.** A subscription CLI that is still working (writing files, running tests) keeps going; only one that has gone silent is stopped — after 2.5 minutes with no answer at all, or 4 minutes of silence — and another account takes over. Before, long turns were stopped mid-work and the reply failed.
- **The model that takes over is told what was already done:** how many steps the stopped one had run and which files it changed, so it continues instead of starting again.
- If the only selected model stops answering, another signed-in account finishes the turn instead of "This reply failed".

### Swarm
- **Fixed: "Send now" during a run erased that run's reply.** A stopped Swarm run lost its whole result from the chat, and the next message was answered without knowing what the workers had done.
- A follow-up after a Swarm run now tells the model which tasks are finished, stopped or not started.

### Talk to the agent while it works
- **A message sent during a run now goes into that run.** Press Enter while the agent is working and it reads your message at its next step and carries on; nothing is stopped and the provider is not switched. Cmd/Ctrl+Enter still queues a message for after the run, and Send now on a queued message still restarts with it.

### Auto-switching remembers
- Accounts that hit a limit are remembered across restarts, with the provider's reset time, and are used again as soon as they answer.

### Live work updates
- **A running feed under Mission Control:** "Plan ready: 6 tasks", "Reports service finished in 4m 00s", "switched from claude-opus-5-5 to gemini-4-argon-high — weekly limit reached".
- **The app says what it is doing, in plain words.** During a team run the status line reads, for example, "3 agents working · 2 of 7 done — Reports service: Editing services/reports.js" instead of "Running tool…". The Supervisor card shows its current step and a timer while it plans, and every worker card shows its current action.

### Auto-compact
- **Long Claude turns now compact at 80% too.** Akron already compacted its own conversation at 80% of the model's window, but a long job inside one Claude turn filled Claude's own context past 90% with nothing compacted. Akron now sets Claude's compaction to the same 80%.

### Security
- **Release builds no longer accept a debugging port.** Started with `--remote-debugging-port` (or an inspector flag), the app drops the flag before it takes effect, and closes if a port still answers. With such a port open, any local program could read and drive the window.

### Conversations
- **Select several conversations and delete them together.** Choose Select… from a conversation's menu, or Cmd/Ctrl/Shift-click a conversation, tick the ones you want (or All), then Delete and confirm.

### IDE
- **The IDE shows the folder the agent is really working in.** When your message names the folder ("Work in the folder /path/to/project"), that folder becomes the chat's workspace, so the file tree, the IDE and the dev-server banner follow it. Before, the agent worked there while the IDE kept showing the previous folder.
- Fixed: the Mind Map shook while an agent was working (it was being rebuilt on every screen update).

### Dev servers
- **Servers the agent starts now stay up.** A subscription CLI's shell stops background jobs when its command returns, so `npm start &` died at once and the agent could not open the app it had built. Agents now start servers with `akron-bg start <name> -- <command>`; Akron stops them when it quits.

## [1.7.6] - 2026-12-01

### Updates from akroncode.dev
- **Updates and downloads now come from akroncode.dev.** The app checks akroncode.dev for new versions and downloads them from there, with the same SHA-256 verification as before. The Akron Browser Bot updates together with the app.
- Help › Report a Problem opens akroncode.dev/contact with the report ready to email to support.

### Sign-in
- **Two-factor authentication:** if your account has 2FA on, the sign-in screen asks for your authenticator code (or a recovery code).
- Clear messages for wrong passwords, locked accounts and expired codes; at the 3-computer limit you can sign out the oldest computer and continue.
- Fixed: signing in sent a blank email and password in release builds.

### Figma
- **+ › Figma design** opens a dialog: paste the frame link, and connect Figma with a personal access token or the Figma desktop app if it isn't connected yet.

### IDE
- Fixed: cloning a repository could fail with "could not lock config file" when Clone was started twice; clones now reserve their folder, share one run and clean up after a failure.

## [1.7.5] - 2026-12-01

### Akron account
- **Sign in to use Akron Code.** After installing, the app opens on a sign-in screen (email and password, or an emailed code). New accounts at akroncode.dev get 30 days free; then Monthly or Lifetime. You stay signed in on that computer until you sign out (account menu › Sign out of Akron).
- **Licenses are signed by akroncode.dev (Ed25519) and bound to the device.** The app verifies the signature with a built-in public key; a copied, edited or forged license does not unlock it. A short network outage never locks you out: a trial or paid month works offline until its end date, Lifetime always works.
- The license check runs in the app's main process, not only on the sign-in screen.

### Auto mode
- **Auto routing by Akron.** When you're signed in and have no routing key of your own, Auto mode asks akroncode.dev which of *your* connected models should answer. It sends the first 1,200 characters of the message and your model names, gets back a choice, and stores no text. Your own DeepSeek/OpenRouter key still takes priority; switch it off in Settings › Permissions & Privacy › Network & Privacy (or Local-only).
- The model picker reads **Auto** and **Orchestrator** — no emoji — with a plain line saying what picks the model.

### Plugins and connectors
- Importing a GitHub repo as a plugin no longer comes back empty; the Skills panel has **Import from GitHub**. Imported plugin skills load by their plugin-style name, also on subscription CLI models.
- **Figma** connects (personal access token or the Figma desktop app), **+ → Figma design** brings a frame into the chat, and **Lovable** is in the connector catalog.

### Quality
- **Second-model review:** before a coding turn that changed files ends, a different model reviews the diff and the writer fixes real defects (Settings › Quality checks).
- Accessibility: keyboard-operable workspace tabs, stronger contrast on accent buttons and badges, visible focus. The IDE welcome stays centred.

## [1.7.4] - 2026-12-01

### Never unfinished
- **A reply cut off mid-stream is finished by the next model.** When a provider runs out of quota or credit, stalls or fails in the middle of a reply (API models and subscription CLIs), the text already written is kept and the next healthy model continues exactly from where it stopped — no restart, no duplicated paragraph, no truncated answer saved as finished.
- After a crash, Akron opens the chat whose reply it recovered.

### Network & Privacy
- **Settings › Permissions & Privacy › Network & Privacy** lists every connection Akron itself makes — host, when, and what is sent — with a switch for each optional one (update checks, runtime updates, model-list refresh, web search, page fetch, link previews, the keyless image fallback, MCP auto-connect) and a **Local-only** master switch. Akron has no telemetry.
- Fixed: turning off automatic update checks did not stop the 4-hourly check.

### Computer Use
- **`ax_click`:** click a control by its name ("Equals", "Save") — found in the app's live accessibility tree right before the click, no pixel coordinates.

### Swarm
- **Budgets per run** (Settings › Orchestrator & Swarm › Swarm budget): a token budget stops new workers; a time budget also stops running ones. Finished work is kept and the reason is reported.

### Help
- **Help › Report a Problem…** saves a scrubbed diagnostics file and opens a pre-filled GitHub issue. Nothing is uploaded unless you submit it.

## [1.7.3] - 2026-12-01

### Replies survive a crash
- **A reply cut off by a quit, crash or restart comes back.** What was written so far is saved into the chat as **Interrupted**, with Retry; the sidebar labels the chat INTERRUPTED. Running replies are snapshotted once a second to `~/.autobot/live-runs.json` by the main process, so even a force-quit keeps them.
- **The newest chat is never lost after a crash:** a chat the database saved but local storage dropped is restored on the next start.
- Deleting a chat now also removes it from the local database.

### Verified completion
- **A coding turn is checked before it may end.** When a turn changed code, Akron runs the project's own typecheck, lint and syntax checks and hands the model only the problems in the files it changed; it fixes them or says exactly what still fails. Works for subscription CLI models (Claude, Codex, Antigravity) too.

### Computer Use
- **Clicks never land in the wrong app.** If another app jumps in front while the agent works an app, a click inside the target's window brings the target back first (seen in testing: a Calculator click switched a conversation in another app).
- The hung-app check in `activate_app` now reads app names correctly.

### Smarter Auto
- A question that asks for a short answer ("in two sentences", "briefly", "reply with only…") stays on a fast model with Swarm on instead of going to Opus.

## [1.7.2] - 2026-12-01

### The agent sees your IDE
- **New `IdeState` tool** (read-only, also for Claude / Codex / Antigravity CLI models through Akron's bridge): the integrated terminal's open tabs and recent output, finished commands with exit codes and the output of the last failed one, and the debugger — session, paused file:line, call stack, variables, watches, breakpoints and debug console.
- In the IDE, every turn also carries a just-failed command or a paused debugger. Ask "what error did I just get?" or "where is my debugger paused?" and it answers from what is on your screen.

### Terminal
- **Clickable file paths:** `src/app.ts:12:5`, stack frames, `File "main.py", line 7` and `file(12,5)` open the file at that line.
- **Rename tabs** by double-clicking them.
- **Shell profiles menu** (zsh, bash, fish, nu, PowerShell, cmd, Git Bash, WSL, Split terminal) opens upward as a proper popover; the scrolling tab strip used to clip it to a sliver.
- Re-cloning into a folder that was deleted restarts terminals that still sat in the old directory.

### Debugger
- **Breakpoints work in folders with spaces** — including the default `~/Akron Bot`. The built-in Node debugger used to run straight past them.
- **One-click js-debug install** in Run & Debug for full Node / TypeScript debugging: Microsoft's release from GitHub, checked against GitHub's published SHA-256 before it is unpacked; only when you click Install.

### IDE look and feel
- **Akron's own colourful file and folder icons** in the Explorer and on editor tabs.
- A restored editor tab is always shown (no welcome page under an open tab); the agent header fits narrow docks; the sidebar keeps room for the editor in small windows; Themes has a palette icon.
- VS Code extensions and the VS Code engine are gone for good — the IDE is Akron's own, extended with Akron Plugins and Skills. IDE › Themes keeps the built-in colour themes.

### Quality
- `npm test` runs in a throwaway data folder: tests can no longer write into your real `~/.autobot` (secrets, logs, settings). Two leftover test entries were removed from the secret store.
- New robot scenario drives the IDE: profiles menu, Themes, a failing command, and checks that the agent names it. Robot run on the installed app: 8/8 non-AI scenarios, AI reply, memory, custom tool, Computer Use and the IDE scenario pass.

## [1.7.1] - 2026-12-01

### Computer Use — tested on a real Mac, every tool
Every Computer Use tool was driven physically on macOS (Calculator, TextEdit, Swarm) and checked against the real screen, display and clipboard. Seven bugs were found and fixed:
- **Akron knows when it cannot see.** Without Screen Recording permission macOS still returns a capture — just the wallpaper and menu bar. Akron now asks macOS for the grant itself (`systemPreferences` / `CGPreflightScreenCaptureAccess`); screenshots, zoom and window captures stop with the fix instead of showing a blank desktop, and **Check 3-OS Driver Status** needs both grants for *Ready* and names what is missing (`electron/computeruse.js`, `electron/computer.js`).
- **Screen recording works.** New `mcp__computer__record` tool, switched on by *Computer Use — teach & watch/record* (the toggle used to reach nothing). It refuses to film a bare desktop.
- **No more stuck Shift.** After typing a shifted character every later key came out shifted (`25*4=` reached Calculator as `25+`, `5` as `%`). Every key, click and scroll event now sets its own modifiers and releases the ones it used.
- **Swarm workers take turns on the screen.** Two Computer Use workers no longer run at once and type into each other's windows; other workers still run alongside (`electron/swarm.js`, `electron/swarm-rules.js`).
- **A hung app gets a plain answer in ~2 s.** "TextEdit is not responding — quit and reopen it" instead of a 22 s opaque timeout that sent the agent through 45 retries.
- **`ax_find` finds real controls.** It walked into groups only until one attribute read failed, and ignored names kept in `AXIdentifier` — Calculator's keypad was invisible. Now found (e.g. `Multiply`, `Seven`).
- **`switch_display` refuses a display that is not there** instead of answering ok and aiming later screenshots at nothing.

### Chat never hangs when a drive goes away
- **No more endless "Thinking…".** When the project folder (`~/Akron Bot`) was on an external drive that got unplugged, every model sat on "Thinking…" forever. Akron now works in a local backup folder, says so in the chat, and moves the work back home when the folder is reachable again; a message that cannot start ends with the reason (`electron/workspace.js`).
- **Akron Doctor watches project folders.** New *Project folders* check (folders reachable and writable), run at once when a chat falls back and every 3 minutes; problems it cannot fix itself are now told in the chat and as a system notification, once when they appear and once when cleared (`electron/doctor-folders.js`).

### Smarter Auto routing, fewer wasted tokens
- **Rate-limited and dead models are really skipped.** The Auto picker's health check called a method the rate-limit tracker never had, so cooling or exhausted models were never filtered.
- **Simple questions stay on a fast model with Swarm on** (a one-line reply went to Opus with high reasoning); real multi-step work and "try again"/"continue" still get the planner tier.
- **Browser Bot uses the same picker:** each step goes to a model sized to the task, skipping rate-limited or signed-out ones; your own model leads when it fits.
- FreeLLM: Akron shares a router already listening on :3001 after a restart instead of turning free models off.

### Housekeeping, like Claude Code's cleanup period
- At startup and daily, sub-agent run records, long tool outputs, swarm runs, log reports and whole file checkpoints older than 30 days are removed; logs are capped at 5 MB; replaced CLI copies and interrupted installs are cleared; web caches are cleared when the disk is nearly full. Chats, memory, settings, keys, skills, plugins, chat images and the audit ledger are never touched (`electron/housekeeping.js`, `features.retentionDays`, 0 = keep forever).

### Sign-ins
- Subscription accounts run only through each vendor's official CLI, which keeps its own login; Akron never reads or sends those tokens. Direct API calls are made only with an API key you paste, to the vendor's public API.

## [1.7.0] - 2026-11-30

### Computer Use and self-made tools for subscription models
- **CLI models get Akron's Allow card.** A headless Claude CLI could not show its own permission prompt, so a tool call that needed approval was silently denied while the model asked you to "approve the prompt" that never appeared. The CLI now pre-allows Akron's bridge and Akron asks with its own card: Allow once, for this session, or always on this PC.
- **Settings › Permissions & Privacy › "Always allow everything"**: Computer Use, Akron's own tools and CLI model commands run without prompts (plan mode stays read-only).
- **Computer Use from CLI models** shows the "Allow Computer Use?" card instead of refusing, returns screenshots as images the model can see, gives focus back to the app it was driving after a card, and brings apps forward without a hidden "control this app" prompt.
- **Reliable input on macOS:** `open_app` opens apps by name (it looked for a file before, and never runs through a shell); typed text sends one character per key event with real key codes and Shift at a human pace (Calculator got "9×" for "9*8"); clicks move onto the target and hold the button like a person; when macOS ignores input for lack of Accessibility permission, the tool says so instead of "Typed.".
- **See → act → check:** models must take a screenshot before and after each step and report only what is on screen.
- **Make a tool for yourself:** `CreateCustomTool` and the new `RunCustomTool` work from CLI models in the same turn; a tool's runtime is read from its script; simple arguments arrive as `$a` too.
- **Long-term memory and Media Studio from CLI models:** `memory_add` / `memory_delete` write Akron's memory (not the CLI's own folder) and image/video requests use your Akron providers instead of a placeholder rendered with ffmpeg.
- **`akron://` deep links** (the older `helio://` still works).

### Windows: no more black window on virtual GPUs
- On a machine whose display adapter has no real 3D support (VMs, Microsoft Basic Display, remote desktops), the window stayed black. Akron now switches to software rendering automatically for those adapters, remembers a GPU-process crash and relaunches once in safe mode (`AKRON_DISABLE_GPU=1` / `AKRON_FORCE_GPU=1` to override).

### VS Code engine, composer and panes
- **The real VS Code in the IDE (optional).** One click downloads code-server 4.146.0 (Code 1.146, MIT), checked against GitHub's published SHA-256 for the release asset, and opens it in an IDE tab with your project. It listens only on 127.0.0.1, signs in with a per-session secret that never reaches the UI, and runs any Open VSX extension in its own extension host. Telemetry and update checks are off, and the engine stops with the IDE (`electron/vscode-engine.js`, `src/ide/vscode-engine/`).
- The engine follows Akron's light or dark theme on every open; a theme you pick inside VS Code is kept. VS Code's built-in Copilot chat is hidden: it needs a GitHub sign-in and an extension Open VSX doesn't carry, and Akron's agent is docked beside it.
- **Magic wand** in the composer rewrites a rough prompt into a clear one, using cheap frontier models only (DeepSeek V4.1 → TokenRouter → Gemini 3 Flash → Claude Sonnet 5), with Undo. Your text is fenced so a reply that echoes the instructions is rejected (`electron/prompt-enhance.js`).
- **+ → Plugins**, as in the Claude app: search, on/off switches, Reconnect for the ones that need it, installed packs and Manage plugins. **Add files or photos** (`⌘U`) moved into the + menu; the separate paperclip is gone.
- **Hover an image in the chat** for a larger preview card with its caption and "n of m"; it sits above or below the image and shrinks to fit.
- **Panes:** move the session pane left, right, top or bottom, Expand (`⇧⌘\`), Show session, or Open in new window.
- **Images & Video:** Check all models tests every key and model first; models your key can't use (e.g. Imagen 4 on a key without it) are skipped with a plain reason instead of failing.
- 16 popular skill and agent repos as one-click packs (861 skills, 360 agents, 104 commands), a Cloudflare security-audit Swarm preset, and OmniRoute's free providers merged into the catalog.

### Fixed (late 1.7.0)
- **Provider requests would all fail on a newer Electron.** The keep-alive Agent from the npm `undici` package was handed to Node's built-in fetch; Node 24+ bundles undici 7/8, which rejects it ("fetch failed: invalid onError method"). It is now used only when both undici versions share a major (`electron/providertransport.js`).
- The IDE no longer replays an old "open file" request (an ENOENT banner); a moved or deleted file shows a calm note.
- CI packaging limit raised to 60 minutes after a slow runner timed out compressing the Linux x64 build.
- **The IDE's Live Preview no longer opens the VS Code engine** (a code-server password page). The engine ran from the project folder, so the dev-server finder took it for the project's app; it now runs from its own folder, its ports are skipped, and an engine address saved earlier is forgotten.
- **Live Preview toolbar fits narrow panes** (agent dock open): labels shorten to icons and the controls wrap instead of scrolling out of sight.
- **Settings → Storage**, like the Claude app: disk space by kind (chats & agent history, CLI runtimes, VS Code engine & tools, browser data, caches/logs/leftovers) with a bar, details, Show in folder, and safe clean-ups (caches, interrupted installs, previous CLI versions). Chats and settings are shown, never removed. Files left by interrupted runtime installs are swept automatically a day later (4 GB had piled up on one Mac).
- **Images & Video: a model your key has no quota for says so.** Google refuses image models on keys without billing (HTTP 429); the model check only lists models, so it showed "Verified". The refusal is now remembered per key for 24 h: the badge reads "No quota on this key", Auto skips it, picking it yourself retries once, and the error explains what to do.
- **IDE activity bar redesigned:** one icon set at the same size and weight, an accent bar on the open view (as in VS Code), a soft tint for toggled panels, ringed badges and a divider between views and tools. The IDE's welcome card shows the Akron logo.

### Speed
- **Replies are 5–10× faster.** A plain "hi" took 37 s – 2 min; it now takes ~3–8 s. Before each message Akron re-checked every provider CLI's sign-in once per orchestrator pool row (61 rows) and one provider at a time (~52 s per message). Sign-in checks are now cached, shared and run in parallel (`electron/provider-oauth.js`).
- CLI turns end on the model's final answer instead of waiting for the CLI to exit (Claude CLI spent 2–3.5 s writing a post-turn summary) (`electron/cli-runner.js`).
- MCP servers and plugins only start for a CLI turn when your message names them; REA stays dormant until asked for (`electron/rea-gate.js`).
- Warm CLI workers stay ready for 10 minutes instead of 90 seconds; out-of-credit accounts are skipped account-wide instead of per model (`electron/provider-gate.js`).
- **Antigravity models with the effort in their name (e.g. `claude-opus-5-5-low`) ran twice per message.** Akron also passed `--effort`, agy rejected the pair, and Akron retried without a model — so the reply came from agy's default model, ~2.5 s later, and never from a warm worker. The flag is no longer sent for those models, and a model rejection now says so in the chat.
- **Pre-warm while you type:** on your first keystroke Akron starts the CLI the last turn used, in this chat's folder, so it is loaded when you press Enter. At launch it pre-starts that same CLI instead of four CLIs in `/` that no turn could use (first reply after launch: 17 s → 3 s).
- The packaged app drops ~110 MB of UI libraries that Vite already bundles (Monaco, Mermaid), which speeds the first launch of each new build.

### Subscription models (Claude, Gemini/Antigravity, Codex, Grok)
- **Swarm now works with subscription CLI models**: Akron starts the Swarm itself for medium-to-large or explicitly parallel tasks (say "use swarm" to force it) (supervisor plans, workers run in parallel worktrees, supervisor merges).
- **Subscription models can ask for a Swarm themselves.** With Swarm ON, Claude / Antigravity / Codex / Grok CLI models reply with an `<akron-swarm>` plan when a task splits into independent parts, and Akron runs it (they cannot call Akron's Swarm tool directly).
- **The Auto-router ("ignition") model picks the Swarm supervisor** from the frontier models available right now when its key is saved; a supervisor pinned in Settings still wins. Supervisor plans → workers run in parallel → supervisor reviews and approves.
- **Plan mode works end to end**: the CLI model's plan goes to the approval card; approving switches back to your previous mode and implements it. The run's live mode is honoured when approving tools after plan approval.
- HTML/SVG files written by CLI models open in Akron's preview; Claude CLI no longer publishes them to claude.ai.
- The Swarm supervisor can give each worker only the tools it needs (`electron/swarm-tools.js`).

### Fixed
- Admin/login password prompt at launch: secrets no longer live in the macOS keychain, and builds without an Apple Team ID use Chromium's mock keychain, so a new build never asks again (`electron/keychain-policy.js`, `electron/secretstore.js`).
- Stop pressed in the first second was ignored; Stop now pauses the queue; interrupted steps no longer spin forever; deleting a chat stops its run and queue.
- Reloading the window mid-run re-attaches to the running turn; queued messages from a previous session wait for you instead of sending themselves.
- Chats with many screenshots kept saving silently failing; older bulky attachments are now trimmed and you are told.
- Computer Use approval no longer hangs when two chats ask at once.
- New chat, Fork and Split keep the current chat's model, routing, Swarm setting and folder.
- MCP: duplicate servers per chat, crashed servers never restarted, project `.mcp.json` servers never auto-connected.
- "Trusted folders" honours the shell-safety check; failed turns show their reason in the chat.
- Browser pane only treats a server running inside the project as its dev server.
- Swarm applies workers' changes as uncommitted edits by default (opt in to auto-commit with `swarmAutoCommit`).

- **Windows: no more console windows flashing.** Akron's child processes (git, node, PowerShell, the CLI runtimes, ripgrep, MCP servers) now start hidden; a black console used to pop up at launch and during git, MCP and Computer Use work (`electron/win-hide-console.js`).
- **A failed reply stays in the chat with its reason** (e.g. "no provider is configured") instead of only a toast that disappeared after 5 seconds.
- **"Cannot access 'shrinkLargest' before initialization" crash fixed.** A turn that needed compacting right away (a large paste or image) crashed before starting.
- **Orchestrator kept dropping keyed models.** Hydration checked only the row's own key, not the saved provider keys, so DeepSeek and Z.ai/GLM rows were left out of every turn ("needs an API key in Settings") even with keys saved. It now uses the same key lookup as the rest of the app.
- **A not-signed-in model fails over to another provider in the same turn.** One "not signed in" now rules out every model on that account, so Auto moves straight to e.g. DeepSeek instead of trying grok-build, then grok-code-fast-1, then failing.
- **Models you can't use are greyed out.** In the model picker a signed-out subscription's models are dimmed with a "sign in" tag, and clicking one starts sign-in instead of selecting it. In Orchestrator settings they can't be ticked, and "Select Recommended" skips them. A signed-out model chosen as supervisor hands over to the first ticked model that is signed in, with a notice.
- **Built-in CLIs install themselves.** A CLI missing from the package (or deleted) is installed from upstream on the next update check, on first sign-in, or on first use in a chat, instead of "the bundled … CLI is missing". Runtime updates now run 20 s after launch and then every 6 hours; REA is kept current once a day when Node is available.
- **Auto no longer picks a CLI that is not signed in.** Grok prints "Not signed in", which the sign-in check missed, so on a fresh install Auto routed to Grok and failed. A turn that fails for that reason now also flags the account until you sign in. The error is shown once (it was doubled), and with nothing connected the message points to Settings → Models & Providers.
- **Swarm workers no longer burn through a spent Antigravity quota.** One "Individual quota reached" cooled every Gemini model on the login, but the failover round kept trying each of them (5 wasted launches per worker). Rows cooled mid-round are now skipped, and the shared quota is per model family, so Claude on the same Antigravity login stays usable.
- **Swarm ON no longer turns small jobs into a Swarm.** Akron forces a Swarm only when you ask for one or the request is large and multi-part (a list of 3+ deliverables, or a long brief); otherwise the model decides and can still ask for one. A one-file task went from ~48s to a single-model turn.
- **Every package now really ships all seven CLI runtimes.** CI had been packaging without several of them and hiding it (`|| true`): Windows lacked Claude Code, Codex, Gemini CLI and Kimi (Git's GNU tar read `C:\` as a remote host), Linux lacked Codex (0.172 ships a musl build), Grok (no checksum published — now verified against the server's MD5) and Gemini CLI (its symlinked launcher could not find its own chunks), and a half-made `gemini-cli.staging` folder was packaged. The same fixes apply to in-app updates. CI now fails instead of shipping a package with a runtime missing.
- **"API key rejected" on a fresh install** is now "no AI model is connected yet — open Settings → Models & Providers".
- **Side panes like the Claude app.** With Browser/Review/Files open, the pane runs the full height on the right and the composer stays under the conversation (it used to span both). The in-app browser fits wide fixed-width pages to the pane (down to 50%, toggle in its ⋯ menu) instead of cutting them off.
- **Audit fixes:** the Orchestrator checklist hid signed-out accounts entirely (now shown greyed, and a ticked signed-out model can't be the start/supervisor); the picker no longer routes through a signed-out account when another works; a rejected API key opens its settings instead of being selected; Swarm never gives work or supervision to a signed-out subscription; "Chrome control (CDP)" off now really removes the external-Chrome tools.
- **The conversation list scrolls again.** Recents clipped the list, so older chats could not be reached.
- **Settings reorganized into six groups** (General, Models, Agent, Code, Integrations, System) with one home per setting: duplicate Appearance, Typography, theme, Runtimes, FreeLLMAPI, Paradev and sign-in controls removed, nothing dropped.
- **Account menu** on the sidebar Settings button (Settings ⌘,, Keyboard shortcuts ⌘/, Usage & limits, Language, Get help, Send feedback, View changelog, Get API keys, Sign-ins). ⌘/ opens the shortcuts list anywhere.
- **Claude-app Code options** (Settings → Appearance): default transcript view (Normal / Thinking / Verbose), prompt suggestions, summary & next steps (both opt-in), sidebar status labels (blocked · review · done), and a code theme — code blocks had no syntax colours before.
- **Subscription CLIs can use Akron's own tools.** Claude Code, Antigravity and Codex now reach the Akron Browser Bot (your real Chrome/Brave), Computer Use and the in-app browser through a local "akron" MCP server: localhost only, token-protected, allowlisted (no shell or file tools), and Computer Use only after you have granted it. The chat shows "Using your browser (Akron Browser Bot)" while a CLI drives it. Before, a CLI model said it had no browser tool and fell back to curl.
- **Drag a photo from any chat into the composer** to reuse it.
- **Copy an image or file from any earlier message** (Copy on images, click a file chip) and paste it into a new message, or drag file chips into the composer.
- **Auto-compacted history is never lost.** Messages moved out of the model's context are kept on disk with no cap, shown above the summary (Show / Hide, "Show older"), and "Restore to chat" brings them back in one click. Copy, Edit (use in composer), Retry, Fork and Share work on archived messages.
- **Language switch now translates the whole UI**: every menu, button, tooltip, placeholder and settings page (about 2,400 strings) in বাংলা, Español, Français, Deutsch, हिन्दी, 简体中文 and العربية (right-to-left). Chats, code, editors and anything you type stay as written.
- **One account row at the bottom of the sidebar**, as in the Claude app: click it to raise the menu (Settings ⌘,, Keyboard shortcuts, Usage, Language, Help, Feedback, Changelog, API keys, Sign-ins). The separate Settings button and arrow are gone.
- **Right-click an image to copy it**: Copy Image, Save Image As… and Copy Image Address on every image (chat, screenshots, Media Studio). Before, right-click only offered a greyed-out Copy.
- **Git accounts and push / pull / clone in the IDE**, like Cursor and VS Code. Sign in to GitHub (token, GitHub CLI sign-in, or browser sign-in when configured), GitLab (gitlab.com or self-hosted), Gitea / Forgejo / Codeberg-style hosts, or any other git server (username + token). Source Control gains Pull, Push / Publish branch, Sync and Fetch with ahead/behind counts, **Publish to** a new GitHub / GitLab / Gitea repository (private or public), and Initialize Repository. **Clone Repository** from any URL or from a list of your repositories, in the IDE Explorer, Source Control, and the agent's folder bar ("Clone…"). Settings → Integrations → Git accounts. Tokens are stored encrypted and reach git only through per-command environment entries scoped to their host — never in git config or on a command line.
- **IDE Extensions** (activity bar → Extensions), VS Code-compatible:
  - **Import from VS Code, Cursor, Windsurf, VSCodium or Antigravity** on this computer in one click, **install a .vsix**, or **search and install from the Open VSX marketplace**.
  - What runs in Akron's editor: color themes, snippets and language definitions (file associations, comments, brackets, auto-closing, folding). Code that needs VS Code's extension host (language servers, `vscode` API commands) is listed but not run, and the view says so.
  - **Color Theme picker** for the editor. Built in: Dracula, One Dark Pro, GitHub themes, Tokyo Night and ES7+ React snippets (MIT), copied into your extensions folder on first run so you can edit them.
  - **Make your own:** "+" scaffolds an extension (theme, snippets, `extension.js`) and opens it. Every extension can be edited, disabled or uninstalled. With **Allow code** on, `extension.js` runs with Akron's IDE API (`registerCommand` adds to the ⌘⇧P palette, `insertText`, `activeEditor`, `showMessage`, `monaco`).
- **IDE fixes from a full audit:** Discard / Reject / Undo can no longer delete the wrong file or an ignored file; deletes go to the Trash and ask first; closing a modified tab, switching folders or quitting asks before losing unsaved edits; saving can't overwrite a file that changed on disk without asking, and keystrokes typed during a save stay unsaved; Ctrl+S works on Windows; terminal tabs keep their output when you switch; the Node debugger works in installed builds; Replace All handles `^`/`$` and literal `$1`; Accept Hunk stages; Cmd-hover no longer opens files; no false "Cannot find module" errors; ⌘K edits apply to the file they started in; git commit/checkout never freeze the app.
- **IDE shortcuts:** ⌘⇧P command palette, ⌘W close tab, ⇧⌘T reopen closed tab, Ctrl+Tab cycle tabs, ⌥⌘S Save All, Ctrl+G Go to Line. On Windows/Linux Close Window moved to Ctrl+Shift+W so Ctrl+W closes the tab.
- **IDE tab bar like VS Code:** tabs keep a readable width and scroll sideways (no visible scrollbar), the unsaved dot sits in the close button, and the toolbar is compact.
- **Cursor** as a subscription provider, through Cursor's official `cursor-agent` CLI: Sign in with your Cursor account, pick Cursor models in the model picker, plan mode and permissions map to the CLI. The CLI installs itself on first sign-in (it is too large to bundle) and updates with the other runtimes. Signed-out Cursor is greyed out and never auto-picked.
- **IDE:** extension color themes apply to every editor; Explorer drag-to-move and Copy Relative Path; Source Control never shows a stale folder after switching or cloning; Extensions view with icons, VS Code layout.
- **Settings:** Developer mode now enables DevTools in installed builds; the Computer Use teach toggle grants only the teach tier and revokes it when switched off.
- **Connectors that really work.** 155 connectors now start a real MCP server (all 109 hosted endpoints verified; local ones via official `npx` / `uvx` packages), up from 49. The rest are shown greyed as "Not available yet — no official MCP server" instead of pretending to install. New: **Docker** (containers, images, compose, logs), **Docker MCP Toolkit** gateway, git, fetch, time, memory, sequential-thinking, filesystem, Playwright, Brave Search. Installed connectors reconnect by themselves after a restart, and their tools reach both Akron's agent and subscription CLI turns.
- **Environment panel like the Claude app:** compact rows for the machine, folder, git branch (↑/↓), Remote Control, Context and Connectors; Outputs; Changes with **Create PR** (GitHub / Gitea pull request, GitLab merge request, pushed for you); Background tasks with running / finished / failed. The detailed controls stay under "Details & controls".
- Akron's own `.autobot/` folder no longer shows up as a change in your git repositories (added to the repo's local exclude list).
- **Official provider and model logos** everywhere (Claude, OpenAI / Codex, Gemini, Grok, DeepSeek, Kimi, Z.ai, Cursor, GitHub Copilot, Ollama, LM Studio, OpenRouter, Qwen, Mistral, Meta, and more), from the MIT-licensed LobeHub icon set.
- **Fixed: upgrading Akron could leave you on an old Claude Code / Codex / Gemini / Grok CLI.** A copy left in the runtimes folder by an earlier Akron always won over the newer CLI the app ships, so new models (e.g. claude-fable-5-2) failed with "CLI returned an error". The newer bundled CLI now wins and replaces it.
- **CLI errors say why** (the CLI's own reason, the blocked tool, or the failure type) instead of "CLI returned an error", and each error shows once — in the failed reply — not also as a banner and a double notification.
- **IDE:** the model picker fits inside the agent dock instead of being cut off; the side-pane button opens the Environment panel first, as in the Claude app.
- **Build | Plan switch** next to the composer (and ⇧Tab): Plan explores read-only and proposes a plan for approval; Build returns to the permission mode you used before.
- **The Environment panel shows by default** on wide windows, as in the Claude app (it stays closed once you close it).
- CLIs never run from inside the app bundle (a newer bundled CLI is copied to the runtimes folder first) and never update themselves, so macOS no longer blocks Akron for "modifying apps".
- **Retry works after auto-compact.** It used to do nothing when the request was inside the compaction summary; it now resends your last request.
- **You can see when Akron uses your browser.** Commands from the desktop app now show the extension's green frame and "Akron is working here" banner on the tab (Browser Bot 1.6.14, updated automatically), plus a notice in Akron.
- **Side chat (⌘;)**: ask a quick question about the session in a side pane without adding anything to the conversation.
- **Session panel lists Outputs and Changes** (+/− with Review). **Chat ⋮ menu**: single-key shortcuts (R, P, A, S, D), Close split view, and per-session "Keep computer awake". **Branch prefix** for branches Akron creates.
- **Split view.** "Open in split view" (chat ⋮ menu or a conversation's menu in the sidebar) puts a second chat beside the current one, tiled left/right; closing a half gives the other its size back. Windows now merge each other's saves, so two open windows no longer overwrite each other's messages (deletions travel as tombstones).
- **Compact panel during Computer Use.** While the agent drives the screen, Akron shrinks to an always-on-top panel at the right edge showing just the live conversation, and returns to its exact size and place 60 s after the last action or on Stop, giving focus back to the app you were using.
- **Progress stays in view.** The live progress card sits under the streaming reply and is pinned above the composer, instead of scrolling away with the first lines.
- **Jump to a prompt** in long sessions (numbered-list button in the chat header), and **File → Close Window** (⇧⌘W).
- **IDE agent chat has its own look**: full width, tight gutters, prompts as accent-railed blocks instead of chat bubbles. User messages no longer show large blank gaps between list items (Agent mode too).
- **Windows: Gemini CLI and Kimi run again.** Node refuses to start `.cmd` launchers without a shell (spawn EINVAL); Akron's own launchers now run their target directly — on Akron's built-in Node — and any other `.cmd` goes through `cmd.exe` with full argument escaping.
- **One key for the Auto-router and the provider.** A DeepSeek or OpenRouter key saved for the Auto-router now also unlocks that provider's own models in the orchestrator and the model picker.
### Design
- Swarm runs: no second "Orchestrating swarm…" card under the worker panel, "Write & update files" waits while workers run instead of spinning beside them, and the supervisor card says *supervising* (not *planning*) once the plan is made.
- Six theme colours were never defined (error states, muted text, borders, small radii); account status pills show in full; Settings sections open at the top; per-message subagent/task counts; titles cut at a word; Mission Control idle count; duplicate tool rows; stale plan banner; IDE status bar model.

## [1.6.9] - 2026-11-28

### Fixed & Verified Live
- **Mid-Stream `Stop`, Abort Propagation & Instant Queue Unblock (`electron/providertransport.js`, `electron/llm.js`, `electron/main.js`, `src/App.jsx`):**
  - Fixed the streaming transport bug where `fetchWithTimeout` / `doFetch` detached the parent `AbortSignal` listener as soon as HTTP headers arrived and `reader.read()` blocked until the model finished on its own — `Stop` now cancels underlying HTTP streams immediately across Anthropic, OpenAI-compatible, Codex Responses, and Gemini adapters with zero leaked `abort` listeners.
  - Released `sendingLocksRef` immediately once a run is registered (before awaiting the long-running `autobot:run` IPC promise), added `queueWakeTick`, and updated `stop()` + `sendQueuedNow({ forceImmediate: true })` so prompts sent or triggered right after `Stop` dispatch immediately instead of getting stuck in `QUEUED`.
  - Added automatic HTTP `500` negotiation retry for local/gateway OpenAI-compatible servers that reject `reasoning_effort`, `stream_options`, `max_tokens`, or `reasoning_content`.
- **Per-Conversation Independent Model, Mode, Swarm & Workspace Isolation (`src/utils/sessionModelState.js`, `src/App.jsx`):**
  - Scoped `provider`, `routingMode` (`direct` / `orchestrator` / `auto`), `orchestrator.enabled` / `activeIndex` / `executorModel`, `swarmEnabled`, `reasoningLevel`, and `cwd` per conversation tab (`autobot:sessionConfigs` + `cwdByConv`), so multiple chats can run concurrently on completely different models, modes, Swarm settings, and project folders without one tab overwriting another or `+ New chat` resetting open sessions.
- **Orphaned OAuth Model Auto-Heal, Supervisor Fallback & Diff Crash Guard (`electron/ipc/ipc-oauth-models.js`, `electron/orch-hydrate.js`, `electron/llm.js`, `src/utils/tutorialPresets.js`, `src/components/CodeReviewPane.jsx`, `src/review-helpers.mjs`):**
  - Auto-healed orphaned OAuth models (e.g. `claude-fable-5-2` saved with empty `oauthProvider` or keyless `localhost:11434` fallback) onto the signed-in matching OAuth account, rejected stale unkeyed rows in `hydrateOrchestrator` before falling back to Ollama, selected a valid configured supervisor in Orchestrator mode when `rawProv` is unusable, preserved `oauthProvider`/`transport`/`oauth`/`baseURL` across `applyBeginnerPreset` switches, and guarded `CodeReviewPane` / `mergeDiffFiles` against non-iterable values.
- **Settings → MCP Connectors Layout & Footer Summary (`src/features/WorkspacePanels.jsx`, `src/styles/workspace-panels.css`, `src/components/settings/SettingsModalBody.jsx`):**
  - Normalized string vs. `{ name, description }` MCP tool entries (`normalizeMcpToolEntry`) inside `McpView`, eliminated the 263 blank chip bars and `.tools` CSS collision with searchable collapsible `.mcp-tool-chips`, fixed `.mcp-form` `select` & input flex widths, and wired `formatFooterModelSummary` into the Settings footer.
- **Official CLI Subprocess Transport, Secret Store & Swarm Worktree Isolation (`electron/cli-runner.js`, `electron/provider-oauth.js`, `electron/providertransport.js`, `electron/secretstore.js`, `electron/swarm.js`, `electron/ipc/ipc-runtimes.js`, `electron/runtimes.js`):**
  - Replaced consumer OAuth header spoofing and local token scrapers with `electron/cli-runner.js` executing official CLI binaries (`claude`, `codex`, `grok`, `gemini`/`agy`) in NDJSON streaming mode, thin native CLI auth wrappers in `electron/provider-oauth.js`, and official API-key REST transports in `electron/providertransport.js`.
  - Enabled macOS `safeStorage` by default in `electron/secretstore.js` alongside a random 32-byte `0o600` `~/.autobot/master.key` and purged legacy plaintext token mirrors.
  - Enabled default Git worktree isolation for concurrent writing workers and automatic branch merge/cleanup (`reconcileWorkerWorktrees()`) before Supervisor review in `electron/swarm.js`.
  - Prevented `chmodSync` inside signed `.app/Contents/Resources` bundles (`electron/ipc/ipc-runtimes.js`) and enforced `.sha256` sidecar / OS signature verification, Windows `codex.exe`/`.cmd` shims, and `current.ptr` + NTFS junctions in `electron/runtimes.js`.

## [1.6.8] - 2026-11-28

### Fixed & Verified Live Across All 3 Platforms (macOS, Windows 11, Kali Linux)
- **Windows SVG CRLF Integrity Fix (`.gitattributes`, `electron/brand-guard.js`, `test/brand-integrity.test.js`):**
  - Added repository-wide `.gitattributes` enforcing `eol=lf` on `.svg`, source, script, and config files (and `eol=crlf` for `.bat`/`.ps1`) so Windows CI checkouts never alter sealed `.svg` byte hashes (`build/icon.svg`, `build/logo-mark.svg`, `resources/akron-browser-bot/icons/logo.svg`).
  - Normalized `\r\n` → `\n` inside `sha256File()` for `.svg` assets in `electron/brand-guard.js` and added CRLF seal-pass + CRLF-tamper-fail regression coverage in `test/brand-integrity.test.js`.
- **Windows/macOS ARM64 `esbuild` Unpacked Fallback (`electron/ide/edit-guard.js`):** Updated `ensureUnpackedEsbuildBinary()` on `win32`/`darwin` `arm64` hosts to fall back cleanly to `x64` unpacked `esbuild` when running x64 bundles under Prism or Rosetta.
- **CI Cross-OS Release & Verification Hardening (`.github/workflows/build-desktop.yml`):** Added Linux `arm64` `.tar.gz` packaging alongside `x64`, added Windows extracted-ASAR `verifyBrandIntegrity()` verification, and added Linux extracted-ASAR brand check + headless `xvfb-run` `AKRON_COLD_BOOT_CHECK=1` gate.
- **Live 3-OS Verification & Fresh Screenshots:** Verified `COLD_BOOT_OK` (`15` checked files, `0` console errors) and live rendered GUI windows on macOS Apple Silicon, Windows 11 ARM64 VM (`AkronCode-1.6.8-win-setup-arm64.exe`), and Kali Linux 7.1 ARM64 VM (`AkronCode-1.6.8-linux-arm64.tar.gz`), and refreshed `docs/screenshots/` (`40+` captures).

## [1.6.7] - 2026-11-28

### Fixed, Hardened & Visualized Across All 3 Platforms
- **3-Platform GitHub Actions Release Fix (`electron/repl.js`, `package-lock.json`, `scripts/inject-mac-ext-folder.js`):** Fixed premature `.unref()` on child REPL stdout handles while awaiting dynamic `import()` promises (which caused Node test cancellation on Linux CI), synced `package-lock.json` for `npm ci`, and exported `AkronBrowserBot-1.6.13.crx` + `.zip` in releases.
- **3-OS Computer Use 2.0 + Live Emerald HUD Refinements (`electron/computer-hud.js`, `electron/computer.js`, `electron/computer-win-linux.js`):**
  - Suspended `Escape` / `CommandOrControl+Shift+Escape` emergency-stop shortcuts around synthetic `key('Escape')` / `holdKey('Escape')` calls so agent keystrokes never self-abort.
  - Added cross-OS HUD window typing (`panel` on macOS, `toolbar` on Linux, omitted on Windows), click-through re-assertion after `showInactive()`, `will-quit` cleanup, multi-monitor negative-origin `zoom()` coordinate resolution, `withHiddenForCapture` wrapping around `appScreenshot()`, and Windows OEM virtual-key mappings (`;`, `=`, `,`, `-`, `.`, `/`, `` ` ``, `[`, `\`, `]`, `'`).
- **UI & Showcase Verification (`src/components/settings/OrchPaidProvidersPanel.jsx`, `src/components/settings/ProjectSettingsPanel.jsx`, `docs/screenshots/`):** Guarded provider name rendering and token-budget `toLocaleString()` formatting against partial payloads, and regenerated all `docs/screenshots/` PNGs at `v1.6.7` including 4-Mode Welcome Quick-Start, 5-Step Interactive Tour, Orchestrator Auto-Detect, Editable `AGENTS.md`, and 3-OS Computer Use Emerald HUD.

## [1.6.6] - 2026-11-27

### Added
- **Claude Desktop 3-OS Parity & Emerald HUD (`electron/computer-hud.js`, `electron/computer.js`, `electron/computer-win-linux.js`):** Added `#10b981` non-activating perimeter glow, phantom cursor, floating `Stop (Esc)` pill, 60Hz cubic ease-out mouse glide & multi-step drags, Per-Monitor DPI v2 + `SendInput` Unicode + `winAppMenu` on Windows 11, Wayland (`ydotool`, `wtype`, `grim`, `spectacle`, AT-SPI2) on Linux, universal `desktopCapturer` fallback, and `doctor()` / `previewHud()` controls in Settings.
- **Editable `AGENTS.md` + Reset to Default (`electron/memory.js`, `src/components/settings/AgentsMdSection.jsx`):** Added Global (`~/.autobot/AGENTS.md`) and Workspace `AGENTS.md` editor in Settings with `Save`, `Reload from Disk`, and `Reset to Default` (`DEFAULT_AGENTS_MD`).

## [1.6.5] - 2026-11-27

### Added
- **Orchestrator Swarm Default, Mandatory Model Guard & Universal Auto-Detect (`src/App.jsx`, `src/components/settings/OrchPaidProvidersPanel.jsx`):** Defaulted Swarm ON when activating Orchestrator, added a setup notice/guard when no Orchestrator models are configured, and added 1-click OAuth & Paid API (`Kimi`, `Z.AI`, `Grok`, `DeepSeek`, `OpenRouter`) Auto-Detect.

## [1.5.6] - 2026-11-27

### Fixed & Hardened
- **Durable Settings & Orchestrator Mode Persistence Across Restarts (`src/utils/settingsPersistence.js`, `src/App.jsx`, `SettingsModalBody.jsx`, `SettingsSections.jsx`, `ExtendedSettingsPanels.jsx`, `electron/ipc/ipc-features.js`, `electron/main.js`):**
  - Synchronized enabling/disabling Orchestrator Mode with `provider.routingMode` (`'orchestrator'` / `'direct'`) across Settings checkboxes, Role Pool presets, Paid Providers, and Auto-Switch toggles, plus boot-time self-healing whenever `~/.autobot/orchestrator.json` has `enabled: true`.
  - Fixed `App.jsx` boot hydration (removed the `if (!base || !saved.apiKey) return` guard that dropped OAuth, `orchestrator`, `auto`, and keyless endpoints) and gated `localStorage` + `~/.autobot/settings.json` mirror writes behind `settingsAdopted` with `_updatedAt` conflict resolution so fresh or upgraded profiles never clobber saved config.
  - Added full disk + `localStorage` persistence for all 50+ Appearance, Harness Profile, Notifications, Sounds, System (`preventSleep`, `keepInTray`), Browser, and Composer session UI toggles (`swarmEnabled`, `webSearch`, `styleId`, `sidebarCollapsed`, `workbenchMode`, `permissions`, `projects`), plus startup `preventSleep`/`keepInTray` restoration, `RolePoolsEditor` unmount/`beforeunload` draft flush, and persisted Outbound Relay settings.
  - Updated bundled **Akron Browser Bot** to **`v1.6.12`** so toggling Orchestrator, pool checkboxes, or Agent/Policy/Tools settings in the extension Options page auto-saves immediately and flushes on `pagehide`.

## [1.5.5] - 2026-11-27

### Fixed & Upgraded
- **Akron Browser Bot `v1.6.11` Pre-Flight Probe, Yieldable `:8766` Bridge Daemon & Seamless Handoff (`resources/akron-browser-bot/`, `electron/extbridge.js`, `scripts/start-bridge-daemon.js`):**
  - Updated bundled **Akron Browser Bot** to **`v1.6.11`**: `createBridgeLink()` now probes `GET http://127.0.0.1:8766/v1/health` before opening a WebSocket so offline intervals never log `WebSocket connection to 'ws://127.0.0.1:8766/' failed:` errors in `chrome://extensions` / `brave://extensions`.
  - Added `yieldable: true` mode in `electron/extbridge.js` + `scripts/start-bridge-daemon.js` so a standalone `:8766` bridge daemon can serve all `~/.autobot` OAuth accounts (`Claude`, `Codex`, `Antigravity/Gemini`), Orchestrator pools, and `FreeLLMAPI` / `akron-default`, and cleanly yields `:8766` to `Akron Code.app` via `POST /v1/ext/yield`.

## [1.5.4] - 2026-11-27

### Fixed & Upgraded
- **Akron Browser Bot `v1.6.10` Sync, No-Downgrade Installer & `:8766` Zero-Key Proxy Hardening (`resources/akron-browser-bot/`, `electron/browser-ext-installer.js`, `electron/extbridge.js`):**
  - Bundled **Akron Browser Bot `v1.6.10`** (`desktopBridge: true` by default + built-in GitHub Releases auto-updater) directly inside `resources/akron-browser-bot/`.
  - Added semver comparison (`compareSemver`) in `syncStandaloneExtension()` so launching Akron Code Desktop **never downgrades** a newer GitHub auto-updated extension folder.
  - Hardened `electron/extbridge.js` on `127.0.0.1:8766` to accept both `/v1/models` & `/models` and `/v1/chat/completions` & `/chat/completions`, return explicit `503` diagnostics (never `404`) if no AI provider/account is configured yet, and run a 10-second background reclaim loop when `state.shared === true` to reclaim `:8766` whenever a standalone MCP listener yields or exits.

## [1.5.3] - 2026-11-27

### Fixed & Hardened
- **Images & Video Studio Overlap, Alignment & Container Queries (`src/styles/media-doc-studio.css`, `src/components/MediaStudioView.jsx`):**
  - Replaced `repeat(auto-fit, minmax(160px, 1fr))` + rigid `min-width: 240px` on `.media-studio-field-model` (which overflowed Column 1 onto `Aspect Ratio` and `Animate Source Image (Optional)`) with proportional desktop grid tracks (`minmax(230px, 1.9fr) repeat(3, minmax(120px, 1fr)) auto`), `min-width: 0` on all grid children, uniform `34px` control heights, concise single-line field labels with full hover tooltips, and `@container` responsive breakpoints (`<= 860px`, `<= 500px`) inside `.media-studio-composer`.
  - Widened `.media-studio-search` (`width: 268px; max-width: 100%`) so `"Filter by name, prompt, or model…"` renders unclipped, made `.media-model-picker.is-compact` responsive inside cards, aligned card action bars via `.media-studio-grid .media-doc-actions { margin-top: auto }`, and fixed `[data-theme="light"]` contrast on `.media-doc-tab.on` and `.media-studio-gen-btn`.
- **App-Wide Split-Pane Responsiveness, Light-Theme Contrast & Input Placeholders (`src/styles.css`, `src/styles/workspace-panels.css`, `src/components/chat/WorkspaceViews.jsx`, `src/components/settings/`):**
  - Added `container-type: inline-size` + `min-width: 0` across `.cust-hub`, `.cust-hub-inner`, `.cust-market-card`, `.scheduled-panel`, and `.settings-body`; added `flex-wrap: wrap` on `.auto-task-head` so Automations card titles never crush beside action controls when a side pane is open.
  - Replaced hardcoded dark `#1b1c1f` / `#18191c` colors in `.conv-popover`, `.rv-pane`, and `.doc-preview-pane` with theme tokens and crisp `[data-theme="light"]` overrides (and matched `[data-theme="light"]` alongside `.light` on `.duet-*` and `.mc-*` pills); fixed `.project-new button` green-on-green contrast (`#059669` bg / `#ffffff` text) and shortened overlong input placeholders in Global Search, Paradev Key, Relay URL, and FreeLLM platform filter.
- **macOS Window Capture Fallback (`electron/computer.js`):**
  - Added `appScreenshotViaElectron` (`desktopCapturer`) fallback when `/usr/sbin/screencapture -l` lacks CLI Screen Recording TCC permission.
- **Automated Live Full-App DOM Overlap & Contrast Suite (`test/live/ui-layout-overlap-audit.cjs`):**
  - Audits sibling bounding-box intersections, canvas-measured placeholder clipping, container horizontal overflows, and WCAG contrast across Dark, Light, and Narrow Split-Pane modes for every workspace view and Settings section.

## [1.5.2] - 2026-11-27

### Fixed & Upgraded
- **Antigravity Thinking Timeout & Honest Retry Reporting (`electron/providertransport.js`, `electron/llm.js`):**
  - Raised default connect timeout (`120s`, `180s` for deep-thinking/frontier models) and stream stall timeout (`150s`) so deep-thinking models like `gemini-4-carbon` do not abort at `45s` before the first byte.
  - Stopped mislabeling HTTP-less connection timeouts as `'rate limited'`: timeouts now report `'provider connection timed out'`, cap single-provider timeout retries at 2 attempts, and emit `status` + `notice` events rather than injecting fake lines into the model's `Thought` block.
- **Click-to-Open `.md` Files & Rendered Document Preview (`src/utils/linkAndFileHelpers.js`, `src/components/chat/DocPreviewPane.jsx`, `src/components/CodeReviewPane.jsx`, `src/ide/MonacoPane.jsx`, `src/App.jsx`):**
  - Made inline file references in Markdown messages (`` `report.md` ``) and `file://` links clickable (`DocPreviewPane` Rendered/Raw Markdown viewer on click, Monaco IDE on `Alt+Click`).
  - Added **Preview** & **Open** buttons plus a custom right-click context menu (`Preview Rendered File`, `Open in IDE Editor`, `Expand / Collapse Diff`, `Copy File Path`) in `CodeReviewPane`, fixed `IdeWorkbench` external string-path handling (`{ path, at }`), and added a **Preview** toggle for Markdown files inside `MonacoPane`.
- **Built-in Browser Link Routing & Bare Domain Linkification (`src/utils/appHelpers.jsx`, `src/utils/linkAndFileHelpers.js`, `src/components/browser/BrowserPaneView.jsx`, `electron/main.js`):**
  - Automatically linkifies bare domain+path URLs in assistant Markdown (e.g. `community.lovable.app/events`, `luma.com/lovable`), routes clicked web links into Akron Code's built-in Browser pane (`newTab` preserved when another site is open, `Alt+Click` opens external browser), and adds a `will-navigate` guard in `main.js`.
- **Dynamic Live Model Discovery, Retired-Model Fallback & Per-Model Thinking Controls (`electron/model-catalog.js`, `electron/providertransport.js`, `electron/ipc/ipc-oauth-models.js`, `electron/llm.js`, `src/components/chat/InputBarView.jsx`):**
  - Grouped discrete Antigravity sibling tiers (`-minimal/-low/-medium/-high/-xhigh`) into `thinkingVariants` / `thinkingLevels`, propagated Anthropic/Codex/Grok thinking capability metadata, added 30-min periodic background catalog refresh + `Refresh models` button, auto-replaced retired/removed models in `hydrateProvider` / `validateOrchestrator` / mid-turn `404`, and updated composer `Thinking` menu (`XHigh`, `N/A` disabled pill for non-thinking models, and sibling auto-switching).
- **Capability Report Tooling Fixes (`electron/tools/browser-executors.js`, `electron/computer.js`):**
  - Fixed `require('../browser-bot-v2')` path in `browser_read` / `browser_vault_autofill` and added JXA `isNil` function guard + `Array.isArray` / `System Events` fallback in macOS `listWindowsStructured`.

## [1.5.1] - 2026-11-27

### Fixed & Wired End-to-End
- **Stripped-Cache `2`-Token Context Bug & Poisoned Session Recovery (`electron/usage-estimator.js`, `src/utils/appHelpers.jsx`):**
  - Added full vendor cache-token normalization across Anthropic nested `cache_creation.ephemeral_*_input_tokens`, OpenAI `prompt_tokens_details.cached_tokens` / `input_tokens_details.cached_tokens` (without double-counting), and Gemini `cachedContentTokenCount` / `cached_tokens`, plus a wire-estimate sanity floor whenever OAuth gateways strip cached tokens down to uncached tail counts (such as `context_tokens: 2`).
  - Updated `effectiveUsageForConv` and `usedTokens` so existing multi-turn conversations whose `usageByConv` held `<20%` truncated records automatically recover the true baseline token count.
- **Modular Live Environment Pane (`src/components/chat/EnvPanelView.jsx`, `src/components/chat/WorkspaceViews.jsx`):**
  - Synced `ContextMeter` ring `%` and `EnvPanel` header (`<1% used` / `7% used`, never `0% used` mismatch), replaced `"No connectors attached"` with live status across connected MCP servers + built-in `rea` (`263` tools), `Computer Use 2.0` (`24` tools), and `Akron Browser Bot (:8766)`, added live Execution Environment host switcher (`This Computer` / SSH / Remote), interactive inline `What is loaded` context inspector card, and spinner + post-compaction baseline refresh on `Compact now`.
- **Real `Remote Control`, `Auto`-Mode `/compact`, & Feature Toggle Wiring (`electron/ipc/ipc-features.js`, `electron/main.js`, `src/App.jsx`):**
  - Unified `features.remoteControl` and `features.remoteServerEnabled` with `environments.toggleHostServer` so toggling Remote Control starts/stops the real authenticated HTTP/WebSocket host server (`127.0.0.1:9477`) and shows live URL, **Copy Token**, and **Kill Switch** controls.
  - Added `resolveCallableProvider` in `autobot:compact` & `autobot:chatOnce` so `/compact`, `/recap`, `/brief`, `/advisor`, and `/btw` resolve OAuth/Orchestrator routes when running in `Auto` mode (`baseURL: ''`).
  - Made `autobot:mcpConfig` invoke `autoConnectMcp` on workspace load, and wired `bridges` (`cowork.startBridge`/`stopBridge`), `trustedFolders`, `computerUseTeach`, `extensions` (`extHost.scan`), and `buddy` in `electron/main.js`.

## [1.5.0] - 2026-11-27

### Fixed & Upgraded
- **Context Meter `0%` Fix & Accurate Token Accounting (`electron/usage-estimator.js`, `electron/providertransport.js`, `electron/llm.js`, `electron/swarm.js`, `src/utils/appHelpers.jsx`, `src/hooks/useAutobotEventStream.js`):**
  - Fixed Anthropic SSE `message_delta` wiping `message_start` `input_tokens` and cache token counts; now merges usage frames and counts `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` in `prompt_tokens`/`context_tokens`.
  - Added deterministic fallback token estimation when gateways omit SSE usage, per-conversation usage tracking + reloaded-conversation baseline estimation (`effectiveUsageForConv`), Swarm cumulative sub-run aggregation that preserves parent context % downward, and `<1%` arc/label precision on 1M-token context windows.
- **LiveProgress & Streaming Indicator Accuracy (`src/components/LiveProgress.jsx`, `src/components/chat/WorkspaceViews.jsx`):**
  - Verification/browser/MCP/search/computer tools keep Step 4 marked `in_progress` while actively running instead of prematurely showing `4/4` completed under a spinner, and suppressed duplicate active-tool pills between `RunActivity` and `LiveToolActivityCard`.
- **Always-High Supervisor Thinking (`electron/swarm.js`, `electron/task-router.js`, `electron/orch-router.js`, `electron/llm.js`, `electron/providertransport.js`):**
  - Enforced `reasoningLevel = 'high'` across Supervisor, Auto planner, Orchestrator planner pools, and Swarms (upgrading `-low`/`-medium` variants to `-high` when available), and wired Gemini `thinkingConfig` + `part.thought` live streaming into `googleChat`.
- **Paradev Raw API Subscription Bridge & Worktree Hooks (`electron/paradev-client.js`, `src/components/settings/ParadevIntegrationCard.jsx`, `electron/tools.js`, `electron/git.js`):**
  - Added SuperJSON tRPC client supporting Personal API Keys (`sk_live_*`) for server-backed Whisper dictation (`voice.transcribe` fallback), cloud sandboxes (`ParadevWorkspaces`), organization tasks (`ParadevTasks`), MCP server registration, and native `.akron/worktree.json` + `.superset/config.json` `setup`/`teardown` worktree scripts.
- **Rate-Limit-Proof Cross-OS Auto-Updater (`electron/updater.js`, `src/components/settings/SettingsSections.jsx`, `scripts/inject-mac-ext-folder.js`, `electron/cli/index.js`):**
  - Added GitHub Web redirect + `latest-mac.yml`/`latest.yml`/`latest-linux.yml` fallback when GitHub REST API returns HTTP `403`/`429`, atomic macOS `.zip` bundle swap (or Finder reveal when `/Applications` is read-only) / `.dmg` open, Windows NSIS launch + quit, Linux `.AppImage`/`.tar.gz` support, `akron update [--check] [--apply]` CLI command, fixed Settings initial `v1.0.0` string, and `test/hooks.test.js` `CLAUDE_CONFIG_DIR` isolation.

## [1.4.0] - 2026-11-27

### Added & Upgraded
- **Long-Horizon Complex Project Engine (`electron/task-router.js`, `electron/llm.js`, `electron/swarm.js`)**:
  - Upgraded `Auto` routing so multi-file build prompts (`make|create|website|platform|dashboard|server|admin|fullstack`), Swarm turns, and active coding session follow-ups never downgrade to `fast`/`haiku`.
  - Switched mid-run `maskOlderToolOutputs` to context-pressure adaptive windowing (preserving up to 28 recent steps verbatim under 45% context fill), enriched `sanitizeHistory` compaction digests with `Files created/modified`, `Checklist state` (`TodoWrite`), and `Recent commands`, and added an autonomous completion gate (continuing open `TodoWrite` tasks and premature `"Want me to do that?"` endings up to completion).
  - Upgraded `swarm.js` with an automatic failed-worker retry wave on alternate healthy models and conditional `Write`/`Edit`/`MultiEdit` repair tools for Supervisor recovery when any worker fails (`READONLY_REVIEW_TOOLS` preserved for read-only/all-pass runs).
- **3-OS Computer Use 2.0 (`electron/computer.js`, `electron/computer-win-linux.js`, `electron/tools.js`)**:
  - Exposed 24 `mcp__computer__*` tools including `zoom` region crop, `app_screenshot`, `ax_find`, `app_menu`, `list_windows`, `ax_snapshot`, `open_app`, `activate_app`, `clipboard_read`/`write`, `triple_click`, `hold_key`, `cursor_position`, `switch_display`, and `batch`.
  - Fixed `btn === 1` / `btn === 2` right/middle-click dispatch, normalized screenshots to `1x` logical Retina display points, added inline multimodal `imageDataUrl` vision responses, single-session `~/.autobot/computer.lock`, plus zero-`node-gyp` native Windows 11/10 (PowerShell/C# `user32.dll` + `UIAutomationClient`) and Linux (`xdotool`/`ydotool`/`wmctrl`/`grim`) backends.
- **Built-In Browser 1-Click Screenshot & UI Design Fixes (`src/components/browser/BrowserPaneView.jsx`, `src/ide/ide.css`, `src/components/sidebar/ProjectsSidebar.jsx`, `src/styles.css`)**:
  - Added Antigravity-style `Camera` Screenshot button (`data-testid="browser-screenshot-btn"`) to `.browser-toolbar` with 1-click capture-to-chat, drag-to-crop `Select Area` overlay, `Full Page` capture, and `Save…` PNG card.
  - Fixed `.response-actions` / `.response-model-badge` flex wrapping so narrow chat columns (with Browser/Review/Terminal open) never crush model badges or clip timestamps.
  - Fixed `[IDE]` Agent dock horizontal padding (`12px`) and `Swarm Mission Control` wrapping, added icons to left sidebar conversation `⋮` menus (`Pin`, `Rename…`, `Archive`, `Delete`), replaced broken `window.prompt` with inline `<input data-testid="conv-rename-input">`, and suppressed hover-card overlap while menus/renames are active.

### Security & Protocol Fixes
- **Fail-Closed Background Shell & Seatbelt Hardening (`electron/tools.js`, `electron/bg.js`, `electron/os-sandbox.js`)**: Validated `osSandbox.checkCanonicalCommand(..., { protectCredentials: true })` before background `Bash`/`Monitor` execution, aborted unsandboxed fallback spawns on policy denial, and explicitly denied writes inside `.git/hooks`, `.git/config`, `.claude/settings.json`, `~/.autobot/secrets.json`, and `~/.autobot/oauth.json`.
- **Live Multi-Source `WebSearch` & SSRF-Safe `WebFetch` (`electron/tools/web-search.js`)**: Implemented multi-tier search (`Tavily`/`Brave`/`SearXNG` -> Bing RSS -> DuckDuckGo Lite -> Wikipedia `query=search` + HN Algolia + GitHub API) and manual redirect-hop IP checking blocking loopback/link-local/RFC1918 SSRF targets.
- **Real `.ipynb` `NotebookEdit`, MCP Vision/SSE, Anthropic Extended Thinking, Codex Transport & Checkpoints (`electron/tools.js`, `electron/mcp.js`, `electron/providertransport.js`, `electron/checkpoints.js`, `electron/daemon.js`)**: Added real `.ipynb` cell edit + `editGuard.withFileLock`, MCP `imageDataUrl` forwarding + multi-frame SSE parsing + timeouts, Anthropic `thinking` budget & signed block replay with automatic fallback, Codex `max_output_tokens` + `reasoning.encrypted_content`, `Bash`/`ApplyPatch` rewind workspace snapshots, and `daemon.js` `runAgent` contract fix.

## [1.3.0] - 2026-11-27

### Added
- **Codebase Indexing 2.0 (`electron/ide/ast-chunker.js`, `electron/ide/embedder.js`, `electron/ide/codebase-index.js`)**: Multi-language structural AST scope chunker across JS/JSX/TS/TSX, Python, Go, Rust, C/C++, Java, Kotlin, Ruby, and Swift with comment/string masking and `1 MB` file ceiling, 384-dim signed FNV-1a subword/trigram embeddings plus optional dense embeddings (`Ollama`/`OpenAI`/`OpenRouter`/`Gemini`) cached by `(chunk_sha256, model)`, and Reciprocal Rank Fusion (`RRF k=60`).
- **Storage Engine 2.0: Crash-Safe WAL Sidecar & Okapi BM25 (`electron/session-db.js`)**: `O(1)` append-only `<dbPath>.wal.jsonl` sidecar with startup crash replay (ignoring partial/corrupt tail frames), threshold/idle compaction, `tf`/`doc_len` Okapi BM25 (`k1=1.5, b=0.75`) search ranking, `pinConversation` / `archiveConversation`, and dynamic `node:sqlite` integrity verifier.
- **Standalone Multi-Turn Terminal Coding Agent CLI (`bin/akron.js`, `electron/cli/index.js`, `electron/provider-hydrate.js`)**: Shared pure-Node provider/OAuth/FreeLLMAPI/Ollama hydration powering interactive multi-turn REPL and headless `akron -p` loops with `llm.runAgent`, `--model`, `--mode`, `--max-turns`, `--permission-mode <auto|ask|plan>`, `--yolo`, `--continue`/`--resume`, `--json`/`--stream-json`, and slash commands (`/help`, `/model`, `/status`, `/diff`, `/undo`, `/clear`, `/review`, `/doctor`).
- **IDE Interactive Notebooks, Integrated Debugger & Next-Edit Prediction (`src/ide/NotebookPane.jsx`, `src/ide/DebugPanel.jsx`, `electron/ide/{notebook-runner,debugger,ai-inline}.js`)**: Stateful Python 3 + Node VM `.ipynb` kernels (stdout/stderr + inline `matplotlib` PNG rendering, interrupt/restart), live Node CDP + Python `pdb` debugging (gutter breakpoints, call stack, locals, watch expressions), and `predictNextEdit` call-site detection with `Alt+]` Jump & Apply.
- **Background Daemon & GitHub Webhook Review Bot (`electron/daemon.js`, `electron/scheduler-lock.js`, `electron/remote-server.js`)**: `akron daemon <start|stop|status|install|uninstall>` across `launchd` (macOS), `systemd` user units (Linux), and Windows Task Scheduler scripts, `scheduler.lock.json` exclusive lease preventing Desktop/Daemon duplicate execution, and authenticated `POST /webhooks/github` with raw-buffer HMAC-SHA256 verification and isolated detached `git worktree` reviews.
- **Seamless `:8766` Browser Bridge Handoff & Standalone Fallback (`electron/extbridge.js`, `akron-web-bot/server/mcp-server.mjs`)**: Loopback `POST /v1/ext/yield` protocol enabling Desktop `desktop-primary` to cleanly reclaim port `:8766` from `mcp-standalone`, standalone `/v1/models` + `/v1/chat/completions` fallback, and fixed `akron_web_bot_eval_js` `code` + `expression` forwarding.

## [1.2.0] - 2026-11-27

### Added
- **Full-Page `Automations` Hub & `/automation` Guided Skill (`src/components/AutomationsView.jsx`, `resources/skills/automation/SKILL.md`)**: Upgraded Scheduled Tasks with `Yours | Templates | Proactive` tabs, search, status filter, sort, stopwatch empty state, 6 jittered non-`:00` starter templates (`7:18 AM`, `7:52 AM`, `2:14 AM`, `7:47 AM`, `7:23 AM`, `9:37 AM`), removable composer `automation` pill, and interactive `<QuestionDock />` builder.
- **Multi-Trigger Scheduler & Session Run Continuity (`electron/cronexpr.js`, `electron/scheduler.js`, `electron/ipc/ipc-runtimes.js`)**: Added `detectLocalTimezone()`, `CRON_TZ=<IANA>` evaluation, debounced `fs.watch` + `.git/HEAD` Git/File Watch triggers, embedded `<ModelLogo />` model selector, `allowedMcpServers` filtering, SQLite `sessionDb` persistence (`sched_<taskId>_<ts>`) with 1-click **`Open Run →`**, and quiet-hours notifications.
- **Standalone `Akron Browser Bot` & RSA-2048 CRX3 Auto-Installer (`electron/browser-ext-installer.js`, `scripts/inject-mac-ext-folder.js`)**: Automatically syncs the extension folder outside `.app` (`~/Applications/Akron Browser Bot`, `%LOCALAPPDATA%\AkronLogic\Akron Browser Bot`, `~/Akron Browser Bot`), builds deterministic signed CRX3 (`Cr24`) packages without altering sealed resources, registers Chromium External Extensions / Windows `HKCU` Edge/Chrome/Brave keys, ships top-level `Akron Browser Bot/` inside macOS `.dmg`/`.zip` releases, and publishes standalone `AkronBrowserBot-1.6.7.{crx,zip}`.
- **Per-Message Input & Output Timestamps (`fmtMessageTimestamp` / `fmtMessageFullTimestamp`)**: Renders compact timestamps (`date-time`, `12h`, `relative`, `iso` with full localized tooltip) below every user input alongside quick `Copy`/`Edit`/`Delete` controls, and in every assistant footer alongside model attribution and worked duration.
- **Compact Response Action Bar & Overlap Fix**: Tightened `.response-actions` and `.response-action-btn` (`11px` icons, `2px 6px` padding), added `compact` / `icons-only` / `hover` bar styles plus inline `Delete`, and disabled duplicate top-right floating `.msg-toolbar` overlap by default.
- **UI & Design Customization Studio (`Settings → Appearance & System`)**: Live CSS variable & `data-*` controls (`computeAppearanceVars`, `<AppearanceStudioSection />`) for Theme Mode (`dark`/`light`/`auto`), Surface Finish (`emerald-carbon`, `matte-obsidian`, `midnight-glass`, `minimal-slate`), 6 preset accent swatches + custom `<input type="color">`, Background Pattern, UI Density, Chat Reading Width, Message Layout Style (`editorial`/`bubbles`), Corner Roundness, Timestamps/ActionBar/ModelBadge/Avatars visibility toggles, and 1-click Factory Reset.
- **Universal Media Studio, Pre-Bundled Office/PDF/ZIP Engine & `Customizations` Hub**: 8-role capability router (`planner`, `coder`, `vision`, `fast`, `longctx`, `image_gen`, `video_gen`, `audio_speech`) with `GenerateImage`, `EditImage`, `GenerateVideo`, `EditVideo`, `ReadDocument`, and `GenerateDocument` offline support (`pdf-lib`, `docx`, `xlsx`, `pptxgenjs`, `jszip`, `katex`, `@ffmpeg-installer/ffmpeg`), inline `<MediaDocCard />` & non-blocking `<QuestionDock />`, and full-page `Customizations` hub (`Marketplace | Installed` + 263-tool built-in `rea`).
- **Build, Reliability & Windows 11 Fixes (`vite.config.mjs`, `electron/main.js`, `electron/doc-studio.js`)**: Split Vite vendor bundles via `manualChunks` (`index` bundle ~1.90 MB, `0` `.map` files), added Windows/POSIX `process.stdout`/`process.stderr` `EPIPE` broken-pipe crash guards in `electron/main.js`, fixed Node 24 `Uint8Array`/compressed `/XRef` PDF parsing in `electron/doc-studio.js`, cleaned dead slash command stubs, and verified all `114/114` test suites, `70/70` evals, macOS cold boot, and silent Windows 11 ARM64 NSIS Setup install (`NSIS_EXIT=0`, `COLD_BOOT_OK`, 0 errors).

## [1.1.0] - 2026-11-26

### Added
- **Context Engine 2.0 & Bulletproof Agent Harness**:
  - Tool output spill-to-disk (`electron/spill.js`) with `0o600` permissions, head/tail pointers, and 7-day auto-pruning.
  - Progressive tool output masking (`electron/context-pipeline.js`) preserving the latest 4 steps verbatim and distilling older verbose outputs without mutating transcripts.
  - Doom-loop circuit breaker (`electron/loop-guard.js`) escalating at 3/5/8 identical or cyclical repeats, plus 20s non-blocking FIFO pipe reads, 50 KB hook output caps, and MCP stdout flood protection.
- **Elite Code Editing & Codebase Intelligence**:
  - Atomic multi-file Codex V4A `ApplyPatch` (`electron/apply-patch.js`) with all-or-nothing in-memory validation and 4-tier fuzzy sequence matching.
  - SHA-256 + mtime stale-read guard, instant syntax + LSP post-edit diagnostics, and `ShadowCheck` (`electron/ide/edit-guard.js`).
  - Incremental Merkle-tree + BM25 + trigram-vector SQLite hybrid workspace index (`electron/ide/codebase-index.js`, `.akronignore`, `CodebaseSearch`, and `CodebaseInvestigator`).
  - Sandboxed `RunToolScript` (`electron/codemode.js`) via `worker_threads` + `vm` (`disallow codeGeneration`) batching multi-file reads/searches/edits in 1 turn.
- **Crash-Safe SQLite Session Store, Categorized Memory & `/learn`**:
  - Pure-WASM SQLite store (`electron/session-db.js`) with atomic disk writes, instant FTS5/token full-text search, and non-destructive `localStorage` migration.
  - Categorized/deduplicated long-term memory + `/learn` command + `ExtractSkill` tool writing reusable `SKILL.md` skills (`electron/skill-learner.js`).
  - OS-level sandbox profiles (`electron/os-sandbox.js`: `workspace-write`, `read-only`, `strict-isolated`, `full-access`) with chained/wrapped `sh -c`/`&&` canonicalization.
- **Interactive Markmap Mind Maps & Cross-OS Notification Upgrades**:
  - Bundled offline `src/ide/MindMapView.jsx` (`markmap-lib` + `markmap-view`) with Dark/Light themes, Zoom/Fit/Expand-Collapse/Source switch, SVG export, and click-to-open files in Monaco.
  - Theme-aware Mermaid diagrams + ````markmap` / ````mindmap` fence previews in `ArtifactPreview`.
  - Headless Linux guard, `notifyWhenFocused`, optional OS alert sound, completion elapsed/file summary, and Computer Use notification triggers in `electron/notifications.js` + Settings UI.
- **Codebase Hygiene & Linux `.deb` Packaging**:
  - Extracted modular UI components (`src/components/Icon.jsx`, `src/features/AppModals.jsx`, `src/features/WorkspacePanels.jsx`), added `npm run typecheck` (`scripts/typecheck.js`), and added Linux `.deb` target alongside `.AppImage`.

### Fixed
- Packaged Brand Seal validation (`electron/brand-guard.js` + `scripts/harden-fuses.js`) for `extraResources`-unpacked `icon.png` / `icon.ico`.
- `electron/llm.js` history compaction digest headroom so long multi-turn conversations always emit clean compaction notices instead of unexpectedly middle-truncating kept turns.
- Stale user-facing `"Akron Bot"` strings across core agent prompts and commands updated to `"Akron Code"` while keeping `~/Akron Bot` workspace root and user-data migration intact.

---

## [1.0.0] - 2026-11-26

### Added
- Built-in Monaco + xterm.js PTY + Ripgrep + Git + LSP + Ghost Text + `⌘K` / `Ctrl+K` IDE Workbench.
- Built-in Browser Inspect Element + Exit Inspect Mode + Preview DevTools + Chrome MV3 **Akron Browser Bot** inline checklist UI.
- Execution Environments (`This Computer`, `SSH Host`, `Remote Server`) with OS keychain encrypted credentials.
- Inline 4-option Antigravity-style Permission Dock, FIFO `permissionQueue`, advanced editable Message Queue Tray, live Typography Settings, and top-right Notification Center.
- Hardened Electron Fuses (`RunAsNode=0`, `OnlyLoadAppFromAsar=1`, `EnableEmbeddedAsarIntegrityValidation=1`) and cryptographic Brand Seal.
