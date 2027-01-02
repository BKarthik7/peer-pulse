# PeerPulse

**Group presentations and peer feedback, in one place.**

PeerPulse helps teachers run classroom presentations. A teacher sets up teams and a feedback form, a student shares their work live, classmates give feedback, and the teacher sees the results.

## See it in action

The [23-second overview](docs/media/peer-pulse-overview.mp4) introduces the project. The [3-minute complete demo](docs/media/peer-pulse-complete-demo.mp4) follows a local institution from sign-in through two live team presentations, feedback, reports, an institution switch, and sign-out. A clearly labeled fresh replay then shows each student presenter beside a student viewer receiving their screen, followed by local Grafana, Prometheus, and ELK views. The role flow uses **10 simulated local accounts**; the operations captures come from a separate 56-student load run. Click any image below for the full-size capture.

<table>
<tr>
<td><a href="docs/media/peer-pulse-overview.mp4"><img src="docs/media/flows/12-project-created.png" width="250" alt="PeerPulse project page"></a><br><strong>Project overview video</strong></td>
<td><a href="docs/media/peer-pulse-complete-demo.mp4"><img src="docs/media/flows/33-first-student-presenter.jpg" width="250" alt="Student presenter sharing beside a student viewer receiving the screen"></a><br><strong>Complete multi-role demo video</strong></td>
<td><a href="docs/media/flows/01-institution-entry.png"><img src="docs/media/flows/01-institution-entry.png" width="250" alt="Institution selection page"></a><br><strong>Choose an institution</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/02-sso-sign-in.png"><img src="docs/media/flows/02-sso-sign-in.png" width="250" alt="Showcase Academy sign-in"></a><br><strong>Institution SSO sign-in</strong></td>
<td><a href="docs/media/flows/04-admin-roles.png"><img src="docs/media/flows/04-admin-roles.png" width="250" alt="Administrator people and access page"></a><br><strong>Administrator: roles and access</strong></td>
<td><a href="docs/media/flows/05-admin-member-created.png"><img src="docs/media/flows/05-admin-member-created.png" width="250" alt="Member added and audit activity"></a><br><strong>Administrator: add a member</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/08-lab-access.png"><img src="docs/media/flows/08-lab-access.png" width="250" alt="Lab instructor access page"></a><br><strong>Lab instructor workspace</strong></td>
<td><a href="docs/media/flows/10-roster-imported.png"><img src="docs/media/flows/10-roster-imported.png" width="250" alt="Nine students imported into a class"></a><br><strong>Import a student roster</strong></td>
<td><a href="docs/media/flows/11-teacher-assigned.png"><img src="docs/media/flows/11-teacher-assigned.png" width="250" alt="Teacher assigned to a class"></a><br><strong>Assign a teacher</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/12-project-created.png"><img src="docs/media/flows/12-project-created.png" width="250" alt="Teacher project page"></a><br><strong>Teacher: create a project</strong></td>
<td><a href="docs/media/flows/13-two-presenting-teams.png"><img src="docs/media/flows/13-two-presenting-teams.png" width="250" alt="Two presenting teams"></a><br><strong>Plan two presenting teams</strong></td>
<td><a href="docs/media/flows/14-student-team.png"><img src="docs/media/flows/14-student-team.png" width="250" alt="Student team membership"></a><br><strong>Student: join a team</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/15-rubric-published.png"><img src="docs/media/flows/15-rubric-published.png" width="250" alt="Published feedback rubric"></a><br><strong>Publish the feedback form</strong></td>
<td><a href="docs/media/flows/17-two-round-order.png"><img src="docs/media/flows/17-two-round-order.png" width="250" alt="Two rounds in presentation order"></a><br><strong>Queue both presentation rounds</strong></td>
<td><a href="docs/media/flows/18-ten-participants.png"><img src="docs/media/flows/18-ten-participants.png" width="250" alt="Ten participants in the lobby"></a><br><strong>10 simulated participants</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/20-first-team-screen-share.png"><img src="docs/media/flows/20-first-team-screen-share.png" width="250" alt="First team's screen share visible to a student"></a><br><strong>Team Atlas shares its screen</strong></td>
<td><a href="docs/media/flows/21-first-evaluation.png"><img src="docs/media/flows/21-first-evaluation.png" width="250" alt="Student evaluation form"></a><br><strong>Student submits feedback</strong></td>
<td><a href="docs/media/flows/23-first-results.png"><img src="docs/media/flows/23-first-results.png" width="250" alt="Teacher results and CSV download"></a><br><strong>Host reviews and exports results</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/24-next-team-cue.png"><img src="docs/media/flows/24-next-team-cue.png" width="250" alt="Next up Team Beacon"></a><br><strong>Team Beacon is next</strong></td>
<td><a href="docs/media/flows/27-second-team-screen-share.png"><img src="docs/media/flows/27-second-team-screen-share.png" width="250" alt="Second team's screen share visible to a student"></a><br><strong>Team Beacon shares its screen</strong></td>
<td><a href="docs/media/flows/28-second-results.png"><img src="docs/media/flows/28-second-results.png" width="250" alt="Second round results"></a><br><strong>Second round results</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/33-first-student-presenter.jpg"><img src="docs/media/flows/33-first-student-presenter.jpg" width="250" alt="First student presenter and viewer during a screen share"></a><br><strong>Student presenter: round one</strong></td>
<td><a href="docs/media/flows/34-second-student-presenter.jpg"><img src="docs/media/flows/34-second-student-presenter.jpg" width="250" alt="Second student presenter and viewer during a screen share"></a><br><strong>Student presenter: round two</strong></td>
<td><a href="docs/media/flows/30-southlab-separate-workspace.png"><img src="docs/media/flows/30-southlab-separate-workspace.png" width="250" alt="SouthLab workspace"></a><br><strong>Switch to SouthLab</strong></td>
</tr>
<tr>
<td><a href="docs/media/flows/31-cross-institution-denied.png"><img src="docs/media/flows/31-cross-institution-denied.png" width="250" alt="Showcase session not found in SouthLab"></a><br><strong>Expected isolation check</strong></td>
<td><a href="docs/media/flows/32-showcase-signed-out.png"><img src="docs/media/flows/32-showcase-signed-out.png" width="250" alt="Signed-out institution page"></a><br><strong>Sign out</strong></td>
<td></td>
</tr>
</table>

