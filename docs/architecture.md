# Architecture and delivery decisions

## Application boundaries

Use a TypeScript workspace with a React/Vite web application, a modular NestJS API, shared contracts, and a reusable logging package. Controllers validate transport inputs, services enforce business rules, and repositories access PostgreSQL. Dependency injection owns singleton database pools, Redis clients, loggers, and media clients. Tenant and user context travel explicitly through operations.

PostgreSQL owns institutions, memberships, academic records, login sessions, meeting state, and evaluation data. Redis owns expiring presence, rate limits, and realtime fanout. A transactional outbox connects committed changes with retriable delivery.

## Tenant and authorization boundaries

Each institution is a tenant. A person may belong to multiple institutions with different roles. OIDC issuer and subject identify the person. Explicit memberships authorize tenant access. Self-hosted Keycloak provides development identities for two institutions.

| Role | Authority |
| --- | --- |
| admin | Institution configuration, SSO, memberships, roles, all institution records |
| lab_instructor | Classes, rosters, teacher assignments, institution sessions and results |
| teacher | Assigned classes, projects, teams, sessions, rubrics and results |
| peer | Authorized sessions, permitted team actions, eligible evaluations |

Stage publishing and moderation are session capabilities. Tenant-qualified relationships, database row-level security, resource assignment checks, and media grants enforce isolation. A restricted runtime database role operates inside transaction-local tenant context. Administrative provisioning uses a separate command and database role.

Opaque login-session tokens are hashed in PostgreSQL. Cookies are HttpOnly and secure in HTTPS environments. Expiry, logout, revocation, CSRF checks, and media disconnection enforce session termination.

## Meetings and media

LiveKit delivers WebRTC media using self-hosted signaling, SFU, and TURN. Up to twelve participants publish camera or microphone tracks. One authorized participant publishes a screen at a time. Short-lived grants are scoped to a tenant-qualified room and participant. Server permission updates enforce handoff and demotion.

Session states are draft, lobby, live, and closed. Presentation rounds are queued, presenting, evaluating, and completed. Persist revisions and server deadlines. Clients recover through snapshots after reconnect or event gaps. Screen capture begins from a user gesture and requires renewed browser consent when capture ends.

Host commands include an expected session revision. PostgreSQL row locks serialize commands across API instances, and stale commands return `REVISION_CONFLICT`. Rounds run in queue order with one active round per session. Each round freezes active enrolled presenters and eligible peers when it starts. Later enrollment and team changes do not rewrite that eligibility. Snapshots expose only the requesting peer's eligibility.

Timers use database time and persisted deadlines. Snapshot reads and background workers advance expired phases transactionally, preserving the original deadline when opening evaluation after downtime. Each automatic transition increments the revision and appends an audit event and an outbox event. Closing a session completes any active round and prevents further commands.

Meeting state, audit records, and outbox events commit in the same PostgreSQL transaction. Workers use tenant-scoped row locks with `SKIP LOCKED`, thirty-second leases, and lease tokens that fence stale acknowledgements. Failed delivery backs off with jitter up to about one minute. Interrupted claims become available when their leases expire. Shutdown waits for the current delivery batch before closing infrastructure clients.

Redis publication atomically adds an event to an approximately ten-thousand-entry tenant stream, sends a fanout notification, and records its event ID for twenty-four hours of duplicate suppression. Delivery is at least once, and concurrent workers may publish revisions out of order. Consumers deduplicate event IDs, compare revisions, and refresh snapshots after gaps or reconnects. Event payloads contain identifiers, event types, revisions, and trace references. Evaluation responses and frozen evaluator lists stay in PostgreSQL. A narrow worker registry function returns institution IDs, including disabled institutions, so revocation and media cleanup continue after an institution is disabled. Its definer role can read only registry IDs and has no access to academic data.

Media identities are opaque connection UUIDs bound in PostgreSQL to an institution, meeting, login session, and authorization version. Room names include both institution and meeting UUIDs. Sixty-second grants explicitly deny publishing tracks, data, and metadata changes while allowing subscriptions. Signed webhook validation uses the original request bytes. Receipt IDs and body hashes prevent replay or conflicting reuse. Participant and room SIDs protect current connections against delayed departures from older connections. Removal requests persist for retry after media-server failures, and a five-second worker checks login, membership, class access, and meeting status.

