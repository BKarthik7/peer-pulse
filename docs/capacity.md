# Capacity measurements

The target is 500 total attendees, including at most 12 publishing connections and one screen owner. The configured connection limit does not establish usable capacity. A successful measurement must retain every expected connection and media track, report no subscriber errors, and keep the load generator's aggregate packet-loss estimate at or below 1%.

## Reproduce the isolated media test

Use Linux, Node.js 24, Chrome, and the checksum-verified LiveKit 1.13.11 server described in the README. Install the pinned LiveKit CLI, then run:

```sh
npm run capacity:tools
LIVEKIT_SERVER_BIN=/path/to/livekit-server npm run capacity:media
```

The installer verifies the official CLI 2.20.2 archive against its pinned SHA-256. The measurement creates a fresh SFU bound to loopback with temporary credentials; it does not connect to an existing application installation or a hosted service. The CLI uses an empty local configuration file and its embedded synthetic media. Results go into a new private `.local/capacity/<timestamp>-<id>/report.json`. Raw generator logs and failure diagnostics stay private and must not be published without review.

The default scenario has 12 publishers and 488 subscribers. One real Chrome participant publishes a fake camera, microphone, and animated 1280×720/10fps screen; the CLI supplies the other 11 camera/microphone publishers and all subscribers. Audio and video publisher counts refer to the same CLI participants. Cameras use H.264 simulcast and a 4×4 subscriber layout; the browser's screen uses a single H.264 layer capped at 2Mbps. The scene is synthetic and does not represent worst-case desktop content.

The generator ramps at 10 connections/second, then holds its clients for 60 seconds after connection setup. The harness checks actual SFU participant/publisher/track/screen counts during that steady period, independently of the CLI's exit code. It requires all 12,200 subscriber tracks: `(12 cameras + 12 microphones + 1 screen) × 488 subscribers`. The CLI's own expected-track denominator excludes the three browser tracks, so the harness calculates the correct total itself. A zero CLI exit code alone cannot pass the test.

The report records the machine, scenario, steady observations, packet loss, errors, and separate SFU/generator CPU, RSS, and file-descriptor samples. CPU 100% means one logical core. Go memory targets are soft GC targets, not container memory limits: the default SFU target is 8GiB and each generator process has a 4GiB target. The harness also records SFU garbage-collection observations. It stops on a deadline, bounds its raw logs, and shuts down its own processes on cancellation. A subscribed track with no received packets fails the measurement, and all track rows must parse successfully.

`--generator-shards 5` distributes connections evenly across five independent CLI processes, retaining the same aggregate ramp. Packet loss is calculated from total dropped and received packets across those processes, rather than averaging their percentages. This isolates single-process generator limits. `--udp-batch-size 32` is an optional diagnostic of the pinned SFU's batching implementation; batching remains disabled by default and has not passed the target scenario.

For a smoke test or to reproduce a different resource target:

```sh
npm run capacity:media -- --attendees 20 --publishers 3 --seconds 10 --sfu-memory 2GiB
npm run capacity:media -- --attendees 500 --publishers 12 --seconds 60 --sfu-memory 2GiB
```

## Recorded observations

Local hardware: Intel Core i7-12850HX, 24 available logical CPUs, approximately 31GiB RAM, Linux 7.0.0-44, Node.js 24.23.0. SFU, generator, and Chrome share that machine.

