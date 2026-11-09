import { env } from '$env/dynamic/private';
import { parseOwners } from '$lib/server/access';
import { KEY_HEADER, mayPreview, previewBySlug } from '$lib/server/preview';
import { previewDeps } from '$lib/server/previewProxy';
import { same } from '$lib/server/previewTicket';
import type { RequestHandler } from './$types';

/**
 * `GET /auth/preview/<slug>/standing?m=<member>` — the gate re-asking, every
 * few minutes, whether a cookie it issued still stands (docs/preview.md). Only
 * the gate may ask: it sends the shared preview key. 200 `{ok}` for an answer,
 * 403 for a wrong key, so the gate can tell "no" from "unreachable".
 */
export const GET: RequestHandler = async ({ params, url, request, platform }) => {
	const key = env.APOLLO_PREVIEW_KEY ?? '';
	const got = request.headers.get(KEY_HEADER) ?? '';
	if (!key || key.length < 32 || !same(got, key)) {
		return new Response('forbidden', { status: 403 });
	}
	const site = previewBySlug(params.slug);
	const m = url.searchParams.get('m') ?? '';
	if (!site || !/^[a-z]+:[A-Za-z0-9_-]{1,64}$/.test(m)) {
		return Response.json({ ok: false }, { headers: { 'cache-control': 'no-store' } });
	}
	const deps = previewDeps(
		{ AUTH_SECRET: env.AUTH_SECRET, APOLLO_PREVIEW_KEY: key, DB: platform?.env?.DB },
		parseOwners(env.APOLLO_OWNER)
	);
	const s = await deps.standing(m);
	return Response.json(
		{ ok: mayPreview(m, deps.owners, s.role, s.grants, site.project) },
		{ headers: { 'cache-control': 'no-store' } }
	);
};
