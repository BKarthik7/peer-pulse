# Frontend completion plan

PeerPulse serves three jobs: staff prepare classes and presentation sessions, presenters share their work, and peers submit feedback. The interface should make the next useful action clear for each role. A tenant is always visible in the header; changing tenants starts a separate sign-in path.

## Visual direction

The product should feel like a calm academic workspace, with the live presentation as its visual center. Use a cool canvas (`#f4f7f8`), white working surfaces (`#ffffff`), ink (`#193342`), secondary text (`#526875`), teal actions (`#12666a`), and a restrained amber warning (`#986020`). Use Noto Sans where available, then Arial and system sans. Body text stays readable at 15 px; titles use a compact scale. Sentence case, clear labels, and left alignment are the default. A border or tint denotes a real grouping or state, not decoration.

Desktop structure:

```text
brand | institution                              account | sign out
classes | people and access
-------------------------------------------------------------
page title + state or main action
main task / list or live stage        contextual controls
```

On a phone, the account moves below the brand, navigation remains visible, and the main content becomes one column. The screen stage keeps its 16:9 ratio. Important controls stay near the item they affect.

The first draft used a warm cream background, tracked uppercase labels above most headings, arrows on action text, and identical rounded cards for unrelated content. Those cues do not explain class work or role boundaries. The revised system uses hierarchy, labels, and spacing to distinguish navigation, work, and live state.

## Page work

| Area | Primary job | Required review |
| --- | --- | --- |
| Welcome and institution entry | Enter an institution address and understand what happens next | Unknown institution, missing address, keyboard submit, narrow viewport |
| Sign-in and sign-out | Enter the correct tenant and end both local and identity-provider sessions | Expired session, two tabs, repeated sign-in, direct link return |
| Class list and class detail | Find a class, then work with projects, roster, and teachers | Empty state by role, class creation, direct reload, browser history |
| Project detail | Manage sessions, teams, and rubric without losing context | Role access, empty sections, form failures, direct reload |
| People and access | Review members and change roles without mistakes | Last admin, suspended users, long names, paging, tenant isolation |
| Live session | See current phase, timer, shared stage, participants, and next host action | Presenter/peer/host views, disconnected state, screen permission, device failure |
| Evaluation and results | Submit once, see saved state, and export staff results | Deadline, missing rubric, retry, CSV download, private responses |

## Delivery sequence

1. Stabilize sign-out, direct routes, and query scope before reshaping pages (issues #69 and #71).
2. Keep the live workspace responsive during countdowns and stage updates (issue #73).
3. Establish shared typography, layout, navigation, controls, and mobile rules (issue #75).
4. Reshape class, project, and people screens around their primary tasks, with fewer repeated cards and clearer empty/error states.
5. Reshape the session around the shared stage, phase status, role-specific controls, queue, evaluation, and results. Keep screen-sharing state and recovery visible.
6. Audit each route in Chrome, Firefox, and WebKit where the local/CI environment permits; check a 390 px viewport, keyboard focus, browser history, tenant boundaries, and sign-out. Record actionable defects as focused issues.
7. Run typecheck, build, local Docker browser acceptance, and CI. Keep the measured media-capacity limit in issue #61 visible rather than claiming a higher capacity.

The app uses its self-hosted API, Keycloak, LiveKit, PostgreSQL, Redis, and optional local ELK stack. The frontend must not depend on a paid API or an external runtime service.

## First-release evaluation record

The work above was merged through focused PRs: sign-out and cross-tab session ending (#70), stable routes and tenant-scoped requests (#72), responsive session refresh (#74), visual foundation (#76), class/project/people screens (#78), institution address validation (#81), and stage-first live session layout (#82).

On 2026-12-14, the merged `main` build passed `npm run stack:up` and `node tests/stack-browser.mjs` locally. That browser workflow exercised real Keycloak sign-in and link return, self-hosted screen media, peer evaluation, staff CSV export, logout reentry denial, and tenant isolation. The frontend was also inspected in Chrome at desktop and 390 px widths across welcome, class, roster, project, teams, rubric, people, host session, peer session, and results views. PRs #78, #81, and #82 passed their full GitHub gates, including browser workflows in Chrome, Firefox, and WebKit, observability, and an isolated Helm deployment.

This remains an evaluation baseline. The 500-attendee/12-publisher media quality target did not pass; issue #61 and [the capacity report](capacity.md) retain the measurement and limit. No paid API or external runtime service is required by the application.
