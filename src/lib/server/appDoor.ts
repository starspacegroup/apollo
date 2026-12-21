/**
 * `/app` — the full app, for the owner.
 *
 * The owner, 2026-12-21: "on apollo.starspace.group when logged in as me I
 * should be able to see the full app and do everything we can do on the
 * desktop app."
 *
 * The app is not rebuilt here. It runs on the machine at home (`apollo-app
 * --serve`, apollod `crates/apollo-ui/src/serve.rs`) and this file passes the
 * owner's browser through to it: the page, its socket, a room's file. The
 * path is
 *
 *   browser → this Worker `/app/…` (is it the owner?) → `APOLLO_APP_ORIGIN`
 *   (a cloudflared tunnel) → the served app on loopback (does the request
 *   carry `APOLLO_APP_KEY`?)
 *
 * Two locks, each closed by default: the Worker passes nobody but the owner,
 * and the app at home answers 401 to anything without the key, which only
 * this Worker holds. A browser never sees the key. With no origin or no key
 * set, nothing is passed at all.
 *
 * **Who passes is decided in `dafny/AppDoor.dfy`**, proved, and compiled to
 * `./generated/app-door-core.js`: only the owner; no grant or admin role
 * helps; a socket only for a page on this site. This file works out the
 * facts and moves bytes.
 *
 * No SvelteKit imports: `worker/index.ts` answers the socket before SvelteKit
 * does (a 101 has immutable headers and SvelteKit's cookie pass throws on
 * them), so this module is bundled outside the app too.
 */
import { AppDoorCore } from './generated/app-door-core.js';

const core = AppDoorCore.__default;

export const APP_PREFIX = '/app';
export const APP_SOCKET = '/app/ws';
/** The header the key travels in, Worker to home. Never sent to a browser. */
export const APP_KEY_HEADER = 'x-apollo-app-key';
/** The header the page request carries the socket's ticket in, Worker to home. */
export const APP_TICKET_HEADER = 'x-apollo-ws-ticket';
/** Two minutes: long enough to open the socket, too short to be worth stealing. */
export const APP_TICKET_LIFE = 120;

export type Verdict = 'proxy' | 'login' | 'forbidden' | 'bad-origin' | 'unconfigured';
const VERDICTS: Verdict[] = ['proxy', 'login', 'forbidden', 'bad-origin', 'unconfigured'];

export interface Facts {
	/** A session exists; for a socket, its ticket's signature and expiry are good. */
	signedIn: boolean;
	/** That session's member id is one of `APOLLO_OWNER`. */
	owner: boolean;
	/** The member holds a grant or the admin role. Proved to decide nothing. */
	granted: boolean;
	/** The home address and the key are both set. */
	configured: boolean;
	/** GET or HEAD: the served app has no other verb. */
	readOnlyVerb: boolean;
	/** A WebSocket handshake. */
	socket: boolean;
	/** The `Origin` header names this site exactly. */
	sameOrigin: boolean;
}

/** The proved decision (`AppDoorCore.Decide`). */
export function decide(f: Facts): Verdict {
	const code = core
		.DecideCode(
			f.signedIn,
			f.owner,
			f.granted,
			f.configured,
			f.readOnlyVerb,
			f.socket,
			f.sameOrigin
		)
		.toNumber();
	// A code this file does not know is refused, never passed.
	return VERDICTS[code] ?? 'forbidden';
}

export function isAppPath(path: string): boolean {
	return path === APP_PREFIX || path.startsWith(`${APP_PREFIX}/`);
}

export function isAppSocket(path: string): boolean {
	return path === APP_SOCKET;
}

