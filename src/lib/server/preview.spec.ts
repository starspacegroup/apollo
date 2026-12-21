import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { covers, gate, type Grant, type Level } from './access';
import {
	KEY_HEADER,
	downstreamHeaders,
	mayPreview,
	mintPreviewToken,
	parsePreviewPath,
	previewSrc,
	readPreviewToken,
	rewriteBody,
	upstreamHeaders
} from './preview';
import { handlePreview, type PreviewDeps } from './previewProxy';
import type { PreviewSite } from './previews.config';

const SECRET = 'test-secret-0123456789abcdef0123456789';
const KEY = 'k'.repeat(48);
const OWNER = 'discord:1';
const NOW = 1_800_000_000;

const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{0,11}$/);
const member = fc.stringMatching(/^discord:[1-9][0-9]{1,8}$/).filter((m) => m !== OWNER);
const level = fc.constantFrom<Level>('none', 'view', 'member', 'manager');

describe('mayPreview — the board rule, on the preview', () => {
	it('the owner always; nobody signed out ever', () => {
		fc.assert(
			fc.property(name, (p) => {
				expect(mayPreview(OWNER, [OWNER], null, [], p)).toBe(true);
				expect(mayPreview(null, [OWNER], 'guest', [], p)).toBe(false);
			})
		);
	});

	it('a guest sees exactly the projects a grant of theirs covers', () => {
		fc.assert(
			fc.property(
				member,
				fc.array(fc.record({ project: fc.oneof(name, fc.constant('*')), level }), {
					maxLength: 5
				}),
				name,
				(m, gs, p) => {
					const grants: Grant[] = gs.map((g) => ({
						member: m,
						project: g.project,
						level: g.level,
						granted_by: OWNER,
						granted_at: 0
					}));
					const expected = grants.some((g) => g.level !== 'none' && covers(g.project, p));
					expect(mayPreview(m, [OWNER], 'guest', grants, p)).toBe(expected);
				}
			)
		);
	});

	it("somebody else's grant never lets a guest in", () => {
		fc.assert(
			fc.property(member, member, name, (a, b, p) => {
				fc.pre(a !== b);
				const g: Grant = {
					member: b,
					project: p,
					level: 'manager',
					granted_by: OWNER,
					granted_at: 0
				};
				expect(mayPreview(a, [OWNER], 'guest', [g], p)).toBe(false);
			})
		);
	});

	it('nested covers; a prefix that is not a path step does not', () => {
		const g = (project: string): Grant => ({
			member: 'discord:9',
			project,
			level: 'view',
			granted_by: OWNER,
			granted_at: 0
		});
		expect(
			mayPreview('discord:9', [OWNER], 'guest', [g('StillformGlass')], 'StillformGlass/site')
		).toBe(true);
		expect(mayPreview('discord:9', [OWNER], 'guest', [g('Still')], 'StillformGlass')).toBe(false);
		expect(mayPreview('discord:9', [OWNER], 'admin', [], 'Anything')).toBe(true);
		// A stored owner role the Worker does not name is not ownership.
		expect(mayPreview('discord:9', [OWNER], 'owner', [], 'Anything')).toBe(false);
	});

	it('the gate lets a guest reach /api/preview/ (the handler judges the project) but not past it', () => {
		expect(gate('/api/preview/StillformGlass', 'discord:9', [OWNER], true)).toBe('guest');
		expect(gate('/api/preview/StillformGlass', 'discord:9', [OWNER], false)).toBe('deny');
		expect(gate('/api/preview/StillformGlass', null, [OWNER], false)).toBe('unauthorized');
	});
});

