# PeerPulse technical reference

Detailed API, media, development, and deployment notes retained from the original project README. Start with the [project overview](../README.md) for the product flow and local demo.

## Branches

| Branch | Purpose |
| --- | --- |
| `main` | New implementation |
| `team-sync` | Original team-sync-presenter-view project and history |
| `peer-pulse-v1` | Original peer-pulse-presentation-v1 project and history |
| `peer-pulse-v2` | Original peer-pulse-presentation-v2 project and history |

## Implementation record

1. Preserved the three original projects on their branches.
2. Reviewed their presentation, team management, and evaluation workflows for the first release.
3. Built and tested the new application on `main` through focused issues, pull requests, and browser acceptance.

The implementation follows the [architecture and delivery decisions](architecture.md).

The self-hosted stack comprises React, NestJS, PostgreSQL, Redis, Keycloak, LiveKit, Kubernetes, NGINX Gateway Fabric, and Elasticsearch, Logstash, and Kibana using free features. Each implementation goal has an issue, branch, focused commits, validation, a pull request, and a merge into main. The optional full ELK stack includes correlated logs/traces, protected replica metrics and a read-only operator dashboard; see [observability](observability.md).

This is a personal-project evaluation baseline. The [capacity report](capacity.md) records a passing 500-client authenticated control-plane scenario and a failing 500-attendee/12-publisher media quality scenario. The configured 500-connection cap is not a production capacity guarantee. Follow the [Kubernetes and recovery guide](kubernetes.md) for deployment, backups, restart behavior and single-primary limits.

The [frontend completion record](frontend-plan.md) covers the role-specific workspace, live session, institution entry, and sign-out fixes. On 2026-12-14, merged `main` passed the local Docker browser workflow with Keycloak sign-in, self-hosted screen media, evaluation, CSV export, logout reentry protection, and tenant isolation. The associated pull requests passed the full GitHub validation workflow, including Chrome, Firefox, WebKit, observability, and the Helm deployment.

## Run the workspace

Use Node.js 24 LTS and install Redis locally (`sudo apt-get install redis-server` on Ubuntu). Media integration tests also require Chrome and the self-hosted LiveKit 1.13.11 executable. Download the official release archive for your platform, verify it against its `checksums.txt`, and set `LIVEKIT_SERVER_BIN` to the extracted executable or put `livekit-server` on `PATH`. CI performs these installations explicitly.

```sh
npm ci
npm run typecheck
npm test
npm run build
```

Start the API with `npm run dev:api` and the frontend in a second terminal with `npm run dev:web`. The frontend proxies `/api` and `/auth` to the API on port 3001. The health endpoint is `GET /api/health`.

Tests launch an isolated PostgreSQL 18 process using development-only binaries, or use an explicitly configured `TEST_DATABASE_URL`. Migrations run with the separate owner connection in `MIGRATION_DATABASE_URL` using `npm run db:migrate`. Every API database operation assumes the restricted `peerpulse_app` role inside a transaction. The login used by `DATABASE_URL` must be permitted to assume that role.

Tests also launch an isolated, password-protected Redis process on a temporary loopback port. Set `REDIS_SERVER_BIN` to a Redis executable outside `PATH`, or use a dedicated `TEST_REDIS_URL`. Test Redis data must be disposable. Application event workers run by default outside tests and can be disabled with `OUTBOX_WORKER_ENABLED=false`. Failed delivery stays in PostgreSQL for retry. Each tenant has a bounded Redis event stream and a fanout channel. Reconnecting clients recover authoritative state from session snapshots.

Live updates use `/live/socket.io` with WebSocket transport. Connect using the institution cookie and handshake auth `{ tenantId, sessionId, csrfToken }` from the configured public origin. The server sends `session.snapshot`, `session.changed`, `presence.updated`, and `session.ended`. Request `session.sync` with an optional `knownRevision` and an acknowledgement callback to receive an authoritative snapshot. The web application's `LiveSessionClient` handles revision gaps and duplicate notifications. Live updates run by default outside tests and can be disabled with `REALTIME_ENABLED=false`.

The API uses `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` for the self-hosted media server. Configure its signed webhook destination as `/api/media/webhook`. Authorized participants request a sixty-second room grant at `POST /api/tenants/<tenant-id>/sessions/<session-id>/media/access` with a new `{ "connectionId": "<uuid>" }`. Media is available in lobby and live sessions. Grants initially permit subscribing and explicitly deny publishing tracks or data. Publishing permissions are applied only after a stage or screen request is authorized.

Screen sharing begins from a user click through the web application's `ScreenShare` class. It captures before requesting screen-only publishing permission at `POST /api/tenants/<tenant-id>/sessions/<session-id>/media/<connection-id>/screen` with `{ "enabled": true }`. Authorized staff and the active presenting team can share in a live session. Only one connection can request screen publishing at a time. Send `enabled: false` to stop. `RemoteScreen` attaches remote screen tracks to media elements and exposes a resume action for blocked autoplay. Browser tests use three separate Chrome processes, real tab capture, native LiveKit, authenticated API requests, and pixel checks on the receiving video.

