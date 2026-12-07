# End-to-end tests

Playwright tests against the whole stack: the built backend on a fresh database, the built frontend served by
`vite preview` and the built landing served by `astro preview`, exactly as a browser sees them.

| Folder                          | Project                                       | What it covers                                                         |
| ------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| `tests/api/<module>.spec.ts`    | `desktop`                                     | HTTP against the backend, one file per module: policies, rules, states |
| `tests/ui/<flow>.spec.ts`       | `desktop`, `phone` (`@mobile`)                | the browser against the app, one test per critical flow                |
| `tests/landing/landing.spec.ts` | `landing` (1440 px), `landing-phone` (375 px) | the public page (LD-48)                                                |
| `tests/*.spec.ts`               | `desktop`, `phone` (`@mobile`)                | the first UI flows, written before the folders                         |

UI flows:

| Spec                            | Flow                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth.spec.ts`                  | Sign-in returns to the page asked for (desktop and phone) · a wrong password · sign-out                                                               |
| `sign-up.spec.ts`               | A new company waits for approval, a platform admin approves it, the owner gets in                                                                     |
| `employees.spec.ts`             | An owner adds an employee, who signs in with the one-time password                                                                                    |
| `time-off.spec.ts`              | An employee asks for days off, the responsible admin approves, the employee sees it                                                                   |
| `reviews.spec.ts`               | An admin records a completed review with a new salary                                                                                                 |
| `billing.spec.ts`               | Starter locks paid features · upgrade through checkout · scheduled downgrade · keep the plan                                                          |
| `access.spec.ts`                | Another company's record answers like a missing one · an employee sees only their sections                                                            |
| `ui/time-off-decisions.spec.ts` | Reject with a reason, the employee reads it (also phone) · an employee cancels their request · the calendar opens a request in place and approves it  |
| `ui/employee-lifecycle.spec.ts` | Terminate, sign-in refused, cancel the termination · reset a password, the one-time password signs in · find a person in the list (also phone)        |
| `ui/review-changes.spec.ts`     | Complete a review with a raise, delete it through its confirmation                                                                                    |
| `ui/settings.spec.ts`           | Sign out of other sessions · holidays add / rename / remove · a department and a position · rename the company                                        |
| `ui/shell.spec.ts`              | The bell's unread decision, mark all read · the command menu opens a page and a person · Insights on Business                                         |
| `ui/task-board.spec.ts`         | Drag a task (mouse, keyboard), open it from the bell, move it to Done · a notice and back keep the filter · quick add · delete · filters (also phone) |

Landing (`tests/landing/landing.spec.ts`, at both widths): one `<h1>`, parseable JSON-LD, nav anchors resolve to
sections, every call to action's `href`, the FAQ equals the content and opens by keyboard, no horizontal scroll, no
`style` attributes, every heading fully shown once scrolled to, copy buttons fill the clipboard, the phone dock
(`@phone`, phone width only) and zero console errors under the production CSP (read from `landing/deploy/nginx.conf`,
added to the page's response with `page.route`). Expected values are imported from `landing/src/content/`; the
`landing-content.d.ts` next to the spec resolves the landing's `@/` alias, which only its own tsconfig knows.

Every irreversible step is tested through its review step: the consequence is named and the safe button (Cancel,
Keep it) has focus first. A test that shows a product bug stays as `test.fixme` with the bug in its doc comment.

## Run

```bash
cd e2e
npm ci
npm run browsers   # once: Chromium for Playwright
npm test           # builds the three packages, rebuilds the e2e database, runs every spec
npm test -- tests/ui/settings.spec.ts             # only the files in play
npm test -- tests/landing --project=landing       # the landing at one width
E2E_SKIP_BUILD=1 npm test -- tests/ui             # reuse the last builds (only when nothing outside e2e/ changed)
npm run test:ui    # Playwright's UI mode
npm run report     # the last HTML report
```

Locally the database is `workus_e2e` on the server and with the credentials from `backend/.env`; create it once:

```bash
createdb -O workus workus_e2e
```

Each run wipes and reseeds it, so it never touches your development data. Sign-up is rate-limited to three
companies an hour per network; every spec file resets the limiter budgets in `beforeAll` (`resetRateLimits()`).

| Variable            | Default      | Meaning                                                                               |
| ------------------- | ------------ | ------------------------------------------------------------------------------------- |
| `E2E_SKIP_BUILD`    | unset        | `1` skips `npm run build` in backend, frontend and landing and serves the last builds |
| `E2E_API_PORT`      | `3100`       | the backend                                                                           |
| `E2E_WEB_PORT`      | `4173`       | the frontend (`vite preview`, proxies `/api` to the backend)                          |
| `E2E_LANDING_PORT`  | `4321`       | the landing (`astro preview --ignore-lock`, so a running preview never blocks it)     |
| `E2E_DATABASE_NAME` | `workus_e2e` | the database the run wipes, migrates and seeds                                        |

Two runs side by side need their own ports and database, e.g.
`E2E_API_PORT=3200 E2E_WEB_PORT=4200 E2E_LANDING_PORT=4320 E2E_DATABASE_NAME=workus_e2e_b npm test`.

## Structure

```
config/stack.ts        ports, URLs, database, the backend's environment for the run
setup/reset-database.ts wipe → migrate → seed (runs before the backend starts)
support/               accounts, unique people, UTC dates, an API session and an HTTP client for arranging data,
                       fixtures, the database helper (`db.ts`), UI arrangements (`ui-helpers.ts`)
pages/                 page objects — every selector lives here, by role and accessible name
tests/api/             one spec per backend module, through the HTTP client (`httpAs`, `visitor`)
tests/ui/              one test per critical flow, steps named after what the user does
tests/landing/         the landing page against `astro preview`
tests/*.spec.ts        the first UI flows
```

- Arrange through the API (`apiAs(account).hire(…)`), act and assert through the UI.
- Each actor gets its own browser context (`signInAs(account)`), so flows between people run side by side.
- UI tests sign out at the end; animated pages are driven by keyboard or after an instant scroll, and waits are on roles,
  never on time (LD-49, E2E-20).
- Selectors are roles and accessible names — a broken label fails a test, as it would fail a screen-reader user.
- Every test creates its own people and companies with unique names; nothing depends on test order.

CI runs the suite in two parallel jobs after the lint, backend and frontend jobs, each with its own PostgreSQL service:
`e2e (api)` runs `tests/api`, `e2e (ui)` the UI flows and the landing. The `e2e` job merges their blob reports into one
HTML report (the `playwright-report` artifact) and prints a summary (`scripts/ci-report.ts`) to its log and the run's
summary page; a failed suite also uploads its traces, screenshots and videos as `test-results-<suite>`.
