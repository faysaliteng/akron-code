# System requirements (measured)

Item 46s. These numbers come from measuring Akron Code on a real computer, not from guesses. Where a number could not be measured here (Windows, Linux, phones), it says so and gives the source instead.

## The short version

| | Minimum | Recommended |
|---|---|---|
| **Memory (RAM)** | 8 GB | 16 GB or more (Swarm teams, the IDE with language servers, SwoopDive) |
| **Free disk** | 6 GB to install (the app itself takes 239 MB on a Mac with an Apple chip and up to 1.8 GB where Git, Python, Node.js and the language servers are inside, and the agent CLIs you use install on first use: all eight took 2.4 GB), then keep at least 2 GB free | 10 GB or more |
| **Processor** | 64-bit, 4 cores | 8 cores or more |
| **macOS** | macOS 13.3 Ventura or later, Apple chip or Intel | the latest macOS |
| **Windows** | Windows 10 or 11, 64-bit, x64 or ARM64 | Windows 11 |
| **Linux** | 64-bit glibc distribution on x64 or ARM64 (Ubuntu 22.04+, Debian 12+, Fedora 38+ and similar) | a current LTS release |
| **Phone (Akron Remote)** | Android 7.0 (API 24) or iPhone with iOS 15, plus a computer running Akron Code | a current Android or iOS |

The models run in the cloud (or in your own local model server), so Akron itself needs little processor time. Running local models through Ollama or LM Studio needs far more memory and processor than this table; follow that tool's own requirements.

Akron checks the first four rows when it starts (`electron/system-check.js`). If the computer is below a minimum, one notice appears a few seconds after the window opens. The notice never stops the app from starting. The exception is a macOS older than 13.3: there Akron Code 1.9.1 does not start, says so and offers 1.8.70 for download.

## What was measured

Machine: Mac with Apple M4 (10 cores), 24 GB memory, macOS 27.2.1.

Method: read-only. Every 5 seconds for 60 seconds (13 samples), the summed resident memory (RSS) and CPU of every process whose executable lives inside the app bundle, with `ps -axo pid=,comm=` to find them and `ps -o rss=,pcpu= -p <pids>` to read them. CPU is `ps` percent of one core, so 100% is one full core. Disk is `du -sh` of the `.app` bundle. Nothing was clicked, typed, quit or restarted, and no data folder was read.

### Sample 1: Akron Code 1.7.43, window closed, idle

Running for 1 day 9 h 58 min, no window open (main, GPU, network and audio processes only).

| | Value |
|---|---|
| Time | 5 Dec 2026, 07:45:28 to 07:46:29 CET |
| Processes | 4 |
| Memory | 275 MB in every sample |
| CPU | 0.0% in every sample |

An earlier run of the same sample from 07:43:12 to 07:44:13 CET gave 274 to 275 MB and 0.0 to 0.3% CPU.

### Sample 2: Akron Code 1.7.47 (demo copy), window open, two agent CLIs attached

Started about 8 minutes before the sample. Main, GPU, network, renderer and two utility processes.

| | Value |
|---|---|
| Time | 5 Dec 2026, 07:45:28 to 07:46:29 CET |
| Processes in the bundle | 6 |
| Memory | 1,189 to 1,190 MB (average 1,189 MB) |
| CPU | average 30.9%, highest 56.2% of one core |
| Largest processes (07:46:53 CET) | main 463 MB, renderer 367 MB, utility 136 MB, GPU 128 MB, network 50 MB, utility 44 MB |
| Agent CLIs started by Akron (outside the bundle, one reading at 07:46:53 CET) | Claude Code CLI 235 MB, Codex CLI 158 MB |

So a working Akron window with two agents attached uses about **1.6 GB** (1,189 MB + 393 MB). An earlier run from 07:44:13 CET gave 1,185 to 1,196 MB and 21 to 37% CPU.

### Sample 3: Akron Code 1.9.0, the version in Rust

1.9.0 is the build that was measured. It was never published; the first published version in Rust is 1.9.1.

Memory is counted here as Activity Monitor counts it ("footprint", all processes of the app together with those the system draws its pages with); resident memory stands beside it. A chat of 2,000 messages and a project of 50,000 files are far more than most people have.