| Scenario | Outcome | Received tracks | Aggregate loss | Notes |
| --- | --- | --- | --- | --- |
| 20 attendees, 3 publishers, one screen, 10 steady seconds, 2GiB SFU target | Passed smoke test | 119/119 | 0% | No subscriber errors. |
| 500 attendees, 12 publishers, one screen, 60 steady seconds, 2GiB SFU target | Failed quality threshold | 12,200/12,200 | 39.591% | All 500 connected; no steady presence failures or subscriber errors. SFU peak CPU 1,900.8%, RSS 2,513.8MiB; generator peak CPU 608.6%, RSS 3,445.7MiB. |
| 500 attendees, 12 publishers, one screen, 60 steady seconds, 8GiB SFU target | Failed quality threshold | 12,200/12,200 | 45.864% | Extra memory reduced mean SFU CPU from 1,374.7% to 485.1%; it did not fix reported loss. |
| 100 attendees, 12 publishers, one screen, 20 steady seconds, 8GiB SFU target | Failed quality threshold | 2,200/2,200 | 3.583% | Fewer connections improved loss, but the threshold still failed. |
| 500 attendees, 1 publisher, one screen, 20 steady seconds, 8GiB SFU target | Passed this short diagnostic | 1,497/1,497 | 0% | No subscriber errors or steady presence failures. This does not certify the 12-publisher scenario. |
| 500 attendees, 12 publishers, one screen, 60 steady seconds, 8GiB SFU target, five generator processes | Failed quality threshold | 12,200/12,200 | 42.6584% | Fourteen subscribed tracks delivered no packets. Splitting the generator did not resolve the failure. |

Failed runs are retained as failed results. Their connection and track counts are not usable-capacity claims. The controlled cases distinguish connection scale from simultaneous media fanout, but do not yet establish whether the limiting factor is the SFU, the single-process generator, or their combination on the same host.

## GitHub runner cross-check

