# Self-hosted observability

The optional Compose profile and dedicated Helm chart add Fluent Bit 5.2.1, Logstash/Elasticsearch Basic/Kibana 9.5.7, Prometheus 3.16.0 and Grafana 12.3.1 to the application stack. It uses no paid APIs or hosted telemetry service.

```sh
npm run observability:up
npm run observability:logs
npm run observability:down
```

`up` provisions private credentials and certificates under `.local/observability`, then starts the application and observability services together. Repeated configuration preserves passwords and CA trust. `down` preserves persistent volumes. The one-time certificate staging container copies each service's own key into its private volume with the service UID; API and collectors receive only the credentials and CA they need. The application never receives Elasticsearch operator credentials.

Kibana is at `https://localhost:5601`, Elasticsearch at `https://localhost:9200`, Prometheus at `http://localhost:9090`, and Grafana at `http://localhost:3002`. All host bindings are loopback-only. Trust `.local/observability/ca.crt` in the operator browser for Kibana; configuration changes no system trust store. Use the `pulse_observer` account and its `observerPassword` from the private state file to open the Kibana **PeerPulse operations** dashboard. Use `pulse_operator` and `grafanaPassword` from that same private state file for Grafana. This is operator access across institutions; academic users do not receive observability access. Elasticsearch Basic index privileges and Kibana read access are used without paid document-level security.

Treat the state file, service keys, generated environment file, token and telemetry volumes as private operational data. CA trust lasts ten years; service certificates last one year. Renew deliberately before expiry and retain the original CA where browser trust must survive. Back up credentials and the CA key in a protected location. Never commit them or paste them into an issue.

## Logs and correlation

API, frontend and media-proxy stdout flows through Docker's asynchronous Fluentd logging driver into Fluent Bit, then through authenticated HTTPS to Logstash and Elasticsearch. Docker's nonblocking buffer, the driver's record buffer, the process stdout queue, Fluent Bit's filesystem buffer and Logstash's persistent queue are all bounded. A prolonged collector outage can drop telemetry; it must not prevent an application operation. Docker also maintains a bounded local log cache for diagnostics.

The shared process logger bounds its queue to 256 KiB and records to 64 KiB. Request logs carry a trace ID, span ID and operation ID. Failures add a unique error ID, a stable fingerprint and, when available, a `failureSite` application file and line. The Kibana table builds short request summaries from known method, route and status fields. Private keys such as cookies, passwords, tokens and feedback are redacted at source. The ingestion filter independently accepts known service names and a fixed set of operational fields, dropping arbitrary messages, HTTP headers and private payload fields. Unstructured input is discarded. These operational logs complement the authoritative database audit/outbox records; telemetry is not an audit ledger.

For a local investigation that needs the original framework or exception text, start Compose with `SENSITIVE_LOG_MESSAGES=true npm run observability:up`. These events then include `diagnosticMessage` in Docker stdout and the Kibana `pulse-logs-*` data view; search `diagnosticMessage:*` in Discover to find them. Failure events also expose `diagnosticStack` and `failureSite` so the source file and line are visible. This switch is disabled by default and rejected when `NODE_ENV=production`. The text can contain private data; access to Kibana and Docker logs should be limited to the operator. Setting the switch back to false stops new diagnostic messages, while already indexed events follow the seven-day retention policy.

Start an investigation with an error ID, fingerprint or trace ID in the logs data view. Use the same trace ID in the traces data view to inspect the request and PostgreSQL transaction spans. The dashboard shows API request count, errors, mean API latency and media handshakes. It also includes a correlated event table. An error fingerprint groups similar failures; it is not a globally unique event identifier.

## Traces and metrics

The API uses the OpenTelemetry SDK with explicit request and database instrumentation. It propagates valid W3C trace context and aligns log IDs with actual span IDs. It exports OTLP JSON to the self-hosted Logstash HTTPS input with a 1,024-span queue, bounded batches and short export timeouts. The default sampling ratio is 0.25. Set `OTEL_TRACES_SAMPLE_RATIO` between zero and one; acceptance uses one. No automatic instrumentation captures SQL parameters, queries, cookies, feedback or error messages.

`/internal/metrics` requires the deployment's telemetry bearer secret and is not routed by the public frontend. Prometheus scrapes it over the private container network using a mounted token. It also scrapes Fluent Bit counters. API labels use route templates, known HTTP methods and status classes; no tenant, user, connection or evaluation IDs become metric labels. Route cardinality has a defensive bound. Metrics include request rates, latency histograms, process resources and bounded-log queue/drop statistics.

Useful Prometheus expressions:

```promql
sum(rate(peer_pulse_http_requests_total[5m]))
sum(rate(peer_pulse_http_requests_total{status_class="5xx"}[5m]))
histogram_quantile(0.95, sum by (le) (rate(peer_pulse_http_duration_seconds_bucket[5m])))
peer_pulse_log_dropped_records
up{job="peer-pulse-api"}
```