Each publishing connection occupies one of twelve persisted stage slots, including screen-only publishers. `POST .../media/<connection-id>/stage` with `{ "enabled": true }` requests camera and microphone publishing, and `false` leaves the stage. Hosts manage eligible connections with `POST .../media/stage/<connection-id>`, or hand off screen permission using `POST .../media/screen-owner` with `{ "connectionId": "<uuid>" }` (`null` stops the current screen). Handoff changes permission and never starts another person's capture. `GET .../media/state` returns the stage and screen owner. Twenty-second leases renew through `POST .../media/<connection-id>/heartbeat` with the returned `leaseId`. The screen client renews every five seconds and stops capture when renewal fails.

`MediaRoomSession` owns media connection recovery and fresh grant requests. It preserves only a noncredential connection UUID in per-tab session storage, scoped to the institution and meeting. Login, CSRF, and media tokens are not stored there. Refresh rebuilds the room without requesting device capture. If permissions changed, a stale binding rotates once through the authenticated access API. Live updates and media recovery use bounded retries; expired access ends recovery until the user reconnects. An existing live screen may resume only while its original lease still authorizes it. `POST .../media/<connection-id>/screen/resume` verifies that lease atomically. Ended capture always requires a new user gesture.

Institution sign-in begins at `/auth/<institution-slug>/start`. A verified OIDC callback creates an HttpOnly institution-specific cookie and redirects to `/t/<institution-slug>`. Login sessions expire after eight hours or thirty minutes of inactivity. `GET /api/tenants/<tenant-id>/auth/session` returns current permissions and a CSRF token. State-changing requests require the configured public origin and the `x-csrf-token` header. `DELETE` on the same session endpoint logs out.

Roster CSVs use `subject,display_name` and an optional `student_reference` column. Each batch supports up to 500 students. Preview at `POST /api/tenants/<tenant-id>/classes/<class-id>/roster/preview` with `{ "csv": "..." }`, then save at `/roster/import` with the same CSV and its returned `digest`. Staff can provision new peer accounts. Assigned teachers enroll already provisioned peers. Names are applied when an account is first provisioned, and identity subjects retain their exact values.

Publish a project rubric at `POST /api/tenants/<tenant-id>/projects/<project-id>/rubrics` with `{ "id": "<uuid>", "expectedVersion": 0, "definition": { "title": "Presentation", "criteria": [{ "id": "<uuid>", "type": "rating", "label": "Clarity", "required": true, "min": 1, "max": 5, "weight": 1 }] } }`. Use the current version number for later publications. Text criteria use `type: "text"` and `maxLength` instead of rating bounds and weight. Definitions need at least one required rating. GET on the same path returns immutable history and the current version ID. Starting a presentation requires a rubric and freezes that version; later publications apply to subsequent starts. Read the frozen definition at `GET .../sessions/<session-id>/rounds/<round-id>/rubric`. Existing rounds from before rubrics remain explicitly unconfigured; they cannot accept evaluations without a frozen definition.

Eligible peers submit at `POST /api/tenants/<tenant-id>/sessions/<session-id>/rounds/<round-id>/evaluation` with `{ "id": "<uuid>", "answers": [{ "criterionId": "<uuid>", "value": 4 }] }`. Rating values must be integers within the frozen bounds; text values follow the frozen length and required rules. Unknown or repeated criteria are rejected. `GET` returns `{ "submission": null }` before submission or the caller's own receipt and answers afterward. Staff use the separate results API.

A response is immutable and unique per peer and round. Matching retries return the original receipt, including after evaluation closes; changed answers return a conflict. Criterion order and omitted versus empty optional text do not affect retries. Eligibility is frozen at presentation start, excludes the presenting team, and additionally requires current active peer membership and enrolment. The PostgreSQL clock enforces the deadline in the insertion statement. Answers and comments are redacted from structured logs and excluded from audit details.

Assigned teachers and institution staff read results at `GET /api/tenants/<tenant-id>/sessions/<session-id>/rounds/<round-id>/results`. Responses include frozen rubric metadata, eligible/submitted/pending counts, per-criterion averages, a mean normalized score, and paginated private responses. Use `limit` (1–100, default 50) and the returned `nextCursor` as `after`. Complete aggregates remain independent of the selected page. Peers cannot read staff results or downloads.

Download `GET .../results.csv` for the same round. Exports use the frozen criterion labels, quote multiline fields, neutralize spreadsheet formulas, and retain the original answers in PostgreSQL. Each report or export uses one read-only repeatable-read snapshot. CSV pages respect HTTP backpressure, stop on reader failure, and have bounded query and export times. Rating scores normalize each answered rating to 0–100 and combine its configured weight; the overall score is the mean response score. An unanswered round has no score.

## Application screens

