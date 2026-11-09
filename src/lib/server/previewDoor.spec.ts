import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { door, signInUrl, RECHECK, OFFLINE_GRACE, type DoorDeps } from './previewDoor';
import {
	CALLBACK_PATH,
	COOKIE_NAME,
	TICKET_LIFE,
	cookieValue,
	mintTicket,
	readTicket,
	safeReturn,
	withoutOurCookie
} from './previewTicket';

const KEY = 'k'.repeat(48);
const OTHER_KEY = 'q'.repeat(48);
const NOW = 1_800_000_000;
const HOST = 'https://dev-x.example.dev';
const P = 'StillformGlass';

const member = fc.stringMatching(/^discord:[1-9][0-9]{1,18}$/);
const project = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,11}$/);
const nonceArb = fc.stringMatching(/^[A-Za-z0-9_-]{8,22}$/);

function deps(over: Partial<DoorDeps> = {}): DoorDeps {
	const spent = new Set<string>();
	return {
		key: KEY,
		project: P,
		slug: 'x',
		apollo: 'https://apollo.example',
		now: () => NOW,
		spend: (n) => (spent.has(n) ? false : (spent.add(n), true)),
		standing: async () => true,
		confirmed: new Map(),
		...over
	};
}

const nav = (path: string, cookie?: string) =>
	new Request(HOST + path, {
		headers: { 'sec-fetch-mode': 'navigate', ...(cookie ? { cookie } : {}) }
	});

async function callback(ticket: string, r = '/preview/x/', d = deps()) {
	const u = new URL(CALLBACK_PATH, HOST);
	u.searchParams.set('ticket', ticket);
	u.searchParams.set('r', r);
	return door(nav(u.pathname + u.search), d);
}

function setCookieOf(res: Response): string | null {
	const s = res.headers.get('set-cookie');
	return s && s.startsWith(`${COOKIE_NAME}=`) && !s.includes('Max-Age=0')
		? s.slice(COOKIE_NAME.length + 1).split(';')[0]
		: null;
}

describe('ticket — bound to kind, project, member and expiry', () => {
	it('round-trips only for the same kind, key and project, before expiry', async () => {
		await fc.assert(
			fc.asyncProperty(
				project,
				project,
				member,
				nonceArb,
				fc.integer({ min: 1, max: TICKET_LIFE }),
				async (p, q, m, n, life) => {
					const t = await mintTicket('ticket', { p, m, exp: NOW + life, n }, KEY);
					const c = await readTicket('ticket', t, KEY, p, NOW);
					expect(c?.m).toBe(m);
					expect(c?.p).toBe(p);
					expect(await readTicket('cookie', t, KEY, p, NOW)).toBeNull();
					expect(await readTicket('ticket', t, OTHER_KEY, p, NOW)).toBeNull();
					expect(await readTicket('ticket', t, KEY, p, NOW + life)).toBeNull();
					if (p.toLowerCase() !== q.toLowerCase()) {
						expect(await readTicket('ticket', t, KEY, q, NOW)).toBeNull();
					}
				}
			),
			{ numRuns: 60 }
		);
	});

	it('any tampering is refused', async () => {
		await fc.assert(
			fc.asyncProperty(
				member,
				nonceArb,
				fc.nat(),
				fc.integer({ min: 0, max: 63 }),
				async (m, n, at, ch) => {
					const t = await mintTicket('ticket', { p: P, m, exp: NOW + 60, n }, KEY);
					const i = at % t.length;
					const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
					const c = alpha[ch] === t[i] ? alpha[(ch + 1) % 64] : alpha[ch];
					const bad = t.slice(0, i) + c + t.slice(i + 1);
					const r = await readTicket('ticket', bad, KEY, P, NOW);
					// A change in the trailing pad bits of base64 can decode to the same bytes;
					// anything accepted must then be the same claims, never other ones.
					expect(r === null || (r.m === m && r.p === P && r.n === n)).toBe(true);
				}
			),
			{ numRuns: 100 }
		);
	});

	it('a ticket claiming a longer life than a ticket gets is refused', async () => {
		const t = await mintTicket(
			'ticket',
			{ p: P, m: 'discord:1', exp: NOW + 3600, n: 'abcdefgh' },
			KEY
		);
		expect(await readTicket('ticket', t, KEY, P, NOW)).toBeNull();
	});
});

