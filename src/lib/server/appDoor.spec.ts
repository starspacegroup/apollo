import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	APP_KEY_HEADER,
	APP_TICKET_HEADER,
	APP_TICKET_LIFE,
	configured,
	decide,
	downstreamHeaders,
	handleAppRequest,
	handleAppSocket,
	isAppPath,
	readAppTicket,
	sameOrigin,
	signAppTicket,
	upstreamHeaders,
	upstreamUrl,
	type AppEnv,
	type Facts
} from './appDoor';

const OWNER = 'discord:1';
const KEY = 'a'.repeat(64);
const ENV: AppEnv = {
	APOLLO_APP_ORIGIN: 'https://home.example',
	APOLLO_APP_KEY: KEY,
	APOLLO_OWNER: OWNER,
	AUTH_SECRET: 'a secret that is long enough'
};
const SITE = 'https://apollo.example';

const facts = fc.record({
	signedIn: fc.boolean(),
	owner: fc.boolean(),
	granted: fc.boolean(),
	configured: fc.boolean(),
	readOnlyVerb: fc.boolean(),
	socket: fc.boolean(),
	sameOrigin: fc.boolean()
}) as fc.Arbitrary<Facts>;

/** A fetch that records what it was asked and answers as told. */
function home(answer: () => Response = () => new Response('<html>app</html>')) {
	const calls: { url: string; headers: Headers; method: string }[] = [];
	const f = (async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({
			url: String(url),
			headers: new Headers(init?.headers),
			method: init?.method ?? 'GET'
		});
		return answer();
	}) as typeof fetch;
	return { f, calls };
}

describe('the proved rule, as the Worker calls it', () => {
	it('passes nobody but the owner, whatever else is true', () => {
		fc.assert(
			fc.property(facts, (f) => {
				if (decide(f) === 'proxy') {
					expect(f.signedIn && f.owner && f.configured && f.readOnlyVerb).toBe(true);
					if (f.socket) expect(f.sameOrigin).toBe(true);
				}
			})
		);
	});

	it('is not moved by a grant', () => {
		fc.assert(
			fc.property(facts, (f) => {
				expect(decide({ ...f, granted: !f.granted })).toBe(decide(f));
			})
		);
	});

	it('lets the owner in', () => {
		const base: Facts = {
			signedIn: true,
			owner: true,
			granted: false,
			configured: true,
			readOnlyVerb: true,
			socket: false,
			sameOrigin: false
		};
		expect(decide(base)).toBe('proxy');
		expect(decide({ ...base, socket: true, sameOrigin: true })).toBe('proxy');
		expect(decide({ ...base, socket: true })).toBe('bad-origin');
		expect(decide({ ...base, signedIn: false })).toBe('login');
		expect(decide({ ...base, owner: false, granted: true })).toBe('forbidden');
		expect(decide({ ...base, configured: false })).toBe('unconfigured');
		expect(decide({ ...base, readOnlyVerb: false })).toBe('forbidden');
	});
});

describe('the facts', () => {
	it('knows its own paths', () => {
		expect(isAppPath('/app')).toBe(true);
		expect(isAppPath('/app/ws')).toBe(true);
		expect(isAppPath('/apple')).toBe(false);
		expect(isAppPath('/api/app')).toBe(false);
	});

	it('takes the prefix off and keeps the rest', () => {
		expect(upstreamUrl('https://h', '/app', '')).toBe('https://h/');
		expect(upstreamUrl('https://h', '/app/roomfile/7', '?x=1')).toBe('https://h/roomfile/7?x=1');
		expect(upstreamUrl('https://h', '/board', '')).toBeNull();
	});

	it('never sends a request anywhere but home', () => {
		fc.assert(
			fc.property(fc.webPath(), fc.webQueryParameters(), (path, q) => {
				const u = upstreamUrl('https://home.example', `/app${path}`, q ? `?${q}` : '');
				if (u !== null) expect(new URL(u).origin).toBe('https://home.example');
			})
		);
	});

	it('is configured only with an https address and a real key', () => {
		expect(configured('https://home.example', KEY)).toBe(true);
		expect(configured('http://home.example', KEY)).toBe(false);
		expect(configured('http://127.0.0.1:4417', KEY)).toBe(true);
		expect(configured('http://127.0.0.1.evil.test', KEY)).toBe(false);
		expect(configured('https://home.example/path', KEY)).toBe(false);
		expect(configured('https://home.example', 'short')).toBe(false);
		expect(configured(undefined, KEY)).toBe(false);
		expect(configured('https://home.example', undefined)).toBe(false);
	});

	it('reads the origin exactly', () => {
		expect(sameOrigin(SITE, `${SITE}/app/ws`)).toBe(true);
		expect(sameOrigin('https://apollo.example.evil.test', `${SITE}/app/ws`)).toBe(false);
		expect(sameOrigin('http://apollo.example', `${SITE}/app/ws`)).toBe(false);
		expect(sameOrigin(null, `${SITE}/app/ws`)).toBe(false);
		expect(sameOrigin('null', `${SITE}/app/ws`)).toBe(false);
	});

	it('sends home the key and never the session', () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), (cookie, auth) => {
				const from = new Headers({ accept: 'text/html' });
				try {
					from.set('cookie', cookie);
					from.set('authorization', auth);
				} catch {
					return; // not a value a header can hold
				}
				const h = upstreamHeaders(from, KEY);
				expect(h.get(APP_KEY_HEADER)).toBe(KEY);
				expect(h.has('cookie')).toBe(false);
				expect(h.has('authorization')).toBe(false);
			})
		);
	});

	it('never hands the browser a cookie or the key', () => {
		const h = downstreamHeaders(
			new Headers({
				'content-type': 'text/html',
				'set-cookie': 'x=1',
				[APP_KEY_HEADER]: KEY,
				'x-other': 'y'
			})
		);
		expect(h.get('content-type')).toBe('text/html');
		expect(h.has('set-cookie')).toBe(false);
		expect(h.has(APP_KEY_HEADER)).toBe(false);
		expect(h.has('x-other')).toBe(false);
		expect(h.get('cache-control')).toBe('private, no-store');
		expect(h.get('x-frame-options')).toBe('DENY');
	});
});