describe('the preview token', () => {
	it('reads back for its own project, and for no other', async () => {
		await fc.assert(
			fc.asyncProperty(name, name, member, async (p, q, m) => {
				const t = await mintPreviewToken({ p, m, exp: NOW + 60 }, SECRET);
				expect((await readPreviewToken(t, SECRET, p, NOW))?.m).toBe(m);
				if (p.toLowerCase() !== q.toLowerCase()) {
					expect(await readPreviewToken(t, SECRET, q, NOW)).toBeNull();
				}
			})
		);
	});

	it('is dead at its expiry, under another secret, or with any character changed', async () => {
		await fc.assert(
			fc.asyncProperty(name, member, fc.nat(), async (p, m, i) => {
				const t = await mintPreviewToken({ p, m, exp: NOW + 60 }, SECRET);
				expect(await readPreviewToken(t, SECRET, p, NOW + 60)).toBeNull();
				expect(await readPreviewToken(t, SECRET + 'x', p, NOW)).toBeNull();
				expect(await readPreviewToken(t, '', p, NOW)).toBeNull();
				const at = i % t.length;
				const c = t[at] === 'A' ? 'B' : 'A';
				const bent = t.slice(0, at) + c + t.slice(at + 1);
				const r = await readPreviewToken(bent, SECRET, p, NOW);
				// A flipped character either breaks the signature or, in the
				// last base64 digit's padding bits, decodes to the same claims.
				if (r) expect(r).toEqual({ p, m, exp: NOW + 60 });
			})
		);
	});

	it('is not the pass: a token signed by the raw secret with no domain tag fails', async () => {
		const body = btoa(JSON.stringify({ p: 'X', m: OWNER, exp: NOW + 60 }))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '');
		expect(await readPreviewToken(`${body}.AAAA`, SECRET, 'X', NOW)).toBeNull();
	});
});

describe('paths and bodies', () => {
	const token = fc.stringMatching(/^[A-Za-z0-9_-]{4,40}\.[A-Za-z0-9_-]{4,40}$/);
	const slug = fc.stringMatching(/^[a-z][a-z0-9-]{0,15}$/);

	it('the src parses back to its slug and token', () => {
		fc.assert(
			fc.property(slug, token, (s, t) => {
				expect(parsePreviewPath(previewSrc(s, t))).toEqual({ slug: s, token: t, rest: '/' });
			})
		);
	});

	it('a path with no token is not a preview path', () => {
		expect(parsePreviewPath('/preview/stillformglass/')).toBeNull();
		expect(parsePreviewPath('/preview/stillformglass/src/app.js')).toBeNull();
		expect(parsePreviewPath('/preview/Up/~abc/')).toBeNull();
	});

	it('every bare base gains the token once; a second pass changes nothing; other slugs are untouched', () => {
		fc.assert(
			fc.property(
				slug,
				token,
				fc.array(fc.constantFrom('"', "'", '/x', '?q', ' ', 'z'), { maxLength: 6 }),
				(s, t, tails) => {
					const text = tails.map((x) => `/preview/${s}${x}`).join('|') + `|/preview/${s}-other/`;
					const once = rewriteBody(text, s, t);
					expect(rewriteBody(once, s, t)).toBe(once);
					expect(once).toContain(`/preview/${s}-other/`);
					expect(once).not.toContain(`/preview/${s}-other/~`);
					for (const m of once.matchAll(new RegExp(`/preview/${s}(?![a-z0-9-])`, 'g'))) {
						expect(once.slice(m.index! + `/preview/${s}`.length).startsWith(`/~${t}`)).toBe(true);
					}
				}
			)
		);
	});

	it('nothing about the viewer goes up, and the key always does', () => {
		const h = upstreamHeaders(
			new Headers({
				cookie: 'apollo_pass=secret',
				authorization: 'Bearer pass',
				[KEY_HEADER]: 'forged',
				accept: 'text/html'
			}),
			KEY
		);
		expect(h.get('cookie')).toBeNull();
		expect(h.get('authorization')).toBeNull();
		expect(h.get(KEY_HEADER)).toBe(KEY);
		expect(h.get('accept')).toBe('text/html');
	});

	it('nothing the site says can set a cookie on Apollo or escape the sandbox', () => {
		const h = downstreamHeaders(
			new Headers({
				'set-cookie': 'apollo_pass=evil; Path=/',
				'content-security-policy': "default-src 'self'",
				'content-type': 'text/html'
			})
		);
		expect(h.get('set-cookie')).toBeNull();
		expect(h.get('content-security-policy')).toMatch(/^sandbox /);
		expect(h.get('content-security-policy')).not.toContain('allow-same-origin');
	});
});

