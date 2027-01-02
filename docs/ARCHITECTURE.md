# Architecture

I built Provisionarr as a Node.js service and browser application. The
server translates a small set of user and administrator actions into fixed
native API requests for Sonarr, Radarr, Prowlarr, and qBittorrent.

## Product surfaces

- Household users: Home, Discover, Search, Existing Library, Requests, and
  Account
- System administrator: Admin, Guided setup, Downloads, Activity, Status,
  Logs, and Settings

The server enforces these role boundaries. Navigation visibility isn't the
authorization control.

## Service integrations

- Sonarr: series lookup, season requests, root folders, quality profiles,
  download clients, queue, history, health, and allowlisted settings
- Radarr: movie lookup, root folders, quality profiles, download clients,
  queue, history, health, and allowlisted settings
- Prowlarr: health, indexer visibility, and native Sonarr/Radarr application
  links
- qBittorrent: authenticated connection checks, save location, queue state,
  progress, and the download-client configuration used by Sonarr and Radarr
- Emby: existing-library synchronization and recommendation data

I don't create indexer-provider credentials. The administrator adds
the provider in Prowlarr, which remains responsible for synchronizing that
indexer to linked applications.

## Fresh-stack onboarding

The owner-only onboarding transaction accepts service connections and a small
set of deployment choices. It builds an expiring preview containing only
allowlisted native requests:

1. create or retain the selected Sonarr root folder;
2. create or retain the selected Radarr root folder;
3. create or update qBittorrent as Sonarr's download client with the TV
   category;
4. create or update qBittorrent as Radarr's download client with the movie
   category; and
5. create or update Prowlarr's Sonarr and Radarr application links.

The administrator reviews the preview before apply. The service tests proposed
links, writes a private backup, applies changes in a fixed order, verifies the
resulting resources, and restores recorded resources when a multi-service write
fails. A manual rollback uses the same backup record.

The web service doesn't execute Docker, mount a Docker socket, run shell
commands, or accept arbitrary endpoints. The separate host deployment command
handles generated Compose lifecycle actions.

## State and credentials

Users, settings, connection credentials, request history, audit events,
notification state, and hashed sessions live in the mounted data directory.
Structured state uses temporary files and atomic replacement. API keys and
qBittorrent passwords aren't returned to the browser after saving.

Onboarding previews are short-lived and bound to the administrator who created
them. The server rejects an expired, reused, or altered preview. Apply is
serialized so two multi-service changes can't update the same stack at once.

I route failed-release repair through the owning Sonarr or Radarr API.
Provisionarr never opens, moves, executes, or classifies rejected release
files; the ARR service handles removal, deletion, blocklisting, and replacement
search.

## Access profiles

I support LAN HTTP, tailnet-only HTTPS, and administrator-managed
reverse proxies. Tailnet-only HTTPS is an access profile, not a product
requirement. Public access needs a separate HTTPS and access-policy review.

Upstream service ports remain private. Forwarded headers are trusted only when
a reviewed reverse proxy replaces them and direct access to Provisionarr is
blocked.

## Deferred operations

Automatic media movement across mounts remains outside the onboarding
transaction until approved mount roots, free-space behavior, verification, and
recovery actions are defined. The same allowlist and rollback rules apply to
future storage features.

## Request history and recovery

Run one Provisionarr process per data directory. The JSON stores replace one
file at a time. A second writer could read the same snapshot and replace
the first writer's changes.

If startup reports `DATA_UNAVAILABLE`, keep the files in place. Check the
mount, file permissions and JSON structure on a copy. A missing file on
first run can mean a new installation, so check the mount before starting
a replacement container. Restore related files from the same backup.

`lib/request-history.js` reads the current rows again after Sonarr and Radarr
respond. It skips rows that changed during the lookup. The history limit
is a target of 500 rows. Active requests, pending approvals and requests
held for review can keep the file above that target.

| Ledger state at restart | What Provisionarr does |
| --- | --- |
| `reserved` | Releases the reservation. Dispatch hadn't started. |
| `dispatching` | Accepts a matching saved result or marks the outcome uncertain. |
| `uncertain` | Keeps the charge unless the saved request confirms acceptance. |

If Sonarr added a series but the episode lookup failed, check the series ID,
monitored episodes and queue in Sonarr. Reconcile the admission before
retrying. Provisionarr doesn't delete the series during recovery.

## Why keep JSON for now

SQLite could commit an admission and its history row together, enforce
unique operation IDs per user and index active requests. It still couldn't
commit an HTTP request to Sonarr in the same transaction. The dispatch
marker and reconciliation step would stay.

Before switching, measure write latency and event-loop delay on the target
volume. Check locking, crash recovery, available disk space and backup
behavior on each supported filesystem. An import needs a versioned schema,
a single writer and a stopped application. Preserve IDs, timestamps, quota
grants and unresolved admissions. Reject duplicate IDs or inconsistent
references before committing. Verify row counts, active totals and per-user
access against the JSON snapshot.

Test restoring the snapshot before cutover. Once SQLite accepts writes,
a downgrade needs a verified export of the new records or a reviewed
reconciliation of the changes since the snapshot. Restoring old JSON alone
would lose those writes.

## Local checks

Use Node 22 and a disposable checkout. The fixture suites start their own
servers. Keep live service variables out of the test environment.

```sh
npm ci --ignore-scripts && npm run check && npm run lint && npm run format:check && npm run test:coverage
```

The coverage command collects V8 counters from the Node tests and their
server processes. It writes `coverage/backend.lcov` for `server.js` and
`lib/`. A process killed with SIGKILL can't flush counters. Browser code
is outside that report.

With Playwright Chromium installed, run `npm run test:e2e`. The command
runs the browser fixtures and orchestration suite. `npm run test:e2e:qa`
expects a separately configured server and accounts.
