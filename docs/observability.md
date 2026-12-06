# Self-hosted observability

The optional Compose profile adds Fluent Bit 5.2.1, Logstash/Elasticsearch Basic/Kibana 9.5.7 and Prometheus 3.13.6 LTS to the application stack. It uses no paid APIs or hosted telemetry service. Container acceptance is required before this milestone is merged; Kubernetes packaging remains part of the milestone.

```sh
npm run observability:up
npm run observability:logs
npm run observability:down
```

`up` provisions private credentials and certificates under `.local/observability`, then starts the application and observability services together. Repeated configuration preserves passwords and CA trust. `down` preserves persistent volumes. The one-time certificate staging container copies each service's own key into its private volume with the service UID; API and collectors receive only the credentials and CA they need. The application never receives Elasticsearch operator credentials.

Kibana is at `https://localhost:5601`, Elasticsearch at `https://localhost:9200` and Prometheus at `http://localhost:9090`. All host bindings are loopback-only. Trust `.local/observability/ca.crt` in the operator browser for Kibana; configuration changes no system trust store. Use the `pulse_observer` account and its `observerPassword` from the private state file to open the **PeerPulse operations** dashboard. This is operator access across institutions; academic users do not receive Kibana access. Elasticsearch Basic index privileges and Kibana read access are used without paid document-level security.

Treat the state file, service keys, generated environment file, token and telemetry volumes as private operational data. CA trust lasts ten years; service certificates last one year. Renew deliberately before expiry and retain the original CA where browser trust must survive. Back up credentials and the CA key in a protected location. Never commit them or paste them into an issue.

## Logs and correlation

API, frontend and media-proxy stdout flows through Docker's asynchronous Fluentd logging driver into Fluent Bit, then through authenticated HTTPS to Logstash and Elasticsearch. Docker's nonblocking buffer, the driver's record buffer, the process stdout queue, Fluent Bit's filesystem buffer and Logstash's persistent queue are all bounded. A prolonged collector outage can drop telemetry; it must not prevent an application operation. Docker also maintains a bounded local log cache for diagnostics.

The shared process logger bounds its queue to 256 KiB and records to 64 KiB. Request logs carry a trace ID, span ID and operation ID. Failures add a unique error ID and a stable fingerprint without raw error messages. Private keys such as cookies, passwords, tokens and feedback are redacted at source. The ingestion filter independently accepts known service names and a fixed set of operational fields, dropping arbitrary messages, HTTP headers and private payload fields. Unstructured input is discarded. These operational logs complement the authoritative database audit/outbox records; telemetry is not an audit ledger.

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

## Storage and failure behavior

Elasticsearch uses separate log and trace write aliases, explicit mappings, one shard and zero replicas. Index lifecycle management rolls at one day or a 256 MiB primary shard and deletes rolled indices after seven days. Retention is approximate: rollover and background lifecycle scheduling affect the exact deletion time. It does not remove academic database records. Logstash has a 64 MiB persistent queue, and Fluent Bit has a 64 MiB filesystem output buffer. Prometheus keeps at most fifteen days or 1 GB of time-series blocks, with additional head/WAL overhead.

This local profile has one instance of each telemetry datastore, no storage redundancy and no claim of high availability. Elasticsearch disables mmap to avoid requiring a host sysctl change. Small JVM heaps and resource limits suit local evaluation; load measurements must identify the actual machine and configuration. Monitor disk space: index lifecycle retention bounds age and rollover size, not total disk consumption under arbitrary ingestion volume. ES disk watermarks can stop writes, after which bounded queues eventually drop telemetry.

Vendor telemetry, Kibana news, Elastic Maps downloads, Fleet online package fetching and Elasticsearch GeoIP downloading are disabled in the supplied configuration. Bootstrap uses the free Basic license and least-privilege ingest/read roles. No application API depends on Kibana, Prometheus or Elasticsearch availability.

`npm run observability:verify` creates a uniquely named disposable acceptance project. It tests real stdout ingestion, OTLP correlation, credential-query exclusion, writer/read-only role boundaries, dashboard availability, Basic licensing, configured retention and authenticated Prometheus scraping. Only that project's volumes are removed on completion; developer volumes are preserved.
