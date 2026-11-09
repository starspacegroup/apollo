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

## State (2026-11-09)

- **StillformGlass:** wired 2026-11-09 to the NebulaKit site at `client/RobbieSchroeder/StillformGlass/nebulakit-stillformglass-site`. Dev 4280 (passed as `--port`, since the site pins 4277), gate 4281, tunnel `apollo-preview-stillformglass` (`dev-stillformglass.davis9001.dev`, davis9001.dev account, DNS route made with `cloudflared tunnel route dns`, approved by David).
- **NebulaKit:** proved end to end on 2026-11-09. The test used the nebulakit-site dev server with the base line added temporarily (then reverted), the gate on 4279, and the `dev-nebulakit-5e7ddd.starspace.group` tunnel through `apollo-preview-nebulakit.yml`. It ran in headless Chromium against the built Worker, at phone and desktop widths. The units are down now, so the pane says the preview is down. That hostname is shared with `nebulakit-site-dev.yml`, which points straight at the dev server. Run only one of the two at a time.
