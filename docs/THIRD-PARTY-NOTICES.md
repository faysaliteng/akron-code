# Third-party notices

Akron Code contains open-source software by many people. Every package of the app carries their licences and notices in one
folder, `licenses`, beside the app's other resources. Its index is `README.txt`. In the app, **Settings, About, Open-source
licences** opens the folder.

| System | Where the folder is |
| --- | --- |
| Mac | `Akron Code.app/Contents/Resources/licenses` |
| Windows | `licenses`, beside `Akron Code.exe` |
| Linux | `lib/<name of the app>/licenses`, in `/usr` or in the folder of the package |

`scripts/licenses.js` writes the folder when a package is made. It reads the licence files of the Rust crates and npm packages
that are in this package. For everything else it takes the texts from the folder [`licenses/`](../licenses) of this repository,
and [`licenses/ORIGINS.txt`](../licenses/ORIGINS.txt) says where each of them was fetched. A package without a licence stops
the build.

Akron Code itself has its own licence: [LICENSE.md](../LICENSE.md).

## Texts by others in this repository

- **Ponytail** by DietrichGebert, https://github.com/DietrichGebert/ponytail. MIT License, Copyright (c) 2026 DietrichGebert.
  Its text is the rule in `electron/lean-code-rule.js`. Full text: [`licenses/texts/ponytail.txt`](../licenses/texts/ponytail.txt).
- **REA** ("Reverse Engineer Anything") by morluto, https://github.com/morluto/rea. MIT License, Copyright (c) 2026 morluto.
  The skill `resources/skills/reverse-engineer-anything` and the prompts in `electron/rea.js` are from it. Full text:
  [`resources/skills/reverse-engineer-anything/LICENSE`](../resources/skills/reverse-engineer-anything/LICENSE).
- **security-audit-skill** by Cloudflare, https://github.com/cloudflare/security-audit-skill. MIT License. Its role prompts are in
  `electron/security-audit-vendor.js`. Full text:
  [`licenses/texts/cloudflare-security-audit-skill.txt`](../licenses/texts/cloudflare-security-audit-skill.txt).
- **FreeLLMAPI** by Tashfeen Ahmed, https://github.com/tashfeenahmed/freellmapi. MIT License, Copyright (c) 2026 Tashfeen Ahmed. The list of
  free models in `electron/freellmapi-catalog.json` began with its list: addresses, model names and limits. The sentences are
  our own. Full text: [`licenses/texts/freellmapi.txt`](../licenses/texts/freellmapi.txt).
- **OmniRoute**, https://github.com/cheaper-inference/OmniRoute. MIT License, Copyright (c) 2026 Cheaper Inference - Created by Diego Souza https://github.com/diegosouzapw. Some providers in the same
  list came from it. Full text: [`licenses/texts/omniroute.txt`](../licenses/texts/omniroute.txt).

## Akron Tiny

Akron Tiny is the small model that answers greetings and writes short summaries. It runs on Akron's own server, and the app asks
it over the network (`electron/akron-tiny.js`). Nothing of it is in the app, and the app does not download it. The model is
**MiniCPM5-2B** by OpenBMB, under the Apache License 2.0: https://huggingface.co/openbmb/MiniCPM5-2B-GGUF. On the server it runs
through **node-llama-cpp** (MIT), see `tiny-server/`.
