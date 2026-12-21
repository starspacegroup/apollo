/**
 * `/preview/<slug>/~<token>/…` — the Worker half of the live preview
 * (docs/preview.md). It runs ahead of the owner gate in `hooks.server.ts` and
 * answers every request under `/preview/` itself; nothing there reaches a
 * SvelteKit route, and nothing reaches the dev side unless the token is good.
 */
import { grantsOf, type Grant, type Role } from './access';
import {
	downstreamHeaders,
	mayPreview,
	parsePreviewPath,
	previewBase,
	previewBySlug,
	readPreviewToken,
	rewritable,
	rewriteBody,
	upstreamHeaders
} from './preview';
import { PREVIEWS, type PreviewSite } from './previews.config';

export interface PreviewDeps {
	/** AUTH_SECRET: what the token is signed with. */
	secret: string;
	/** APOLLO_PREVIEW_KEY: what the gate on the machine checks. */
	key: string;
	owners: string[];
	/** The member's role and grants, read fresh: a grant taken back stops the preview at the next page load. */
	standing: (member: string) => Promise<{ role: Role | null; grants: Grant[] }>;
	fetch: typeof fetch;
	table?: Record<string, PreviewSite>;
	now?: number;
}

function plain(status: number, text: string): Response {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Preview</title><body style="background:#0b0e14;color:#e6ebf2;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box;text-align:center"><p>${text}</p>`,
		{
			status,
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'content-security-policy': 'sandbox',
				'referrer-policy': 'no-referrer'
			}
		}
	);
}

/** Whether a request loads a document (a page in the frame), as opposed to a part of one. */
function isDocument(req: Request): boolean {
	const dest = req.headers.get('sec-fetch-dest');
	return (
		dest === 'document' || dest === 'iframe' || req.headers.get('sec-fetch-mode') === 'navigate'
	);
}

/**
 * The sandbox takes storage and cookies away, and a site that reads
 * `localStorage` for its theme throws before it renders. The shim gives the
 * frame in-memory stand-ins, gone when the frame is: the site works, and
 * nothing it writes lands anywhere. Served from here, not inline, so a site's
 * own CSP (`script-src 'self'`) lets it run.
 */
export const SHIM_PATH = '/__apollo/shim.js';
export const SHIM = `(() => {
	const mem = () => {
		const m = new Map();
		return {
			get length() { return m.size; },
			key: (i) => [...m.keys()][i] ?? null,
			getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
			setItem: (k, v) => void m.set(String(k), String(v)),
			removeItem: (k) => void m.delete(String(k)),
			clear: () => m.clear()
		};
	};
	for (const name of ['localStorage', 'sessionStorage']) {
		try { window[name].length; } catch {
			try { Object.defineProperty(window, name, { value: mem(), configurable: true }); } catch {}
		}
	}
	try { document.cookie; } catch {
		let jar = '';
		try {
			Object.defineProperty(Document.prototype, 'cookie', {
				configurable: true,
				get: () => jar,
				set: (v) => { jar = String(v).split(';')[0]; }
			});
		} catch {}
	}
})();
`;

/** The shim, first thing in the head, so it runs before any module of the site. */
export function injectShim(html: string, src: string): string {
	const tag = `<script src="${src}"></script>`;
	const m = /<head[^>]*>/i.exec(html);
	return m
		? html.slice(0, m.index + m[0].length) + tag + html.slice(m.index + m[0].length)
		: tag + html;
}

export async function handlePreview(request: Request, deps: PreviewDeps): Promise<Response> {
	const url = new URL(request.url);
	const parsed = parsePreviewPath(url.pathname);
	if (!parsed) return plain(404, 'Not a preview address.');
	const site = previewBySlug(parsed.slug, deps.table ?? PREVIEWS);
	if (!site) return plain(404, 'No such preview.');

	const claims = await readPreviewToken(parsed.token, deps.secret, site.project, deps.now);
	if (!claims) {
		return plain(401, 'This preview link has expired. Reload the preview in Apollo.');
	}
	// A page load re-asks the question the token answered, so a grant taken
	// back stops the preview at once rather than when the token runs out. The
	// parts of a page ride on the token alone: a dev server serves hundreds.
	if (isDocument(request)) {
		let ok = false;
		try {
			const s = await deps.standing(claims.m);
			ok = mayPreview(claims.m, deps.owners, s.role, s.grants, site.project);
		} catch {
			ok = false;
		}
		if (!ok) return plain(403, 'You do not have access to this preview.');
	}
	if (parsed.rest === SHIM_PATH) {
		return new Response(SHIM, {
			headers: {
				'content-type': 'text/javascript; charset=utf-8',
				'cache-control': 'no-store',
				'access-control-allow-origin': '*'
			}
		});
	}
	if (!site.origin) return plain(404, `${site.project} has no dev server yet.`);
	if (!deps.key) return plain(503, 'The preview is not configured on this Worker.');

	const upstream = new URL(site.origin);
	upstream.pathname = previewBase(site.slug) + (parsed.rest === '/' ? '/' : parsed.rest);
	upstream.search = url.search;
	const headers = upstreamHeaders(request.headers, deps.key);

	// Hot reload's socket: handed through whole, the Worker standing in the
	// middle of a WebSocket the way it does of a request.
	if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
		try {
			return await deps.fetch(upstream.toString(), { headers });
		} catch {
			return new Response('the dev side is not answering', { status: 502 });
		}
	}

	let res: Response;
	try {
		res = await deps.fetch(upstream.toString(), {
			method: request.method,
			headers,
			body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
			redirect: 'manual'
		});
	} catch {
		return plain(502, `${site.project}'s preview tunnel is not answering.`);
	}
	// cloudflared answers 502/530 itself when the tunnel or the dev server is away.
	if ((res.status === 530 || res.status === 502) && isDocument(request)) {
		return plain(502, `${site.project}'s dev server is not running.`);
	}

	const out = downstreamHeaders(res.headers);
	const loc = res.headers.get('location');
	if (loc) out.set('location', rewriteBody(loc, site.slug, parsed.token));
	if (request.method !== 'HEAD' && res.body && rewritable(res.headers.get('content-type'))) {
		let text = rewriteBody(await res.text(), site.slug, parsed.token);
		if ((res.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) {
			text = injectShim(text, `${previewBase(site.slug)}/~${parsed.token}${SHIM_PATH}`);
		}
		return new Response(text, { status: res.status, headers: out });
	}
	return new Response(res.body, { status: res.status, headers: out });
}

/** The real dependencies, from the Worker's environment. */
export function previewDeps(
	env: { AUTH_SECRET?: string; APOLLO_PREVIEW_KEY?: string; DB?: D1Database },
	owners: string[]
): PreviewDeps {
	return {
		secret: env.AUTH_SECRET ?? '',
		key: env.APOLLO_PREVIEW_KEY ?? '',
		owners,
		fetch: (input, init) => fetch(input, init),
		standing: async (member) => {
			if (!env.DB) return { role: null, grants: [] };
			const row = await env.DB.prepare('SELECT role FROM members WHERE id = ?')
				.bind(member)
				.first<{ role: Role }>();
			return { role: row?.role ?? null, grants: await grantsOf(env.DB, member) };
		}
	};
}