Self-hosted LiveKit does not invalidate cached tokens when a participant is removed, and its own refreshed tokens can last longer than the initial grant. Deployment keeps raw signaling private and routes handshakes through an NGINX authorization subrequest. The gate verifies HS256 signature, issuer, expiry, permitted claims, current login cookie binding, origin, membership version, class/session access, and current stage/source rights. Publisher tokens cannot regain a withdrawn screen through a surviving camera lease. Native media fixtures exercise the underlying SFU directly; packaged acceptance exercises the private signaling proxy and attempts reentry with both cached JWT and cached cookie after logout. Webhooks and periodic removal remain responsible for existing-connection cleanup and recovery.

Screen capture starts synchronously from a user gesture before HTTP authorization. Publishing uses the existing captured tracks after screen permissions reach the connected client. Cancellation, server denial, permission changes, and disconnects stop local capture independently of network cleanup. Remote screen views handle subscriptions, unsubscriptions, already subscribed tracks, and autoplay recovery. Screen requests have a tenant-and-meeting uniqueness constraint, and meeting row locks serialize permission changes across API pods. Permission reconciliation removes publishers that no longer match the active request or presenting team.

Stage slots are numbered one through twelve with a tenant-and-session primary key, a unique connection constraint, and a tenant-qualified connection/session foreign key. Camera, microphone, and screen capabilities share these twelve publishing places. Screen-only connections occupy a slot but do not receive camera or microphone permission. Each slot has a unique lease ID and a twenty-second expiry. Owners renew their own leases, while hosts can demote eligible targets and hand off screen permission. A handoff never initiates capture on another browser. Expired or unauthorized leases lose their publishing permissions during reconciliation.

The media coordinator first removes excess sources from actual SFU participants, waits for those revocations, and then grants the desired profiles. Camera and microphone permissions survive screen handoff. Persisted changes increment the session revision, append audit records, and enter the transactional outbox. Heartbeats extend expiry without broadcasting revision changes. If an SFU update succeeds but a later database write fails, reconciliation restores the persisted profile. Tests exercise fourteen real browser media connections, a cross-pod race for the twelfth slot, handoff, demotion, lease expiry, lost authorization events, and the partial-failure boundary. These permission checks do not constitute a twelve-video or five-hundred-attendee capacity measurement.

Live-update recovery fetches a fresh snapshot after reconnect and uses a bounded retry sequence for transport and shared-fanout failures. Authorization failures end recovery rather than looping. Media recovery separately uses fresh authenticated grants after transport recovery is exhausted. An opaque media connection UUID can survive a page reload in session storage; credentials remain in HttpOnly cookies or process memory. A stale binding caused by a new login or authorization version is replaced through the authenticated API.

Media connection recovery does not request device capture. An already live screen track can resume only after an atomic check of the original screen lease. Screen heartbeats distinguish screen ownership from a surviving camera lease, so host withdrawal cannot be undone by a delayed recovery request. Once a track ends or a page reloads, sharing requires another user click. Browser tests verify late subscriptions, reload without recapture, binding rotation, ended-track cleanup, expired login, retry exhaustion, and a real SFU restart. Test-source type checking is part of the normal typecheck command.

Live updates use Socket.IO with WebSocket transport only. API pods subscribe to the shared Redis fanout and emit only to local connections in the matching tenant and session room. They keep connection handles locally, while PostgreSQL owns authorization and meeting state and Redis owns shared presence. WebSocket connections require the configured public origin, the institution's HttpOnly cookie, and its CSRF token. A connection remains bound to one session and cannot switch tenants through a message.

Each sync checks current login and class access. Five-second revalidation catches expiry and access removal without client activity. Logout and versioned membership changes also disconnect affected connections through outbox delivery. Loss of shared fanout ends local live connections so clients reconnect through authoritative snapshots. Redis presence expires after thirty seconds, counts distinct users separately from connections, and caps each session at five hundred connections. This cap is a limit to enforce, not a measured capacity result. Per-connection sync requests are limited to twenty per ten seconds.

