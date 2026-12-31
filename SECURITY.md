# Security policy

I designed Provisionarr as a small, authenticated interface in front of Sonarr, Radarr, Prowlarr, qBittorrent, and optional media services. Don't rely on it as an authorization boundary for those upstream services unless you follow the deployment guidance.

## Supported version

Provisionarr has no tagged release yet. During the public beta, report issues
against the exact commit you are running. Once I publish a `1.x` release,
security fixes will target the latest supported release.

## Reporting a vulnerability

Report vulnerabilities to me as [@ksudo-dev](https://github.com/ksudo-dev). Do not open a public issue containing credentials, private URLs, file paths, exploit steps, or user data. Use GitHub's private vulnerability report form at `https://github.com/ksudo-dev/provisionarr/security/advisories/new`. Include the affected version, impact, reproduction steps, and any suggested mitigation.

If the private report form is unavailable, wait until I restore it. Do not move the report into a public issue.

## Security boundaries

- Service API keys and SMTP credentials remain server-side.
- Ordinary users cannot receive filesystem paths, torrent hashes, raw upstream errors, or administrative diagnostics.
- Account and administrator mutations require an authenticated session and
  CSRF validation. Initial owner setup requires the one-time setup token;
  sign-in uses password or WebAuthn verification.
- User-facing media requests are translated into fixed, allowlisted Sonarr and Radarr operations; no arbitrary command or filesystem operation is exposed.
- Unsafe releases are never opened, inspected, moved, or unpacked. After confirmation, the owning ARR service removes them from the client, deletes their files, blocklists the release, and searches again.
- Automatic file movement is out of scope until fixed source and destination roots, dry runs, verification, and audit logging are implemented.

## Public exposure

Do not expose the application over plain HTTP or direct port forwarding. Use an HTTPS reverse proxy or an authenticated private network. Tailscale Funnel is public internet exposure and does not replace Provisionarr authentication.
