# Connect Gmail to Fieldwork

Gmail is optional. Fieldwork itself needs no account. To use email features, configure a Google OAuth client you control and let Google authorize a mailbox. There is no shared OAuth app or preconfigured mailbox.

**Only connect Gmail on a trusted, single-user machine.** Anyone with local access to the workspace can use its connected-mail controls. The optional public intake listener does not serve Gmail endpoints.

## Configure Google

1. Create or choose a [Google Cloud project](https://console.cloud.google.com/) and enable the Gmail API.
2. In Google Auth Platform, set up consent, audience and data access. For an external app in testing, add the Gmail account you plan to use as a test user. Request both [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes): `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.compose`. Google grants broad read and compose permissions; the label and per-message limits below are enforced by Fieldwork, not by the scopes.
3. Create an [OAuth client of type Web application](https://developers.google.com/identity/protocols/oauth2/web-server). Add this exact authorized redirect URI for the default owner address:

   ```text
   http://127.0.0.1:4173/api/gmail/callback
   ```

   Use the same origin when opening Fieldwork. If you change the owner port, change it here too. Do **not** use the public forms domain. The callback is only on the private workspace.
4. In your terminal, generate a fresh encryption key:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

5. Copy `.env.example` to `.env` if you haven't already. Set `FIELDWORK_GMAIL_CLIENT_ID` and `FIELDWORK_GMAIL_CLIENT_SECRET` to the Google client values and `FIELDWORK_GMAIL_ENCRYPTION_KEY` to the 64 hexadecimal characters generated above. Protect these secrets; never put them in the browser, source control or an issue. Keep a separate secure backup of the encryption key. Restart with `npm start`.

## Connect and check replies

1. In your [local workspace](http://127.0.0.1:4173/app), open **Gmail → Connect Gmail**. Select the mailbox you use to answer inquiries and review the permissions. This is not available in the sample demo.
2. In Gmail, create a custom label named **Fieldwork**, or choose another custom label and save its exact name in the workspace. Apply it only to relevant conversations. You can set up your own Gmail filter to do this.
3. Select **Check now**. New connections start with scheduled checks off. If you enable them, the running server checks roughly every five minutes. Leave at least one minute between manual checks.
4. Review the excerpt, check the send address and edit the suggested reply. Choose one:
   - **Save as Gmail draft** writes an unsent draft in that thread. To send that saved copy, review it in Gmail. Fieldwork will not send it again.
   - **Review & send** shows the exact sender, recipient, subject and message. **Back to editing** returns without sending anything. **Approve & send** sends that one reply through Gmail. Approval is valid only for the specific preview and browser session, expires after five minutes, and cannot be reused.

Fieldwork rechecks the lead, label and latest thread message before sending. There is no bulk approval, automatic sending, CC, BCC or attachment option. Gmail confirming a send does not mean the recipient received or read it. If a save or send result is uncertain, check Gmail Drafts or Sent respectively; Fieldwork does not retry automatically. An in-flight send cannot be recalled by disconnecting.

## Which messages qualify?

Fieldwork checks up to 12 of the latest labeled inbox threads from the past seven days. It prepares a suggestion only for the newest message matching an existing, active, non-demo inquiry by sender address and received after that inquiry. Avoid labeling unrelated mail: checking eligibility can read thread metadata and snippets. Archived or won leads, outgoing mail, mailing lists, automatically submitted messages and mismatched Reply-To addresses are skipped. A matching address alone does not verify identity. Review the conversation and the recipient's wishes yourself.

- **Nothing appears:** Make sure the relevant incoming message is still in the Inbox, has the selected label and matches the inquiry email. A form submission by itself is not a Gmail thread. For a test, submit your form from a second address you control, then send a separate message from that address to the connected mailbox and label it.
- **Connection failed:** Check the exact redirect URI, test user and both Google permissions. Use the same browser and owner address throughout. If Google expires or revokes the grant, disconnect and reconnect.
- **Preview rejected:** Reopen the current thread. If the recipient or latest message changed, review what happened in Gmail before considering another reply.

## First introductions from Discover

The separate Discover composer supports one approved introduction at a time for company-domain business contacts you have permission to email. It cannot approve a batch or reply automatically. The same Google compose scope is used, with a different single-use preview, a five-attempt rolling daily cap and a persistent duplicate guard under the current encryption key. Uncertain sends require a manual check in Gmail Sent. See [AI prospect outreach](../README.md#ai-prospect-outreach).

## Privacy and release limits

The default reply uses a template. To use your configured loopback model for suggestions, set `FIELDWORK_GMAIL_LOCAL_AI=1`. This sends a service name and up to 500 characters of an email excerpt to that local runtime. Check the runtime's network behavior and your authority to process email first. AI output is untrusted; it cannot approve sending. Fieldwork does not use this content for model training or Brave Search.

Refresh credentials, stored reply excerpts and suggestions are encrypted at rest with the workspace-bound server key. The regular lead database is **not** encrypted as a whole. Suggestions expire after 30 days. **Disconnect Gmail** removes the local connection and suggestions and attempts provider revocation. If revocation cannot be confirmed, remove access in your Google account too. Drafts and sent mail already in Gmail stay there.

Both Gmail permissions are restricted. Google includes [sending](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send) under the compose grant. A publicly distributed source project is not itself a verified Google integration. Before giving other people access to a shared OAuth client, check [Google's Workspace user-data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), verification requirements, exceptions and any required security assessment. The included tests simulate Google; they do not prove compatibility with your mailbox or a live provider configuration.