describe('handlePreview', () => {
	const table: Record<string, PreviewSite> = {
		Alpha: { slug: 'alpha', origin: 'https://alpha-dev.example' },
		Beta: { slug: 'beta', origin: 'https://beta-dev.example' },
		Gamma: { slug: 'gamma', origin: null }
	};

	function deps(
		grants: Record<string, Grant[]>,
		upstream?: Response
	): PreviewDeps & { calls: string[] } {
		const calls: string[] = [];
		return {
			secret: SECRET,
			key: KEY,
			owners: [OWNER],
			table,
			now: NOW,
			calls,
			standing: async (m) => ({ role: 'guest', grants: grants[m] ?? [] }),
			fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(String(input));
				expect(new Headers(init?.headers).get(KEY_HEADER)).toBe(KEY);
				return (
					upstream ??
					new Response('<a href="/preview/alpha/x">x</a>', {
						headers: { 'content-type': 'text/html', 'set-cookie': 'a=b' }
					})
				);
			}) as unknown as typeof fetch
		};
	}
	const grant = (m: string, project: string): Grant => ({
		member: m,
		project,
		level: 'view',
		granted_by: OWNER,
		granted_at: 0
	});
	const page = (path: string) =>
		new Request(`https://apollo.example${path}`, { headers: { 'sec-fetch-dest': 'iframe' } });

	it('a token for one project never reaches another project upstream', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom('Alpha', 'Beta'),
				fc.constantFrom('alpha', 'beta'),
				async (minted, slug) => {
					const d = deps({
						'discord:7': [grant('discord:7', 'Alpha'), grant('discord:7', 'Beta')]
					});
					const t = await mintPreviewToken({ p: minted, m: 'discord:7', exp: NOW + 60 }, SECRET);
					const r = await handlePreview(page(`/preview/${slug}/~${t}/`), d);
					if (minted.toLowerCase() === slug) {
						expect(r.status).toBe(200);
						expect(d.calls).toEqual([`https://${slug}-dev.example/preview/${slug}/`]);
					} else {
						expect(r.status).toBe(401);
						expect(d.calls).toEqual([]);
					}
				}
			)
		);
	});

	it('a page load re-checks the grant: taken back, refused, and nothing goes upstream', async () => {
		const d = deps({});
		const t = await mintPreviewToken({ p: 'Alpha', m: 'discord:7', exp: NOW + 60 }, SECRET);
		const r = await handlePreview(page(`/preview/alpha/~${t}/`), d);
		expect(r.status).toBe(403);
		expect(d.calls).toEqual([]);
	});

	it('no token, a bad token, or no key: refused before the dev side', async () => {
		const d = deps({ 'discord:7': [grant('discord:7', 'Alpha')] });
		expect((await handlePreview(page('/preview/alpha/'), d)).status).toBe(404);
		expect((await handlePreview(page('/preview/alpha/~abc.def/'), d)).status).toBe(401);
		const t = await mintPreviewToken({ p: 'Alpha', m: OWNER, exp: NOW + 60 }, SECRET);
		expect((await handlePreview(page(`/preview/alpha/~${t}/`), { ...d, key: '' })).status).toBe(
			503
		);
		expect(d.calls).toEqual([]);
	});

	it('a project with no dev server says so', async () => {
		const d = deps({});
		const t = await mintPreviewToken({ p: 'Gamma', m: OWNER, exp: NOW + 60 }, SECRET);
		const r = await handlePreview(page(`/preview/gamma/~${t}/`), d);
		expect(r.status).toBe(404);
		expect(await r.text()).toContain('no dev server yet');
	});

	it('the page comes back sandboxed, cookie-less, with its links carrying the token', async () => {
		const d = deps({});
		const t = await mintPreviewToken({ p: 'Alpha', m: OWNER, exp: NOW + 60 }, SECRET);
		const r = await handlePreview(page(`/preview/alpha/~${t}/?q=1`), d);
		expect(d.calls).toEqual(['https://alpha-dev.example/preview/alpha/?q=1']);
		expect(r.headers.get('set-cookie')).toBeNull();
		expect(r.headers.get('content-security-policy')).toMatch(/^sandbox /);
		expect(await r.text()).toContain(`/preview/alpha/~${t}/x`);
	});
});

describe('the storage shim', () => {
	it('goes first in the head, once', async () => {
		const { injectShim } = await import('./previewProxy');
		const out = injectShim(
			'<html><head lang="x"><script type="module" src="/a"></script></head></html>',
			'/s.js'
		);
		expect(out.indexOf('/s.js')).toBeLessThan(out.indexOf('/a'));
		expect(out.match(/\/s\.js/g)).toHaveLength(1);
	});
});
