/**
 * The browser door to a live preview (docs/preview.md, "Opening the preview in
 * a browser tab"). David, 2026-11-09: open `dev-<project>.davis9001.dev` in a
 * normal tab, behind a Discord sign-in, for the people granted the project.
 *
 * Two signed objects, both HMAC-SHA-256 under the preview key that the Worker
 * (`APOLLO_PREVIEW_KEY`) and the gate (`~/.config/apollo/preview.key`) already
 * share — the gate never holds `AUTH_SECRET`, and the key never reaches a
 * browser. Each is domain-separated, so neither is ever the other, nor the
 * frame token (`apollo-preview-v1|` under AUTH_SECRET), nor a pass:
 *
 *   ticket  `apollo-preview-ticket-v1|`  minted by the Worker after the board's
 *           check (`mayPreview`), 2 minutes, single use (nonce `n`), carried
 *           in the callback URL to the gate.
 *   cookie  `apollo-preview-cookie-v1|`  minted by the gate when it spends a
 *           good ticket, 12 hours, HttpOnly on the preview hostname only.
 *
 * Both are bound to one project and one member. No imports: the gate runs this
 * under Bun, the Worker under workerd, and both reach for WebCrypto.
 */

export const TICKET_LIFE = 120;
export const COOKIE_LIFE = 12 * 60 * 60;
/** `__Host-`: Secure, Path=/, no Domain — the browser holds it to this one hostname. */
export const COOKIE_NAME = '__Host-apollo_preview';
export const CALLBACK_PATH = '/__apollo/callback';

export type Kind = 'ticket' | 'cookie';

export interface TicketClaims {
	/** The project name, as previews.config.ts names it. */
	p: string;
	/** The member it was minted for (`discord:<id>`). */
	m: string;
	/** Expiry, unix seconds. */
	exp: number;
	/** A nonce, so a ticket is spent once. */
	n: string;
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

async function mac(kind: Kind, key: string, payload: string): Promise<string> {
	const k = await crypto.subtle.importKey(
		'raw',
		enc.encode(`apollo-preview-${kind}-v1|${key}`),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(payload))));
}

/** Constant-time string equality. */
export function same(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let d = 0;
	for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return d === 0;
}

export function nonce(): string {
	return b64url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function mintTicket(kind: Kind, claims: TicketClaims, key: string): Promise<string> {
	if (!key || key.length < 32) throw new Error('no preview key');
	const body = b64url(enc.encode(JSON.stringify(claims)));
	return `${body}.${await mac(kind, key, body)}`;
}

/**
 * The claims, when the thing is well formed, signed with this key for this
 * kind, unexpired, not absurdly long-lived, and for this project. Anything
 * else is null.
 */
export async function readTicket(
	kind: Kind,
	token: string | null | undefined,
	key: string,
	project: string,
	now = Math.floor(Date.now() / 1000)
): Promise<TicketClaims | null> {
	if (!key || key.length < 32 || typeof token !== 'string' || token.length > 2048) return null;
	const [body, sig, extra] = token.split('.');
	if (!body || !sig || extra !== undefined) return null;
	if (!same(sig, await mac(kind, key, body))) return null;
	const raw = unb64url(body);
	if (!raw) return null;
	let c: TicketClaims;
	try {
		c = JSON.parse(new TextDecoder().decode(raw));
	} catch {
		return null;
	}
	if (
		typeof c?.p !== 'string' ||
		typeof c?.m !== 'string' ||
		typeof c?.n !== 'string' ||
		typeof c?.exp !== 'number' ||
		!Number.isFinite(c.exp)
	) {
		return null;
	}
	if (c.exp <= now) return null;
	// A signed claim of a longer life than this kind ever gets is refused too.
	if (c.exp > now + (kind === 'ticket' ? TICKET_LIFE : COOKIE_LIFE) + 60) return null;
	if (c.p.toLowerCase() !== project.toLowerCase()) return null;
	return c;
}

/**
 * A return path that stays on the preview hostname: a single leading slash,
 * no scheme, no `//` or `/\` (both read as another host by a browser), no
 * backslash or control character anywhere, and not the callback itself.
 * Anything else becomes `fallback`. The callback builds its redirect as a bare
 * path, so even a path that passed would resolve against this host.
 */
export function safeReturn(r: string | null | undefined, fallback: string): string {
	if (typeof r !== 'string' || r.length === 0 || r.length > 1024) return fallback;
	if (r[0] !== '/' || r[1] === '/' || r[1] === '\\') return fallback;
	// eslint-disable-next-line no-control-regex
	if (/[\\\u0000-\u001f\u007f]/.test(r)) return fallback;
	if (r.startsWith(CALLBACK_PATH)) return fallback;
	return r;
}

/** One cookie's value out of a Cookie header. */
export function cookieValue(header: string | null, name = COOKIE_NAME): string | null {
	if (!header) return null;
	for (const part of header.split(';')) {
		const i = part.indexOf('=');
		if (i < 0) continue;
		if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
	}
	return null;
}

/** The Cookie header with ours removed, so the dev server never sees it; null when nothing is left. */
export function withoutOurCookie(header: string | null, name = COOKIE_NAME): string | null {
	if (!header) return null;
	const rest = header
		.split(';')
		.map((s) => s.trim())
		.filter((s) => s && s.slice(0, s.indexOf('=') < 0 ? s.length : s.indexOf('=')).trim() !== name);
	return rest.length ? rest.join('; ') : null;
}

export function setCookie(value: string, maxAge = COOKIE_LIFE): string {
	return `${COOKIE_NAME}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearCookie(): string {
	return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}
