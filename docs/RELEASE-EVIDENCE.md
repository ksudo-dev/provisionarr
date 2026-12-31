# Provisionarr release evidence

I record verified release evidence here. `PENDING` means I have not
recorded a passing result.

## Current status

- Candidate: `PENDING`
- Release version: `PENDING`
- Release commit: `PENDING`
- Validation date: `PENDING`
- Container image digest: `PENDING`
- Release publication: `PENDING`

## Production-parity development snapshot (2026-12-30 Pacific)

- Commit: `bbe7a47af8b5585950aa2ebab9a479ad80860c25`
- [CI run 52918688833](https://github.com/ksudo-dev/provisionarr/actions/runs/52918688833): all seven jobs passed.
- Node.js suite: 316 passed, zero failed; syntax checks passed.
- Playwright: three guided-setup browser checks passed. This run did not
  include every browser spec in the repository.
- Dependency audit: zero reported vulnerabilities at the time of the run.
- AMD64 disposable ARR lifecycle and version upgrade/rollback jobs passed.
- AMD64 and ARM64 container build and startup smoke tests passed; the ARM64
  CI job used emulation, not a native ARM64 host.
- The public-safety job passed, including credential and private-data checks.

This is evidence for the cited commit, not for subsequent changes or a tagged
release. No tagged release, published image digest, or independent household
installation has been recorded here.

## Historical development snapshot (September 2026)

- `PASS`: JavaScript syntax checks
- `PASS`: 79 Node.js tests
- `PASS`: two Playwright browser flows for guided setup and categorized media
- `PASS`: complete-history credential and public-data scan
- `PASS`: native ARM64 disposable lifecycle with separate existing-stack and
  managed-stack Provisionarr instances
- `PASS`: managed preview, apply, verification, controlled failure, automatic
  recovery, manual rollback, restart, and container recreation
- `PASS`: native AMD64 disposable lifecycle in CI run `35649519776`
- `PASS`: disposable version upgrade and rollback with `/data` preserved on
  ARM64 and native AMD64 (details below)
- `PENDING`: tagged release-to-release upgrade migration with `/data` preserved

These results describe development validation. I don't count them as release
candidate evidence or promote managed onboarding out of preview.

## Disposable version upgrade and rollback trial

- Date: 2026-09-21
- Baseline: `f74fcbd8064f791d88d36250c969d1d6a4960c00`
- Upgraded version: `93a5b4c83598b2fcc14a811cb07779e90b5f683a`
- Command: `npm run test:upgrade`
- Native AMD64: `PASS` in [CI run 35649519776](https://github.com/ksudo-dev/provisionarr/actions/runs/35649519776), with all seven jobs passing
- Native ARM64: `PASS` in the local disposable run
- AMD64 baseline image ID: `sha256:69540015328c5d8d1367411deda53b6060532925e26e5439e13e7f4e77f4ce62`
- AMD64 upgraded image ID: `sha256:89b2148fab3e2b9fac17c01cdef5295bcb31f0055ca32f3e21251cb46f9bdb4e`

The test starts the baseline image, sets up an owner, changes settings and
onboarding mode through its API, then verifies account, settings, request,
saved connection, audit, and recovery records after baseline recreation,
upgrade, and rollback. Every version uses the same temporary `/data` directory.
The request, saved connections, and recovery record are synthetic files in that
directory. The trial does not exercise real ARR services, a published release
tag, or a production installation. Those release checks remain pending.

## Disposable Compose upgrade trial

- Date: 2026-09-21
- Platform: native ARM64 host, Docker Compose v5.0.1
- Baseline commit: `f74fcbd8064f791d88d36250c969d1d6a4960c00`
- Upgraded commit: `c5342411ff398080a9e10977689c449a5375af02`
- Baseline image ID: `sha256:ba27fd6bdfc33d1c84941579635a2072f5bcdcdbcf5e8b864512777d58f5da09`
- Upgraded image ID: `sha256:ec3077055b242d23cf076aa7456b7f9a6590a9c6e120920d243e6af592534e28`
- Result: `PASS` for baseline recreation, Compose rebuild and upgrade, and
  Compose rebuild and rollback with one temporary `./data` bind mount

I used a temporary local clone, an isolated Compose project, and loopback-only
synthetic service URLs. The owner, settings, request, saved connections, audit,
and recovery fixture passed the same verification after each container change.
The first start exposed an installation prerequisite: when `./data` was absent,
Docker created a directory the configured `PUID:PGID` could not write, and the
app exited with `EACCES`. I created `./data` as that user and reran the trial;
[UPGRADE.md](UPGRADE.md) now states the prerequisite.

The public repository had no release tags or GitHub releases when I ran this
trial. A tagged release-to-release migration, production ARR connections,
and a production installation remain pending.

## Isolated ARR connection trial

- Date: 2026-09-21
- Commit: `258be0919e43f700f133717ba249ba395be617c7`
- Command: `npm run test:arr`
- Native ARM64: `PASS` on the local host
- Native AMD64: `PASS` in [CI run 35650918778](https://github.com/ksudo-dev/provisionarr/actions/runs/35650918778)
- Provisionarr image ID on ARM64: `sha256:ec3077055b242d23cf076aa7456b7f9a6590a9c6e120920d243e6af592534e28`
- Service images: Sonarr `sha256:60f3b6b5c7647ba2bafd81163acfe34b11117b9b834ebd7fbcc3e5f1b309c7ef`,
  Radarr `sha256:079e48870584baf2a3e7e43e7ba6d3c834555931851a59c82c51cc792d285caf`,
  Prowlarr `sha256:a89f252d6a22bd25af14a5380aec0adcc3c3af2e3282164f981680e6844070f3`,
  qBittorrent `sha256:eeea9f8a8cdde23555186843d26e8ded1222421f31f98a5cc1b50c2882ebcf4e`

I started fresh disposable Sonarr, Radarr, Prowlarr, and qBittorrent containers.
Their native API checks passed with credentials generated inside the isolated
stack; qBittorrent rejected an unauthenticated request and accepted a login
and session cookie. Provisionarr saved all four connections through its owner
API. Its existing-stack and guided-setup inventories reported every service
connected. The guided test also passed root-folder, qBittorrent client,
Prowlarr link, rollback, and persistence checks. The disposable containers and
volumes were removed after the run. These checks used an isolated development
commit; production connections and release candidate validation remain pending.

## Automated checks

- `PENDING`: syntax checks
- `PENDING`: Node.js test suite
- `PENDING`: browser checks on desktop and mobile layouts
- `PENDING`: dependency audit
- `PENDING`: working-tree secret scan
- `PENDING`: complete reachable-history secret scan
- `PENDING`: private infrastructure and personal-data scan
- `PENDING`: immutable dependency check
- `PENDING`: AMD64 container build and smoke test
- `PENDING`: ARM64 container build and smoke test
- `PENDING`: clean CI workflow

## Installation checks

- `PENDING`: clean Docker installation from the documented files
- `PENDING`: native Provisionarr installation
- `PENDING`: first-run authentication and owner setup
- `PENDING`: upgrade with `/data` preserved
- `PENDING`: one-click application rollback
- `PENDING`: generated Compose rollback with media and downloads preserved

## ARR onboarding checks

- `PASS`: Sonarr connection and native API test on isolated development commit `258be09`
- `PASS`: Radarr connection and native API test on isolated development commit `258be09`
- `PASS`: Prowlarr connection and native API test on isolated development commit `258be09`
- `PASS`: qBittorrent connection and native API test on isolated development commit `258be09`
- `PENDING`: Sonarr root-folder creation or retention
- `PENDING`: Radarr root-folder creation or retention
- `PENDING`: qBittorrent registration in Sonarr with the TV category
- `PENDING`: qBittorrent registration in Radarr with the movie category
- `PENDING`: Prowlarr Sonarr application-link creation and verification
- `PENDING`: Prowlarr Radarr application-link creation and verification
- `PENDING`: provider credentials remain administrator-supplied in Prowlarr
- `PENDING`: failed apply recovery and manual rollback

## Known limits

Indexer provider setup requires administrator-supplied credentials in Prowlarr.
Tailnet-only HTTPS is optional; LAN HTTP and reviewed reverse-proxy deployments
remain supported. Automatic storage movement across mounts is outside this
release until its approved roots and recovery behavior are documented.