describe('safeReturn — never off this host', () => {
	it('whatever comes in, what comes out is a same-host path', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.string(),
					fc.webUrl(),
					fc.constantFrom(
						'//evil.com',
						'/\\evil.com',
						'https://evil.com',
						'/\t/evil',
						'javascript:alert(1)'
					)
				),
				(r) => {
					const out = safeReturn(r, '/preview/x/');
					expect(out.startsWith('/')).toBe(true);
					expect(out[1]).not.toBe('/');
					expect(out).not.toMatch(/[\\\u0000-\u001f]/);
					expect(new URL(out, HOST).origin).toBe(HOST);
				}
			)
		);
	});
});

describe('door — the gate for a browser', () => {
	it('no cookie: a page goes to Apollo sign-in (not a 403), anything else 401', async () => {
		await fc.assert(
			fc.asyncProperty(fc.stringMatching(/^\/[a-z0-9/._-]{0,30}$/), async (path) => {
				const v = await door(nav(path), deps());
				expect(v.pass).toBe(false);
				if (v.pass) return;
				expect(v.response.status).toBe(302);
				const loc = new URL(v.response.headers.get('location')!);
				expect(loc.origin).toBe('https://apollo.example');
				expect(loc.pathname).toBe('/auth/preview/x');
				const sub = await door(new Request(HOST + path), deps());
				expect(!sub.pass && sub.response.status).toBe(401);
			}),
			{ numRuns: 30 }
		);
	});

	it('a good ticket sets the cookie once, redirects on-host, and the cookie then passes', async () => {
		await fc.assert(
			fc.asyncProperty(member, nonceArb, fc.string(), async (m, n, r) => {
				const d = deps();
				const t = await mintTicket('ticket', { p: P, m, exp: NOW + 60, n }, KEY);
				const v = await callback(t, r, d);
				if (v.pass) throw new Error('callback passed');
				expect(v.response.status).toBe(303);
				expect(new URL(v.response.headers.get('location')!, HOST).origin).toBe(HOST);
				const set = v.response.headers.get('set-cookie')!;
				expect(set).toMatch(/HttpOnly/);
				expect(set).toMatch(/Secure/);
				expect(set).toMatch(/SameSite=Lax/);
				const value = setCookieOf(v.response)!;
				const again = await callback(t, r, d);
				expect(!again.pass && setCookieOf(again.response)).toBe(null);
				expect(!again.pass && again.response.status).toBe(403);
				const in_ = await door(nav('/preview/x/', `a=b; ${COOKIE_NAME}=${value}`), d);
				expect(in_).toEqual({ pass: true, member: m });
			}),
			{ numRuns: 40 }
		);
	});

	it('the cookie is never set without a valid ticket', async () => {
		const forgedKinds = async (m: string, n: string) => [
			await mintTicket('ticket', { p: P, m, exp: NOW - 1, n }, KEY), // expired
			await mintTicket('ticket', { p: 'Other', m, exp: NOW + 60, n }, KEY), // other project
			await mintTicket('ticket', { p: P, m, exp: NOW + 60, n }, OTHER_KEY), // wrong key
			await mintTicket('cookie', { p: P, m, exp: NOW + 60, n }, KEY), // a cookie, not a ticket
			''
		];
		await fc.assert(
			fc.asyncProperty(member, nonceArb, fc.string(), async (m, n, junk) => {
				for (const t of [...(await forgedKinds(m, n)), junk]) {
					const v = await callback(t);
					expect(v.pass).toBe(false);
					if (!v.pass) {
						expect(v.response.status).toBe(403);
						expect(setCookieOf(v.response)).toBeNull();
					}
				}
			}),
			{ numRuns: 30 }
		);
	});

	it('a forged, expired or other-project cookie does not pass', async () => {
		await fc.assert(
			fc.asyncProperty(member, nonceArb, async (m, n) => {
				for (const c of [
					await mintTicket('cookie', { p: P, m, exp: NOW - 1, n }, KEY),
					await mintTicket('cookie', { p: 'Other', m, exp: NOW + 60, n }, KEY),
					await mintTicket('cookie', { p: P, m, exp: NOW + 60, n }, OTHER_KEY),
					await mintTicket('ticket', { p: P, m, exp: NOW + 60, n }, KEY)
				]) {
					const v = await door(nav('/preview/x/', `${COOKIE_NAME}=${c}`), deps());
					expect(v.pass).toBe(false);
				}
			}),
			{ numRuns: 30 }
		);
	});

	it('revocation: a "no" from the Worker ends it at the next recheck; offline grace is bounded', async () => {
		const m = 'discord:42';
		const c = await mintTicket('cookie', { p: P, m, exp: NOW + 3600, n: 'abcdefgh' }, KEY);
		let t = NOW;
		let answer: boolean | null = true;
		const d = deps({ now: () => t, standing: async () => answer });
		const req = () => nav('/preview/x/', `${COOKIE_NAME}=${c}`);
		expect((await door(req(), d)).pass).toBe(true);
		answer = false;
		t += RECHECK - 1;
		expect((await door(req(), d)).pass).toBe(true);
		t += 1;
		const v = await door(req(), d);
		expect(v.pass).toBe(false);
		expect(!v.pass && v.response.headers.get('set-cookie')).toMatch(/Max-Age=0/);

		// Offline: the last yes stands only for OFFLINE_GRACE.
		t = NOW;
		answer = true;
		const d2 = deps({ now: () => t, standing: async () => answer });
		expect((await door(req(), d2)).pass).toBe(true);
		answer = null;
		t += OFFLINE_GRACE - 1;
		expect((await door(req(), d2)).pass).toBe(true);
		t += 1;
		expect((await door(req(), d2)).pass).toBe(false);

		// Never confirmed and unreachable: no.
		const d3 = deps({ standing: async () => null });
		expect((await door(req(), d3)).pass).toBe(false);
	});
});

