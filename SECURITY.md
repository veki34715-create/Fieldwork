# Security and privacy

Fieldwork is a local, single-workspace app, not an authenticated team service. The owner browser and process run on a trusted host. An administrative session is created automatically, without a password. A local session cookie and browser request checks help separate browser flows; they cannot keep out other people or programs with local access.

## Keep the workspace private

- Never expose the owner listener (default `127.0.0.1:4173`) to the internet, a LAN, a tunnel, a reverse proxy or other users on an untrusted machine. A login-free app depends on a protected desktop and host. Do not run it in a shared development environment that forwards ports.
- To receive inquiries online, use the [separate intake listener](docs/INTAKE.md) behind HTTPS. Its route allowlist excludes the dashboard, private APIs, demo state and Gmail. It does not trust forwarded IP identity. Plan rate limiting and abuse controls at the proxy.
- Treat form input, email snippets, search results and model output as untrusted. A published form can be found by anyone with its link. A submitted email address is not proof of identity. Check the recipient, thread and request before sending; do not treat a search result as permission to contact someone.
- Only enable optional integrations you need. [Gmail](docs/GMAIL.md) grants broad mailbox permissions. The app restricts its use to labeled inquiries and requires a separate approval to send each reply, but cannot protect you if the local computer or OAuth credentials are compromised.
- Use current Node.js security updates and review dependency changes. Do not paste secrets into setup issues, public code, screenshots or URLs.

Research keys entered in the UI are never returned or written to disk. Protect the local browser and running process. Search results and AI output cannot call Gmail. Only a single-use, session-bound approval for the exact sender, company-domain recipient, subject and body can initiate a send. No automatic follow-ups or retries of ambiguous sends. The duplicate guard retains a keyed recipient digest and an attempt marker, not the outgoing body.

## Data handling

Keep `.env`, Google client secrets, provider tokens, database files and sidecars, logs, backups and exports private. Gmail credentials and stored reply proposals are encrypted at rest; campaign text, inquiry data, notes and CSV files are **not** encrypted by Fieldwork. Restrict filesystem permissions, encrypt your storage and secure backups separately. A database backup with its encryption key can expose mailbox credentials. On shared or lost devices, remove access in Google and rotate credentials from a trusted device.

Plan retention and provide privacy information before collecting real submissions. Delete inquiries you no longer need. Deleting a record in the app does not erase backups, previously downloaded exports or messages already in Gmail. When opening CSVs, treat all cells as untrusted data and disable automatic formula interpretation.

## Report a security issue

Do not post sensitive details in public issues. If GitHub shows **Security → Report a vulnerability** on the repository, use that private channel. Otherwise, request a private reporting channel in an issue without disclosing any vulnerability details or personal data. Include version, affected component, impact and a minimal reproduction using synthetic data only in the private report.

If the workspace was accidentally exposed, take it offline first, remove any port forwarding, review access and provider activity, revoke Gmail access and rotate exposed keys. Inspect which records were accessible and follow your incident-response obligations before bringing it back online.