The target is 500 attendees per room. A load harness records achieved capacity and failure rates against specified hardware. LiveKit hosts a room on one media node, so horizontal replicas alone cannot prove this target.

## Evaluations

Validate and preview roster imports. Enforce class membership, team-size limits, and one team per student per project. Rubrics support rating and text fields and are frozen for each round. Eligible peers submit once per round, excluding their own team, within server-enforced deadlines. Submission retries are idempotent. Authorized staff access persisted responses, real aggregates, and CSV exports.

Rubric publication creates an immutable version with a canonical SHA-256 definition digest and atomically moves the project's current pointer. Assigned teachers and institution staff can publish; enrolled peers can read definitions. A project row lock serializes publication and round start across API pods. An expected version prevents lost edits. Retrying an earlier publication returns its original version without changing the pointer. Each start freezes the current version alongside the presenter and eligible-peer snapshots. Tenant-qualified foreign keys prohibit references to another project or institution, and a database trigger prohibits replacing a frozen reference. The application database role cannot update or delete rubric versions. Legacy rounds without a frozen definition are explicit and cannot be evaluated. Rating fields use bounded integer scales and positive integer weights; optional text fields have bounded lengths. Criterion IDs are unique, and every definition includes a required rating so scoring always has a denominator.

Submissions take the meeting row lock shared with host transitions, then verify current tenant, peer membership, enrolment and frozen eligibility. Presenter snapshots prevent self-team evaluations even after team changes. The insert checks live meeting state, evaluation phase and `clock_timestamp()` against the persisted deadline. A tenant-qualified foreign key binds each response to the exact frozen round/version tuple; uniqueness permits one response per peer per round. The application role has insert/read privileges only. Canonical validated answers produce a private deduplication digest. Matching retries return the immutable original receipt before checking the current deadline, while changed answers conflict. Audit and answer writes share one transaction. The own-receipt endpoint derives the peer ID from authentication and never accepts a target user ID. Logs redact answers and comments; audit records contain submission, round and rubric identifiers only.

Staff results require the `results.read` permission and current access to the session's class. PostgreSQL calculates complete counts and criterion averages from persisted responses. Each response normalizes answered ratings using its frozen minimum, maximum and weight; unanswered optional ratings are excluded from its weight denominator. The overall score is the mean response score, rounded to four decimal places at the API boundary. No responses produce a null score. Keyset pagination limits detailed answers without changing aggregates.

Reports and CSV exports run in read-only repeatable-read transactions so concurrent submissions cannot mix snapshots. Export reads pages of one hundred responses, observes HTTP backpressure and reader disconnects, and limits queries to ten seconds, idle transactions to fifteen seconds, and export processing to thirty seconds. CSV cells use RFC 4180 quoting and neutralize formula prefixes after leading whitespace, including labels, names and comments. This encoding changes exported cells only. Staff downloads use private no-store responses and fixed UUID-derived filenames. Exports contain private academic feedback and are never made available through peer endpoints.

## Application interface

Institution selection uses safe public metadata and institution-specific HttpOnly login cookies. Browser credentials and CSRF values remain in memory; only the noncredential per-tab media connection UUID survives refresh. Signed-in views refresh authorization every fifteen seconds, while live connections enforce server-side revalidation independently. A role change remounts the scoped workspace and closes device lifecycles. Infrastructure clients remain dependency-injected singletons on each API process; browser view services are scoped to their institution and lifetime.

React screens connect class, roster, project, team, rubric, session, evaluation and staff-result workflows to their authorized APIs. Field labels explicitly identify their controls. Loading, empty, denied and referenced error states remain distinct. Session timers use the authoritative server timestamp and persisted deadlines. Live updates compare revisions. A host command may refresh and retry once after a non-phase conflict; changes to the meeting or targeted round phase are shown for review. Evaluation receipts survive deadline closure and prevent accidental resubmission.

Media code loads only when needed. Entering a lobby subscribes without capture. Screen, camera and microphone capture start only through their explicit controls. Device tracks stop locally before network cleanup, and lease failure or host withdrawal stops publishing. Existing tracks can survive a short transport recovery without requesting fresh device access. Separate browser tests verify screen and camera playback through native LiveKit, plus normal roster, role, evaluation and export flows.

