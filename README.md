# Provisionarr

<img src="public/brand/provisionarr-mark.svg" alt="Provisionarr terminal, media, and wrench mark" width="112">

Provisionarr is a request and administration layer for an existing Sonarr and
Radarr installation. Household users can search for movies and shows, submit
requests, and track their status without receiving upstream API keys.

I run the existing-stack core in my own household. Provisionarr also gives
the owner a separate interface for request quotas, storage checks, download
and import status, service health, and configuration. Household users do not
need access to the underlying ARR applications.

**Status:** Public beta from `main`; no tagged release yet. The install
instructions build the image locally. Managed-stack onboarding is a preview, with
configuration writes disabled by default. See the [CI runs](https://github.com/ksudo-dev/provisionarr/actions)
and [release evidence](docs/RELEASE-EVIDENCE.md).

## Screenshots

The screenshots use synthetic titles and accounts.

| Household requests | Administrator overview |
| --- | --- |
| [![Household home](docs/images/home-user.png)](docs/images/home-user.png) | [![Administrator overview](docs/images/admin-overview.png)](docs/images/admin-overview.png) |

[Mobile interface](docs/images/home-mobile.png) · [Season-aware search](docs/images/search-season.png)

## Feature status

| Area | Status | Required services |
| --- | --- | --- |
| Accounts, search, requests, and request status | Supported core | Sonarr and Radarr |
| Detailed torrent queue state and controls | Optional | qBittorrent |
| Indexer application checks and guided linking | Optional | Prowlarr |
| Shared library and recommendations | Optional | Emby |
| Trending and discovery shelves | Optional | TMDB and, separately, Trakt |
| Passkey sign-in | Optional | One stable HTTPS origin |
| Managed-stack generation and API orchestration | Preview | Sonarr, Radarr, Prowlarr, and qBittorrent |

Sonarr and Radarr still need their own working download client and indexers to
acquire media. Provisionarr does not replace that upstream configuration.

## Quick start with Docker Compose

Requirements: Git, Docker with Compose, and an existing Sonarr and Radarr
installation. Run the commands on the Docker host.

```sh
git clone https://github.com/ksudo-dev/provisionarr.git && cd provisionarr && cp .env.example .env && chmod 600 .env && install -d -m 700 data
```

Edit `.env` with the Sonarr and Radarr URLs and API keys. Set `PUID` and
`PGID` to the numeric IDs of the account that owns `./data` (`id -u` and
`id -g` show them). Leave the optional integrations blank if you do not use
them.

Use URLs reachable **from the Provisionarr container**. The example service
names `sonarr` and `radarr` work only when Provisionarr shares their Docker
network. For an existing stack on another Compose network, use reachable
private service addresses or attach Provisionarr to the existing network
using a [Compose override](docs/DOCKER-NETWORKING.md). Inside the container,
`localhost` refers to Provisionarr itself.

Set `PROVISIONARR_MEDIA_ROOT` to the actual mounted media filesystem on the
Docker host. Provisionarr reads the free space of that one path; it does not
measure the remote ARR host or every ARR root folder. If your media is on a
remote host, mount the correct filesystem locally before relying on storage
holds. A missing mount can leave an ordinary directory on the host filesystem
and give a misleading free-space result.

```sh
docker compose up -d --build && docker compose logs provisionarr
```

Open `http://127.0.0.1:3000`. On an empty data directory, read the one-time
owner token from `data/setup-token.txt`, complete owner setup, and then delete
any private copy of that token. Provisionarr deletes its token file after a
successful setup.

The supplied Compose file publishes only on loopback. Put a reverse proxy or
Tailscale Serve in front of it for access from another device. Do not publish
Sonarr, Radarr, Prowlarr, or qBittorrent ports through Provisionarr.

## Integration credentials

| Integration | Where to obtain it | Direct Provisionarr role |
| --- | --- | --- |
| Sonarr | Settings, General, Security | TV search, requests, profiles, and status |
| Radarr | Settings, General, Security | Movie search, requests, profiles, and status |
| Prowlarr | Settings, General, Security | Optional indexer and application checks |
| qBittorrent | Web UI account | Optional detailed queue state and controls |
| Emby | Server API key | Optional library and recommendation state |
| TMDB | API Read Access Token | Optional discovery shelves |
| Trakt | Application Client ID | Optional public ranking shelves |

Keep credentials in `.env` or private, mounted files. Never commit them.
For optional TMDB and Trakt credentials, put private token files under
`./data` (mode `600`, owned by `PUID:PGID`) and set the corresponding variables
to container paths such as `/data/tmdb-token.txt` and `/data/trakt-client-id.txt`.
These files must contain only the API read token or client ID, respectively.

## HTTPS and passkeys

Password sign-in works over loopback HTTP. Passkeys require one exact HTTPS
origin and a matching WebAuthn RP ID. Set:

```text
PROVISIONARR_SECURE_COOKIES=true
PROVISIONARR_WEBAUTHN_ORIGIN=https://provisionarr.example.com
PROVISIONARR_WEBAUTHN_RP_ID=provisionarr.example.com
```

Restart Provisionarr, sign in with a password, and enroll a passkey from
**Account**. Owners can also manage passkeys from **Settings > Users**. Keep
password sign-in available as a recovery path. See [passkey setup and hostname
migration](docs/PASSKEYS.md).

## Backup, upgrade, and rollback

The `./data` bind mount contains accounts, sessions, passkey public
credentials, settings, requests, and audit records. Back it up before changing
the checked-out revision or container image.

See [upgrade and rollback](docs/UPGRADE.md) for the verified archive, code
rollback, and data restore procedure. Do not run `docker compose down
--volumes` against a deployment that stores data in named volumes.

## Community testing

Start with the [community testing guide](docs/COMMUNITY-TESTING.md). It covers
an empty-data setup, a Sonarr/Radarr-only pass, optional Prowlarr and
qBittorrent checks, restart persistence, and rollback evidence without real
downloads.

Useful project references:

- [release notes for the current candidate](docs/RELEASE-NOTES.md)
- [project scope](docs/PROJECT-SCOPE.md)
- [native installation](docs/NATIVE-INSTALL.md)
- [security model](docs/SECURITY-MODEL.md)
- [support policy](docs/SUPPORT.md)
- [release evidence](docs/RELEASE-EVIDENCE.md)

## Development

Node.js 22 or newer is required.

```sh
npm ci --ignore-scripts && npm test
```

The Node.js tests use synthetic services and data. CI also runs guided-setup
browser tests, AMD64 disposable ARR lifecycle and rollback trials, and AMD64
and ARM64 container builds and startup checks. See `package.json` for
additional browser and public-safety checks.

## License

Provisionarr is licensed under the GNU Affero General Public License v3.0 only
(`AGPL-3.0-only`).