The red “session was not found” message in the isolation check is intentional: a Showcase Academy session cannot be opened from SouthLab. The full demo labels this check before sign-out.

### Operations during a live class

The captures below come from a five-minute local run with **56 simulated students** in seven classes, four teams per class, and two students per team. Two API replicas served **3,528 successful authenticated reads** with no failed reads in this run. Seven media rooms held 57 participants, including a host, and four teams presented in turn. This is a demonstration of the local setup, not a capacity guarantee. Open an image to inspect the full dashboard.

<table>
<tr>
<td><a href="docs/media/operations/01-grafana-fleet.png"><img src="docs/media/operations/01-grafana-fleet.png" width="250" alt="Grafana API fleet metrics for two replicas"></a><br><strong>API fleet: traffic, errors, latency, CPU, memory</strong></td>
<td><a href="docs/media/operations/02-grafana-instance.png"><img src="docs/media/operations/02-grafana-instance.png" width="250" alt="Grafana per-instance metrics"></a><br><strong>Compare API replicas</strong></td>
<td><a href="docs/media/operations/03-grafana-media-sso.png"><img src="docs/media/operations/03-grafana-media-sso.png" width="250" alt="Grafana media and sign-in metrics"></a><br><strong>Media rooms and sign-in</strong></td>
</tr>
<tr>
<td><a href="docs/media/operations/04-grafana-telemetry.png"><img src="docs/media/operations/04-grafana-telemetry.png" width="250" alt="Grafana telemetry pipelines"></a><br><strong>Telemetry pipeline</strong></td>
<td><a href="docs/media/operations/05-activity-session.png"><img src="docs/media/operations/05-activity-session.png" width="250" alt="Four teams queued in a live class"></a><br><strong>Four teams in presentation order</strong></td>
<td><a href="docs/media/operations/04-github-actions.png"><img src="docs/media/operations/04-github-actions.png" width="250" alt="GitHub Actions validation checks"></a><br><strong>CI validation</strong></td>
</tr>
<tr>
<td><a href="docs/media/operations/03-prometheus-targets.png"><img src="docs/media/operations/03-prometheus-targets.png" width="250" alt="Prometheus scrape targets"></a><br><strong>Prometheus service targets</strong></td>
<td><a href="docs/media/operations/06-kibana-operations.png"><img src="docs/media/operations/06-kibana-operations.png" width="250" alt="Kibana correlated API events and summary metrics"></a><br><strong>ELK logs and traces</strong></td>
<td><a href="docs/media/operations/07-kibana-log-search.png"><img src="docs/media/operations/07-kibana-log-search.png" width="250" alt="Kibana Discover with a clearly labeled simulated diagnostic message, source file and line"></a><br><strong>Find a message and source line</strong></td>
</tr>
</table>

