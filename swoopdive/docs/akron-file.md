# Files that end in .akron

SwoopDive and Akron Code give jobs without an AI on in files that end in `.akron`: one job, or several together. Both apps open the same files. This page says exactly how such a file is built, so
that another program (the Rust version of the app, for example) can read and write it, and what the two ways of closing it protect and what they do not. The code is `src/akron-file.js`.

## What it protects

Every file is encrypted, in one of two ways. The person chooses when they export.

| In the app | What it means |
| --- | --- |
| Opens in SwoopDive and Akron Code | The key is built into the apps. Other programs show nothing, and a changed file is refused. **The source of SwoopDive is public, and so is this key: somebody who knows how can read such a file.** It is no protection for anything secret, and the app says so. |
| Only with a password | The key is made from the password. Without the password nobody can open the file, the person who made it included. How well it is closed depends on the password. |

Passwords, cards, addresses of the wallet and API keys are put into a file only when the person ticks them, and only in the second way: `pack` refuses them without a password.

## The bytes

All numbers are big-endian. The first 52 bytes are the head. It is not encrypted, but it is part of what is checked (AAD), so that a change to it is noticed, too.

| From | Length | What |
| --- | --- | --- |
| 0 | 8 | `89 41 4B 52 4F 4E 0D 0A` (0x89, `AKRON`, CR, LF) |
| 8 | 1 | Version of the format: 1 |
| 9 | 1 | The way: 0 = key built into the apps, 1 = password |
| 10 | 1 | What is in it: 1 = jobs |
| 11 | 1 | With a password: log2 of the N of scrypt, 17 when written, 14 to 18 when read. Otherwise 0 |
| 12 | 16 | Salt, random for every file |
| 28 | 12 | Nonce, random for every file |
| 40 | 4 | Length of the encrypted part, without the tag |
| 44 | 4 | Length of the content when it is unpacked |
| 48 | 4 | 0 |
| 52 | as at 40 | The content: packed, then encrypted with AES-256-GCM. The head is the AAD |
| last 16 | 16 | The tag of AES-GCM |

The file ends with the tag. More or fewer bytes make it a damaged one.

### The key

- **Built into the apps:** HKDF with SHA-256; key material: the built-in key `cf49fa91c60328741bd6a7080b6bf01c136e52917cdc8dfc975374e854870da3` (it is the SHA-256 of the words
  `akron file 1: this key is public and protects nothing`); salt: the salt of the file; info: `akron file 1 open`; 32 bytes.
- **Password:** scrypt over the password as UTF-8 in the form NFC, so that the same password works from every keyboard; salt: the salt of the file; N = 2 to the power of byte 11, r = 8, p = 1; 32 bytes.

### The content

JSON in UTF-8, packed with raw deflate (RFC 1951, without a head of zlib or gzip). Two programs may pack the same content into different bytes: compare what comes out, not the packed bytes.

```json
{
  "kind": "jobs",
  "by": "SwoopDive",
  "at": 1798286400000,
  "jobs": [{ "name": "Morning", "lines": ["Open Notes"], "say": "let us begin", "ai": true, "plans": [{ "every": "day", "at": ["09:00"] }] }],
  "secrets": {
    "passwords": [{ "site": "shop.example", "user": "mia", "secret": "…" }],
    "cards": [{ "name": "Company card", "number": "…", "holder": "…", "code": "…", "month": 4, "year": 2031 }],
    "addresses": [{ "name": "Home", "use": "both", "lines": { "street": "…", "town": "…" } }],
    "keys": [{ "id": "…", "name": "…", "key": "…" }]
  }
}
```

`by`, `at`, `say`, `ai`, `plans` and `secrets` may be missing. What a program does not know falls out. `secrets` in a file without a password is not taken.

### When it is opened

1. The first 8 bytes: if they are others, it is a foreign file. Then the version: if it is higher than 1, the person is told to update the app.
2. The lengths. At most 20 MB for the file, 50 MB for the content, 5,000 jobs, 3,000 steps in a job, 200,000 steps together. No more is unpacked than byte 44 says.
3. The key, then AES-GCM. With a password there is one sentence for everything that does not fit: “The password is not right, or the file is damaged.”
4. The JSON, and of it only what is described here. Signs that nobody sees, or that turn the direction of the words, become blanks.
5. A job from a file never runs by itself. The app shows it first: what it opens, types, sends and deletes. Its times are off until the person turns them on.

## Two files to compare with

Both have the salt `000102030405060708090a0b0c0d0e0f` and the nonce `101112131415161718191a1b`. They lie in `test/fixtures/akron/`. The password and the secret in them are made up.

`open.akron`, key `5e324f2688164c8abf7c985a970d8f95098e72cf843b24a0ac7fc616b3141594`:

```
89414b524f4e0d0a01000100000102030405060708090a0b0c0d0e0f101112131415161718191a1b000000b2000000e1
00000000a17f2351ba0d3bf57fa6d1db70b4aed4f91200b97d19274febd6b2f4457cf8af2661a81e4fb3f4fbecc9831f
23d0fc6c152d51d258f46ce5a6c84673ad7492cc32ed2f9a575ca7229105f573633b8682f561e11c502241f987d146ad
59d39b607b6061e6d096bdec313c1629318ccbc8a727cf4ec08d9b243deb56f88a64fe87d997deed40c4c0cc2de8e837
de25431002676c026f44f6f4e3733bc308d567c2444fdb41772ecc0db721b7d6424292b260e05e66113a6cb002e1e959
cbd1d78d7ec0
```

```json
{"kind":"jobs","by":"SwoopDive","at":1798286400000,"jobs":[{"name":"Morning","lines":["Open Notes","Type \"Good morning, {name}\" into \"Title\""],"say":"let us begin"},{"name":"সকাল","lines":["Open \"নোট\""]}]}
```

`password.akron`, password `Grüße 4711`, key `0f926614311ad2dbf98a6b8cb10f7ca257df01b057c925fb76f2c5cf4e4cb5e3`:

```
89414b524f4e0d0a01010111000102030405060708090a0b0c0d0e0f101112131415161718191a1b000000f600000160
0000000067d17dae4577c85cab6a2b479a55b4173ea987faad721359a520d4ce1c77e6378df8666de147285c150c8977
6c45a80699100df4f99d1a0951df0aaf25791d90075b67b15c713e6657c5b0a0024c7f936e56eadd179861f52cdda707
5f588b8b9e597fd58665c33142f7e3f768bf8afa4a95cce94a15de3d925760a3e6b410a3e6a75b6c6a5cd9c90493079a
c2af3e33b1e3c2ac8ba9625fd0d9b8478c48305b6738002db2a1411a52b0dd5a9dd78a365d8c9730fdc74d291925f1ee
7a096ee2467a3d798b5511c34d08238430cb4f20b18118ed94bc88314368721f9fc3a4d4e4cda91e5f3315bd44d40cfa
bd50a7a08af9446dbf5e2cd703c73c459f6b7cd15b19164c86c5
```

```json
{"kind":"jobs","by":"SwoopDive","at":1798286400000,"jobs":[{"name":"Morning","lines":["Open Notes","Type \"Good morning, {name}\" into \"Title\""],"say":"let us begin"},{"name":"সকাল","lines":["Open \"নোট\""]}],"secrets":{"passwords":[{"site":"shop.example","user":"mia","secret":"made-up-secret-1"}],"cards":[],"addresses":[],"keys":[]}}
```