Grafana provisions five dashboards from `deploy/observability/grafana/dashboards`. **API fleet** shows every scraped instance and **API instance** lets an operator choose one instance or Kubernetes API pod. They show scrape health, 2xx/4xx/5xx response rates, a heatmap of request latency buckets, request latency p50/p95/p99, CPU, memory, and log queue/drop pressure. **Media and SSO** shows LiveKit rooms, participants, media quality and API latency alongside Keycloak HTTP, pool and JVM health. **Telemetry health** shows scrape targets, Prometheus storage and Grafana datasource health. **Gateway data plane** shows NGINX Gateway Fabric request and connection metrics by Kubernetes gateway pod. It has no local Compose series, because the Compose web gateway does not expose this endpoint. The open-source gateway does not supply response status totals; its dashboard labels the available API backend status series accordingly. Native LiveKit, Keycloak, Prometheus and Grafana endpoints are scraped over private service ports; those ports are not public ingress routes.

CPU, memory, and response-rate p50/p95/p99 have different meanings from request latency percentiles: the fleet dashboard calculates quantiles **across instances at each point in time**; the instance dashboard calculates quantiles **of samples over the selected 15-minute, 1-hour, or 6-hour window**. The Media and SSO dashboard derives request and media quality percentiles from histogram buckets, but its Keycloak request-time percentiles are quantiles of *mean request-time samples*, since this Keycloak endpoint does not expose a request-time histogram. A missing series is not zero traffic. At least two scraped API pods are needed for meaningful cross-instance distribution. Prometheus uses its private headless metrics service in Kubernetes, so each API pod appears as a distinct `instance` value. Neither Grafana nor Prometheus publishes tenant or user IDs as labels.

## Storage and failure behavior

Elasticsearch uses separate log and trace write aliases, explicit mappings, one shard and zero replicas. Index lifecycle management rolls at one day or a 256 MiB primary shard and deletes rolled indices after seven days. Retention is approximate: rollover and background lifecycle scheduling affect the exact deletion time. It does not remove academic database records. Logstash has a 64 MiB persistent queue, and Fluent Bit has a 64 MiB filesystem output buffer. Prometheus keeps at most fifteen days or 1 GB of time-series blocks, with additional head/WAL overhead.

This local profile has one instance of each telemetry datastore, no storage redundancy and no claim of high availability. Elasticsearch disables mmap to avoid requiring a host sysctl change. Small JVM heaps and resource limits suit local evaluation; load measurements must identify the actual machine and configuration. Monitor disk space: index lifecycle retention bounds age and rollover size, not total disk consumption under arbitrary ingestion volume. ES disk watermarks can stop writes, after which bounded queues eventually drop telemetry.

Vendor telemetry, Kibana news, Elastic Maps downloads, Fleet online package fetching and Elasticsearch GeoIP downloading are disabled in the supplied configuration. Bootstrap uses the free Basic license and least-privilege ingest/read roles. No application API depends on Kibana, Prometheus or Elasticsearch availability.

`npm run observability:verify` creates a uniquely named disposable acceptance project. It tests real stdout ingestion, OTLP correlation, credential-query exclusion, writer/read-only role boundaries, dashboard availability, Basic licensing, configured retention and authenticated Prometheus scraping. Only that project's volumes are removed on completion; developer volumes are preserved.

## Kubernetes

After installing the application cluster, enable its private observability namespace:

```sh
npm run cluster:up
npm run cluster:observability
.local/bin/kubectl --kubeconfig .local/kubernetes/kubeconfig -n peer-pulse-observability get pods,pvc,jobs
.local/bin/kubectl --kubeconfig .local/kubernetes/kubeconfig -n peer-pulse-observability port-forward service/kibana 5601:5601
.local/bin/kubectl --kubeconfig .local/kubernetes/kubeconfig -n peer-pulse-observability port-forward service/grafana 3002:3000
```

The installer uses the project-local Kind context, provisions service-specific Secrets outside Helm values, installs the `telemetry` release, and upgrades the application to enable export. It builds the custom Logstash image with a checksum-verified Java HTTP-input plugin so OTLP receives a valid JSON acknowledgement. Public telemetry images are pinned by digest. No operator Secret is mounted in API or collector pods, and the private CA signing key is never sent to Kubernetes.

Kibana uses the observability CA and the same operator account described above. No telemetry ingress or public NodePort is created. For Prometheus, forward `service/prometheus` port 9090 through the authenticated Kubernetes connection. Operator tools preserve the global kubeconfig and pass the intended context explicitly.

Fluent Bit runs once per node, reads only the selected application namespace's API/web/media-proxy/gateway log files, and stores tail offsets and bounded chunks under `/var/lib/peer-pulse-observability`. The collector mounts node logs read-only, drops Linux capabilities, and receives no Kubernetes API token. A cluster that prohibits host-log mounts needs an explicit operator policy for this collector. It does not mount the Docker socket. Other telemetry services run without root or service-account credentials.

Prometheus discovers every ready API pod and NGINX Gateway Fabric data-plane pod through private headless metrics services, and every Fluent Bit agent through DNS. Set `application.gatewayMetrics: false` in observability values when the application gateway is disabled. Network policies permit only the required cross-namespace export and scraping paths. StatefulSet claims are retained on release removal; Kind node-local claims and collector state are lost when that Kind cluster is deleted. Application data remains in its own PostgreSQL/Redis namespace and is covered by the separate database backup procedure.

The required cluster acceptance installs this chart after the normal tenant/media workflows. It sends a real public request through the HTTPS gateway, checks its node stdout event and parented database/request spans in Elasticsearch, and requires successful metrics scraping from both API replicas. This acceptance remains the merge gate; chart linting alone does not establish runtime correctness.
