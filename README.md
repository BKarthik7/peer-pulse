# PeerPulse

A fresh implementation of a platform for team presentations and peer evaluation.

## Branches

| Branch | Purpose |
| --- | --- |
| `main` | New implementation |
| `team-sync` | Original team-sync-presenter-view project and history |
| `peer-pulse-v1` | Original peer-pulse-presentation-v1 project and history |
| `peer-pulse-v2` | Original peer-pulse-presentation-v2 project and history |

## Development plan

1. Preserve and verify the three original projects on their branches.
2. Review their presentation, team management, and evaluation workflows to define the first release.
3. Build and test the new application on `main`.

The implementation follows the [architecture and delivery decisions](docs/architecture.md).

The self-hosted stack comprises React, NestJS, PostgreSQL, Redis, Keycloak, LiveKit, Kubernetes, NGINX Gateway Fabric, and Elasticsearch, Logstash, and Kibana using free features. Each implementation goal has an issue, branch, focused commits, validation, a pull request, and a merge into main.
