# Linux packages and repositories

> **A plan, not online yet.** Today Akron Code comes for Linux as **AppImage** and **tar.gz** (x64 and arm64) from
> https://akroncode.dev/download. The repositories and signatures below do not exist yet, so the commands in this
> document do not work.

Akron Code will also come as **.deb** and **.rpm**, each file with a detached GPG signature once the release key is set
(`docs/SIGNING.md`), and through signed **apt** and **rpm** repositories on akroncode.dev, so that `apt upgrade` and
`dnf upgrade` keep it current.

## Install (for users, once the repositories are online)

Debian, Ubuntu, Kali, Mint:

```bash
curl -fsSL https://akroncode.dev/akron-code.gpg | sudo tee /usr/share/keyrings/akron-code.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/akron-code.gpg] https://akroncode.dev/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/akron-code.list
sudo apt update && sudo apt install akronbot
```

Fedora, RHEL, Rocky, openSUSE:

```bash
sudo rpm --import https://akroncode.dev/akron-code.asc
sudo curl -fsSL -o /etc/yum.repos.d/akron-code.repo https://akroncode.dev/rpm/akron-code.repo
sudo dnf install akronbot
```

Check an AppImage or tarball by hand:

```bash
curl -fsSL https://akroncode.dev/akron-code.asc | gpg --import
curl -fsSLO https://akroncode.dev/linux/signatures/AkronCode-<version>-linux-x86_64.AppImage.asc
gpg --verify AkronCode-<version>-linux-x86_64.AppImage.asc AkronCode-<version>-linux-x86_64.AppImage
```

The package name is `akronbot` (package.json `name`); it installs to `/opt/Akron Code` with `akronbot`
on `PATH` and a desktop entry.

## How the repository is built

1. The `package` job builds `AppImage tar.gz deb rpm` per architecture
   (`build/electron-builder.signed.cjs`; `rpm` needs `rpmbuild`, and the ARM64 runner uses the system
   `fpm`). `node scripts/release/linux-repo.js sign release` signs them when `AKRON_GPG_PRIVATE_KEY` is
   set (`rpmsign` inside each `.rpm`, then a `.asc` for every file).
2. The `linux-repo` job downloads both Linux artifacts and runs
   `node scripts/release/linux-repo.js repo linux-packages linux-repo`
   (`dpkg-scanpackages`, `createrepo_c`, `gpg`), producing the artifact **akron-linux-repo**:

```
linux-repo/
  apt/
    pool/main/AkronCode-<v>-linux-amd64.deb, …-arm64.deb
    dists/stable/Release, InRelease, Release.gpg
    dists/stable/main/binary-amd64/Packages(.gz), binary-arm64/Packages(.gz)
  rpm/
    AkronCode-<v>-linux-x86_64.rpm, …-aarch64.rpm
    repodata/repomd.xml, repomd.xml.asc, …
    akron-code.repo
  signatures/<every Linux download>.asc
  akron-code.asc     armored public key  (dnf, gpg --import)
  akron-code.gpg     binary public key   (apt signed-by)
  README.txt         the install lines above
```

Without the key the same layout is built with no signatures and an `UNSIGNED` file at the top; apt and
dnf refuse it, and it must not be published.

## Serving it on akroncode.dev (plan)

`website/deploy/Caddyfile` already routes the paths to a static folder, `/srv/akroncode-linux`
(404 until the folder exists):

| URL | Folder |
|---|---|
| `https://akroncode.dev/apt/…` | `/srv/akroncode-linux/apt/` |
| `https://akroncode.dev/rpm/…` | `/srv/akroncode-linux/rpm/` |
| `https://akroncode.dev/linux/signatures/…` | `/srv/akroncode-linux/signatures/` |
| `https://akroncode.dev/akron-code.asc`, `/akron-code.gpg` | `/srv/akroncode-linux/` |

Publishing a release's repository is one more step, to add to the server's release receiver
(`website/deploy/akron-release-receive`) when the key exists: refuse anything with an `UNSIGNED`
marker, verify `InRelease` and `repomd.xml.asc` against the pinned public key, unpack the
`akron-linux-repo` artifact into a new folder next to `/srv/akroncode-linux`, and swap it in with one
`mv` so clients never see half a repository. The pool keeps only the latest version, like the
release folder. Until that exists the owner can copy the artifact by hand with the same checks.

The public key also belongs on the website's download page next to the Linux buttons (the site's
pages are generated from `website/src`, so that page change goes with the next site build).