describe('cookie helpers', () => {
	it('our cookie is found, and removed before the dev server sees the header', () => {
		fc.assert(
			fc.property(
				fc.array(fc.stringMatching(/^[a-z]{1,6}=[a-z0-9]{0,6}$/), { maxLength: 4 }),
				fc.stringMatching(/^[A-Za-z0-9._-]{1,40}$/),
				(others, v) => {
					const h = [...others, `${COOKIE_NAME}=${v}`].join('; ');
					expect(cookieValue(h)).toBe(v);
					const rest = withoutOurCookie(h);
					expect(rest ?? '').not.toContain(COOKIE_NAME);
				}
			)
		);
	});

	it('signInUrl stays on Apollo', () => {
		expect(new URL(signInUrl('https://apollo.example', 'x', '//evil.com')).origin).toBe(
			'https://apollo.example'
		);
	});
});

import { devPathAllowed } from './previewDoor';
describe('devPathAllowed — what an open dev server may serve', () => {
	const CWD = '/home/u/site';
	it('refuses secrets, dot paths, traversal and /@fs/ outside the project', () => {
		for (const p of [
			'/.env',
			'/.env.local',
			'/%2eenv',
			'/.dev.vars',
			'/.git/config',
			'/.wrangler/state/x',
			'/certs/server.pem',
			'/a/b.key',
			'/@fs/home/u/.ssh/id_ed25519',
			'/@fs/home/u/.config/apollo/preview.key',
			'/@fs/home/u/site/.env',
			'/@fs/home/u/site-other/x.js',
			'/@fs/etc/passwd',
			'/a/../../etc/passwd',
			'/a/%2e%2e/b',
			'/%E0%A4%A',
			'/@fs/home/u/site/.svelte-kit/ambient.d.ts',
			'/@fs/home/u/site/.svelte-kit/output/server/index.js',
			'/@fs/home/u/site/.svelte-kit/generated/../../.env',
			'/.svelte-kit/tsconfig.json'
		]) {
			expect(devPathAllowed(p, CWD), p).toBe(false);
		}
	});
	it('lets the site through', () => {
		for (const p of [
			'/',
			'/about',
			'/api/auth/github',
			'/@vite/client',
			'/src/lib/x.svelte',
			'/node_modules/.vite/deps/svelte.js',
			'/@fs/home/u/site/node_modules/@sveltejs/kit/src/runtime/client/entry.js',
			'/.well-known/security.txt',
			'/@fs/home/u/site/.svelte-kit/generated/client/app.js',
			'/@fs/home/u/site/.svelte-kit/runtime/client/entry.js'
		]) {
			expect(devPathAllowed(p, CWD), p).toBe(true);
		}
	});
	it('any path with a dot segment other than .vite/.well-known is refused', () => {
		fc.assert(
			fc.property(
				fc.array(fc.stringMatching(/^[a-z0-9]{1,5}$/), { maxLength: 3 }),
				fc.stringMatching(/^\.[a-z]{1,6}$/),
				(pre, dot) => {
					fc.pre(dot !== '.vite');
					expect(devPathAllowed('/' + [...pre, dot, 'x'].join('/'), CWD)).toBe(false);
					expect(devPathAllowed('/@fs/elsewhere/' + pre.join('/'), CWD)).toBe(false);
				}
			)
		);
	});
});
