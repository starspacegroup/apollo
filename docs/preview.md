# The live preview

David, 2026-11-09: _"the activity should have a screen where we can see a local
dev build live of the site."_ The Activity's project page has a **Preview**
button in its header. It shows the project's dev server, live, in a frame, with
a reload, a phone or desktop width, auto-reload on a source change, and a plain
word on what is up.

## The chain

```
Activity frame ── /preview/<slug>/~<token>/…  (Worker, apollo.starspace.group)
   │  token checked: signed, unexpired, for this project; a page load also
   │  re-checks the viewer's grant in D1
   ▼
https://<tunnel host>/preview/<slug>/…  + x-apollo-preview-key
   ▼
preview gate, 127.0.0.1:<gatePort>  (preview-gate/gate.ts; 403 without the key)
   ▼
dev server, 127.0.0.1:<devPort>, serving under base /preview/<slug>
```

The tunnel points at the gate, **never at the dev server**, which has no login.
`preview.sh up` refuses a tunnel config whose ingress is not the gate's port.

## Who may see it

The rule is the board's (`mayPreview` in `src/lib/server/preview.ts`). The
owner (`APOLLO_OWNER`) and an admin may see every preview. A guest may see a
project's preview only when one of their grants covers that project: the same
name, a parent it is nested under (`Name` covers `Name/site`), or `*`.
`/api/preview/<project>` answers 404 for any other project, so the endpoint
tells nobody about projects that are not theirs. The property tests are in
`src/lib/server/preview.spec.ts`.

## Why a token in the URL, and a sandbox

The preview is the project's own code, and it is served from Apollo's origin
(Discord lets an Activity load nothing else). If that code ran _as_ Apollo's
origin, it could read the viewer's pass out of sessionStorage and act as that
viewer. When David looks at the preview, that pass is the owner's. So every
preview response carries `Content-Security-Policy: sandbox …` without
`allow-same-origin`, and the iframe is sandboxed the same way. The preview runs
as an opaque origin. It has no storage and no cookies, and it cannot reach the
parent page. A preview URL opened on its own is sandboxed too.

An opaque origin sends no credentials. Its only credential is the token in the
path. The token is HMAC-signed with `AUTH_SECRET` under a separate domain tag,
so it is not a pass. It is bound to one project and one member, and it lasts 30
minutes. `/api/preview/<project>` gives a new token on each poll, and the frame
uses it at the next reload.

Other things the Worker does on the way:

- It removes the cookie, the authorization header and the forwarded IP headers before a request goes up.
- It removes `set-cookie` from every response. Otherwise a preview could set a cookie on Apollo's origin.
- It sends `no-referrer` and `no-store`.
- It adds the token to every mention of the base path in HTML, JS, CSS and JSON responses (`rewriteBody`).
- It loads a small shim first in each page (`/__apollo/shim.js`). The shim gives the site in-memory `localStorage`, `sessionStorage` and `document.cookie`, because the sandbox removes the real ones and many sites throw without them.

Hot reload: the Worker and the gate pass WebSockets through. The pane also polls
every 5 s. With **Auto** on, it reloads the frame when the gate reports a newer
source change.

## Adding a project

1. Make the dev server serve under the base path from the environment. For SvelteKit, add this line to `svelte.config.js`:
   ```js
   kit: { paths: { base: process.env.APOLLO_PREVIEW_BASE ?? '' }, … }
   ```
   For plain Vite, use `base: process.env.APOLLO_PREVIEW_BASE ? process.env.APOLLO_PREVIEW_BASE + '/' : '/'`.
2. Add an entry to `src/lib/server/previews.config.ts`: `slug`, `origin` (the tunnel hostname), `devPort`, `gatePort`, `cwd`, `dev` and `tunnelConfig`. Then deploy.
3. Write `~/.cloudflared/apollo-preview-<slug>.yml` with its ingress set to `http://localhost:<gatePort>`. A new hostname also needs `cloudflared tunnel route dns <tunnel> <host>`, and that is David's call.
4. Run `bash preview-gate/preview.sh <Project> up`. It starts three transient user units (`apollo-preview-<slug>-dev|gate|tunnel`). Nothing is enabled, so a reboot takes the preview down. Use `down` to stop them and `status` to check them.

The gate reads the shared key from `~/.config/apollo/preview.key` (0600). The
Worker holds the same value as the `APOLLO_PREVIEW_KEY` secret. To rotate the
key, write a new file, run `wrangler secret put APOLLO_PREVIEW_KEY <
~/.config/apollo/preview.key`, and restart the gates.

## Opening the preview in a browser tab

David, 2026-11-09: open `https://dev-<project>.davis9001.dev` in a normal tab,
behind a Discord sign-in, for him and the people granted the project. The gate
has two doors. A request with the Worker's key is the Activity path, unchanged.
A request without it is a browser, and `src/lib/server/previewDoor.ts` decides:

