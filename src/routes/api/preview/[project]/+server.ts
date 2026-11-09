import { json } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { env } from '$env/dynamic/private';
import { grantsOf, parseOwners, sessionMemberId, type Role } from '$lib/server/access';
import {
	KEY_HEADER,
	TOKEN_LIFE,
	mayPreview,
	mintPreviewToken,
	previewFor,
	previewSrc
} from '$lib/server/preview';
import type { RequestHandler } from './$types';

/**
 * One project's preview, for the Activity's Preview tab (docs/preview.md):
 * whether one is configured, whether the machine side is up, when the site
 * last changed, and — for somebody who may see the project — the frame's
 * address with a fresh token in it.
 *
 * The gate lets any signed-in guest reach `/api/preview/`; this answers 404
 * for a project they hold no grant on, the same as one that does not exist,
 * so the endpoint says nothing about other people's projects.
 */
export interface PreviewStatus {
	project: string;
	configured: boolean;
	note: string | null;
	/** `up`: the site answers; `dev-down`: the gate answers but the dev server does not; `tunnel-down`: nothing answers. */
	state: 'none' | 'up' | 'dev-down' | 'tunnel-down';
	/** Unix seconds of the newest change under the watched directory, as the gate saw it. */
	last_change: number | null;
	checked_at: number;
	src: string | null;
}

async function probe(
	origin: string,
	key: string
): Promise<Pick<PreviewStatus, 'state' | 'last_change'>> {
	try {
		const r = await fetch(`${origin}/__apollo/status`, {
			headers: { [KEY_HEADER]: key },
			signal: AbortSignal.timeout(4000)
		});
		if (!r.ok) return { state: 'tunnel-down', last_change: null };
		const s = (await r.json()) as { dev_up?: boolean; last_change?: number | null };
		return {
			state: s.dev_up ? 'up' : 'dev-down',
			last_change: typeof s.last_change === 'number' ? s.last_change : null
		};
	} catch {
		return { state: 'tunnel-down', last_change: null };
	}
}

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	let user: App.Session['user'] | undefined;
	try {
		user = (await locals.auth?.())?.user;
	} catch {
		user = undefined;
	}
	const id = sessionMemberId(user) ?? (dev ? 'dev:local' : null);
	if (!id) return json({ error: 'sign in first' }, { status: 401 });

	const owners = dev && !sessionMemberId(user) ? [id] : parseOwners(env.APOLLO_OWNER);
	const db = platform?.env?.DB as D1Database | undefined;
	let role: Role | null = null;
	let grants: Awaited<ReturnType<typeof grantsOf>> = [];
	if (!owners.includes(id) && db) {
		const row = await db
			.prepare('SELECT role FROM members WHERE id = ?')
			.bind(id)
			.first<{ role: Role }>();
		role = row?.role ?? null;
		grants = await grantsOf(db, id);
	}
	const project = params.project;
	if (!mayPreview(id, owners, role, grants, project)) {
		return json({ error: 'no such project' }, { status: 404 });
	}

	const site = previewFor(project);
	const now = Math.floor(Date.now() / 1000);
	const base: PreviewStatus = {
		project,
		configured: !!site?.origin,
		note: site?.note ?? null,
		state: 'none',
		last_change: null,
		checked_at: now,
		src: null
	};
	if (!site || !site.origin) return json(base, { headers: { 'cache-control': 'no-store' } });

	const key = env.APOLLO_PREVIEW_KEY ?? '';
	const secret = env.AUTH_SECRET ?? '';
	if (!key || !secret) {
		return json(
			{ ...base, note: 'The preview key is not set on this Worker.' },
			{ headers: { 'cache-control': 'no-store' } }
		);
	}
	const [status, token] = await Promise.all([
		probe(site.origin, key),
		mintPreviewToken({ p: site.project, m: id, exp: now + TOKEN_LIFE }, secret)
	]);
	return json(
		{ ...base, ...status, src: previewSrc(site.slug, token) },
		{ headers: { 'cache-control': 'no-store' } }
	);
};
