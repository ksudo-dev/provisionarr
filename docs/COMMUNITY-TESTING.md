# Community testing

Use synthetic titles or a non-production ARR test stack. Do not start a real
download while collecting a test report.

## First run from empty data

1. Copy `.env.example` to `.env` and configure only Sonarr and Radarr.
2. Create an empty, private data directory with `install -d -m 700 data`.
   Set `PUID:PGID` to the directory owner and configure the correct media
   mount and reachable upstream URLs as described in the [README](../README.md).
3. Start Provisionarr with `docker compose up -d --build`.
4. Read `data/setup-token.txt`, open `http://127.0.0.1:3000`, and create the
   owner account. Confirm that the token file disappears.
5. In **Settings > Users**, create an ordinary account.
6. Sign in as that account. Search for one movie and one series, open the
   request confirmation, and cancel before submission when the ARR servers are
   not disposable.

## Integration matrix

| Configuration | Expected Provisionarr behavior | Upstream responsibility |
| --- | --- | --- |
| Sonarr and Radarr only | Accounts, search, request confirmation, submission, request history, profiles, and ARR status work | ARR servers provide their own indexers and download client |
| Add Prowlarr | Owner-only indexer status and Sonarr/Radarr application-link checks become available | Prowlarr holds indexer credentials and synchronizes applications |
| Add qBittorrent | Detailed torrent queue state and controls become available | Sonarr and Radarr still decide what to acquire |
| Add both | The complete existing-stack administration view is available | Each upstream service remains responsible for its own data and credentials |

Prowlarr and qBittorrent are not required for account creation or for
Provisionarr to send requests to Sonarr and Radarr. A working acquisition path
still requires Sonarr and Radarr to have indexers and a download client.

## Persistence and rollback check

1. Create a test account and record one synthetic request in a disposable ARR
   stack.
2. Run `docker compose restart provisionarr` and confirm the account, request,
   settings, and session remain available.
3. Follow [UPGRADE.md](UPGRADE.md) to make and verify a data archive.
4. Change only the checked-out Provisionarr revision, then recreate the one
   service with `docker compose up -d --no-deps --build provisionarr`.
5. If validation fails, restore the prior revision. Restore the data archive
   only if stored data also needs to be rolled back.

## Passkeys

Passkeys cannot be tested on the raw LAN or loopback HTTP address. Configure
one stable HTTPS origin, set the WebAuthn variables in `.env`, restart, and
enroll from **Account**. Owners can also manage passkeys from **Settings >
Users**. Test password sign-in before and after enrollment.

## Known limitations

- Managed-stack setup and write orchestration are preview features.
- Clean container validation depends on the architectures recorded in
  [release evidence](RELEASE-EVIDENCE.md).
- TMDB and Trakt require separate provider credentials and terms.
- Provisionarr does not obtain indexer-provider credentials or configure a VPN.
- Restrictive discovery filters can return short or empty result pages.

## Reporting a result

Use the community-testing issue form. Include the Provisionarr commit, host
architecture, container or native install method, and the integrations tested.
Remove API keys, cookies, passkey data, setup tokens, private hostnames, IP
addresses, filesystem paths, media titles, and usernames from logs before
attaching them.
