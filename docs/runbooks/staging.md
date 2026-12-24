# Staging

Runs chat on one server for people to try, with test data only. It is the local Matrix topology ([matrix-local.md](matrix-local.md)) with public hostnames: `deploy/staging/compose.yaml` is an overlay on `deploy/local/compose.yaml`.

Staging is not a production setup. It accepts the Foundation's provisional policy (`ALLOW_PROVISIONAL_AUTHORITY=test-only`), which production refuses, and its databases use no TLS on their private networks.

## Before you start

- Three hostnames that point at your HTTPS proxy: the chat app, Matrix sign-in and the Matrix server. The chat hostname is also the Matrix server name, so it is part of every user ID. You cannot change it later without starting again.
- A proxy that sends all three to the gateway's one port, keeps the `Host` header, sets `X-Forwarded-Proto: https`, and sets `X-Forwarded-For` to the visitor's address. Let only the proxy reach that port. Do not log query strings.
- The chat address in the Foundation's `OAUTH_IDENTITY_RETURN_ORIGINS`.
- A running membership service whose `CHAT_ORIGIN` is the chat address, a root key made for staging only, and a folder of policy snapshots signed with it.

## Start and update

1. Copy `deploy/staging/.env.example` to `deploy/staging/.env` and fill it in.
2. Run `make staging-up`. The first run creates all other keys and passwords in `secrets/staging/`, which only you can read. Keep that folder: without it, the databases are unreadable and nobody can sign in again.
3. Load the policy: `deploy/staging/hourly.sh <snapshot folder>`. Until then, chat admits nobody.
4. Run that same command every hour with a timer. It deletes expired rows, and loads each new snapshot once its start time has passed. A failure must alert someone: chat stops admitting people 24 hours after the last snapshot it loaded.

For any other Compose command, use `deploy/staging/compose.sh`, for example `deploy/staging/compose.sh logs --tail=50 api`.

## Check

- `https://<chat>/_gateway/health` answers `ok`.
- `https://<matrix>/_matrix/federation/v1/version`, `/_matrix/key/v2/server` and `/_synapse/admin/v1/server_version` answer 404.
- A test member signs in, goes through the membership service and the Matrix sign-in, and sees "Secure room setup available".

## Back up

Back up the three databases (`control`, `synapse`, `mas`) and the `synapse-data` volume on the same night, and `secrets/staging/` with `deploy/staging/.env` apart from them. Restore the control database only as [oidc-restore.md](oidc-restore.md) describes.
