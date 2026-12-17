# Fieldwork

**Turn a description of your work into an inquiry page, then manage the replies on your own computer.** No Fieldwork account, subscription, credit card, AI model or API key is needed to start.

For example, a studio that builds booking systems for cafés can publish a project questionnaire, see who actually submitted it, prioritize requests and follow up. With optional live search it can also research cafés, without confusing a search match with a customer inquiry.

## Run it

Install [Node.js 24 LTS](https://nodejs.org/en/download) with npm. On Windows, macOS or Linux, open a terminal in the folder where you want the project:

```sh
git clone https://github.com/veki34715-create/Fieldwork.git
cd Fieldwork
npm ci
npm start
```

No Git? Choose **Code → Download ZIP** in GitHub, extract it, open a terminal in the folder containing `package.json`, then run just `npm ci` and `npm start`. The first install downloads dependencies. There is no separate build or database setup.

Open **[your workspace](http://127.0.0.1:4173/app)**. Leave the terminal running. To stop, press **Ctrl+C**; to return later, run `npm start` in the same folder. Want fictional sample data instead? Open the [isolated demo](http://127.0.0.1:4173/app?demo=1).

> **Use a trusted computer.** There is one workspace per database, not one per browser. Anyone able to use the local owner port can access that workspace, including a connected mailbox's Fieldwork controls. Never expose, proxy, tunnel or forward the owner port. [Share only the form listener](docs/INTAKE.md) if you need public inquiries.

## Get your first inquiry

1. In a new campaign, enter a business name and an offer, for example **“I design websites and booking systems for independent cafés in London.”** Optionally fill in the ideal customer and service area.
2. Select **Generate draft**. Edit the headline, services and questions, then choose **Publish page**. Publishing turns on the form, not internet hosting.
3. Use **View page** on the same computer. Submit a test request with an example address like `hello@example.test` and confirm permission to reply. Use a different address for each new test on the same form.
4. Open **Inbox** in the workspace. Review the score explanation, update the stage and add notes. You can export a CSV or delete the test inquiry. **Unpublish** stops new requests without removing previous ones.

A local link works only on the computer running Fieldwork. For an internet-facing form, see [Public inquiries](docs/INTAKE.md).

## What works without extra setup?

| Feature | What you need |
| --- | --- |
| Campaign editor, template drafting, form preview and local submissions | The quickstart above |
| Inbox, priority reasons, stages, private notes and CSV export | A submitted inquiry, or the demo |
| Demo prospects and sample inquiries | The demo, which expires after 30 minutes |
| AI-assisted copy | An optional [local model](#local-ai) |
| Live business research | Your own [Brave Search API key](#live-discovery) |
| Read labeled replies, suggest drafts and send each approved reply | Your own [Google OAuth setup and Gmail permission](docs/GMAIL.md) |
| Collect inquiries online | Your own [domain and HTTPS reverse proxy](docs/INTAKE.md) |

Fieldwork itself has no paid tiers. Independent services, hosting and compute may have costs or limits. No shared credentials are included.

### Optional settings

Copy `.env.example` to `.env` in the project root (PowerShell: `Copy-Item .env.example .env`; macOS/Linux: `cp .env.example .env`). Uncomment only the settings you need, fill in your own values and restart with `npm start`. Never commit or share the resulting file.

### Local AI

Install [Ollama](https://ollama.com/download) and start it. As a small example, download a [local model](https://ollama.com/library/qwen2.5:0.5b) with `ollama pull qwen2.5:0.5b`. Set:

```dotenv
FIELDWORK_AI_MODEL=qwen2.5:0.5b
FIELDWORK_AI_URL=http://127.0.0.1:11434
```

For a compatible local [llama.cpp server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server), set `FIELDWORK_AI_API=openai`, the server's model ID and its loopback origin **without** `/v1`. Campaign generation needs structured JSON output. If the local model is unavailable, times out or returns an unusable answer, Fieldwork labels the draft as a template. Review the text before publishing.

The local model receives the business brief. Gmail drafting is a separate opt-in setting. Use a downloaded model and check your runtime's privacy settings: a loopback URL alone cannot guarantee that another program processes requests locally.

### Live discovery

Set `BRAVE_SEARCH_API_KEY` from the [Brave Search API dashboard](https://api-dashboard.search.brave.com/). Save a campaign, then choose **Discover → Find prospects**. Search by customer type and location (e.g. “independent cafés” and “London”), not your own trade. Use public criteria only: the search provider receives the queries.

With an environment key, each run can make up to five requests and show up to 30 matching sites. The default local budget is 20 runs per UTC day. Set `FIELDWORK_SEARCH_DAILY_LIMIT=0` to disable live search. Check provider-side spending limits too. [How ranking, filtering and provider terms work](docs/RESEARCH.md).

Results are transient, not saved to the Inbox. A matching site is **not** evidence of purchase intent or permission to email. Fieldwork searches Brave’s public index; it cannot search the entire web and never fetches result URLs on your behalf. The separate Inbox score reflects form answers, not a probability of conversion.

### AI prospect outreach

In **Discover → API keys**, enter a [Brave Search API key](https://api-dashboard.search.brave.com/), an [Anthropic Claude API key](https://console.anthropic.com/) and an exact Claude model ID enabled for that key. The keys are write-only in the UI and kept in local server memory for this browser session for up to eight hours. They are cleared when the server restarts, when you exit the workspace session, or when you choose **Clear keys**. With a Brave key entered in the UI, each run can use a second results page when the provider indicates there is more to read, up to 10 requests total (up to 200 provider requests per day at the default run cap). Provider usage may incur charges.

1. Save your campaign and choose **Find prospects**. With Claude configured, Fieldwork asks it to rank the top twelve results using your saved criteria and public excerpts (one optional model request). If ranking fails, it keeps the original keyword order. Open a company and verify its source. A published generic business inbox may be suggested if it appears directly in a search excerpt and matches the company domain. Addresses are never guessed.
2. Select **Write personalized draft** for that prospect. Claude receives your business name, saved offer, public company name, site and a short public excerpt with email addresses removed. Do not include private details in your offer. Verify the source and edit anything the model gets wrong.
3. Enter or verify a company-domain email address. Only continue if you have permission to contact that recipient and have checked any applicable rules. Connect Gmail using [the Gmail guide](docs/GMAIL.md).
4. **Review & send** shows the exact sender, recipient, subject and message. **Approve & send** is a separate action that sends only that email. The app does not send batches, schedule follow-ups or retry on an uncertain result.

New outreach is limited to five attempted sends per workspace in any 24 hours, with at most one attempt per recipient as recorded in the local database under the current Gmail encryption key. The database stores a keyed digest of the address and delivery state, not the new outreach body; Gmail stores the sent message. Check Gmail Sent before acting on an uncertain result. Search and an AI-generated draft do not grant permission to email. No live Gmail or search traffic is used in the test suite.

### Gmail

Follow the [Gmail setup guide](docs/GMAIL.md). A connected mailbox can check recent labeled replies from existing opt-in inquiries and suggest responses. Choose **Save as Gmail draft** to leave a message unsent, or **Review & send → Approve & send** to approve one exact reply. Automatic checks never send.

## Data and upgrades

The default SQLite file is `.data/workspace.sqlite`. Back up the entire `.data` folder while the app is stopped; protect this copy, any CSV exports, and your secrets. Use one running instance per database. Store your Gmail encryption key securely, separate from the database backup.

- There are safety limits of 40 campaigns and 1,000 retained inquiries per workspace. Remove old records from the Inbox as needed. Plan retention and deletion before handling real data.
- **Upgrading from the account-based prototype?** Keep the old folder and database intact. Export inquiries from the old version and start this edition in a fresh folder. It does not import old accounts, Gmail connections or CSV files. It refuses to open a legacy database containing ordinary accounts as a login-free workspace.
- The legacy `PUBLIC_ORIGIN` and `FIELDWORK_MODE` settings are not supported. Start with the new `.env.example`.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| `node` or `npm` is missing, or SQLite fails to load | Run `node -v`. Install Node.js 24 LTS, reopen your terminal and repeat `npm ci` in the project folder. On Windows, try `npm.cmd` if PowerShell blocks `npm.ps1`. |
| The port is busy | Stop the previous instance or change `PORT` in `.env`, restart and open the new local address. Update the Google redirect URI too if applicable. |
| A customer can't open the link | A `127.0.0.1` link points to their own computer. Configure [public intake](docs/INTAKE.md), then copy the new link. |
| A test inquiry isn't in Inbox | Check that the campaign is published, the demo is off, and the email is new to that campaign. Select the matching campaign. |
| No live prospects or Gmail suggestions | Check the relevant setup guide, restart after editing `.env`, and verify the provider's permissions. The core workspace does not need these services. |

## Contribute

Run `npm test` after installing dependencies. See [testing](docs/QA.md), [contributing](CONTRIBUTING.md) and [security](SECURITY.md).

[MIT license](LICENSE) for Fieldwork code. Dependencies, model weights, search results and third-party services have their own licenses or terms.
