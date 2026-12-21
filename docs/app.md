# The full app, at `/app`

David, 2026-12-21: "on apollo.starspace.group when logged in as me I should be
able to see the full app and do everything we can do on the desktop app."

`/app` is the desktop app in a browser. It is not rebuilt here. It runs on the
machine at home (`apollo-app --serve`, apollod
`crates/apollo-ui/src/serve.rs`) and this Worker passes the owner's browser
through to it. Every screen and button the desk has is there, and a phone gets
a narrow layout. The board, Live and the rest of this site are unchanged, and
a guest still sees only those.

```
browser → apollo.starspace.group/app/…        this Worker: is it the owner?
        → APOLLO_APP_ORIGIN (cloudflared)     a tunnel to home
        → 127.0.0.1:4417                      the served app: does the request carry the key?
```

## Who passes

The decision is in `dafny/AppDoor.dfy`. It is proved, compiled to
`src/lib/server/generated/app-door-core.js`, and `src/lib/server/appDoor.ts`
calls it. The proofs:

- `OnlyTheOwnerPasses`: nothing goes home unless the owner is signed in and
  home is configured.
- `AGrantNeverHelps`: no grant of any level and no admin role changes the
  answer.
- `ASocketOnlyFromThisSite`: a socket opens only when the `Origin` header
  names this site, so a page on another site cannot drive the app from the
  owner's browser.
- `TheOwnerGetsThePage`, `TheOwnerGetsTheSocket`: the door is not closed by
  accident.

`npm run build:dafny` verifies and compiles again. `dafnyFresh.spec.ts` fails
when the committed JS is not what the `.dfy` compiles to (it is skipped where
Dafny is not installed). `appDoor.spec.ts` holds the property tests for the
parts around the rule.

Everyone else: signed out goes to the sign-in, signed in and not the owner
gets 403, and with no origin or key set the answer is 503 and nothing is
passed.

## What crosses

- Up: a short list of headers (`accept`, `range`, the WebSocket handshake) and
  the key in `x-apollo-app-key`. Never the cookie or the authorization header.
- Down: the body and a short list of headers. Never `set-cookie`. Every answer
  is `private, no-store` and `x-frame-options: DENY`.
- Only GET and HEAD. The app acts over its socket and has no other verb.
- When home answers 401 or 5xx, or does not answer, the page says home is away
  and shows nothing home said.

The socket is answered in `worker/index.ts`, ahead of SvelteKit (a 101 has
immutable headers). The session is not at hand there, so the Worker signs a
two-minute ticket for the owner when it passes the page, the served page opens
its socket at `/app/ws?t=<ticket>`, and the Worker reads the ticket back. The
ticket is signed with `AUTH_SECRET` under its own label and does not go home.

## Setting it up

Three things are outward-facing and wait for David's word.

1. The tunnel. Its ingress points at the served app and nothing else:
   ```
   cloudflared tunnel create apollo-app
   cloudflared tunnel route dns apollo-app <host>
   ```
   and `~/.cloudflared/apollo-app.yml` with `service: http://localhost:4417`.
   The hostname is public, and that is safe: the app at home answers 401 to
   every request without the key.
2. The secrets:
   ```
   wrangler secret put APOLLO_APP_KEY < ~/.config/apollo/app.key
   wrangler secret put APOLLO_APP_ORIGIN     # https://<host>, no path
   ```
3. The deploy.

At home, `apollo-app.service` (apollod `systemd/`) keeps the app served on
`127.0.0.1:4417`.

To rotate the key: stop `apollo-app.service`, delete `~/.config/apollo/app.key`,
start the service (it makes a new one), and put the new value in
`APOLLO_APP_KEY`.

## Trying it without a tunnel

`configured()` takes plain http for `127.0.0.1` and `localhost` only, which a
deployed Worker cannot reach. Run `apollo-app --serve 127.0.0.1:4418 --base /app`
and `wrangler dev` with `--var APOLLO_APP_ORIGIN:http://127.0.0.1:4418`, the
key, a test `APOLLO_OWNER` and a test `AUTH_SECRET`; sign a pass for that owner
with `signPass` and send it as the `apollo_pass` cookie. Tried this way on
2026-12-21, headless, at 1280 and 390 wide: the app drew, a press changed the
screen, and a stranger, a guest, a POST, a socket from another site and a
socket with no ticket were each refused.