/** `discord:1, github:2` → the ids. The same reading as `access.ts`. */
export function ownersOf(raw: string | undefined): string[] {
	return (raw ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

/**
 * Is home set up: an https address and a key long enough to be one? Plain
 * http is taken for this machine only (`127.0.0.1`, `localhost`), which a
 * deployed Worker cannot reach: it is how the door is tried end to end
 * with `wrangler dev`.
 */
export function configured(origin: string | undefined, key: string | undefined): boolean {
	return (
		typeof origin === 'string' &&
		(/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) ||
			/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) &&
		typeof key === 'string' &&
		/^[0-9a-f]{32,}$/i.test(key)
	);
}

/** Does the `Origin` header name the site the request was made to? */
export function sameOrigin(origin: string | null, requestUrl: string): boolean {
	if (!origin) return false;
	try {
		return new URL(origin).origin === new URL(requestUrl).origin;
	} catch {
		return false;
	}
}

/**
 * Where a request goes at home: the prefix comes off, the rest is kept.
 * `null` for anything that is not under the prefix.
 */
export function upstreamUrl(origin: string, path: string, search: string): string | null {
	if (!isAppPath(path)) return null;
	const rest = path.slice(APP_PREFIX.length) || '/';
	return `${origin}${rest}${search}`;
}

const PASS_UP = ['accept', 'accept-language', 'range', 'if-none-match', 'if-modified-since'];
const PASS_UP_SOCKET = [
	'upgrade',
	'connection',
	'sec-websocket-key',
	'sec-websocket-version',
	'sec-websocket-extensions',
	'sec-websocket-protocol'
];

/**
 * What goes home with a request: a short list of harmless headers, and the
 * key. Never the cookie or the authorization header: home has no use for the
 * owner's session, and a secret that is not sent cannot leak there.
 */
export function upstreamHeaders(
	from: Headers,
	key: string,
	opts: { socket?: boolean; ticket?: string } = {}
): Headers {
	const h = new Headers();
	for (const k of opts.socket ? [...PASS_UP, ...PASS_UP_SOCKET] : PASS_UP) {
		const v = from.get(k);
		if (v) h.set(k, v);
	}
	h.set(APP_KEY_HEADER, key);
	if (opts.ticket) h.set(APP_TICKET_HEADER, opts.ticket);
	return h;
}

const PASS_DOWN = [
	'content-type',
	'content-length',
	'content-range',
	'accept-ranges',
	'etag',
	'last-modified',
	'content-security-policy',
	'x-content-type-options'
];

/** What comes back to the browser: the body, and a short list of headers. */
export function downstreamHeaders(from: Headers): Headers {
	const h = new Headers();
	for (const k of PASS_DOWN) {
		const v = from.get(k);
		if (v) h.set(k, v);
	}
	// The owner's fleet, in the owner's browser, and nowhere else.
	h.set('cache-control', 'private, no-store');
	h.set('x-frame-options', 'DENY');
	h.set('referrer-policy', 'no-referrer');
	if (!h.has('x-content-type-options')) h.set('x-content-type-options', 'nosniff');
	return h;
}

// ── the socket's ticket ─────────────────────────────────────────────────────

export interface AppTicket {
	/** Always `app`: a ticket made for the voice relay does not open this. */
	aud: 'app';
	/** `discord:1234`, as the member is known. */
	id: string;
	exp: number;
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
	const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let s = '';
	for (const b of u) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s: string): Uint8Array<ArrayBuffer> {
	const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
	const out = new Uint8Array(new ArrayBuffer(b.length));
	for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
	return out;
}
async function hmacKey(secret: string, use: 'sign' | 'verify'): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(`app-door:${secret}`),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		[use]
	);
}

/** A ticket for the app's socket, for this member, for two minutes. */
export async function signAppTicket(
	id: string,
	secret: string,
	now = Math.floor(Date.now() / 1000)
): Promise<string> {
	const payload = JSON.stringify({ aud: 'app', id, exp: now + APP_TICKET_LIFE } as AppTicket);
	const sig = await crypto.subtle.sign(
		'HMAC',
		await hmacKey(secret, 'sign'),
		new TextEncoder().encode(payload)
	);
	return `${b64url(new TextEncoder().encode(payload))}.${b64url(sig)}`;
}

/** The ticket's claims, or `null`: no secret, a bad signature, expired, or made for something else. */
export async function readAppTicket(
	ticket: string | null | undefined,
	secret: string | undefined,
	now = Math.floor(Date.now() / 1000)
): Promise<AppTicket | null> {
	if (!ticket || !secret) return null;
	const dot = ticket.lastIndexOf('.');
	if (dot <= 0) return null;
	try {
		const payload = new TextDecoder().decode(unb64url(ticket.slice(0, dot)));
		const ok = await crypto.subtle.verify(
			'HMAC',
			await hmacKey(secret, 'verify'),
			unb64url(ticket.slice(dot + 1)),
			new TextEncoder().encode(payload)
		);
		if (!ok) return null;
		const t = JSON.parse(payload) as AppTicket;
		if (t.aud !== 'app' || typeof t.id !== 'string' || !t.id) return null;
		if (typeof t.exp !== 'number' || t.exp <= now) return null;
		return t;
	} catch {
		return null;
	}
}

