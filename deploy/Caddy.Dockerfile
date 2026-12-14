# Caddy with this repository's Caddyfile built in: no host-path mount, which Docker Desktop refuses outside its shared folders.
FROM caddy:2
COPY deploy/Caddyfile /etc/caddy/Caddyfile