describe('the ticket', () => {
	it('reads back what was signed, until it is old', async () => {
		const t = await signAppTicket(OWNER, 's3cret', 1000);
		expect((await readAppTicket(t, 's3cret', 1001))?.id).toBe(OWNER);
		expect(await readAppTicket(t, 's3cret', 1000 + APP_TICKET_LIFE)).toBeNull();
		expect(await readAppTicket(t, 'another', 1001)).toBeNull();
		expect(await readAppTicket(t, '', 1001)).toBeNull();
		expect(await readAppTicket(null, 's3cret', 1001)).toBeNull();
	});

	it('is ticket-shaped, as the app at home requires before it writes it', async () => {
		expect(await signAppTicket(OWNER, 's3cret')).toMatch(/^[A-Za-z0-9_.-]+$/);
	});

	it('is not opened by anything but itself', async () => {
		const t = await signAppTicket(OWNER, 's3cret', 1000);
		await fc.assert(
			fc.asyncProperty(fc.string(), async (other) => {
				if (other === t) return;
				expect(await readAppTicket(other, 's3cret', 1001)).toBeNull();
			}),
			{ numRuns: 60 }
		);
		// One character changed, anywhere, and it is no ticket.
		await fc.assert(
			fc.asyncProperty(fc.nat(t.length - 1), async (i) => {
				const c = t[i] === 'A' ? 'B' : 'A';
				const bad = t.slice(0, i) + c + t.slice(i + 1);
				expect(await readAppTicket(bad, 's3cret', 1001)).toBeNull();
			}),
			{ numRuns: 60 }
		);
	});

	it('made for another member names that member, and no other', async () => {
		const t = await signAppTicket('discord:2', 's3cret', 1000);
		expect((await readAppTicket(t, 's3cret', 1001))?.id).toBe('discord:2');
	});
});

