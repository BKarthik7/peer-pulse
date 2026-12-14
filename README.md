# PeerPulse

**A workspace for running team presentations and collecting peer feedback.** A teacher prepares a class and rubric, presenters share their screen, classmates evaluate the presentation, and staff review the results. Each institution has its own people, classes, sessions, and access rules.

PeerPulse is a personal engineering project built as a self-hosted first-release evaluation. It brings the complete workflow into one application, including the parts that are easy to miss in a demo: what happens when a presenter disconnects, a role changes, a session expires, or someone tries to open another institution's data.

## See the workflow

| Who | What they do |
| --- | --- |
| Institution staff | Manage people and roles, create classes, import a roster, and assign teachers. |
| Teacher | Create a project and teams, publish a scoring rubric, schedule presentations, and run the session. |
| Presenter | Join the live session and explicitly choose when to share a screen or use a camera and microphone. |
| Classmate | Watch the presentation and submit one rubric-based evaluation when eligible. |
| Teacher or staff | See response counts and scores, review private feedback, and download a CSV. |

The rubric is frozen when a presentation starts, so later edits cannot change how an earlier presentation was evaluated. A presenter's own team cannot evaluate itself. The server enforces deadlines and permissions; the browser shows the current state and recovers it after reconnecting.

## Run a local demo

**You need:** Docker Engine with Compose, Node.js 24, and npm. The first start downloads and builds several self-hosted services, so allow time and disk space for the images.

```sh
git clone https://github.com/BKarthik7/peer-pulse.git
cd peer-pulse
npm ci
npm run stack:up
```

Open **http://localhost:5173**. Enter `northlab` as the institution address. The local setup writes demo usernames, passwords, and the Keycloak operator login to **`.local/stack/accounts.txt`**; this private file is generated on your machine and is not committed. `southlab` is a second institution for checking tenant separation.

For a short tour:

1. Sign in as a staff or teacher account and create a class, project, teams, and rubric. The demo academic workspace starts empty.
2. Create a session, queue a team, and open the lobby. Use a second browser profile for a peer or presenter account.
3. Start the presentation and click **Share screen** in the presenter's browser. The other browser should show the shared screen. Screen capture requires a user click and browser permission.
4. Open evaluation, submit as an eligible peer, then return to the teacher view for results and CSV export.
5. Sign out and revisit a protected link to see the fresh sign-in requirement.

Stop the stack with `npm run stack:down` (which preserves its local data volumes). Follow logs with `npm run stack:logs`. For a disposable, automated end-to-end check, run `npm run stack:verify` while the normal stack is stopped; the verifier needs the same local ports.

## How it is built

```mermaid
flowchart LR
    Browser[React browser app] --> Gateway[Web and API routes]
    Gateway --> API[NestJS API replicas]
    Browser -->|OIDC sign-in| Keycloak[Keycloak]
    Browser -->|authorized WebRTC| LiveKit[LiveKit SFU and TURN]
    API --> PostgreSQL[(PostgreSQL)]
    API --> Redis[(Redis)]
    API -->|scoped media grants| LiveKit
    PostgreSQL -->|committed events| Outbox[API outbox workers]
    Outbox --> Redis
```

| Decision | Why it matters |
| --- | --- |
| PostgreSQL is the source of truth; Redis carries presence and live updates. | A restarted API can rebuild a session from persisted state. Events are retried through a transactional outbox. |
| Tenant-qualified records, database row-level security, and explicit role checks. | A user can have different roles in different institutions without crossing their data boundary. |
| Keycloak OIDC, HttpOnly login cookies, CSRF checks, and revocation. | Login state and permissions are checked on the server, including for live connections. |
| LiveKit with short-lived, scoped grants and a private signaling gate. | Joining a room does not grant screen or camera publishing; the host and active presenter controls decide that separately. |
| Persisted session revisions and deadlines. | Concurrent host actions are serialized, stale actions get a conflict, and clients recover from an authoritative snapshot. |
| Dependency-injected infrastructure clients and a shared logging package. | Connections are reused per API process; correlated errors have trace and error IDs with sensitive fields redacted. |

The API and web tier can run as multiple stateless pods. PostgreSQL, Redis, Keycloak's database, and the current LiveKit room placement are single-primary parts of the supplied local deployment. The [architecture notes](docs/architecture.md) explain the authorization, media, evaluation, and recovery boundaries in detail.

## What has been verified

- Local Docker browser acceptance exercised real Keycloak sign-in, separate-browser screen playback, peer evaluation, CSV export, sign-out protection, and tenant isolation on the merged `main` build.
- Required CI runs TypeScript checks and tests, browser workflows in Chrome, Firefox, and WebKit, a complete self-hosted stack check, a Helm/Kind deployment check, and a check of the optional observability stack. See the [validation workflow](.github/workflows/ci.yml).
- A local authenticated control-plane test passed with 500 connected attendees, including rejection of attendee 501 and disconnection of revoked logins. The separate **500-attendee, 12-publisher media quality test failed** its threshold. The [capacity report](docs/capacity.md) records the hardware, measurements, and open [investigation](https://github.com/BKarthik7/peer-pulse/issues/61). A connection cap is not a media capacity promise.

This is an evaluation baseline, not a production availability or 500-viewer video claim. It uses self-hosted components and no paid API or hosted runtime service. Development still downloads packages and container images from public registries.

## Explore the code

| Area | Where to look |
| --- | --- |
| Browser screens and media lifecycle | [`apps/web/src`](apps/web/src) |
| API modules and database migrations | [`apps/api/src`](apps/api/src), [`apps/api/db/migrations`](apps/api/db/migrations) |
| Shared API contracts and logging | [`packages/contracts`](packages/contracts), [`packages/logging`](packages/logging) |
| Compose, Helm, NGINX, and observability | [`compose.yaml`](compose.yaml), [`deploy`](deploy) |
| Browser and system checks | [`tests`](tests), [CI workflow](.github/workflows/ci.yml) |

The [technical reference](docs/technical-reference.md) keeps API paths, media grant behavior, development commands, and operational details. The [Kubernetes guide](docs/kubernetes.md) covers deployment and restore; the [observability guide](docs/observability.md) covers self-hosted logs, traces, metrics, and dashboards. The [frontend record](docs/frontend-plan.md) explains the role-specific screen work and browser review.

The three earlier prototypes and their commit history are preserved as `team-sync`, `peer-pulse-v1`, and `peer-pulse-v2` branches. `main` is the new implementation developed through focused issues and pull requests.
