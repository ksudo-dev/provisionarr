# Provisionarr

<img src="public/brand/provisionarr-mark.svg" alt="Provisionarr terminal, media, and wrench mark" width="112">

I built Provisionarr as a request and administration layer for Sonarr,
Radarr, Prowlarr, and qBittorrent. Household users can search for movies and
shows, request titles, and track request status. Administrators get a separate
setup and operations surface.

Service credentials stay on the server. Users don't receive API keys, torrent
identifiers, filesystem paths, or raw upstream errors.

## Development status

The existing-stack request and administration interface is the supported core.
Managed-stack onboarding is available as preview code on `main`. It remains a
preview until clean ARM64 and AMD64 installation, upgrade, and rollback checks
are recorded.

See [project scope](docs/PROJECT-SCOPE.md) before opening an issue or pull
request. It separates the supported core, onboarding preview, contribution
lanes, and deferred work.

## Onboarding preview

The owner-only onboarding work connects and tests Sonarr, Radarr, Prowlarr, and
qBittorrent through their native APIs. The current preview can:

- create the selected Sonarr and Radarr root folders;
- register qBittorrent in Sonarr and Radarr with separate TV and movie
  categories;
- create and test the Sonarr and Radarr application links in Prowlarr;
- show every proposed change before it is applied;
- verify the resulting root folders, download clients, and Prowlarr links; and
- keep a private backup for one-click rollback.

These capabilities aren't a supported managed installation yet. Keep write
orchestration disabled outside an isolated test stack.

I don't create indexer-provider credentials. Administrators add indexers in
Prowlarr, which then synchronizes them to the linked applications.

Keep `PROVISIONARR_ORCHESTRATION_WRITES_ENABLED=false` while reviewing a plan.
The write path is owner-only and rejects an expired or altered preview.

## Run Provisionarr

You can run Provisionarr in Docker or as a native Node.js service. The web
service runs without Docker. The generated four-service media bundle uses
Docker Compose when you select that deployment option. See
[native installation](docs/NATIVE-INSTALL.md) for the systemd path.

For a local checkout with Node.js 22 or newer:

```sh
npm ci --ignore-scripts
npm start
```

The default listener uses port `3000`. Set `PORT` and the documented
`PROVISIONARR_*` environment variables in a private environment file when the
default is unsuitable. Never commit that file.

## Access profiles

LAN HTTP, a separately configured reverse proxy, and tailnet-only HTTPS are
supported access profiles. Tailnet-only HTTPS is optional. It does not change
the application authentication requirement, and it must not expose Sonarr,
Radarr, Prowlarr, or qBittorrent ports directly.

Remote browser access uses HTTPS. A private LAN deployment can remain on HTTP
when the network boundary is trusted. Tailscale Serve is one private HTTPS
recipe; a conventional reverse proxy is another. Public tunnel access requires
its own access policy and release review.

## Passkeys

Provisionarr can add WebAuthn passkeys to existing accounts while keeping password sign-in available. Passkeys require one exact public HTTPS origin and RP ID; the server doesn't infer either value from reverse-proxy headers.

See [passkey setup and migration](docs/PASSKEYS.md) for Tailscale Serve and reverse-proxy examples, stored fields, backup steps, and the effect of an RP ID change.

## Requests

Search accepts an exact movie or series title and an optional season. A
confirmed request is translated into the native Sonarr or Radarr action. The
request history reports queue, download, import, ready, and failure states from
the ARR services and qBittorrent.

Storage holds and request limits are shown before a request is confirmed. A
held request stays visible to the system administrator instead of silently
starting a download that the configured storage cannot support.

## Library and recommendation privacy

The Library is one shared household catalog: every signed-in Provisionarr user
can browse the same owned Movies and TV shows, with the same sort and paging
rules. Personal viewing history is not part of that catalog. A linked Emby
profile is used only for that person's recommendation seeds and visible
reasons; those recommendations and reasons are never shared with another user.
See [catalog privacy](docs/CATALOG-PRIVACY.md) for the access-policy boundary.

Each movie or series opens on its own detail page. Library pages read metadata,
seasons, episodes and file information from Emby, including titles that were
never requested through Provisionarr. Administrators can inspect reported file
paths, sizes and quality; ordinary accounts receive availability and their own
request status. These pages don't expose another user's viewing history.
Title links work after reload or sign-in and retain the browse filters in their
back link. Download requests still require confirmation.

## Discover sources

