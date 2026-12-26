'use strict';
// 46v: the public half of Akron Logic's release signing key (Ed25519). Every release from 1.7.44 on carries
// SHA256SUMS.txt.sig, a signature over SHA256SUMS.txt made with the private half, which lives only on the
// owner's Mac (never on the website server or in CI). The updater installs nothing whose checksum list is not
// signed by this key, so a compromised download server cannot push a build.
const RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAYv/dvMDNSmthjyuJKjkjVFYCmwpN5nDmJzyZNN8xCKU=
-----END PUBLIC KEY-----
`;

module.exports = { RELEASE_PUBLIC_KEY_PEM };