Open `http://localhost:5173` and enter the institution address configured by your operator. Institution sign-in opens its workspace with the current role. Roles and access stay separate between institutions. Signing out or losing access ends the current view; device capture stops when its session view closes.

Staff create a class, preview and import its roster, create a project and teams, then publish a rating/text rubric. Institution administrators and lab instructors manage people, roles and teacher assignments under People & access. Assigned teachers work within their classes. Peers see enrolled classes and can create, join or leave their own team.

Create a presentation session from the project, queue its teams and timings, open the lobby, start the session and start a presentation. Share the session link with the class. The stage connects for viewing without capturing devices. Choose Share screen or Join stage with devices to start capture explicitly. Screen permission handoff never starts capture for someone else. Hosts can withdraw screen permission or remove a publishing connection. Stop sharing and leaving the view stop local capture independently of network cleanup.

When evaluation opens, eligible peers receive the frozen rubric and submit once. Saved receipts remain visible after the deadline. Staff view real scores and private responses, page through them, and download CSV. The browser refreshes session state after live reconnects. Host commands retry one non-phase revision conflict; a changed meeting phase requires review.

Browser workflow tests exercise the normal screens against real PostgreSQL, Redis and LiveKit. They verify separate-browser screen playback, explicit camera capture, capture cleanup, role controls, imports, evaluation and CSV download. Camera tests use a synthetic Chrome device; screen tests capture a real tab. Test sign-in cookies are issued through the existing login service; full Keycloak sign-in is part of self-hosted installation acceptance.

## Self-hosted development stack

Install Docker Engine with Docker Compose, then run:

```sh
npm ci
npm run stack:up
```

Open `http://localhost:5173` and choose `northlab` or `southlab`. Initial account passwords and the Keycloak operator login are in the private `.local/stack/accounts.txt` file. Each institution has its own imported Keycloak realm. Generated roster files in the same directory provide the exact subjects for the demo peers. Classes and projects start empty so you can create them through the normal screens.

The generator preserves existing credentials and an existing root `.env`. It creates a runtime-only `application.env`, a separate `operator.env` for privileged migrations/bootstrap, and private Compose configuration. The API login cannot assume migration-owner or provisioning roles. One-time demo seeding never restores roles or access changed afterward. `npm run stack:down` stops services while preserving database and Redis volumes; `npm run stack:logs` follows their logs.

Compose binds published ports to loopback. PostgreSQL 18 stores its volume at `/var/lib/postgresql`; Redis uses password authentication, append-only persistence and a no-eviction limit. Application images run without root and use read-only filesystems. Keycloak is built with health/metrics support. LiveKit uses its own STUN/TURN service, with no public discovery fallback. Raw signaling stays private; `/media` passes through a cookie-bound authorization gate that checks current login and publishing rights. Container image versions are pinned.

For source development with containerized infrastructure:

```sh
npm run stack:configure
docker compose --env-file .local/stack/compose.env -f compose.yaml -f deploy/compose.host-dev.yaml up -d --build postgres redis keycloak livekit media-proxy
docker compose --env-file .local/stack/compose.env up --build migrate seed
npm run dev:api
# In another terminal:
npm run dev:web
```

The host-development override directs signed callbacks and media authorization to the host API. It explicitly exposes SFU administration on loopback port 7883 for the server SDK; this development escape hatch also exposes raw signaling, so use the complete container or Kubernetes deployment when validating cached-token enforcement. Use the generated `application.env` to update an existing `.env` if its settings differ. API source edits recompile and restart only after a successful TypeScript build. Rebuild shared package sources with `npm run build:packages` after editing them.

Initialize a real institution with an owner connection using `npm run bootstrap:tenant -- --input <private-json-file>`. Input fields are `slug`, `name`, `issuer`, `clientId`, `adminSubject`, `adminDisplayName`, and optionally `id`. Configure `OIDC_ALLOWED_ORIGINS` on the API. If a container or pod needs a private OIDC address, `OIDC_INTERNAL_ORIGINS` maps the trusted public origin to its internal HTTP origin; canonical metadata and token issuer checks remain intact. Bootstrap retries cannot overwrite institution settings or restore revoked initial access.

`npm run stack:verify` starts a uniquely named temporary Compose project, runs real Keycloak browser sign-in and presentation/evaluation/export workflows, verifies tenant isolation, self-hosted ICE, revoked-token proxy denial and forced TURN screen playback, then removes only that temporary project's volumes. It requires the published local ports to be free.

## Kubernetes

The [Kubernetes deployment guide](kubernetes.md) covers the Helm chart, verified tool installation, HTTPS, media ports, persistent volumes, private secrets, backups, and restore ownership. Run `npm run cluster:tools`, then `npm run cluster:up`. The default local cluster uses two stateless API pods and NGINX Gateway Fabric; Calico enforces network policies. Required CI installs the chart into a disposable Kind cluster and exercises the real browser workflows. Local Docker Compose acceptance can be run with `npm run stack:up` and `npm run stack:verify`.
