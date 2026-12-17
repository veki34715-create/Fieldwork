# Fieldwork quality checks

## Core suite

Install [Node.js 24 LTS](https://nodejs.org/en/download) with npm. From the repository root:

```sh
npm ci
npm test
```

Dependency installation needs access to npm or a populated cache. The test suite itself uses loopback HTTP, temporary SQLite databases, synthetic inquiries and simulated provider responses. It does not need a Google account, search key or local model. Do not supply real credentials for test fixtures.

## Chromium smoke test

Keep optional browser tooling outside the application. In a POSIX shell:

```sh
QA_PREFIX="$(mktemp -d)"
npm install --prefix "$QA_PREFIX" --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
"$QA_PREFIX/node_modules/.bin/playwright-core" install chromium
FIELDWORK_BROWSER_PREFIX="$QA_PREFIX" npm run test:browser
```

In Windows PowerShell:

```powershell
$env:FIELDWORK_BROWSER_PREFIX = Join-Path $env:TEMP ("fieldwork-qa-" + [guid]::NewGuid())
npm.cmd install --prefix "$env:FIELDWORK_BROWSER_PREFIX" --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
& "$env:FIELDWORK_BROWSER_PREFIX\node_modules\.bin\playwright-core.cmd" install chromium
npm.cmd run test:browser
```

If a compatible Chromium is already installed, set `CHROMIUM_EXECUTABLE_PATH` to its executable and skip the browser install command. On a supported Linux serverless environment you can instead install `@sparticuz/chromium@158.0.1` alongside `playwright-core@1.66.0` in the same QA prefix. Optional `FIELDWORK_SCREENSHOT_DIR` writes screenshots; keep them outside the repository. Browser contexts should make no calls to live providers.

## Acceptance checks

| Area | Expected result |
| --- | --- |
| First use | Open the local workspace without login, create an editable draft and publish a form without external credentials. |
| Visitor page | Only a published page receives real inquiries. The project-first form validates contact details and permission to reply, then shows a receipt. |
| Scoring and pipeline | The owner can review explanatory scores, change status, add notes and export inquiries. Scores are not probabilities of conversion. |
| Data integrity | A duplicate is not an extra inquiry. Deleting an inquiry removes it from the inbox and export. Restarting keeps real data but a demo never becomes a real workspace. |
| Separation | The [forms listener](INTAKE.md) does not expose private routes, even with owner cookies. The owner listener rejects foreign hosts, origins and forwarded headers. The local workspace is shared across trusted local browsers, not isolated from them. |
| Gmail | Review, cancellation and scheduled inbox checks send nothing. A single explicit approval sends exactly the previewed text in the simulated thread. Stale, expired or reused approvals fail; an ambiguous response does not trigger a retry. |
| Accessibility | Keyboard users can skip navigation, advance form steps, correct mistakes and reach the confirmation. Main content fits mobile and desktop widths. |
| Resilience | Missing AI produces a labeled template. Missing live search configuration never substitutes demo prospects for real businesses. |

These are targeted regression checks and manual acceptance criteria, not a complete accessibility or security audit, production deployment, or certification of every browser, platform or service. Simulated Google and search responses do not verify a live mailbox, provider plan, model, domain or reverse proxy.

Local release check: 20 Node tests and 9 Chromium checks passed on Linux with Node.js 24.24.0 and Chromium 158.0.8127.0. This observation does not establish remote CI results, Windows or macOS compatibility, or live Gmail and Brave behavior.
