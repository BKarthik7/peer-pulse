# Local Kubernetes deployment

The first cluster profile targets Linux amd64, Docker Engine, and an IPv4 Kind node. It installs the application Helm chart, Calico policy enforcement, and NGINX Gateway Fabric. Infrastructure chart references and the Kubernetes node image are pinned by digest. Runtime services use free self-hosted software. Registry downloads and GitHub are development dependencies.

```sh
npm ci
npm run cluster:tools
npm run cluster:configure
npm run cluster:up
```

The application is at `https://localhost:8443`; Keycloak is under `/sso`. Initial passwords remain in `.local/stack/accounts.txt`, with the same usernames in each realm. Their Kubernetes sign-in destination is the HTTPS application URL. Generated subjects also appear in `.local/stack/roster-<institution>.csv` for roster import. The demo starts with empty academic workspaces.

The private local CA is `.local/kubernetes/ca.crt`. Trust that CA for your browser before using the HTTPS UI and TURN/TLS. Do not distribute `ca.key`, `tls.key`, credentials, or the generated secret manifest. Configuration generation changes no system trust store. CI trusts its own temporary CA in its disposable runner NSS database and removes that entry afterward. Certificates expire after one year; renew them deliberately while retaining the original CA if existing browser trust must survive.

The installer writes `.local/kubernetes/kubeconfig` and passes it and the intended context explicitly to every cluster command. It preserves the user's global kubeconfig. Repeated installation preserves generated credentials and PVCs. An incompatible namespace, release, or origin is rejected instead of silently replacing an existing environment. Use `npm run cluster:up -- --name <cluster>` for another explicitly named Kind cluster, keeping the saved deployment settings consistent.

For inspection:

```sh
.local/bin/kubectl --kubeconfig .local/kubernetes/kubeconfig -n peer-pulse get pods,services,pvc,jobs
.local/bin/helm --kubeconfig .local/kubernetes/kubeconfig -n peer-pulse status local
```

## Networking and authorization

