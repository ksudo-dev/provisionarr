# Connecting Provisionarr to existing containers

The standalone Compose file creates its own Docker network. It does not join
networks belonging to an existing Sonarr or Radarr project automatically.

If the services are already available on a private host address, enter their
reachable URLs in `.env`. Otherwise, connect Provisionarr to the existing
Docker network with an override. Do not expose additional upstream ports just
to connect Provisionarr.

For example, inspect your existing network names with `docker network ls` and
create `compose.override.yaml` beside `compose.yaml`:

```yaml
services:
  provisionarr:
    networks:
      - default
      - media
networks:
  media:
    external: true
    name: REPLACE_WITH_EXISTING_NETWORK_NAME
```

Replace the network name with the one containing Sonarr and Radarr. Set the
service URLs in `.env` to the actual container aliases and internal ports
(for example, `http://sonarr:8989` and `http://radarr:7878`). If the services
use separate networks, add each relevant external network to the override.

Keep the loopback-only published port. For a reverse proxy running in a
container, use a shared private network and the Provisionarr container's
internal port instead of the host's `127.0.0.1` listener.

The override is local deployment configuration. Do not commit internal
network names, private addresses, or credentials.
