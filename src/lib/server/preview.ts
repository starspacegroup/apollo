/**
 * The live dev preview (docs/preview.md): who may see it, the token that
 * carries that answer into a sandboxed iframe, and the proxy that serves it.
 *
 * Why a token in the path and not the pass: the preview is the project's own
 * code, and it runs inside Apollo's origin. If it ran *as* that origin it
 * could read the viewer's pass out of sessionStorage and act as them —
 * David's pass, when David is the one looking — so every preview document
 * is served with `Content-Security-Policy: sandbox` (no `allow-same-origin`):
 * an opaque origin, no storage, no cookies, nothing of the parent. An opaque
 * origin sends no credentials either, so what proves the viewer is a short
 * token in the URL, bound to one project and one member, minted only after
 * the same check the board makes (owner, or a grant that covers the project).
 */
import { levelFor, type Grant, type Role } from './access';
import { PREVIEWS, type PreviewSite } from './previews.config';

/** Thirty minutes: long enough to work in, short enough that a leaked URL dies. */
export const TOKEN_LIFE = 30 * 60;

/** The header the Worker sends the gate. The gate refuses anything without it. */
export const KEY_HEADER = 'x-apollo-preview-key';

export interface PreviewEntry extends PreviewSite {
	project: string;
}

function entry(project: string, site: PreviewSite): PreviewEntry {
	return { project, ...site };
}

/** The preview configured for a project, by its name (case aside). */
export function previewFor(
	project: string,
	table: Record<string, PreviewSite> = PREVIEWS
): PreviewEntry | null {
	const p = project.toLowerCase();
	for (const [name, site] of Object.entries(table)) {
		if (name.toLowerCase() === p) return entry(name, site);
	}
	return null;
}

/** The preview at a path slug. */
export function previewBySlug(
	slug: string,
	table: Record<string, PreviewSite> = PREVIEWS
): PreviewEntry | null {
	for (const [name, site] of Object.entries(table)) {
		if (site.slug === slug) return entry(name, site);
	}
	return null;
}

/**
 * Whether a person may see a project's preview: the same rule as seeing the
 * project on the board. The owner always; an admin always; a guest when a
 * grant of any level covers the project (a grant on `Name` covers
 * `Name/site`; `'*'` covers everything; `Still` does not cover
 * `StillformGlass`).
 */
export function mayPreview(
	id: string | null,
	owners: string[],
	role: Role | null,
	grants: Grant[],
	project: string
): boolean {
	if (!id) return false;
	if (owners.includes(id)) return true;
	if (!role || role === 'owner') {
		// A stored `owner` role that the Worker does not name is not trusted
		// here: ownership is APOLLO_OWNER's to say.
		return false;
	}
	return (
		levelFor(
			role,
			grants.filter((g) => g.member === id),
			project
		) !== 'none'
	);
}

// ── The token ──────────────────────────────────────────────────────────────