```
browser → dev-stillformglass.davis9001.dev/<path>
   gate: no valid preview cookie → 302 apollo.starspace.group/auth/preview/<slug>?r=<path>
   Worker: signed out → hub Discord sign-in (dirac.davis9001.dev/sso?aud=apollo), back to the same URL
           signed in, mayPreview false → 403 "you do not have access to the <Project> preview"
           signed in, mayPreview true  → 303 <preview origin>/__apollo/callback?ticket=…&r=<path>
   gate: ticket good and unspent → Set-Cookie __Host-apollo_preview (12 h), 303 <path>
```

- **The ticket** (`previewTicket.ts`): HMAC-SHA-256 under the preview key with the tag `apollo-preview-ticket-v1|`, claims project, member, expiry (2 minutes) and a nonce. The gate spends each nonce once. The gate never holds `AUTH_SECRET`, and the key never goes to a browser.
- **The cookie**: the same scheme under `apollo-preview-cookie-v1|`, minted by the gate, bound to the project and member, 12 hours. `__Host-` prefix, so it is HttpOnly, Secure, SameSite=Lax, Path=/ and held to this one hostname. The gate removes it from the Cookie header before the dev server sees the request.
- **Revocation**: the gate asks the Worker again (`/auth/preview/<slug>/standing?m=…`, key-only) every 5 minutes per member. A "no" clears the cookie and answers 403. If the Worker cannot be reached, the last "yes" stands for 15 minutes and then the answer is no.
- **No open redirect**: the callback host comes from `previews.config.ts`, never from the request. `r` must be a bare path (`safeReturn`: one leading slash, no `//`, `/\`, backslash or control character), and both ends check it.
- A signed-out request for a part of a page (not a navigation) gets 401, not a redirect. `/` redirects to `/preview/<slug>/`. `/__apollo/status` stays key-only.
- Property tests: `src/lib/server/previewDoor.spec.ts`. A second gate for a local test: `APOLLO_GATE_PORT=… APOLLO_ORIGIN=http://127.0.0.1:<wrangler dev port> bun preview-gate/gate.ts <Project>`.

## Public, root-served previews (`public`, `root`)

David, 2026-11-09: "it should be at the root url", then "just drop the discord
login thing for the preview site". Two flags in `previews.config.ts`, both off
by default:

- `root: true`: the dev server runs with no `APOLLO_PREVIEW_BASE`, so the site lives at `/` on its preview hostname and its own absolute links work. The gate strips `/preview/<slug>` from the Worker's requests before it forwards them.
- `public: true`: the gate skips the Discord door for this hostname, so anybody with the URL can open it. The door code stays, and every preview without the flag is still gated.

What an open dev server must never hand out, and how it is held:

- The gate refuses dotfiles and dot-directories (`.env*`, `.dev.vars`, `.git`, `.wrangler`; only `.vite` and `.well-known` pass), `*.pem|key|crt|p12|pfx`, `..` segments, and `/@fs/` outside the project's `cwd`. The check runs on the decoded path. See `devPathAllowed` and its tests.
- The site's own `vite.config.ts` `server.fs.deny` repeats that list: the second lock.
- The gate sends the preview hostname as `Host`, **never `localhost`**. NebulaKit turns on dev-auth simulation for a local host, and that mints an owner session. While the gate sent `localhost`, `/api/auth/github` went to `/api/auth/dev-simulate`. Now it goes to `/setup?error=oauth_not_configured`. The site's `allowedHosts` names the preview hostname.

**The Activity frame for a root site** still goes through the Worker proxy, but only the first document shows correctly. The site's absolute links (`/about`, `/_app/…`) leave the `/preview/<slug>/~token/` prefix. A Discord URL mapping has the same problem, because a mapped prefix is a base path too. Short of building the site with a base, the browser tab is the way to view a root site.

**The site's own OAuth** (GitHub/Discord login inside StillformGlass) is not configured on the dev host. To use it there, add `https://dev-stillformglass.davis9001.dev/api/auth/github/callback` (and the Discord equivalent) to an OAuth app and put that app's id and secret in the site's dev env.

## State (2026-11-09)

- **StillformGlass:** wired 2026-11-09 to the NebulaKit site at `client/RobbieSchroeder/StillformGlass/nebulakit-stillformglass-site`. Dev 4280 (passed as `--port`, since the site pins 4277), gate 4281, tunnel `apollo-preview-stillformglass` (`dev-stillformglass.davis9001.dev`, davis9001.dev account, DNS route made with `cloudflared tunnel route dns`, approved by David). Browser door live 2026-11-09 (Worker version 5c9256cb). Later that day: `root` + `public`, so the site is open at `/` with no sign-in.
- **NebulaKit:** proved end to end on 2026-11-09. The test used the nebulakit-site dev server with the base line added temporarily (then reverted), the gate on 4279, and the `dev-nebulakit-5e7ddd.starspace.group` tunnel through `apollo-preview-nebulakit.yml`. It ran in headless Chromium against the built Worker, at phone and desktop widths. The units are down now, so the pane says the preview is down. That hostname is shared with `nebulakit-site-dev.yml`, which points straight at the dev server. Run only one of the two at a time.
