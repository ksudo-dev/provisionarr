# Unreleased production-parity candidate

This candidate brings the public tree in line with the Provisionarr behavior
used by the maintainer's production deployment. It does not create a tag or a
new version number.

## Included

- WebAuthn passkey enrollment and sign-in with password recovery retained.
- Stable HTTPS-host redirect support for configured private HTTP entry points.
- Request quotas, storage holds, notifications, owner alerts, and account
  administration.
- TMDB discovery, optional Trakt public rankings, owned-media filtering, title
  detail pages, and movie collections.
- Shared library browsing with per-user recommendation privacy.
- Appearance, tutorial, mobile navigation, persistent sign-out, health, and
  session-recovery improvements.
- Existing-stack checks plus preview managed-stack planning, backup,
  verification, and rollback paths.

## Deliberately excluded

- Production data, credentials, sessions, hostnames, addresses, filesystem
  paths, and deployment configuration.
- Private repository history and operator-specific commits.
- Unreleased voice-assistant and Shortcuts experiments.
- Private infrastructure automation, live downloads, and real media data.
- Automatic indexer credential creation, VPN configuration, and public tunnel
  automation.

## Compatibility evidence

The candidate is tested against synthetic Sonarr, Radarr, Prowlarr,
qBittorrent, Emby, TMDB, and Trakt responses. The community first-run check
covers empty data, owner setup, an ordinary user, search, request status,
restart persistence, and data rollback. Architecture-specific container
results remain recorded separately in [release evidence](RELEASE-EVIDENCE.md).

Before publication, the exact candidate tree must pass unit, browser,
public-data, secret, metadata, and clean-repository review gates. A public
branch or draft pull request is not a release tag.
