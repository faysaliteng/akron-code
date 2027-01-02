---
title: Troubleshooting
description: What to do when Akron Code does not install, does not sign in, stops mid-reply or behaves unexpectedly, and how to report a problem.
---

Start with the symptom closest to yours. If nothing here helps, [report the problem](#report-a-problem) from inside the app: the report removes secrets and personal data before it is sent.

## Installing and opening the app

- **macOS says the app cannot be checked or is from an unidentified developer.** That is a version up to 1.8.70, which was not signed by Apple. Install the newest version from the [download page](/download) instead: from 1.9.1 on the app is signed with an Apple Developer ID and notarized by Apple, and macOS only asks once whether you want to open an app from the internet.
- **Windows SmartScreen says it protected your PC.** You opened an older installer file. Get Akron Code from the [Microsoft Store](https://apps.microsoft.com/detail/9PHLPQRTBXDP) instead: that version is signed by Microsoft, installs without a warning and updates through the Store.
- **Linux: the AppImage does nothing when double-clicked.** Make it executable first (`chmod +x AkronCode-*.AppImage`), then run it. The `.tar.gz` build can be unpacked anywhere, needs WebKitGTK 4.1 and GTK 3 from your system (the AppImage brings its own) and is updated by hand.
- **Check a download.** Every release lists a `SHA256SUMS.txt` file on the [download page](/download). Run `shasum -a 256 -c SHA256SUMS.txt` in the folder with the file.
- **A notice says your computer is below a minimum.** If memory, processor cores or free disk are low, Akron still runs but may be slow. On a macOS older than 13.3 it does not start: it says so and offers 1.8.70, the last version for those Macs (it needs an Apple chip). The minimums are under [System requirements](/docs/getting-started#system-requirements).

::recording Opening Akron Code on macOS and Windows for the first time

## When something looks wrong

::include kb:when-something-looks-wrong

## Sign-in, models and the Browser Bot

::include kb:questions-and-answers/when-something-does-not-work

## Updates

- Settings → **Runtimes & Updates** checks for a new version shortly after launch and every 4 hours, or when you press **Check for Updates**. Press **Download & Verify**, then **Install**. Only a newer version signed by Akron Logic is installed, and your chats and settings stay. Release notes are on the [changelog](/changelog).
- If an update fails, check that the computer can reach akroncode.dev and try again from the same card. You can also install the latest build from the [download page](/download) over the old one.
- On Windows, the copy from the [Microsoft Store](https://apps.microsoft.com/detail/9PHLPQRTBXDP) is updated by the Store. An older copy that was installed from a setup file still updates from inside the app.
- The Linux `.tar.gz` does not update itself: download the new build by hand.

## Report a problem

1. In the menu bar, choose **Help → Report a Problem…** (or **Help → Send feedback** in the row above your account).
2. Describe what you did, what you expected and what happened instead. Akron adds what we need to look into it, such as the app version and your operating system, and removes API keys, tokens and personal data first.
3. Send it. We aim to answer within 48 hours; security reports are answered faster.

Found a security problem? Please do not post details in public: follow the [security page](/security) to report it privately.