The dashboards show p50, p95, and p99 response latency and latency buckets. The [load summary](docs/media/operations/load-summary.json) records the measured run. The [observability guide](docs/observability.md) explains the local Prometheus, Grafana, and ELK setup.

## Institutions and roles

PeerPulse is **multi-tenant**: each institution has its own people, classes, projects, sessions, and feedback. A person can belong to more than one institution and have a different role in each. Signing in to one institution does not grant access to another institution's work.

| Role | What they can do |
| --- | --- |
| **Administrator** | Manage institution settings, members, roles, and all classes and sessions in that institution. |
| **Lab instructor** | Manage classes, rosters, and teacher assignments; host sessions and review results across the institution. |
| **Teacher** | Manage their assigned classes, teams, rubrics, and sessions; review their results. |
| **Student (peer)** | Join classes and sessions they can access, present when permitted, and give feedback when eligible. |

These checks also apply to live media: being able to watch a session does not automatically allow someone to share a screen or use a microphone.

## What a session looks like

1. **Prepare:** A teacher creates a class, adds students, forms teams, and chooses what classmates should evaluate.
2. **Present:** The teacher starts a session. The presenting team shares its screen; everyone else can watch.
3. **Give feedback:** Eligible classmates score the presentation and can leave written comments. A team cannot evaluate its own presentation.
4. **Review:** The teacher sees participation and scores, reads the private feedback, and can download a report.

The scoring form is saved with each presentation, so changing it later does not alter earlier results.

## Why I built it

Running a presentation involves more than a video call. Teachers need to organize teams, decide who can present, collect comparable feedback, and keep results private. PeerPulse connects those steps in one workflow.

I paid particular attention to what happens when a connection drops or access changes. A returning student sees the current session state. Screen sharing starts only when the presenter clicks the button and grants browser permission. Signing out ends access to protected pages and live sessions.

## Try it locally

You need **Docker Engine with Compose, Node.js 24, and npm**. The first run downloads and builds the services.

```sh
git clone https://github.com/BKarthik7/peer-pulse.git
cd peer-pulse
npm ci
npm run stack:up
```

Open **http://localhost:5173**, enter `northlab`, and sign in with a demo account from `.local/stack/accounts.txt`. That file is created locally and contains the demo passwords. Use a second browser profile to sign in as another student and watch a screen share. The `southlab` institution lets you see that people and classes are kept separate.

Run `npm run stack:down` when finished. It stops the services and keeps your local data.

## For technical readers

The browser app uses **React**. A **NestJS** API handles roles, sessions, feedback, and access checks. **PostgreSQL** stores the records, **Redis** carries live updates, **Keycloak** handles sign-in, and **LiveKit** carries screen and camera media. The project can run with Docker Compose or the supplied Helm charts. The optional monitoring setup uses self-hosted logs, traces, and metrics. No paid API is required.

The server keeps the important session state in the database, so API processes can restart or run in multiple pods. Institution boundaries are checked in both the application and database. Media publishing needs a separate, short-lived permission; joining a session alone does not allow someone to broadcast.

The [architecture notes](docs/architecture.md), [technical reference](docs/technical-reference.md), [Kubernetes guide](docs/kubernetes.md), and [observability guide](docs/observability.md) explain these choices in detail. The source is organized under [`apps/web`](apps/web), [`apps/api`](apps/api), and [`packages`](packages).

## Current status

This is a personal project and a working evaluation build. Automated checks cover the main classroom workflow in real browsers, including sign-in, screen sharing between separate browsers, feedback, reports, sign-out, and separation between institutions. The [CI workflow](.github/workflows/ci.yml) also checks the Docker and Kubernetes setups.

A test with **500 authenticated attendees** passed for live session updates. A separate test with **500 attendees and 12 people publishing video or screen media** did **not** meet its quality target. The [capacity report](docs/capacity.md) records the measurements and the remaining work. PeerPulse is not presented as a proven production service for a 500-person video room.