The opt-in `Media stress measurement` GitHub Actions workflow repeats the 100/12 and 500/12 scenarios on a standard free runner for this public repository. Run it manually from the Actions tab. It records quality failures as failed *measurements* while keeping the workflow successful when the measurement and sanitized artifact complete. Full raw logs and temporary API credentials are not uploaded. [GitHub's runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) lists the public Linux runner at four CPUs and 16GiB RAM.

[Run 48616260707](https://github.com/BKarthik7/peer-pulse/actions/runs/48616260707) used a Xeon Platinum 8573C with four available CPUs and approximately 15.6GiB RAM. One SFU, the CLI generator and Chrome shared that runner. The SFU had a 4GiB Go memory target, and the generator had a 4GiB target. Both used pinned LiveKit 1.13.11 and CLI 2.20.2, the same synthetic H.264 4×4 layout and one animated screen as the local test.

| Scenario | Result | Tracks | Estimated loss | Peak SFU / generator CPU | Peak SFU / generator RSS |
| --- | --- | --- | --- | --- | --- |
| 100 attendees, 12 publishers, 20 seconds | Passed | 2,200/2,200, none empty | 0% | 169.5% / 177.1% | 841MiB / 673MiB |
| 500 attendees, 12 publishers, 60 seconds | Failed quality threshold | 12,200/12,200, four empty | 33.23% | 273.4% / 239.7% | 3,741MiB / 3,704MiB |

The [100-attendee](benchmarks/media-github-100-2026-12-11.json) and [500-attendee](benchmarks/media-github-500-2026-12-11.json) sanitized reports include the run's hardware, counts, resource peaks and hashes of its private full reports. The 100/12 result improves on the local 100/12 diagnostic, but 500/12 fails on both machines. Runner size alone does not explain the full-scale failure. The CLI counts a dropped packet when its receiver-side sample builder drops it; that metric cannot distinguish transport loss, SFU forwarding delay and generator processing without independent RTP/RTCP or packet-capture evidence. The cause and a qualified 500/12 deployment profile remain open in [issue #61](https://github.com/BKarthik7/peer-pulse/issues/61).

[Sanitized measurement records](benchmarks/media-local-2026-12-07.json) contain the completed runs, hardware/resource summaries and hashes of the original private reports. Raw credentials, addresses, SDP and logs are excluded. The interrupted batching diagnostic has no completed report and is excluded from the measurement results.

## Reproduce authenticated control-plane traffic

Run the separate opt-in harness with the same Node.js, PostgreSQL test helper and Redis prerequisites as the native suite:

```sh
npm run capacity:control
CONTROL_ATTENDEES=20 CONTROL_SECONDS=5 npm run capacity:control
```

It starts two API instances sharing real PostgreSQL and Redis, creates fresh tenant-scoped fixture identities and enrollment, issues actual opaque login cookies and CSRF tokens, and connects distinct attendees over Socket.IO. It ramps at ten connections per second. During the requested thirty-second window, each client syncs every five seconds with a staggered start. Final client sleep completion can extend the observed steady phase by up to five seconds; both requested and observed durations are recorded. The real server also reauthorizes clients every five seconds. At 500 connections, an additional authenticated client must receive `SESSION_FULL`. Ten peer logins are then revoked through the normal logout endpoint; their connections must end while the others remain present. Cleanup removes only the harness's random fixture data.

The run fails on unexpected disconnects, invalid replies, sync timeouts, missing distinct participants, failed revocation, or sync p95 over the declared 1,000ms budget. Environment values are bounded: 2–500 attendees, 5–120 steady seconds and 1–20 new connections/second, with ramp plus steady time limited to 220 seconds. Reports use private directories under `.local/capacity/control-…/`; they contain timings, counts and machine/process resources, excluding cookies and identity data. CI runs the 20-client smoke case.

On the local hardware above, the 500-attendee run passed: all 500 distinct users remained connected, the 501st was rejected, all ten revoked logins disconnected, and no unexpected errors occurred. It recorded 3,001 successful syncs, p50 23.6ms, p95 584.4ms and maximum 712.6ms. Ramp time was 49.2 seconds; observed steady phase was 35.0 seconds for the requested thirty-second window. Join p95 was 301.6ms. The combined API/generator process peaked at 139.2% CPU and approximately 337MiB RSS. The 20-client smoke also passed, with sync p95 28.0ms. [Sanitized control-plane records](benchmarks/control-local-2026-12-10.json) retain both runs and original-report hashes.

These are two API instances inside one Node process, with the generator in that same process. They prove authenticated control traffic and shared-state boundaries for this scenario. They do not measure independent-pod CPU, 500 OIDC sign-ins, browser rendering, TLS routing, media, or a production load-balancer deployment. The successful control-plane result does not change the failed 500-attendee/12-publisher media result.

## First SFU transport cross-check

The native harness now scrapes the pinned SFU's private Prometheus endpoint during the run and stores aggregated numeric packet, retransmission, loss, NACK, PLI and node-drop counters. Raw node labels are discarded. A real 20/3 smoke run passed and retrieved counters without scrape errors. On the same i7-12850HX machine, [100/12 for 20 seconds](benchmarks/media-local-transport-100-2026-12-11.json) passed at 0.685% receiver-estimated loss and no empty tracks; [500/12 for 60 seconds](benchmarks/media-local-transport-500-2026-12-11.json) failed at 46.401% and 18 empty tracks. Both retained every expected participant and published track. The 500/12 SFU counters recorded 47.31 million initial outgoing packets, 3 outgoing retransmissions, 57 outgoing packets lost by the SFU's own counter, 68.89 million outgoing NACK indications, 1.11 million outgoing PLI indications and zero node packet drops. The SFU's loss counter and the generator's sample-builder drops measure different stages and cannot be subtracted to prove where packets disappeared. Feedback counts are a diagnostic signal, not a root-cause finding.

The 100/12 run passed here despite the earlier 3.583% local failure, so small-scenario quality varies across runs. The pinned [LiveKit metrics implementation](https://github.com/livekit/livekit/blob/v1.13.11/pkg/telemetry/prometheus/packets.go) defines these counters; the [pinned CLI receiver](https://github.com/livekit/livekit-cli/blob/v2.20.2/pkg/loadtester/loadtester.go) increments its dropped value from the sample-builder callback after reading RTP. Additional receiver evidence and profiling are needed before tuning the SFU or claiming 500/12 capacity.

## Independent browser receiver cross-check

The optional `--browser-subscriber` flag replaces one CLI subscriber with a subscribe-only Chrome participant, keeping the requested attendee count fixed. Every five seconds, the harness reads Chrome's inbound RTP `getStats()` counters for all subscribed tracks. This is a separate receiver implementation from the CLI sample builder; it shares the same host, SFU and loopback network. The private full report retains each sample, while the sanitized summary retains only aggregate numeric counters. A missing browser sample or subscribed track fails the measurement.

The [100/12 browser-receiver run](benchmarks/media-local-browser-100-2026-12-11.json) retained 100 participants and 25 published tracks, but failed the quality threshold: the CLI estimated 3.901% loss and Chrome's inbound RTP counters estimated 46.50% loss after all tracks appeared. This contrasts with the previous 100/12 run without a browser subscriber that passed at 0.685%. The extra browser receiver changes the load, and small-scenario results also varied before this change.

The [500/12 browser-receiver run](benchmarks/media-local-browser-500-2026-12-11.json) kept all 500 participants and 25 published tracks for 52 steady samples. The CLI received all 12,175 expected subscribed track records but reported 46.586% receiver-estimated packet loss and ten empty tracks, so the run failed. Chrome subscribed to all 25 tracks. From its first all-track sample to its final sample, its RTP counters increased by 23,682 received packets and 268,328 lost packets, or 91.89% estimated loss. Chrome decoded only 593 additional frames over that interval. SFU counters recorded 45.14 million initial outgoing packets and zero node packet drops. These counts cover different receiver populations and stages, so their percentages are not directly comparable. The Chrome result rules out a CLI-only reporting artifact for the browser-inclusive run; it does not identify whether the shared host's SFU, loopback transport or Chrome receiver was saturated.

## Host UDP socket cross-check

The harness now records before/after Linux `/proc/net/snmp` UDP counters. These are host-wide counts that can include unrelated processes, and they do not identify the process or socket that dropped a datagram. The [100/12 run](benchmarks/media-local-udp-100-2026-12-11.json) passed with 0% CLI-estimated loss, all 2,200 expected subscribed tracks and zero UDP receive or send buffer errors over approximately 2.17 million inbound datagrams. The [500/12 run](benchmarks/media-local-udp-500-2026-12-11.json) failed with 37.559% CLI-estimated loss, 22 empty tracks and all 12,200 subscribed track records. The host recorded 777 UDP receive-buffer errors and no send-buffer errors over approximately 12.65 million inbound datagrams. Kernel receive-buffer pressure exists in the failed run, but the 777 errors are far fewer than the CLI's 2.14 million sample-builder drops. These counters alone do not locate the dominant loss stage.

## Bounded camera quality experiment

The optional `--camera-quality low` profile makes the pinned CLI publish only its preencoded low simulcast layer and uses a 320×180, 10fps browser camera. The [pinned CLI source](https://github.com/livekit/livekit-cli/blob/v2.20.2/pkg/provider/embeds.go) shows that `high` publishes three layers and `low` one; its [4×4 layout](https://github.com/livekit/livekit-cli/blob/v2.20.2/pkg/loadtester/loadtester.go) already requests the low layer for each camera. This experiment primarily removes higher published layers, while leaving the 720p screen source, participant count, publishers, layout, ramp and duration unchanged. A 20/3 smoke run passed. The [500/12 low-camera run](benchmarks/media-local-low-camera-500-2026-12-11.json) still failed quality with 26.382% CLI-estimated loss, though all 12,200 subscribed tracks received packets and none were empty. It recorded 34.70 million SFU initial outgoing packets, 33.41 million NACK indications and 614 host UDP receive-buffer errors. The preceding high-camera 500/12 run recorded 45.37 million outgoing packets and 75.58 million NACK indications, but run-to-run variation prevents attributing the entire difference to the camera setting. Removing higher published layers alone is insufficient to qualify 500/12 on this shared host.

## Publisher-count boundary at 500 attendees

With the original high-camera profile, one screen and 60 steady seconds, the [four-publisher run](benchmarks/media-local-publishers-4-2026-12-11.json) failed quality at 14.123% CLI-estimated loss. All 500 participants, nine published tracks and 4,464 subscribed track records were present, and no track was empty. The [one-publisher run](benchmarks/media-local-publishers-1-2026-12-11.json) passed the same harness threshold at 0% estimated loss, with all 500 participants, three published tracks and 1,497 subscribed track records present for 54 steady samples. An earlier one-publisher run passed only a 20-second window. The full 60-second one-publisher result has not been repeated on another host or with real application authentication, so it is a local measurement, not a production capacity guarantee.

The host recorded 549 UDP receive-buffer errors in the failed four-publisher run and 308 in the passing one-publisher run. Because these are host-wide counts and the passing run still had errors, the counters cannot explain the threshold crossing by themselves. The observed boundary is between one and four simultaneous publishers for this exact synthetic all-subscriber workload; two and three publishers remain unmeasured. The desired 12-publisher case remains failed and [issue #61](https://github.com/BKarthik7/peer-pulse/issues/61) remains open.

## SFU CPU profile during failed fanout

The optional `--sfu-cpuprofile` flag enables LiveKit's local development pprof endpoint and captures a timed CPU profile during the steady window into the private `.local/capacity/` report directory. It is disabled by default. Development mode changes the server's diagnostic behavior, so profile-enabled runs are diagnostics, not capacity qualification. The sanitized report retains only the capture duration and byte count, not the raw profile.

The [500/12 profiled run](benchmarks/media-local-sfu-profile-500-2026-12-12.json) failed quality at 39.052% CLI-estimated loss with 15 empty tracks, while all 500 participants and 25 published tracks remained present. A 20-second SFU profile was captured during steady load (private profile SHA-256 `7ff49b54626358203dc1a6618106cd007851ec50161bb278465ff0ce48f6ecdd`). Go pprof attributed 36.08% of cumulative sampled CPU time to `DownTrack.WriteRTP`, which includes packet forwarding and output calls. The largest flat symbol was Linux `Syscall6` at 16.33%. Total samples represented 89.02 CPU-seconds over 20 wall-seconds, averaging about 4.45 cores during that profile window. The host recorded zero UDP receive or send buffer errors during this failed run, compared with nonzero host errors in other failed and passing runs. The CPU profile identifies forwarding and socket writes as major work; it does not prove they caused receiver loss. Generator processing, inter-host transport and queue behavior remain unprofiled.

## Limits of the media measurement

The optional `--socket-queues` diagnostic samples only the load generator's own UDP socket inodes during steady load. It reads Linux receive-queue bytes and cumulative socket drops every five seconds, then publishes aggregate peaks without addresses or ports. A zero sampled queue does not exclude a short burst between samples, and kernel socket drops do not count all receiver-side RTP or sample-builder losses. The 20-attendee smoke run passed with 342 generator UDP sockets, no queued bytes in two samples, no socket drops, and 0% CLI-estimated loss.

The [hosted 500/12 queue run](benchmarks/media-github-generator-queues-500-2026-12-12.json) kept all 500 participants and 12,200 subscribed track records, with no empty tracks, but failed at 31.962% CLI-estimated loss. Across 11 five-second generator snapshots, the largest sampled aggregate receive queue was 14.08MiB and the highest queued-socket count was 573; these peaks need not have occurred in the same sample. The largest individual sampled queue was 132,672 bytes. No sampled live generator socket reported drops, while host-wide UDP counters increased by 68,393 receive-buffer errors. Five-second snapshots can miss short-lived sockets and transient drops, and host-wide counters include the SFU and unrelated processes. The generator backlog demonstrates receive pressure during this failed run, but these counters cannot attribute the host errors or establish the dominant loss cause. The accompanying 100/12 run passed at 0% loss.

This tests SFU transport with administrative grants and synthetic media on one host. It does not measure 500 application sign-ins, tenant authorization requests, UI rendering, WAN conditions, TURN/TLS overhead, or end-to-end audio/video latency. Browser acceptance covers actual application authorization and screen playback separately. Packet loss here is the pinned generator's sample-builder estimate, rather than an independent packet capture.

The default local Helm SFU has a two-CPU/1GiB limit. Native host measurements do not certify that smaller deployment profile. A production capacity claim requires appropriate dedicated server/generator hardware, representative content and network conditions, and repeated steady runs. A room remains on one media node; adding API or SFU replicas alone does not distribute that room's media load.
