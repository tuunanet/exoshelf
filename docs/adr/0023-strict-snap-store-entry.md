# ADR 0023: The store snap `exoshelf` is the strict recipe; classic is

# retired from publishing

Status: accepted
Date: 2026-12-05
Decides: the store entry `exoshelf` is the strict-confinement recipe (core24
base, staged libraries, launcher with `--no-sandbox`, ADR 0022), the classic
recipe is retired from store publishing (it was never published: the name
was registered on 2026-12-03 but its upload stayed blocked on the
classic-confinement review), and the snap lane consolidates to one recipe,
one gate, one probe at the canonical locations
Relates to: ADR 0020 (classic decision; D4/D5 become moot for the store),
ADR 0022 (the `--no-sandbox` decision and its mitigations carry over
unchanged), docs/RELEASE.md, docs/BUILD.md, bd tuxbooks-6g1, tuxbooks-6g1.7

## Context

ADR 0022 settled the strict experiment with a parallel-entry decision: the
strict snap would list as `exoshelf-strict` beside the review-gated classic
`exoshelf`. Then the display fix landed (the launcher's x11 ozone platform)
and the strict snap passed the maintainer's UAT on a real desktop. That
collapsed the remaining reason for a parallel entry: the classic snap has
never shipped to the store (its name was registered but the upload stayed
blocked on the classic-confinement review, ADR 0020 D5), so `exoshelf` is a
registered, unused store identity. Making the strict recipe THE snap named
`exoshelf` costs nothing the parallel plan would not also spend, and buys:
one store entry instead of two look-alikes, one recipe/gate/probe lane at
the canonical locations, and the original store credential
(`--snaps exoshelf`) uploading the strict payload unchanged.

## Decisions

### D1. The store entry `exoshelf` is the strict recipe

`snap/snapcraft.yaml` is the strict recipe: base core24, staged libraries,
`chrome-sandbox` deleted, the launcher carrying `--no-sandbox` and a
default x11 ozone platform. The recipe returns to the canonical project
root, so the pack output is `exoshelf_<version>_amd64.snap` - the same
name release.yml already attaches and checksums.

### D2. The classic recipe is retired from publishing

The classic recipe is not built, attached, or published going forward. The
renderer-sandboxed build survives as the frozen v0.2.4 release artifact and
in git history. The forum classic-confinement review request is dropped as
obsolete: without a classic upload there is nothing to review.

### D3. The lane consolidates to the canonical names

One recipe (`snap/snapcraft.yaml`), one pack (`just snap`), one gate
(`just check-snap`), one sideload probe (`just snap-install`), one gate
script (`scripts/check-snap.sh`). The `-strict` suffixed variants are
deleted; their behavior (strict assertions, snap-data-dir scratch profile,
no `--classic`) moves into the canonical recipes. release.yml needs only a
linter-tools addition (patchelf, binutils) for the stage-packages.

### D4. The first upload settles the store-acceptance question

The store's automated path is expected to accept the strict snap with no
classic review (peers publish this way); the first upload of
`exoshelf_0.2.4_amd64.snap` to `latest/edge` plus the publish workflow's
acceptance check is the proof. The README's `snap install exoshelf` line
returns only after that confirmation.

## Consequences

- Store users install the `--no-sandbox` variant under the primary name;
  ADR 0022's mitigations (strict confinement, the landlock/seccomp document
  worker, inert EPUB scripts) carry the protection story. The
  renderer-sandboxed build is available only by sideloading the frozen
  v0.2.4 artifact or building the retired recipe from history.
- The glibc floor inside the snap is core24's (2.39), not the host's: the
  sidecar's 2.35 floor sits below it, so the snap runs on any host snapd
  supports, not just glibc 2.35 hosts.
- A snapd or interface change that makes user namespaces viable under
  strict retires both this ADR and ADR 0022's `--no-sandbox` decision:
  remove the flags from the launcher, re-run the probe, and record the
  Update.
