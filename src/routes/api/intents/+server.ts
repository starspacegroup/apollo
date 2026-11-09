import { json } from '@sveltejs/kit';
import { createIntent, isAllowed, recentIntents, ALLOWED_INTENTS } from '$lib/server/link';
import {
	bindIntent,
	ensureMember,
	grantsOf,
	mayAsk,
	parseOwners,
	seesIntent,
	sessionMemberId
} from '$lib/server/access';
import { emptyBoard, type Board } from '$lib/board';
import type { RequestHandler } from './$types';

/** The board as last pushed, for binding an intent to its real project. */
async function storedBoard(platform: App.Platform | undefined): Promise<Board> {
	const kv = (platform?.env as { APOLLO_SNAPSHOT?: KVNamespace } | undefined)?.APOLLO_SNAPSHOT;
	const text = kv ? await kv.get('board', 'text') : null;
	if (!text) return emptyBoard('no snapshot');
	try {
		return JSON.parse(text) as Board;
	} catch {
		return emptyBoard('unreadable snapshot');
	}
}

/**
 * The browser's end: a card moved, a fleet paused, an item marked seen.
 *
 * Two rules, both from `plans/dirac-bridge.md` §4.
 *
 * **This creates a request, not an event.** Nothing here changes the machine.
 * It writes down that somebody asked, the daemon collects it, and the local
 * conductor decides — under the autonomy dial, the fleet switches, the trust
 * tier, the gate, the quota and the budget. An intent cannot cause anything
 * David had not already authorised; it can only change which of those things
 * happens next.
 *
 * **The kinds are an allow-list, and there is no `run` in it.** Adding one
 * would move the decision to authorise off David's machine and onto a Worker,
 * which is precisely the line the whole design exists to hold.
 */
/**
 * Who is asking, or null.
 *
 * `locals.auth()` **throws** when the OAuth secrets are not configured, which
 * turned an unauthenticated POST into a 500 carrying "There was a problem with
 * the server configuration". Two things wrong with that: a caller who simply is
 * not signed in gets an error that says the server is broken, and the shape of
 * the server's configuration leaks to anyone who asks. An unauthenticated
 * request is a 401, whatever the reason the session could not be read.
 */
async function whoIsAsking(
	locals: App.Locals
): Promise<{ id: string; name: string; avatar: string | null } | null> {
	try {
		const session = await locals.auth?.();
		const id = sessionMemberId(session?.user);
		if (!id) return null;
		return {
			id,
			name: session?.user?.username ?? session?.user?.name ?? id,
			avatar: session?.user?.image ?? null
		};
	} catch {
		return null;
	}
}

export const POST: RequestHandler = async ({ request, platform, locals }) => {
	const who = await whoIsAsking(locals);
	if (!who) return json({ error: 'sign in first' }, { status: 401 });

	const db = (platform?.env as { DB?: D1Database } | undefined)?.DB;
	if (!db) {
		return json(
			{ error: 'no database is bound to this Worker, so nothing can be asked for yet' },
			{ status: 503 }
		);
	}

	const body = (await request.json().catch(() => null)) as {
		kind?: string;
		payload?: Record<string, unknown>;
	} | null;
	const kind = body?.kind ?? '';
	if (!isAllowed(kind)) {
		return json(
			{
				error: `\`${kind}\` is not something the hosted half may ask for. Allowed: ${ALLOWED_INTENTS.join(', ')}. Starting a run is decided on the machine, not here.`
			},
			{ status: 400 }
		);
	}

	// Payloads are bounded and shallow. Whatever the machine does with this, it
	// should never be handed something big enough to be a program.
	const payload = body?.payload ?? {};
	const text = JSON.stringify(payload);
	if (text.length > 2000) return json({ error: 'payload too large' }, { status: 413 });

	// Who may ask for what: the person's role and grants, against the intent's
	// kind and project (`access.ts`). The machine still decides; this decides
	// whether the asking even reaches it.
	const env = (platform?.env ?? {}) as { APOLLO_OWNER?: string };
	const member = await ensureMember(
		db,
		who.id,
		who.name,
		who.avatar,
		parseOwners(env.APOLLO_OWNER)
	);
	// A guest is judged on the project the board says the thing belongs to,
	// not the one they wrote (`bindIntent`); the owner's payload goes as sent.
	const judged =
		member.role === 'guest' ? bindIntent(kind, payload, await storedBoard(platform)) : payload;
	const no = mayAsk(kind, judged, member.role, await grantsOf(db, who.id));
	if (no) return json({ error: no }, { status: 403 });

	const intent = await createIntent(db, kind, judged, `${who.name} (${who.id})`);
	return json({ ok: true, intent });
};

/** What has been asked recently, and what the machine said back. */
export const GET: RequestHandler = async ({ platform, locals }) => {
	const who = await whoIsAsking(locals);
	if (!who) return json({ error: 'sign in first' }, { status: 401 });
	const db = (platform?.env as { DB?: D1Database } | undefined)?.DB;
	if (!db) return json({ intents: [] });
	const env = (platform?.env ?? {}) as { APOLLO_OWNER?: string };
	const member = await ensureMember(
		db,
		who.id,
		who.name,
		who.avatar,
		parseOwners(env.APOLLO_OWNER)
	);
	const grants = member.role === 'guest' ? await grantsOf(db, who.id) : [];
	// A guest sees what was asked on their projects, and nothing fleet-wide.
	const intents = (await recentIntents(db, member.role === 'guest' ? 200 : 20))
		.filter((i) => seesIntent(i.payload as Record<string, unknown>, member.role, grants))
		.slice(0, 20);
	return json({ intents });
};
