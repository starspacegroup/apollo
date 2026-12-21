import { sequence } from '@sveltejs/kit/hooks';
import { env } from '$env/dynamic/private';
import type { Handle } from '@sveltejs/kit';
import { handle as authHandle } from './auth';
import { PASS_COOKIE, readPass } from '$lib/server/ticket';
import {
	gate,
	hasStanding,
	isActivityLaunch,
	parseOwners,
	sessionMemberId
} from '$lib/server/access';
import { dev } from '$app/environment';
import { handlePreview, previewDeps } from '$lib/server/previewProxy';
import { handleAppRequest, isAppPath } from '$lib/server/appDoor';

/**
 * Two doors, one `locals.auth()`.
 *
 * Auth.js is the first: Discord or GitHub, straight at this app. The second is
 * the hub's pass (`/auth/sso`), for somebody who came through
 * `dirac.davis9001.dev/apollo` and was signed in there. Everything downstream
 * — the layout, `/api/board`, `access.ts` — asks `locals.auth()` and does not
 * care which door was used, which is the point: one identity shape, two ways
 * of arriving.
 *
 * The pass is only consulted when Auth.js has nothing. A real Auth.js session
 * always wins, so signing in here directly is never overridden by a stale
 * cookie from the hub.
 */
const pass: Handle = async ({ event, resolve }) => {
	const original = event.locals.auth;
	event.locals.auth = async () => {
		const session = await original?.();
		if (session?.user) return session;
		// The Activity carries the pass in a header as well as the cookie
		// (2026-11-07): a Discord client that drops third-party cookies in
		// its iframe — partitioned or not — signed in, then got 401 from
		// `/api/board` on the very next request. The header is the same
		// signed pass, so nothing new is trusted.
		const bearer = event.request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
		const raw = event.cookies.get(PASS_COOKIE) ?? bearer;
		if (!raw) return session ?? null;
		const p = await readPass(raw, env.AUTH_SECRET ?? '');
		if (!p) return session ?? null;
		// `access.ts` builds the member id as `provider:id`, so the provider
		// and the bare id are handed back separately rather than the joined
		// form — giving it `discord:discord:123` is the obvious way to get
		// this wrong.
		const [provider, ...rest] = p.id.split(':');
		return {
			user: { id: rest.join(':'), username: p.name, name: p.name, provider },
			expires: new Date(p.exp * 1000).toISOString()
		} as App.Session;
	};
	return resolve(event);
};

/**
 * The owner's, and the grant ladder's (David, 2026-10-05: "make sure that
 * it's only accessible by me on discord login"; opened to the ladder at his
 * word 2026-11-09, plans/client-projects.md §3.5).
 *
 * The owner, named in `APOLLO_OWNER`, passes everywhere. Somebody signed out
 * is sent to the hub's Discord login, which hands back a one-time ticket at
 * `/auth/sso`. Somebody signed in who holds no grant (and is not an admin) is
 * refused outright, as before. Somebody holding at least one grant reaches
 * the board, Live, `/api/board`, `/api/intents` and the faces, and nothing
 * else (`GUEST_PATHS`); what those answer is cut to their projects by
 * `visibleBoard`, and what they may ask for is `mayAsk`'s. No grant store
 * bound means nobody but the owner: it fails closed.
 *
 * Left open: the ticket's landing, the build's static files, and
 * `/api/link/*`, which the daemon reaches with its own bearer token and
 * which checks it itself.
 */
const LOGIN = 'https://dirac.davis9001.dev/sso?aud=apollo';

const ownerOnly: Handle = async ({ event, resolve }) => {
	const path = event.url.pathname;
	if (dev) return resolve(event);
	// Discord opening the Activity lands on `/` through its proxy; it is sent
	// to the door that signs in by the SDK, query and all, instead of to a
	// login page its sandbox cannot show.
	if (isActivityLaunch(event.url)) {
		return new Response(null, {
			status: 302,
			headers: { location: `/activity${event.url.search}` }
		});
	}
	let user: App.Session['user'] | undefined;
	try {
		user = (await event.locals.auth?.())?.user;
	} catch {
		user = undefined;
	}
	const id = sessionMemberId(user);
	const owners = parseOwners(env.APOLLO_OWNER);
	let granted = false;
	if (id && !owners.includes(id)) {
		try {
			granted = await hasStanding(event.platform?.env?.DB, id);
		} catch {
			granted = false;
		}
	}
	const verdict = gate(path, id, owners, granted);
	if (verdict === 'open' || verdict === 'pass' || verdict === 'guest') return resolve(event);
	if (verdict === 'unauthorized') {
		return new Response(JSON.stringify({ error: 'sign in first' }), {
			status: 401,
			headers: { 'content-type': 'application/json' }
		});
	}
	if (verdict === 'login') {
		return new Response(null, { status: 303, headers: { location: env.APOLLO_LOGIN || LOGIN } });
	}
	return new Response(
		'<!doctype html><meta charset="utf-8"><title>Apollo</title><body style="background:#05070d;color:#dbe6f5;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0"><p>This is a private board. You are signed in, but it is not yours.</p>',
		{ status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } }
	);
};

/**
 * The live dev preview (docs/preview.md). Everything under `/preview/` is
 * answered here, ahead of the owner gate, by `handlePreview` — which lets
 * nothing through without a token minted for that project by
 * `/api/preview/<project>` (itself behind the gate and a per-project check).
 * The frame is a sandboxed opaque origin and carries no pass or cookie, so the
 * token is its only credential; nothing under `/preview/` falls through to a
 * route.
 */
const preview: Handle = async ({ event, resolve }) => {
	if (!event.url.pathname.startsWith('/preview/')) return resolve(event);
	const db = event.platform?.env?.DB as D1Database | undefined;
	return handlePreview(
		event.request,
		previewDeps(
			{ AUTH_SECRET: env.AUTH_SECRET, APOLLO_PREVIEW_KEY: env.APOLLO_PREVIEW_KEY, DB: db },
			parseOwners(env.APOLLO_OWNER)
		)
	);
};

/**
 * `/app` — the full app, passed through to the machine at home, for the owner
 * and nobody else (`appDoor.ts`, David 2026-12-21). It sits after the owner
 * gate and decides again by its own proved rule, so it holds with the gate
 * off (`dev`) and whatever the gate is later taught about guests. Its socket
 * is answered in `worker/index.ts`, ahead of SvelteKit.
 */
const app: Handle = async ({ event, resolve }) => {
	if (!isAppPath(event.url.pathname)) return resolve(event);
	let user: App.Session['user'] | undefined;
	try {
		user = (await event.locals.auth?.())?.user;
	} catch {
		user = undefined;
	}
	return handleAppRequest(
		event.request,
		sessionMemberId(user),
		{
			APOLLO_APP_ORIGIN: env.APOLLO_APP_ORIGIN,
			APOLLO_APP_KEY: env.APOLLO_APP_KEY,
			APOLLO_OWNER: env.APOLLO_OWNER,
			AUTH_SECRET: env.AUTH_SECRET
		},
		env.APOLLO_LOGIN || LOGIN
	);
};

export const handle = sequence(preview, authHandle, pass, ownerOnly, app);