## Operations

The development Compose stack builds non-root API and web images plus an optimized Keycloak image. Generated secrets are private to the local workspace; the API receives only runtime database credentials, while short-lived migration/bootstrap jobs receive the owner connection. PostgreSQL initializes separate application and identity-provider logins and databases. The application login is NOINHERIT and receives permission to assume only `peerpulse_app`. Bootstrap serializes institution initialization, records its initial administrator, and refuses privilege-restoring replays. Demo membership seeding records a one-time marker and preserves subsequent changes.

Liveness checks process availability; readiness requires a successful application-role PostgreSQL query. Redis or media outages do not remove the REST API's ability to accept database-backed work. Database connection, statement and idle-transaction waits are bounded. Expected dependency failures preserve a root cause for sanitized logging and return a correlated public error. Internal OIDC transport mapping is explicit, origin-restricted and immutable; it rewrites neither provider metadata nor signed issuer validation. Session-link destinations are stored with one-time OIDC flows and restricted to the same institution's routes.

Local media discovery uses self-hosted STUN/TURN explicitly. An empty LiveKit STUN configuration can otherwise supply public fallback servers. Browser acceptance inspects actual ICE configurations and blocks page requests to external origins. The packaged acceptance check exercises real Keycloak login across two realms, signed callback/session creation, separate-browser screen playback, evaluation, staff CSV and cross-institution denial.

The application Helm chart deploys stateless API/web/proxy replicas, persistent PostgreSQL/Redis, Keycloak, operator Jobs and one SFU. NGINX Gateway Fabric routes same-origin HTTPS and WebSockets. Calico enforces per-component pod traffic and denies web pods direct access to signaling. RTC and TURN/UDP retain their advertised ports; embedded TURN/TLS is published on external 443, mapped to its separate TLS NodePort. Infrastructure releases and the node image use pinned digests. A private local CA and separately provisioned secrets stay outside Helm release values. The installer uses a project-local kubeconfig. See the [deployment and restoration guide](kubernetes.md) for resource limits, probes, retained PVCs, single-primary limits and restore ownership rules.

The logging package provides structured JSON, OpenTelemetry-compatible trace IDs, operation IDs, connection IDs, error references, and sanitized error fingerprints. Redact credentials and sensitive payloads. Fluent Bit ships logs through Logstash to Elasticsearch and Kibana using free Basic features. Application availability survives logging failures.

All default runtime services are self-hosted. Dependency downloads and GitHub development workflows require access to their registries and GitHub. Local certificates support development. Charts parameterize domains, secrets, certificates, and media node addresses.

## Incremental workflow

Create the PeerPulse v1 GitHub Project and track Backlog, Ready, In progress, Review, and Done. Work through focused issues in dependency order. Name branches `feat/<issue>-<goal>` and reference the issue in each PR. Aim for one or two implementation files plus relevant tests. Keep scaffolding and migrations cohesive when more files are needed.

Each PR states the delivered behavior, test evidence, and limitations. Inspect the diff, run relevant checks, wait for CI, and merge with a merge commit preserving the implementation commits. Start dependent work from updated main. Record actual completed work and measured limits.

During goals 3 through 5, author dates were deliberately assigned a historical timeline at the owner's request. The owner subsequently chose actual timestamps for further development. From goal 6 onward, commit author dates, committer dates, merges, and PR activity use their actual operation dates.

## Acceptance

Verify cross-tenant reads and writes, role denials, OIDC validation, revoked sessions, separate-browser screen playback, stage races, reconnects, evaluation accuracy, dependency interruption, installation from an empty cluster, database restore, and capacity measurements. Every goal must exercise its normal entry point.


Deployment references: [Keycloak containers](https://www.keycloak.org/server/containers), [canonical and internal hostnames](https://www.keycloak.org/server/hostname), [PostgreSQL image storage](https://hub.docker.com/_/postgres), and [LiveKit self-hosted deployment](https://docs.livekit.io/transport/self-hosting/deployment/).
