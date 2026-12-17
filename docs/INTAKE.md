# Share an inquiry page without sharing the workspace

A published form at `127.0.0.1` is useful for testing. It is not a link a customer can open on another computer. To receive online inquiries, Fieldwork can serve **only forms** on a second local port. Run one copy of Fieldwork with one SQLite database.

```text
Owner's browser ─────► 127.0.0.1:4173  workspace, inbox, settings, Gmail
                                      │
                                same database
                                      │
Visitor ─► HTTPS reverse proxy ─► 127.0.0.1:4174  published inquiry forms only
```

**Never proxy, share, forward or tunnel the owner port.** The workspace has no login or multi-user access controls. Use the owner browser directly on the trusted machine running Fieldwork. Do not bind either service to a public network address.

## Try it locally first

1. Copy `.env.example` to `.env`. Choose a free port different from the owner's. Set both variables:

   ```dotenv
   FIELDWORK_INTAKE_PORT=4174
   FIELDWORK_INTAKE_ORIGIN=http://127.0.0.1:4174
   ```

2. Restart with `npm start`. Open the private workspace at `http://127.0.0.1:4173/app`. Publish a campaign and copy its new form link. It should start with `http://127.0.0.1:4174/f/`.
3. In a separate browser window, visit that form and submit a synthetic inquiry. It should appear in the owner's Inbox. Check that `http://127.0.0.1:4174/app` and `http://127.0.0.1:4174/api/session` do **not** open the workspace or return owner data.

Two loopback ports do not make a local computer safe to share with strangers. Use a protected OS account on a trusted host. Local HTTP is only for local testing.

## Collect online inquiries

Use a dedicated hostname, not a path under another site. You need a machine that stays online, DNS, a TLS certificate and a reverse proxy on that same machine. Protect the host, storage, keys and backups before collecting real customer data.

1. Point a hostname you control at your HTTPS proxy. Replace `forms.example.org` with your hostname in both the proxy and `.env`:

   ```dotenv
   FIELDWORK_INTAKE_PORT=4174
   FIELDWORK_INTAKE_ORIGIN=https://forms.example.org
   ```

2. Restart Fieldwork. Configure the proxy to terminate TLS and route **only this forms hostname** to `http://127.0.0.1:4174`. Preserve the exact public `Host` (including any non-default public port), browser `Origin`, HTTP method and original path. No URL prefix, fallback route to the owner server or cross-origin script access is necessary. For example, inside an existing Nginx HTTPS server block for this hostname:

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:4174;
       proxy_set_header Host $http_host;
       proxy_set_header Cookie "";
       proxy_hide_header Set-Cookie;
       proxy_cache off;
   }
   ```

   This is a routing example, not a complete TLS or abuse-protection configuration. Reject unknown hosts at the edge. Restrict incoming traffic to the proxy, not the Node ports. Apply per-client rate, request-size and timeout limits at the edge. Fieldwork does not trust forwarded client IPs; requests through one proxy can share an application-level rate limit. Avoid logging form bodies and personal details.

3. Check from another device. Only published pages, their static assets and their read/submit endpoints should work. Do not share links until you verify that `/app`, `/api/session`, `/api/leads` and `/api/gmail` on the public host are unavailable. A failed host or origin check usually means the proxy or configured origin differs from the browser's URL. Fix the mismatch rather than removing the check.
4. Copy the HTTPS form link from the private workspace. Check the visitor-facing offer, provide your privacy information, and define a retention and deletion process. Permission to reply about an inquiry does not imply consent to unrelated marketing.

The second port serves `/f/:slug`, required form assets, `GET /api/public/forms/:slug` and `POST /api/public/forms/:slug/leads`. It is not a general application proxy. Public forms can receive spam and guessed or shared URLs can be opened by anyone. The form does not verify control of an email address.

To disable intake, remove the public proxy route, remove **both** intake settings and restart. To pause just one page, choose **Unpublish** in its editor. Recheck old links after changing a slug, domain or port.

See the [Nginx proxy module reference](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) and the [Fieldwork security guide](../SECURITY.md).
