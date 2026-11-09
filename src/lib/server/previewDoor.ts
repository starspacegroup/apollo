/**
 * The gate's browser door (docs/preview.md, "Opening the preview in a browser
 * tab"): what `preview-gate/gate.ts` does with a request that does not carry
 * the Worker's key. Kept here, beside the ticket it reads, so the property
 * tests reach it without a running gate.
 *
 *   no valid cookie, a page      → 302 to Apollo's `/auth/preview/<slug>?r=<path>`
 *   no valid cookie, not a page  → 401
 *   `/__apollo/callback?ticket=` → good, unspent ticket: set the cookie, 303 to `r`
 *                                  (a path on this host); anything else: 403
 *   valid cookie                 → re-asked of the Worker every few minutes;
 *                                  a grant taken back ends it (cookie cleared, 403)
 */
import {
	CALLBACK_PATH,
	COOKIE_LIFE,
	clearCookie,
	cookieValue,
	mintTicket,
	nonce,
	readTicket,
	safeReturn,
	setCookie
} from './previewTicket';

/** How long a "yes" from the Worker is believed before it is asked again. */
export const RECHECK = 5 * 60;
/** How long a last "yes" still stands while the Worker cannot be reached. Past it: no. */
export const OFFLINE_GRACE = 15 * 60;

export interface DoorDeps {
	key: string;
	project: string;
	slug: string;
	/** Apollo's Worker, `https://apollo.starspace.group`. */
	apollo: string;
	now: () => number;
	/** Spend a ticket's nonce: true the first time, false ever after. */
	spend: (n: string, exp: number) => boolean;
	/** The Worker's answer for this member now: true, false, or null when it cannot be reached. */
	standing: (member: string) => Promise<boolean | null>;
	/** Last confirmed "yes" per member, unix seconds. */
	confirmed: Map<string, number>;
}

export type DoorVerdict = { pass: true; member: string } | { pass: false; response: Response };

function page(status: number, text: string, extra: Record<string, string> = {}): Response {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Preview</title><body style="background:#0b0e14;color:#e6ebf2;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box;text-align:center"><p>${text}</p>`,
		{
			status,
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'referrer-policy': 'no-referrer',
				...extra
			}
		}
	);
}

function isPage(req: Request): boolean {
	if (req.method !== 'GET' && req.method !== 'HEAD') return false;
	const mode = req.headers.get('sec-fetch-mode');
	if (mode) return mode === 'navigate';
	return (req.headers.get('accept') ?? '').includes('text/html');
}

/** Where a signed-out browser is sent: Apollo's door, with the path to come back to. */
export function signInUrl(apollo: string, slug: string, back: string): string {
	const u = new URL(`/auth/preview/${slug}`, apollo);
	u.searchParams.set('r', back);
	return u.toString();
}

export async function door(req: Request, deps: DoorDeps): Promise<DoorVerdict> {
	const url = new URL(req.url);
	const base = `/preview/${deps.slug}/`;
	const now = deps.now();

	if (url.pathname === CALLBACK_PATH) {
		const t = await readTicket(
			'ticket',
			url.searchParams.get('ticket'),
			deps.key,
			deps.project,
			now
		);
		if (!t || !deps.spend(t.n, t.exp)) {
			return {
				pass: false,
				response: page(
					403,
					`This sign-in link is not valid any more. <a style="color:#8ab4ff" href="${base}">Try again</a>.`
				)
			};
		}
		const exp = now + COOKIE_LIFE;
		const value = await mintTicket(
			'cookie',
			{ p: deps.project, m: t.m, exp, n: nonce() },
			deps.key
		);
		deps.confirmed.set(t.m, now);
		// A bare path: the browser resolves it against this hostname, and nothing else.
		const to = safeReturn(url.searchParams.get('r'), base);
		return {
			pass: false,
			response: new Response(null, {
				status: 303,
				headers: {
					location: to,
					'set-cookie': setCookie(value),
					'cache-control': 'no-store',
					'referrer-policy': 'no-referrer'
				}
			})
		};
	}

	const c = await readTicket(
		'cookie',
		cookieValue(req.headers.get('cookie')),
		deps.key,
		deps.project,
		now
	);
	if (!c) {
		if (!isPage(req))
			return { pass: false, response: new Response('sign in first', { status: 401 }) };
		const back = safeReturn(url.pathname + url.search, base);
		return {
			pass: false,
			response: new Response(null, {
				status: 302,
				headers: {
					location: signInUrl(deps.apollo, deps.slug, back),
					'cache-control': 'no-store'
				}
			})
		};
	}

	const last = deps.confirmed.get(c.m);
	if (last === undefined || now - last >= RECHECK) {
		let ok: boolean | null;
		try {
			ok = await deps.standing(c.m);
		} catch {
			ok = null;
		}
		if (ok === true) deps.confirmed.set(c.m, now);
		else if (ok === false || last === undefined || now - last >= OFFLINE_GRACE) {
			deps.confirmed.delete(c.m);
			return {
				pass: false,
				response: page(403, 'You no longer have access to this preview.', {
					'set-cookie': clearCookie()
				})
			};
		}
	}
	return { pass: true, member: c.m };
}

/**
 * Whether a path may reach the dev server from the open internet: never a
 * dotfile or dot-directory (`.env`, `.dev.vars`, `.git`, `.wrangler`), never a
 * key or certificate, and `/@fs/` only inside the project (`cwd`). Vite has
 * its own `server.fs.deny`; this is the second lock, at the gate. Checked on
 * the decoded path, so `%2e` and friends are the same as the plain form.
 */
export function devPathAllowed(pathname: string, cwd: string | undefined): boolean {
	let p: string;
	try {
		p = decodeURIComponent(pathname);
	} catch {
		return false;
	}
	if (p.includes('\\') || p.includes('\0')) return false;
	const segs = p.split('/');
	if (segs.some((s) => s === '..')) return false;
	if (/\.(pem|key|crt|p12|pfx)$/i.test(p)) return false;
	if (p.startsWith('/@fs/')) {
		if (!cwd) return false;
		const root = cwd.replace(/\/+$/, '') + '/';
		const target = p.slice('/@fs'.length);
		if (!target.startsWith(root)) return false;
		// Inside the project, dot paths are refused too (below).
		segs.splice(0, segs.length, ...target.slice(root.length).split('/'));
	}
	// `.vite` (optimised deps under node_modules) and `.well-known` are what a dev server legitimately serves from dot paths.
	// SvelteKit's client entry is imported from `.svelte-kit/generated/…` (and
	// `.svelte-kit/runtime/…`); refusing it breaks hydration, so every JS-only
	// control on the page goes dead (found 2026-11-09: the Discord button did
	// nothing). Only those two subtrees, never the rest of `.svelte-kit`.
	return !segs.some(
		(s, i) =>
			s.startsWith('.') &&
			s !== '.vite' &&
			s !== '.well-known' &&
			s !== '' &&
			!(s === '.svelte-kit' && (segs[i + 1] === 'generated' || segs[i + 1] === 'runtime'))
	);
}
