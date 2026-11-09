import { env } from '$env/dynamic/private';
import { parseOwners, sessionMemberId } from '$lib/server/access';
import { mayPreview, previewBySlug } from '$lib/server/preview';
import { previewDeps } from '$lib/server/previewProxy';
import {
	CALLBACK_PATH,
	TICKET_LIFE,
	mintTicket,
	nonce,
	safeReturn
} from '$lib/server/previewTicket';
import type { RequestHandler } from './$types';

/**
 * `GET /auth/preview/<slug>?r=<path>` — the Worker half of the preview's
 * browser door (docs/preview.md, "Opening the preview in a browser tab").
 *
 * The gate on the machine sends a signed-out browser here. Signed out here
 * too: off to the hub's Discord sign-in, which comes back to this same URL.
 * Signed in and allowed (`mayPreview`, the board's rule, read fresh from D1):
 * a two-minute single-use ticket, signed with the preview key, bound to this
 * project and this member, and a redirect to the gate's callback on the
 * project's own preview hostname — taken from previews.config.ts, never from
 * the request, so this never sends anybody anywhere else. Signed in and not
 * allowed: a plain 403 that says so.
 */
const LOGIN = 'https://dirac.davis9001.dev/sso?aud=apollo';

function page(status: number, text: string): Response {
	return new Response(
		`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Apollo preview</title><body style="background:#05070d;color:#dbe6f5;font:16px system-ui;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box;text-align:center"><p>${text}</p>`,
		{
			status,
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				'referrer-policy': 'no-referrer'
			}
		}
	);
}

export const GET: RequestHandler = async ({ params, url, locals, platform }) => {
	const site = previewBySlug(params.slug);
	if (!site || !site.origin) return page(404, 'No such preview.');
	const back = safeReturn(url.searchParams.get('r'), `/preview/${site.slug}/`);

	let user: App.Session['user'] | undefined;
	try {
		user = (await locals.auth?.())?.user;
	} catch {
		user = undefined;
	}
	const id = sessionMemberId(user);
	if (!id) {
		const here = `/auth/preview/${site.slug}?r=${encodeURIComponent(back)}`;
		const login = new URL(env.APOLLO_LOGIN || LOGIN);
		login.searchParams.set('r', here);
		return new Response(null, { status: 303, headers: { location: login.toString() } });
	}

	const deps = previewDeps(
		{
			AUTH_SECRET: env.AUTH_SECRET,
			APOLLO_PREVIEW_KEY: env.APOLLO_PREVIEW_KEY,
			DB: platform?.env?.DB
		},
		parseOwners(env.APOLLO_OWNER)
	);
	let ok = false;
	try {
		const s = await deps.standing(id);
		ok = mayPreview(id, deps.owners, s.role, s.grants, site.project);
	} catch {
		ok = false;
	}
	if (!ok) {
		return page(
			403,
			`You are signed in, but you do not have access to the ${site.project} preview. Ask David for it.`
		);
	}
	if (!deps.key) return page(503, 'The preview is not configured on this Worker.');

	const now = Math.floor(Date.now() / 1000);
	const ticket = await mintTicket(
		'ticket',
		{ p: site.project, m: id, exp: now + TICKET_LIFE, n: nonce() },
		deps.key
	);
	const to = new URL(CALLBACK_PATH, site.origin);
	to.searchParams.set('ticket', ticket);
	to.searchParams.set('r', back);
	return new Response(null, {
		status: 303,
		headers: {
			location: to.toString(),
			'cache-control': 'no-store',
			'referrer-policy': 'no-referrer'
		}
	});
};
