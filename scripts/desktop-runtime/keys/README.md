# Bun release verification key

`oven-sh-bun-release-key.asc` is the Oven/Bun release public key embedded in
the official `oven-sh/bun` Dockerfiles. Its primary fingerprint is pinned in
`scripts/fetch-bun.mjs` as
`F3DCC08A8572C0749B3E18888EAB4D40A7B22B59`.

The fetcher verifies the clear-signed `SHASUMS256.txt.asc` from the
same immutable `bun-v1.4.0` GitHub release using that pinned key, checks the
signer fingerprint, extracts the verified manifest, and requires all five
platform archive digests to agree with both the publisher-signed manifest and
the repository pins before any platform package is built. The extracted executable is then
checked against its secondary binary SHA-256 pin and its reported version.

The armored key bytes in this repository were compared byte-for-byte with
the `printf`-embedded public key in the official Oven/Bun Alpine Dockerfile at
upstream commit `7a0dc3f4e679651f106eb97ac681e5eb3c3c101c`. The primary
fingerprint reported by GnuPG is exactly the fingerprint pinned by the fetcher.

Pinned upstream provenance (not a moving branch URL):
https://github.com/oven-sh/bun/blob/7a0dc3f4e679651f106eb97ac681e5eb3c3c101c/dockerhub/alpine/Dockerfile