Discover can use TMDB for weekly trending, popular, top-rated and recent-release
movie and TV shelves. Region, streaming service and genre filters use TMDB's
catalog and JustWatch-backed subscription availability. A service filter does
not represent that service's own popularity chart. New releases means titles
released in the last 90 days, not titles recently added to a streaming service.

Each shelf scrolls horizontally. Its heading and final **View all** card open
the same category page, with the selected media type and filters preserved.
Category pages provide a poster grid and pagination; title details link back
to that category. Arrows are disabled when there is nothing to scroll toward.

Categories keep their own rankings: a title can appear in both Trending and
Most watched, but it appears only once within a category's browsing session.
Discovery scans additional source pages after excluding owned and filtered
titles. Restrictive filters can still produce short or empty pages; the next
page control remains available when the source has more candidates. If a
cached browsing session expires, the page offers a restart instead of silently
skipping results.

Create a [TMDB developer application](https://www.themoviedb.org/settings/api)
and save its **API Read Access Token** in a private file outside the repository.
Set `PROVISIONARR_TMDB_TOKEN_FILE` to the file's path inside the container. The
app user must be able to read it; group and other permissions must be disabled
(for example, mode `600`). Mount the file read-only, or place it in the existing
private data volume. Don't put the token itself in Compose, an image, or Git.

Feed responses are cached for 15 minutes. Refresh requests a new feed, subject
to provider backoff and a one-minute per-user refresh limit. TV titles without
a usable Sonarr identifier remain visible with requesting disabled.

Shared Emby ownership is checked independently of linked viewing profiles, and
owned titles are excluded from every shelf. If a configured Emby server cannot
be checked, Discover reports that problem instead of showing unchecked titles.
Private recommendation seeds remain isolated per user. Clearing
`PROVISIONARR_TMDB_TOKEN_FILE` and restarting restores the legacy catalog path;
it doesn't alter requests or library data.

The interface includes TMDB and JustWatch attribution. Check
[TMDB's terms and attribution requirements](https://developer.themoviedb.org/docs/faq)
before distributing an instance. Additional ranking services aren't connected
by a TMDB token; each needs its own supported integration and access terms.

### Trakt public lists

With TMDB configured, Trakt adds trending and weekly most-watched movie and TV
shelves. Trakt supplies the rankings. Provisionarr first looks up each title
by its exact ID through Radarr or Sonarr for available artwork and metadata.
TMDB fills missing fields and validates the existing catalog filters; streaming
availability still comes from TMDB's provider data. Emby ownership and duplicate
checks still apply. A Trakt outage leaves the available TMDB shelves usable.

Create a [Trakt application](https://developer.trakt.tv/apps), save its Client ID
in a private file readable only by the application user, and set
`PROVISIONARR_TRAKT_CLIENT_ID_FILE` to its path inside the container. Public
lists don't require OAuth, PKCE, a Client Secret, or access to personal watch
history. The registration form's development redirect is unused by this
integration; Allowed origins can stay empty because requests run on the server.

Trakt responses are cached for 15 minutes, with request coalescing and rate-limit
backoff. Provisionarr doesn't hotlink Trakt's image CDN. Clear the Trakt file
setting and restart to remove these shelves without changing library data or
requests. Review [Trakt's app requirements](https://developer.trakt.tv/docs/create-an-app)
before distributing an instance; public distribution requires the appropriate
Production access. Provisionarr uses Trakt but is not endorsed or certified by Trakt.

## Generated stack deployment

Guided setup can generate pinned Compose, environment, and instruction files
for Sonarr, Radarr, Prowlarr, and qBittorrent. Generation only returns files.
The separate host command provides dry-run, apply, verify, and rollback actions.

See [generated stack deployment](docs/STACK-DEPLOYMENT.md) for the commands and
the data-preserving rollback behavior.

## Operations and project status

- [Upgrade and rollback](docs/UPGRADE.md)
- [Passkey setup and migration](docs/PASSKEYS.md)
- [Generated stack deployment](docs/STACK-DEPLOYMENT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Project scope](docs/PROJECT-SCOPE.md)
- [Support policy](docs/SUPPORT.md)
- [Security policy](SECURITY.md)
- [Release checklist](docs/RELEASE-CHECKLIST.md)
- [Roadmap](docs/ROADMAP.md)

Release status and test results are recorded in
[release evidence](docs/RELEASE-EVIDENCE.md). A pending item is not a passed
release gate.

## License

I license Provisionarr under the GNU Affero General Public License v3.0 only
(`AGPL-3.0-only`).