export interface PreviewClaims {
	/** The project name, as the config names it. */
	p: string;
	/** The member it was minted for. */
	m: string;
	/** Expiry, unix seconds. */
	exp: number;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
	try {
		const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
		return Uint8Array.from(bin, (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

async function mac(secret: string, payload: string): Promise<string> {
	// Domain-separated from the pass, which is signed with the same secret.
	const key = await crypto.subtle.importKey(
		'raw',
		enc.encode(`apollo-preview-v1|${secret}`),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload))));
}

function same(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return d === 0;
}

export async function mintPreviewToken(claims: PreviewClaims, secret: string): Promise<string> {
	if (!secret) throw new Error('no secret');
	const body = b64url(enc.encode(JSON.stringify(claims)));
	return `${body}.${await mac(secret, body)}`;
}

/**
 * The claims of a token, when it is well formed, signed with this secret,
 * unexpired, and for this project. Anything else is null — never a guess.
 */
export async function readPreviewToken(
	token: string,
	secret: string,
	project: string,
	now = Math.floor(Date.now() / 1000)
): Promise<PreviewClaims | null> {
	if (!secret || typeof token !== 'string' || token.length > 2048) return null;
	const [body, sig, extra] = token.split('.');
	if (!body || !sig || extra !== undefined) return null;
	if (!same(sig, await mac(secret, body))) return null;
	const raw = unb64url(body);
	if (!raw) return null;
	let c: PreviewClaims;
	try {
		c = JSON.parse(new TextDecoder().decode(raw));
	} catch {
		return null;
	}
	if (typeof c?.p !== 'string' || typeof c?.m !== 'string' || typeof c?.exp !== 'number') {
		return null;
	}
	if (c.exp <= now) return null;
	if (c.p.toLowerCase() !== project.toLowerCase()) return null;
	return c;
}

// ── Paths and bodies ───────────────────────────────────────────────────────

export interface PreviewPath {
	slug: string;
	token: string;
	/** The rest, from its leading slash: `/` for the root. */
	rest: string;
}

/** `/preview/<slug>/~<token>/<rest>`, or null for anything else. */
export function parsePreviewPath(pathname: string): PreviewPath | null {
	const m = /^\/preview\/([a-z0-9-]{1,64})\/~([A-Za-z0-9_.-]{1,2048})(\/.*)?$/.exec(pathname);
	if (!m) return null;
	return { slug: m[1], token: m[2], rest: m[3] ?? '/' };
}

export function previewBase(slug: string): string {
	return `/preview/${slug}`;
}

/** The iframe's address for one viewer. */
export function previewSrc(slug: string, token: string): string {
	return `${previewBase(slug)}/~${token}/`;
}

/**
 * Every mention of the dev server's base path, carried with the token, so a
 * URL the site builds for itself (a link, a module import, SvelteKit's
 * `base`) comes back through the Worker with the token on it. A base that
 * already carries a token is left alone, and so is a longer slug that merely
 * starts with this one.
 */
export function rewriteBody(text: string, slug: string, token: string): string {
	const base = previewBase(slug);
	const re = new RegExp(`${base.replace(/[/-]/g, '\\$&')}(?![a-z0-9-]|/~)`, 'g');
	return text.replace(re, `${base}/~${token}`);
}

/** Whether a response body is text the rewrite applies to. */
export function rewritable(contentType: string | null): boolean {
	const t = (contentType ?? '').toLowerCase();
	return /^(text\/(html|css|javascript)|application\/(javascript|json|manifest\+json)|image\/svg\+xml)/.test(
		t
	);
}

/** Request headers that never cross to the dev side: who the viewer is to Apollo. */
const DROP_UP = new Set([
	'cookie',
	'authorization',
	'host',
	'cf-connecting-ip',
	'cf-ipcountry',
	'cf-ray',
	'cf-visitor',
	'x-forwarded-for',
	'x-real-ip',
	KEY_HEADER
]);

export function upstreamHeaders(from: Headers, key: string): Headers {
	const h = new Headers();
	from.forEach((v, k) => {
		if (!DROP_UP.has(k.toLowerCase())) h.set(k, v);
	});
	h.set(KEY_HEADER, key);
	return h;
}

/**
 * The preview's response headers. A cookie the site sets would land on
 * Apollo's own origin, beside Apollo's pass, so none is let through. Every
 * response is sandboxed, so even a preview URL opened on its own, outside the
 * iframe, runs as an opaque origin. The token is in the URL, so no referrer
 * leaves, and nothing is cached or indexed.
 */
export function downstreamHeaders(from: Headers): Headers {
	const h = new Headers();
	from.forEach((v, k) => {
		const l = k.toLowerCase();
		if (
			l === 'set-cookie' ||
			l === 'content-length' ||
			l === 'content-encoding' ||
			l === 'transfer-encoding' ||
			l === 'x-frame-options' ||
			l === 'access-control-allow-origin' ||
			l === 'access-control-allow-credentials' ||
			l === 'clear-site-data' ||
			l === 'service-worker-allowed' ||
			l === 'strict-transport-security'
		) {
			return;
		}
		h.append(k, v);
	});
	h.set('content-security-policy', 'sandbox allow-scripts allow-forms allow-popups allow-modals');
	// The opaque origin's own requests are cross-origin to the Worker.
	h.set('access-control-allow-origin', '*');
	h.set('referrer-policy', 'no-referrer');
	h.set('cache-control', 'no-store');
	h.set('x-robots-tag', 'noindex, nofollow');
	h.set('x-content-type-options', 'nosniff');
	return h;
}
