# Provisionarr support policy

## Supported releases

Provisionarr is in public beta with no tagged release yet. I accept bug
reports against the exact commit a tester is running. Untagged commits and
unreleased versions are development builds. After a release, I will identify
the supported version in its release notes.

## Bug reports

Open a GitHub issue for a reproducible Provisionarr defect. Include the
Provisionarr version and commit (`git rev-parse --short HEAD`), host architecture, installation method, browser, redacted
logs, and the steps that reproduce the failure.

Remove API keys, passwords, setup tokens, private URLs, private IP addresses,
hostnames, filesystem paths, torrent identifiers, media history, and user data
before attaching logs or screenshots. Use the private reporting process in
`SECURITY.md` when a report exposes data or crosses an authorization boundary.

## Supported deployment scope

I accept bug reports for the documented Docker and native installations,
fresh-stack onboarding, LAN access, tailnet-only HTTPS, and reviewed reverse
proxy arrangements. Upstream Sonarr, Radarr, Prowlarr, qBittorrent, Emby,
Docker, reverse-proxy, DNS, and operating-system defects belong in those
projects' support channels.

I don't provide indexer access, media files, copyright guidance,
or support for exposing Sonarr, Radarr, Prowlarr, or qBittorrent directly to the
internet.

## Security reports

Don't publish credentials or exploitation details in a public issue. Follow the
private reporting instructions in `SECURITY.md`, which is the authoritative
security contact and response path.
