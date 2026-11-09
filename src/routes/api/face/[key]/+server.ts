import type { RequestHandler } from './$types';
import type { Board } from '$lib/board';
import {
	ensureMember,
	grantsOf,
	parseOwners,
	sessionMemberId,
	viewerOf,
	visibleBoard
} from '$lib/server/access';

/**
 * A face, as the local half pushed it. Behind the owner gate like every
 * other read: some faces are pictures David chose, not drawn robots.
 *
 * The key carries the image's fingerprint, so a face that changed is a new
 * URL and this one may be cached for a day.
 */
/**
 * Whether this person's own board names this face. The owner and an admin see
 * every face; a guest only the faces of the teams in their own rooms
 * (2026-11-09), so a face key cannot be used to learn another project exists.
 */
async function mayLook(
	key: string,
	kv: KVNamespace,
	platform: App.Platform | undefined,
	locals: App.Locals
): Promise<boolean> {
	let user: App.Session['user'] | undefined;
	try {
		user = (await locals.auth?.())?.user;
	} catch {
		user = undefined;
	}
	const id = sessionMemberId(user);
	const env = (platform?.env ?? {}) as { DB?: D1Database; APOLLO_OWNER?: string };
	if (!id || !env.DB) return false;
	const member = await ensureMember(
		env.DB,
		id,
		user?.username ?? user?.name ?? id,
		user?.image ?? null,
		parseOwners(env.APOLLO_OWNER)
	);
	if (member.role !== 'guest') return true;
	const text = await kv.get('board', 'text');
	if (!text) return false;
	const board = JSON.parse(text) as Board;
	const seen = visibleBoard(board, viewerOf(member, await grantsOf(env.DB, id), board));
	return (seen.rooms ?? []).some((r) =>
		[...r.team, ...(r.bench ?? [])].some((m) => m.face === key)
	);
}

export const GET: RequestHandler = async ({ params, platform, locals }) => {
	const kv = (platform?.env as { APOLLO_SNAPSHOT?: KVNamespace } | undefined)?.APOLLO_SNAPSHOT;
	if (!kv) return new Response('no store', { status: 503 });
	if (!/^[a-z0-9-]{1,120}\.[0-9a-f]{1,16}$/.test(params.key)) {
		return new Response('no such face', { status: 404 });
	}
	if (!(await mayLook(params.key, kv, platform, locals))) {
		return new Response('no such face', { status: 404 });
	}
	const data = await kv.get(`face:${params.key}`, 'text');
	if (!data) return new Response('no such face', { status: 404 });
	const comma = data.indexOf(',');
	const type = data.slice(5, data.indexOf(';'));
	const bytes = Uint8Array.from(atob(data.slice(comma + 1)), (c) => c.charCodeAt(0));
	return new Response(bytes, {
		headers: {
			'content-type': type,
			'cache-control': 'private, max-age=86400',
			'x-content-type-options': 'nosniff'
		}
	});
};