// ── the two handlers ────────────────────────────────────────────────────────

export interface AppEnv {
	APOLLO_APP_ORIGIN?: string;
	APOLLO_APP_KEY?: string;
	APOLLO_OWNER?: string;
	AUTH_SECRET?: string;
}

function plain(status: number, text: string): Response {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Apollo</title><body style="background:#05070d;color:#dbe6f5;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box;text-align:center"><div><p>${text}</p><p><a href="/live" style="color:#7cc4ff">The board</a></p></div>`,
		{
			status,
			headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
		}
	);
}

const AWAY =
	'The machine at home is not answering. It may be asleep, or the link to it is down. The board still shows the last thing it sent.';

/**
 * A page or a file under `/app`, for the member SvelteKit's session names.
 * Called from `hooks.server.ts`, after the owner gate; it decides again here,
 * so the door does not depend on any other gate having run.
 */
export async function handleAppRequest(
	req: Request,
	member: string | null,
	env: AppEnv,
	login: string,
	doFetch: typeof fetch = fetch
): Promise<Response> {
	const url = new URL(req.url);
	const verdict = decide({
		signedIn: !!member,
		owner: !!member && ownersOf(env.APOLLO_OWNER).includes(member),
		granted: false,
		configured: configured(env.APOLLO_APP_ORIGIN, env.APOLLO_APP_KEY),
		readOnlyVerb: req.method === 'GET' || req.method === 'HEAD',
		socket: false,
		sameOrigin: sameOrigin(req.headers.get('origin'), req.url)
	});
	if (verdict === 'login') return new Response(null, { status: 303, headers: { location: login } });
	if (verdict === 'unconfigured') {
		return plain(503, 'The full app is not connected to this site yet.');
	}
	if (verdict !== 'proxy') return plain(403, 'The full app is the owner&rsquo;s.');
	const target = upstreamUrl(env.APOLLO_APP_ORIGIN!, url.pathname, url.search);
	if (!target) return plain(404, 'Nothing here.');
	// The page is where the socket's ticket is handed out: home writes it into
	// the address the page opens its socket at.
	const page = url.pathname === APP_PREFIX || url.pathname === `${APP_PREFIX}/`;
	const ticket =
		page && env.AUTH_SECRET ? await signAppTicket(member!, env.AUTH_SECRET) : undefined;
	let up: Response;
	try {
		up = await doFetch(target, {
			method: req.method,
			headers: upstreamHeaders(req.headers, env.APOLLO_APP_KEY!, { ticket }),
			redirect: 'manual'
		});
	} catch {
		return plain(502, AWAY);
	}
	// 401 from home means the key here is not the key there; 5xx means the
	// tunnel has nobody behind it. Neither is the owner's to read raw.
	if (up.status === 401 || up.status >= 500) return plain(502, AWAY);
	return new Response(up.body, { status: up.status, headers: downstreamHeaders(up.headers) });
}

/**
 * The app's socket. Called from `worker/index.ts`, ahead of SvelteKit, so the
 * session is not at hand: the ticket the page was given stands in for it.
 */
export async function handleAppSocket(
	req: Request,
	env: AppEnv,
	doFetch: typeof fetch = fetch
): Promise<Response> {
	const url = new URL(req.url);
	const isSocket = req.headers.get('upgrade')?.toLowerCase() === 'websocket';
	if (!isSocket) return new Response('the app speaks WebSocket here', { status: 426 });
	const t = await readAppTicket(url.searchParams.get('t'), env.AUTH_SECRET);
	const verdict = decide({
		signedIn: !!t,
		owner: !!t && ownersOf(env.APOLLO_OWNER).includes(t.id),
		granted: false,
		configured: configured(env.APOLLO_APP_ORIGIN, env.APOLLO_APP_KEY),
		readOnlyVerb: req.method === 'GET',
		socket: true,
		sameOrigin: sameOrigin(req.headers.get('origin'), req.url)
	});
	if (verdict !== 'proxy') {
		const status = verdict === 'login' ? 401 : verdict === 'unconfigured' ? 503 : 403;
		return new Response(verdict, { status });
	}
	// The ticket has done its work here and does not go home.
	const target = `${env.APOLLO_APP_ORIGIN}/ws`;
	try {
		return await doFetch(target, {
			headers: upstreamHeaders(req.headers, env.APOLLO_APP_KEY!, { socket: true })
		});
	} catch {
		return new Response('home is not answering', { status: 502 });
	}
}
