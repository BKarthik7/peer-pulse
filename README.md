# PeerPulse

**Group presentations and peer feedback, in one place.**

PeerPulse helps teachers run classroom presentations. A teacher sets up teams and a feedback form, a student shares their work live, classmates give feedback, and the teacher sees the results.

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
