import { json } from '@sveltejs/kit';
import { authorise, type LinkEnv } from '$lib/server/link';
import { listMembers, listGrants } from '$lib/server/access';
import type { RequestHandler } from './$types';

/**
 * Who has been let in from the web, for the machine's own login hub.
 *
 * The hub (dirac-gate) signs people in with Discord and keeps a short list of
 * who may. Somebody added on /access cannot sign in until the hub knows them,
 * and the Worker cannot write to that machine, so the daemon asks here and
 * writes the hub's guests file itself. Only people who hold a grant are
 * listed: a member with nothing to see has no reason to sign in.
 */
export const GET: RequestHandler = async ({ request, platform }) => {
	const env = (platform?.env ?? {}) as LinkEnv;
	const no = authorise(request, env);
	if (no) return no;
	const db = platform?.env?.DB;
	if (!db) return json({ error: 'no database is bound' }, { status: 503 });
	const [members, grants] = await Promise.all([listMembers(db), listGrants(db)]);
	const held = new Set(grants.filter((g) => g.level !== 'none').map((g) => g.member));
	const guests = members
		.filter((m) => m.id.startsWith('discord:') && (held.has(m.id) || m.role === 'admin'))
		.map((m) => ({ id: m.id.slice('discord:'.length), name: m.name }));
	return json({ guests });
};
