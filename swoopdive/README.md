# SwoopDive in Akron Code

Akron Code's computer use. The engine has its own repository, [faysaliteng/swoopdive](https://github.com/faysaliteng/swoopdive), and that one leads:
a fault in `src`, `providers`, `bin`, the native helpers or their tests is mended there and comes here with

```bash
bash scripts/sync-swoopdive.sh ../swoopdive
bash scripts/build-computer-helper.sh   # the macOS helper
```

What is Akron's own around it: `electron/swoopdive-chat.js` (the button at the message box, which model drives), `electron/swoopdive-tool.js` (the tool an agent
turns it on with), `electron/swoopdive-host.js`, `electron/ipc/ipc-swoopdive.js`, `src/components/swoopdive/` and [docs/SWOOPDIVE.md](../docs/SWOOPDIVE.md).

Up to Akron Code 1.8.61 it was called Deepdive. Settings saved under that name, `/deepdive` and the old tool name still work.
