# Akron Tiny server

Akron Tiny runs here, once, for every user. Since the owner's 9 Dec 2026 decision, the desktop app no longer downloads or runs a model.

The machine does three things:

- **Answers small jobs:** small talk, and the summary plus suggested prompts under a reply, for free. Requests arrive via `POST /v1/complete`, forwarded by akroncode.dev after it checks the device's sign-in.
- **Trains the shared router** every 6 hours, from the examples users chose to share (`train.mjs`). Each run starts from the 200 hand-checked cases, and a new router is published only if it still routes those at least 90% right.
- **Serves that router** (`GET /v1/router`). Every app downloads it every 6 hours and predicts locally, so there is no round trip before a turn.

```
app ──(device token)──▶ akroncode.dev /api/app/tiny/* ──(x-tiny-secret)──▶ Tiny machine :8790
                                       /internal/tiny/samples ◀──(x-tiny-secret)── train.mjs
```

## Rules

- **Never the website VPS.** The owner's rule: no agent workloads or training there, and keep it under 70% use. Use its own machine.
- **The Tiny machine is reached only by akroncode.dev.** Firewall port 8790 to the website's address, or bind `HOST=127.0.0.1` behind a tunnel.
- **No text is kept.** The Tiny machine stores only `data/samples.jsonl`: the shared examples with the account removed. A full re-read every 24 h drops examples that users deleted on the website.

## Sizing

| Machine | Small talk | Recap | Notes |
|---|---|---|---|
| Apple M-series (Metal), measured 9 Dec | 0.6–1.0 s | 1.8 s | 6 requests at once in 3 s |
| Apple M-series, CPU only, 4 threads, measured 9 Dec | 0.8–1.0 s | 2.2 s | 2 threads: 1.1–1.4 s and 2.8 s |
| 4 vCPU / 8–16 GB VPS, CPU only (estimate: VPS cores ~2–3× slower) | 2–3 s | 5–7 s | `TINY_GPU=off TINY_THREADS=4 TINY_PARALLEL=1` |
| Any NVIDIA GPU with 4 GB or more | under 1 s | under 2 s | node-llama-cpp picks CUDA by itself |

The model takes about 2 GB of memory plus 0.5 GB per parallel sequence.

## Install (Ubuntu 24.04)

```bash
sudo useradd --system --home /opt/akron-tiny akron-tiny
sudo mkdir -p /opt/akron-tiny /var/lib/akron-tiny /etc/akron-tiny
# copy tiny-server/ and electron/ (train.mjs reuses electron/tiny-router.js, tiny-memory.js, tiny-dataset.js, tiny-cases.jsonl)
cd /opt/akron-tiny/tiny-server && npm ci --omit=dev
mkdir -p models && curl -L -o models/MiniCPM5-2B-Q4_K_M.gguf https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/resolve/main/MiniCPM5-2B-Q4_K_M.gguf
echo "ec2d5801640099e97d8d7e8003ad4d81f336e757811f03a26173dddf386602fd  models/MiniCPM5-2B-Q4_K_M.gguf" | sha256sum -c
sudo cp akron-tiny.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now akron-tiny
```

- `/etc/akron-tiny/env` (mode 600) holds `TINY_SECRET=` plus 48 random hex characters, `HOST=`, and on a CPU-only VPS `TINY_GPU=off`, `TINY_THREADS=` (the vCPU count) and `TINY_PARALLEL=1`.
- On the website, set the same `TINY_SECRET` and `TINY_UPSTREAM=http://<tiny-address>:8790` in `/etc/akroncode` and restart it.
- Until both are set, the website answers `503 tiny_not_configured`. The app then falls back: small talk gets the built-in reply, and the recap comes from the user's selected model.

## Test

- `node --test server.test.mjs` runs with a stand-in model.
- The scratchpad `tiny-e2e.cjs` from 9 Dec ran the whole chain (app → local website → this server with the real model).