HTTPS uses host port 8443 mapped to gateway NodePort 30443. RTC TCP 30881, UDP 30882 and TURN/UDP 30478 preserve their numeric ports from browser to pod. TURN/TLS uses **host port 443 mapped to NodePort 30549**, because [embedded LiveKit advertises TLS port 443 independently of its listener port](https://github.com/livekit/livekit/blob/v1.13.11/pkg/service/roommanager.go#L1083). The IPv4 local profile advertises `turns:127.0.0.1:443`; the leaf certificate includes that IP SAN. These bindings are loopback-only. The signaling service on 7880 remains ClusterIP-only. A normal HTTP ingress cannot carry WebRTC UDP traffic.

NGINX Gateway Fabric serves the app, SSO and `/media` over the same HTTPS origin. The private media proxy authorizes every signaling handshake against a signed HS256 grant, the bound HttpOnly login cookie, the browser origin, and current PostgreSQL authorization. Refreshed publisher grants must also fit the current publishing lease and screen owner. No authorization result is cached. Calico permits raw SFU signaling only from the API and private proxy. Both legacy and current client signaling paths are covered. Administrative SFU routes are not public.

Access logs omit query strings, cookies and credentials. NGINX HTTP error lines are suppressed on the credential-bearing routes because they can contain the original query; sanitized access statuses and correlated API errors remain available. Gateway product telemetry and Calico usage reporting are disabled. NGINX One Console and NGINX Plus are not enabled.

The standalone chart accepts HTTPS origins, image references, existing secret names, resources and media addresses through its values. The local helper intentionally accepts only localhost. For another deployment, supply appropriate certificates, secrets, routable media addresses and firewall/NodePort mappings. Preserve advertised RTC and TURN/UDP ports, and publish embedded TURN/TLS externally on 443. The optimized Keycloak image must be built for `/sso` with its management interface at `/`; the installer builds that variant explicitly. External identity providers need trusted origins, explicit internal mappings where appropriate, and permitted API egress. Keep credentials outside Helm values and release descriptions.

## Pod and data behavior

The API, frontend, media proxy and NGINX gateway data plane have two replicas. API infrastructure clients are dependency-injected singletons per process; tenant, login, meeting and capability state lives in PostgreSQL/Redis. WebSocket fanout uses Redis and requires no sticky HTTP session. Optional API CPU autoscaling requires an installed metrics provider; the local profile leaves it disabled.

PostgreSQL and Redis each have one persistent primary. Keycloak persists identity data in its own PostgreSQL database. These data services and the one SFU are not highly available. A room occupies a single SFU node; more replicas do not prove a 500-attendee room's capacity. See the [measured capacity results](capacity.md), including the failed 500-attendee/12-publisher media quality threshold.

Application pods run without root or service-account credentials, drop capabilities, use read-only roots and bounded scratch storage, and have resource limits and readiness/liveness probes. Owner credentials appear only in operator Jobs and the database bootstrap secret. Migration Jobs run once per Helm release revision with database advisory locking. API readiness checks that the bundled latest migration and its checksum are present using the restricted application role, so a new API cannot serve traffic against an older schema during an upgrade. Explicit development seeding is disabled in default chart values and enabled only by the local profile. Reseeding never restores revoked roles or rewrites user changes.

StatefulSet claims are retained on release removal. Kind's node-local storage survives pod replacement but does not survive deleting the Kind cluster. Back up before deleting a developer cluster. The validation command deletes only the uniquely named cluster it created and leaves developer clusters alone.

## Backups and restore

```sh
npm run cluster:backup
```

This creates a new private directory under `.local/backups`, streams `globals.sql`, `peerpulse.dump`, and `keycloak.dump`, then records their byte counts and SHA-256 digests in `manifest.json`. Only a completed backup has that manifest. Role password hashes, SSO identities and academic feedback are sensitive; retain the private permissions and keep a protected copy outside the cluster. Database dumps are individually consistent snapshots. Avoid simultaneous administrative identity/provisioning changes when taking the pair.

Restore into a fresh isolated PostgreSQL 18 instance first. Initialize it with the original bootstrap superuser name `peerpulse_owner` and an empty operator database `restore_validation`. Confirm that this role has OID 10. Using another bootstrap name breaks PostgreSQL 18 restoration of the original role-membership grantor; this is reproduced by `tests/globals-restore.test.ts` and described in the [upstream PostgreSQL discussion](https://www.postgresql.org/message-id/CA%2BC_kKWHMP4c56jx1BPvP1jmjp2pmBu0Cw07fPVECUmkJSnT4w@mail.gmail.com).

From the repository, verify the private backup and prepare a separate globals restore file. Set `directory` to the completed backup directory. This removes only the duplicate `CREATE ROLE peerpulse_owner` statement because `initdb` already created that identity; it preserves its attributes/password, every other role, original grantors, and membership options. The original archive stays unchanged for checksum verification.

```js
// Run with node --input-type=module from the repository root.
import { readFile, writeFile } from 'node:fs/promises';
import { verifyBackup } from './scripts/verify-backup.mjs';
import { preparePeerPulseGlobals } from './scripts/restore-globals.mjs';
const directory = '.local/backups/REPLACE_WITH_COMPLETED_BACKUP';
await verifyBackup(directory);
await writeFile(`${directory}/globals.restore.sql`,
  preparePeerPulseGlobals(await readFile(`${directory}/globals.sql`)),
  { flag: 'wx', mode: 0o600 });
```

Mount that private directory at `/backup` in the isolated instance. Restore globals before either database, preserve owners and privileges, and apply the database connection ACLs:

```sh
psql -X -U peerpulse_owner -d restore_validation -c "SELECT oid=10 FROM pg_roles WHERE rolname='peerpulse_owner'"
psql -X -U peerpulse_owner -d restore_validation --set ON_ERROR_STOP=1 -f /backup/globals.restore.sql
createdb -U peerpulse_owner --owner=peerpulse_owner peerpulse
createdb -U peerpulse_owner --owner=keycloak keycloak
pg_restore -U peerpulse_owner --dbname=peerpulse --exit-on-error --single-transaction /backup/peerpulse.dump
pg_restore -U peerpulse_owner --dbname=keycloak --exit-on-error --single-transaction /backup/keycloak.dump
psql -X -U peerpulse_owner --dbname=restore_validation --set ON_ERROR_STOP=1 <<'SQL'
REVOKE ALL ON DATABASE peerpulse FROM PUBLIC;
GRANT CONNECT ON DATABASE peerpulse TO peerpulse_runtime;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE keycloak TO keycloak;
SQL
```

Preserve object owners and ACLs: do not use `--no-owner` or `--no-privileges`. Otherwise a SECURITY DEFINER function can acquire the restore superuser as its owner and defeat the runtime role boundary. Verify function owners are the original restricted provisioning/worker roles, that `peerpulse_runtime` is NOINHERIT and cannot assume those roles, and that restored tenant/evaluation counts agree before pointing an application at the restored instance. Retain matching deployment secrets and certificates alongside the databases. Redis presence/cache can rebuild; authoritative work and retriable events remain in PostgreSQL.

Before any cutover, run `tests/restore-audit.sql` against the restored `peerpulse` database using its owner. It verifies restricted definer ownership, runtime role attributes, and positive/negative tenant reads. It also revokes every restored application login and media connection, removes pending OIDC flows, and clears publishing leases. A backup predates later logouts and role removals: review authorization changes since the backup, invalidate restored Keycloak SSO sessions through its Admin API, and drain existing SFU connections and transient Redis state before accepting traffic. Restart application workers against the restored database and require fresh sign-in. Keep the old installation stopped during cutover.

The cluster acceptance command creates actual backups and restores globals plus both databases into a disposable PostgreSQL pod in a separate namespace with denied network ingress/egress. It compares academic and identity row counts/content fingerprints, requires persisted evaluations, runs the restore security/session audit, and reports elapsed restore time. It deletes only its own validation namespace afterward; it does not switch application databases. Database restoration alone does not prove a complete identity/SFU cutover.

## Validation

Optional self-hosted logging, tracing, dashboards and replica metrics are installed with `npm run cluster:observability`; see [the observability operator guide](observability.md). The application chart leaves export disabled until that separate stack and its private Secrets are provisioned.

`npm run cluster:verify` requires the application images already built by `npm run stack:verify`. It installs a fresh uniquely named Kind cluster, verifies two API replicas, proves an allowed API-to-SFU connection and a denied web-to-SFU connection, exercises real Keycloak sign-in and separate-browser screen playback, repeats with TURN/TLS forced, and backs up the resulting databases. On a local machine, trust its generated CA before running browser acceptance. Required CI includes both Compose and Kubernetes acceptance; chart linting alone is insufficient.

The installer waits for three consecutive trusted public HTTPS readiness responses after Gateway programming. The browser verifier pauses with an active screen share and rolls both API replicas while continuously requiring public readiness, moving playback and the original capture. It then replaces gateway pods only in its own disposable cluster. Gateway replacement can interrupt HTTPS and permission heartbeats; this recovery has a bounded readiness gate and must resume live updates without requesting capture automatically. If a failed heartbeat or media disconnect ended capture, the verifier checks stopped tracks and clicks Share again to grant fresh consent before requiring moving video and completing evaluation/CSV. If the original capture remains live and authorized, it can resume without another capture request. This expected crash-recovery interruption does not relax the separate zero-error rolling-upgrade check. The verifier also renders the actual read-only Kibana dashboard and restores both database archives with their globals into a separate isolated PostgreSQL namespace.

For an operator-managed restart, keep PostgreSQL and Redis available, roll stateless deployments with readiness probes and graceful termination, and verify both `/api/ready` and an authenticated meeting afterward. Redis is shared ephemeral state: restoring its old contents can reintroduce stale presence or leases. A database or identity restore requires the explicit session invalidation and media drain described above. A restarted API must recover from current database snapshots; never replay a failed business mutation automatically. A lost screen capture requires another user click. The local single-node cluster and single data primaries do not promise uninterrupted service after a node failure; gateway replicas on that same node do not remove the node failure boundary.
