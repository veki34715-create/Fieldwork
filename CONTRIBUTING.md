# Contributing to Fieldwork

Small, focused changes are welcome. Explain the problem, who it affects and what the user sees before and after the change. Use [private security reporting](SECURITY.md) for security issues.

## Local setup

Fork and clone the repository. Use Node.js 24 LTS and npm from the project root:

```sh
npm ci
npm test
npm start
```

Open [the workspace](http://127.0.0.1:4173/app). Use synthetic data. For an isolated, temporary demo instead, stop that process and run `npm run dev`. The development preview does not use a real workspace or live provider credentials. See [QA](docs/QA.md) for browser checks and [intake](docs/INTAKE.md) for a local second-port test.

## Structure

- `public/`: landing page, writer, discovery, inbox, Gmail and visitor form. Keep scripts and styles local. No browser build step.
- `server/index.mjs`: listener boundaries and startup. `server/api.mjs`: validation, sessions, routing and response shapes. `server/store.mjs`: SQLite persistence.
- `server/assist.mjs`, `discovery.mjs`, `score.mjs` and `gmail.mjs`: local generation, business search, prioritization and mail.
- `test/`: deterministic tests and isolated simulated provider responses.

## Before opening a pull request

1. Preserve the account-free core and keep secrets and provider access on the server. No real email, external search, model download or cloud account should be needed to run the core tests.
2. Keep the forms listener separate from owner APIs. Never add automatic sending, turn prospect matches into consent, or allow inbound text to authorize an action.
3. Add a regression test for behavior changes. For UI work, try keyboard, phone and desktop layouts. Include screenshots only with synthetic data.
4. Update docs and the lockfile where applicable. Review `git diff --cached` for secrets, unrelated edits and generated files. Never commit your SQLite data, settings or exports.
5. In your pull request, list the checks you ran and anything you couldn't verify.

By contributing, you agree to license your contributions under the project's [MIT license](LICENSE).