describe('a page', () => {
	it('goes home for the owner, with the key and a ticket, without the cookie', async () => {
		const h = home();
		const res = await handleAppRequest(
			new Request(`${SITE}/app`, { headers: { cookie: 'session=1' } }),
			OWNER,
			ENV,
			'/login',
			h.f
		);
		expect(res.status).toBe(200);
		expect(h.calls).toHaveLength(1);
		expect(h.calls[0].url).toBe('https://home.example/');
		expect(h.calls[0].headers.get(APP_KEY_HEADER)).toBe(KEY);
		expect(h.calls[0].headers.has('cookie')).toBe(false);
		const ticket = h.calls[0].headers.get(APP_TICKET_HEADER);
		expect((await readAppTicket(ticket, ENV.AUTH_SECRET))?.id).toBe(OWNER);
		expect(res.headers.get('cache-control')).toBe('private, no-store');
	});

	it('gives a file no ticket', async () => {
		const h = home();
		await handleAppRequest(new Request(`${SITE}/app/roomfile/3`), OWNER, ENV, '/login', h.f);
		expect(h.calls[0].url).toBe('https://home.example/roomfile/3');
		expect(h.calls[0].headers.has(APP_TICKET_HEADER)).toBe(false);
	});

	it('sends nobody else home: not a guest, not an admin, not a stranger', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.string({ minLength: 1 }), { nil: null }),
				fc.constantFrom('/app', '/app/', '/app/roomfile/1', '/app/opened/x'),
				async (member, path) => {
					fc.pre(member !== OWNER);
					const h = home();
					const res = await handleAppRequest(
						new Request(`${SITE}${path}`),
						member,
						ENV,
						'/login',
						h.f
					);
					expect(h.calls).toHaveLength(0);
					expect(res.status).toBe(member ? 403 : 303);
				}
			),
			{ numRuns: 80 }
		);
	});

	it('passes nothing when home is not set up, and nothing but reads', async () => {
		const h = home();
		const none = await handleAppRequest(
			new Request(`${SITE}/app`),
			OWNER,
			{ ...ENV, APOLLO_APP_KEY: undefined },
			'/login',
			h.f
		);
		expect(none.status).toBe(503);
		const post = await handleAppRequest(
			new Request(`${SITE}/app`, { method: 'POST', body: 'x' }),
			OWNER,
			ENV,
			'/login',
			h.f
		);
		expect(post.status).toBe(403);
		expect(h.calls).toHaveLength(0);
	});

	it('says home is away, and never shows what home said', async () => {
		for (const answer of [
			() => new Response('not for you', { status: 401 }),
			() => new Response('secret trace', { status: 502 }),
			() => {
				throw new Error('no route');
			}
		]) {
			const res = await handleAppRequest(
				new Request(`${SITE}/app`),
				OWNER,
				ENV,
				'/login',
				home(answer).f
			);
			expect(res.status).toBe(502);
			const text = await res.text();
			expect(text).not.toContain('secret trace');
			expect(text).not.toContain('not for you');
		}
	});
});

describe('the socket', () => {
	const ask = (ticket: string | null, origin: string | null = SITE, upgrade = true) => {
		const headers = new Headers();
		if (upgrade) headers.set('upgrade', 'websocket');
		if (origin) headers.set('origin', origin);
		return new Request(`${SITE}/app/ws${ticket ? `?t=${ticket}` : ''}`, { headers });
	};

	it('opens for the owner, from this site, and the ticket stays here', async () => {
		const h = home(() => new Response('upgraded'));
		const t = await signAppTicket(OWNER, ENV.AUTH_SECRET!);
		const res = await handleAppSocket(ask(t), ENV, h.f);
		expect(await res.text()).toBe('upgraded');
		expect(h.calls[0].url).toBe('https://home.example/ws');
		expect(h.calls[0].headers.get(APP_KEY_HEADER)).toBe(KEY);
		expect(h.calls[0].headers.get('upgrade')).toBe('websocket');
	});

	it('does not open from another site, even with the owner’s ticket', async () => {
		const h = home();
		const t = await signAppTicket(OWNER, ENV.AUTH_SECRET!);
		expect((await handleAppSocket(ask(t, 'https://evil.test'), ENV, h.f)).status).toBe(403);
		expect((await handleAppSocket(ask(t, null), ENV, h.f)).status).toBe(403);
		expect(h.calls).toHaveLength(0);
	});

	it('does not open without a ticket, with an old one, or with somebody else’s', async () => {
		const h = home();
		expect((await handleAppSocket(ask(null), ENV, h.f)).status).toBe(401);
		const old = await signAppTicket(OWNER, ENV.AUTH_SECRET!, 1000);
		expect((await handleAppSocket(ask(old), ENV, h.f)).status).toBe(401);
		const guest = await signAppTicket('discord:2', ENV.AUTH_SECRET!);
		expect((await handleAppSocket(ask(guest), ENV, h.f)).status).toBe(403);
		const forged = await signAppTicket(OWNER, 'a different secret');
		expect((await handleAppSocket(ask(forged), ENV, h.f)).status).toBe(401);
		expect(h.calls).toHaveLength(0);
	});

	it('is a socket or nothing', async () => {
		const h = home();
		const t = await signAppTicket(OWNER, ENV.AUTH_SECRET!);
		expect((await handleAppSocket(ask(t, SITE, false), ENV, h.f)).status).toBe(426);
		expect(h.calls).toHaveLength(0);
	});

	it('whatever arrives, home is asked only for the owner from this site', async () => {
		const good = await signAppTicket(OWNER, ENV.AUTH_SECRET!);
		await fc.assert(
			fc.asyncProperty(
				fc.oneof(fc.constant(good), fc.string(), fc.constant(null)),
				fc.oneof(fc.constant(SITE), fc.webUrl(), fc.constant(null)),
				async (ticket, origin) => {
					const h = home();
					let req: Request;
					try {
						req = ask(ticket === null ? null : encodeURIComponent(ticket), origin);
					} catch {
						return;
					}
					await handleAppSocket(req, ENV, h.f);
					if (h.calls.length > 0) {
						expect(ticket).toBe(good);
						expect(origin).toBe(SITE);
					}
				}
			),
			{ numRuns: 80 }
		);
	});
});