| 28 Dec 2026, 09:13 CET | Memory | Resident |
|---|---|---|
| Window open, no chat | 428 MB | 693 MB |
| A chat of 2,000 messages open | 764 MB | 1,122 MB |
| And a project of 50,000 files, with a file in the editor and a terminal | 1,276 MB | 1,679 MB |
| Freshly installed, at the sign-in, a minute after the start (GitHub's Mac, three starts) | 219 to 254 MB | 453 MB |

### Disk

| App | `du -sh` (5 Dec 2026, between 07:43 and 07:45 CET) |
|---|---|
| Akron Code.app (1.7.43) | 3.3 GB |
| Akron Code Demo.app (1.7.47) | 3.1 GB |
| Akron Code Demo.app (1.7.51), 5 Dec 2026 14:17 CET | 1.3 GB |
| Akron Code.app for the Mac (1.8.71, built 26 Dec 2026), without Git, Python, Node.js, the language servers and ffmpeg | 453 MB; the same version with them inside 1,610 MB |
| Akron Code.app for a Mac with an Apple chip (1.9.0, 28 Dec 2026), the parts beside it as below | 239 MB; the download is 105 MB |
| Akron Code.app for a Mac with an Intel chip (1.9.0), everything inside | 1.8 GB; the download is 760 MB |
| Agent CLIs installed on first use (1.7.51 data folder, all eight) | 2.4 GB: Codex 614 MB, Antigravity 475 MB, Claude Code 393 MB, Grok 366 MB, OpenCode 225 MB, Copilot 213 MB, Gemini 96 MB, Kimi 51 MB |

Since 1.7.50 the Mac and Linux builds no longer carry the agent CLIs: each one downloads the first time it is used, into Akron's data folder. On Windows, Linux and Macs with an Intel chip the app still holds Node.js, Git, Python and the core language servers.

The build for Macs with an Apple chip no longer carries Git, Python, Node.js, the language servers and ffmpeg either. Akron uses the ones on the computer; what is missing is fetched the first time a job needs it, into Akron's data folder: Git 42 MB (157 MB unpacked), Python 51 MB (217), Node.js 29 MB (124), FFmpeg 17 MB (85), each group of language servers 2 to 4 MB (15 to 81). All of it together is 151 MB to download and 747 MB on disk; Settings → Runtimes & Updates gets it all at once or removes it. Removing Akron itself leaves it in `~/.autobot/parts`.

## How the minimums were chosen

- **Memory, 8 GB minimum.** A window with a very long chat and a very big project open measured 1.3 GB (1.9.0), and two agent CLIs add about 0.4 GB. The operating system and a browser take 3 to 4 GB on top. 8 GB leaves room for that; below it the system starts swapping. **16 GB recommended**, because each extra Swarm worker or agent CLI adds roughly 150 to 250 MB (measured above), and the IDE's language servers and SwoopDive add more. The startup check allows half a gigabyte of slack, because an 8 GB computer reports a little under 8 GiB to the system.
- **Disk.** The installed app measured 3.1 to 3.3 GB up to 1.7.49; from 1.7.50 it was 1.3 GB, and the version in Rust takes 239 MB on a Mac with an Apple chip (measured with the build 1.9.0), plus 50 to 610 MB for each agent CLI on first use (2.4 GB for all eight). An update downloads the new version next to the old one, and chats, logs and checkpoints grow over time. 6 GB free to install; the startup check warns when the drive that holds Akron's data has less than 2 GB free.
- **Processor, 4 cores.** Measured use was about a third of one core on average while working, with short peaks near half a core, so the processor is rarely the limit. 4 cores keep the window responsive while agents, git and a language server run at the same time; 8 is recommended for Swarm and the IDE.
- **macOS 13.3 or later.** From 1.9.1 on: `src-tauri/src/older.rs`, because the web view of an older macOS lacks what the page needs. On an older Mac the app says so and offers 1.8.70 for download, which needs an Apple chip. There are packages for Apple chips and for Intel; the Intel one was started on GitHub's Intel Mac, nobody has worked with it yet.
- **Windows 10 or 11.** From `package.json`: the NSIS installer is built for x64 and ARM64, the portable build for x64. The window is drawn by WebView2, which Windows 11 has and Windows 10 gets with its updates; the installer fetches it when it is missing.
- **Linux.** From `package.json`: AppImage and `.tar.gz` for x64 and ARM64. The distribution list is the one already published on the download page. Not measured here.
- **Phone app.** From the mobile project: Android `minSdkVersion = 24` (Android 7.0) in `mobile/android/variables.gradle`, and iOS 15.0 (`IPHONEOS_DEPLOYMENT_TARGET` in `mobile/ios/App/App.xcodeproj` and `.iOS(.v15)` in `CapApp-SPM/Package.swift`). The phone only shows and steers; the work runs on the computer.

## What the startup check reads

`electron/system-check.js`, called once by `electron/main.js` 5 seconds after the first window has loaded:

| Check | Source | Below minimum when |
|---|---|---|
| Memory | `os.totalmem()` | under 7.5 GiB (8 GB minus slack) |
| Free disk | `fs.statfsSync()` on Akron's data folder (or its nearest existing parent) | under 2 GB |
| Cores | `os.availableParallelism()` (or `os.cpus().length`) | under 4 |
| macOS | `process.getSystemVersion()`, else the Darwin version from `os.release()` | under 13 (under 13.3 the app does not start and says so) |
| Windows | build number from `os.release()` | older than Windows 10 (build 10240) |

A value that cannot be read never raises a notice. The notice goes to the window over the `akron:notice` channel, and the preload hands it to the app's normal notice toast. Tests: `test/system-check.test.js`.
