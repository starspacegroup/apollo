/**
 * Who may see what, and how much they may do about it.
 *
 * David, 2026-09-07: *"I'm going to want to log in to it with discord and let
 * others log in with discord and I should be able to manage who can see which
 * projects and how much control they have over them."*
 *
 * Three roles for a person: the **owner** (David) sees and may do everything
 * and manages access; an **admin** sees and may do everything on every
 * project; a **guest** has exactly the grants they were given. Three levels a
 * guest can hold on a project: **view** sees it on the board; **member** may
 * also ask for work on it (a request through the ladder, never a command);
 * **manager** may also lower things on it — pause it, switch a capability
 * off, cap its autonomy, name its team, mark its attention seen. Fleet-wide
 * lowering (the whole fleet paused, capped or switched off) is the owner's
 * and an admin's alone. Nothing here can raise anything: the wire only lowers
 * (plans/dirac-bridge.md §4), whoever is on it.
 *
 * The pure half is here and tested; the D1 half is thin.
 */
import type { Board } from '$lib/board';

export type Role = 'owner' | 'admin' | 'guest';
export type Level = 'none' | 'view' | 'member' | 'manager';

export const LEVELS: Level[] = ['none', 'view', 'member', 'manager'];
export const ROLES: Role[] = ['owner', 'admin', 'guest'];

export interface Member {
	id: string;
	name: string;
	avatar: string | null;
	role: Role;
	first_seen: number;
	last_seen: number;
}

export interface Grant {
	member: string;
	project: string;
	level: Level;
	granted_by: string;
	granted_at: number;
}

/** What the board tells the page about the person reading it. */
export interface Viewer {
	id: string;
	name: string;
	avatar: string | null;
	role: Role;
	/** Every project this person may see, with the level they hold on it. */
	projects: Record<string, Level>;
	/** A grant on `'*'`, when one is held. */
	everywhere: Level;
}

/** `discord:1234` — the id a member is known by, whatever they signed in with. */
export function memberId(provider: string, id: string): string {
	return `${provider}:${id}`;
}

/** The owner ids the Worker is configured with: `APOLLO_OWNER=discord:123,discord:456`. */
export function parseOwners(value: string | undefined): string[] {
	return (value ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
}

function rank(l: Level): number {
	return LEVELS.indexOf(l);
}

/**
 * Whether a grant on `granted` covers the project `project`: the same name
 * (case aside, as the daemon's `COLLATE NOCASE` reads it), a project nested
 * under it (`<Name>` covers `<Name>/site`, plans/client-projects.md decision
 * 5), or everywhere (`'*'`). A prefix that is not a path step does not count:
 * `Still` does not cover `StillformGlass`.
 */
export function covers(granted: string, project: string): boolean {
	if (granted === '*') return true;
	const g = granted.toLowerCase();
	const p = project.toLowerCase();
	return !!g && (p === g || p.startsWith(g + '/'));
}

/** The level a person holds on a project, from their role and their grants. */
export function levelFor(role: Role, grants: Grant[], project: string): Level {
	if (role === 'owner' || role === 'admin') return 'manager';
	let best: Level = 'none';
	for (const g of grants) {
		if (covers(g.project, project) && rank(g.level) > rank(best)) {
			best = g.level;
		}
	}
	return best;
}

/** Whether a level is at least another. */
export function atLeast(have: Level, want: Level): boolean {
	return rank(have) >= rank(want);
}

/**
 * The project an intent is about, or null for a fleet-wide one. Mirrors what
 * the daemon reads (apollod `link.rs`): `project` in the payload.
 */
export function projectOf(payload: Record<string, unknown>): string | null {
	const p = payload.project;
	return typeof p === 'string' && p.trim() ? p.trim() : null;
}

/**
 * Why this person may not ask for this, or null when they may. The rule per
 * kind: asking for work needs `member`; lowering something on a project needs
 * `manager`; lowering the whole fleet needs the owner or an admin.
 */
export function mayAsk(
	kind: string,
	payload: Record<string, unknown>,
	role: Role,
	grants: Grant[]
): string | null {
	if (role === 'owner' || role === 'admin') return null;
	const project = projectOf(payload);
	const level = project ? levelFor(role, grants, project) : 'none';
	switch (kind) {
		case 'work.request':
			if (!project) return 'a work request names a project';
			if (!atLeast(level, 'member')) return `you are not a member of ${project}`;
			return null;
		case 'project.pause':
		case 'team.set':
			if (!project) return `${kind} names a project`;
			if (!atLeast(level, 'manager')) return `you do not manage ${project}`;
			return null;
		case 'switch.off':
		case 'autonomy.lower':
			if (!project) return `${kind} for the whole fleet is the owner's`;
			if (!atLeast(level, 'manager')) return `you do not manage ${project}`;
			return null;
		case 'room.say':
			if (!project) return 'a line names its project';
			if (!atLeast(level, 'member')) return `you are not a member of ${project}`;
			return null;
		case 'character.on':
			return `putting somebody on ${project || 'a project'} is the owner's`;
		case 'character.off':
		case 'proposal.approve':
		case 'proposal.reject':
		case 'run.stop':
			if (!project) return `${kind} names a project`;
			if (!atLeast(level, 'manager')) return `you do not manage ${project}`;
			return null;
		case 'attention.resolve':
			// The machine resolves by id alone, so the project is the one
			// `bindIntent` found the item under on the board, never the
			// caller's word.
			if (!project) return 'that item is not on your board';
			if (!atLeast(level, 'manager')) return `you do not manage ${project}`;
			return null;
		case 'pause':
			return "pausing the whole fleet is the owner's";
		default:
			return `\`${kind}\` is not something you may ask for`;
	}
}

/** The projects a person may see, from what the board holds. */
export function visibleProjects(board: Board, role: Role, grants: Grant[]): Record<string, Level> {
	const out: Record<string, Level> = {};
	for (const p of board.projects) {
		const l = levelFor(role, grants, p.name);
		if (l !== 'none') out[p.name] = l;
	}
	return out;
}

/**
 * The board as this person may see it: their projects and nothing about the
 * others — not the switches on them, not the attention they raised, not the
 * decisions about them, not their pull requests, not their rooms. The owner
 * and an admin see the board whole.
 *
 * A guest's board is built field by field, never `...board` (2026-11-09,
 * plans/client-projects.md §3.5): a field the daemon adds tomorrow must not
 * reach a client because nobody remembered to cut it here. What a guest gets
 * of the machine is what cannot name another project: the dial, the pause,
 * the gate, the roster, the capability list. The meters (credits are money),
 * the session reconciliation, the daemon's caveats (they name orgs), Live and
 * usage stay home.
 */
export function visibleBoard(board: Board, viewer: Viewer): Board {
	if (viewer.role === 'owner' || viewer.role === 'admin') return { ...board, viewer };
	const allowed = new Set(Object.keys(viewer.projects).map((n) => n.toLowerCase()));
	const sees = (name: unknown): boolean =>
		typeof name === 'string' && allowed.has(name.toLowerCase());
	const projects = board.projects.filter((p) => sees(p.name));
	const remotes = new Set(
		projects
			.map((p) => p.remote)
			.filter((r): r is string => !!r)
			.map((r) => r.toLowerCase())
	);
	const repoOf = (key: string) => key.split('#')[0].toLowerCase();
	const caveats: string[] = [];
	if (allowed.size === 0) {
		caveats.push(
			'You have no access to any project yet. The owner grants it, per project, on the access page.'
		);
	}
	const prs = board.pull_requests;
	const cards = prs ? prs.cards.filter((c) => remotes.has(c.repo.toLowerCase())) : [];
	const counts: Record<string, number> = { open: cards.length };
	for (const c of cards) counts[c.bucket] = (counts[c.bucket] ?? 0) + 1;
	const voice = board.voice && sees(board.voice.project) ? board.voice : undefined;
	return {
		schema: board.schema,
		generated_at: board.generated_at,
		machine: board.machine,
		index_age_seconds: board.index_age_seconds,
		meters: null,
		projects,
		pull_requests: prs
			? {
					generated_at: prs.generated_at,
					age_minutes: prs.age_minutes,
					stale: prs.stale,
					counts,
					unsearchable_scopes: [],
					cards,
					verdicts: (prs.verdicts ?? []).filter((v) => remotes.has(repoOf(v.key))),
					orders: (prs.orders ?? []).filter((o) => remotes.has(repoOf(o.key)))
				}
			: null,
		actors: board.actors.filter((a) => {
			const home = a.home ?? '';
			return projects.some((p) => home && (home === p.path || home.startsWith(p.path + '/')));
		}),
		characters: board.characters,
		reconciled: { local: 0, remote: 0, matched: 0, ghosts: 0, orphans: 0, ambiguous: 0 },
		autonomy: board.autonomy,
		paused_until: board.paused_until,
		switches: board.switches
			? {
					off: board.switches.off,
					capabilities: board.switches.capabilities,
					projects: board.switches.projects.filter((p) => sees(p.name)),
					characters: []
				}
			: undefined,
		gate_ok: board.gate_ok,
		gate_detail: board.gate_detail,
		attention: board.attention.filter((a) => sees((a as { subject?: string }).subject)),
		decisions: board.decisions.filter((d) => sees((d as { project?: string }).project)),
		caveats,
		live: undefined,
		usage: undefined,
		rooms: board.rooms?.filter((r) => sees(r.project)),
		discord: board.discord
			? { channels: board.discord.channels.filter((c) => sees(c.project)) }
			: undefined,
		voice,
		viewer
	};
}

/**
 * The payload an intent is judged on, with its project taken from the board
 * rather than from the caller (2026-11-09). The daemon applies
 * `proposal.*`, `run.stop` and `attention.resolve` by id alone and
 * `room.say` by room name alone, so a guest who wrote their own project
 * beside somebody else's id or room would otherwise be judged on the wrong
 * project. Each of those is looked up on the board: found, its real project
 * is written in; not found, the project is removed and `mayAsk` refuses.
 * Every other kind names its project directly and is left as it came.
 */
export function bindIntent(
	kind: string,
	payload: Record<string, unknown>,
	board: Board
): Record<string, unknown> {
	const rooms = board.rooms ?? [];
	const out = { ...payload };
	const set = (project: string | undefined) => {
		if (project) out.project = project;
		else delete out.project;
	};
	switch (kind) {
		case 'room.say': {
			const room = typeof payload.room === 'string' ? payload.room : '';
			set(rooms.find((r) => r.room === room)?.project);
			return out;
		}
		case 'proposal.approve':
		case 'proposal.reject': {
			const id = Number(payload.id);
			set(rooms.find((r) => r.proposals?.some((p) => p.id === id))?.project);
			return out;
		}
		case 'run.stop': {
			const id = String(payload.id ?? '');
			set(rooms.find((r) => id && r.runs?.some((x) => x.id === id))?.project);
			return out;
		}
		case 'attention.resolve': {
			const id = Number(payload.id);
			set(board.attention.find((a) => (a as { id?: number }).id === id)?.subject);
			return out;
		}
		default:
			return out;
	}
}

/** Whether an intent is visible to a person: its project is one they see. */
export function seesIntent(payload: Record<string, unknown>, role: Role, grants: Grant[]): boolean {
	if (role === 'owner' || role === 'admin') return true;
	const project = projectOf(payload);
	return !!project && levelFor(role, grants, project) !== 'none';
}

// ── The D1 half ─────────────────────────────────────────────────────────────

interface SessionUser {
	id?: string;
	name?: string | null;
	image?: string | null;
	username?: string;
	provider?: string;
}

/** The member id of a signed-in session, or null. */
export function sessionMemberId(user: SessionUser | undefined | null): string | null {
	if (!user?.id) return null;
	return memberId(user.provider ?? 'github', user.id);
}

/**
 * Note a sign-in: the member row, made or touched. The role is decided here:
 * an id the Worker names as owner is the owner; the first person in when no
 * owner is named becomes the owner (so a fresh deploy has one); anyone else
 * keeps the role they have, guest to begin with.
 */
export async function ensureMember(
	db: D1Database,
	id: string,
	name: string,
	avatar: string | null,
	owners: string[]
): Promise<Member> {
	const now = Math.floor(Date.now() / 1000);
	const existing = await db
		.prepare('SELECT id, name, avatar, role, first_seen, last_seen FROM members WHERE id = ?')
		.bind(id)
		.first<Member>();
	let role: Role = existing?.role ?? 'guest';
	if (owners.includes(id)) role = 'owner';
	else if (!existing && owners.length === 0) {
		const any = await db.prepare('SELECT count(*) AS n FROM members').first<{ n: number }>();
		if (!any || Number(any.n) === 0) role = 'owner';
	}
	await db
		.prepare(
			`INSERT INTO members (id, name, avatar, role, first_seen, last_seen)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET name = excluded.name, avatar = excluded.avatar,
			   role = excluded.role, last_seen = excluded.last_seen`
		)
		.bind(id, name, avatar, role, existing?.first_seen ?? now, now)
		.run();
	return { id, name, avatar, role, first_seen: existing?.first_seen ?? now, last_seen: now };
}

/**
 * A Discord person as the owner would paste them: a bare id, `discord:id`, a
 * mention (`<@id>` or `<@!id>`) or any of those with spaces around. Returns the
 * member id, or null when it is not an id. A Discord id is 17 to 20 digits
 * today; 15 to 22 leaves room without letting a stray number through.
 */
export function parseDiscordId(input: string): string | null {
	const t = input
		.trim()
		.replace(/^<@!?/, '')
		.replace(/>$/, '')
		.replace(/^discord:/i, '')
		.trim();
	return /^\d{15,22}$/.test(t) ? memberId('discord', t) : null;
}

export interface NewPerson {
	id: string;
	name: string;
	projects: string[];
	level: Level;
}

/**
 * Add somebody before they have ever signed in: a member row (a guest, with
 * the name the owner gave) and a grant on each project, or on `'*'`. A person
 * who already exists keeps their name and their role, so adding the owner or
 * an admin to a project can never demote them; the grants are what is set.
 * Their first sign-in fills in the real name and picture.
 */
export async function addPerson(db: D1Database, p: NewPerson, by: string): Promise<void> {
	const now = Math.floor(Date.now() / 1000);
	await db
		.prepare(
			`INSERT OR IGNORE INTO members (id, name, avatar, role, first_seen, last_seen)
			 VALUES (?, ?, NULL, 'guest', ?, 0)`
		)
		.bind(p.id, p.name || p.id, now)
		.run();
	for (const project of p.projects) await setGrant(db, p.id, project, p.level, by);
}

export async function grantsOf(db: D1Database, member: string): Promise<Grant[]> {
	const r = await db
		.prepare(
			'SELECT member, project, level, granted_by, granted_at FROM grants WHERE member = ? ORDER BY project'
		)
		.bind(member)
		.all<Grant>();
	return r.results ?? [];
}

export async function listMembers(db: D1Database): Promise<Member[]> {
	const r = await db
		.prepare(
			'SELECT id, name, avatar, role, first_seen, last_seen FROM members ORDER BY last_seen DESC'
		)
		.all<Member>();
	return r.results ?? [];
}

export async function listGrants(db: D1Database): Promise<Grant[]> {
	const r = await db
		.prepare(
			'SELECT member, project, level, granted_by, granted_at FROM grants ORDER BY member, project'
		)
		.all<Grant>();
	return r.results ?? [];
}

/** Set a member's level on a project (`'*'` for every project); `none` removes it. */
export async function setGrant(
	db: D1Database,
	member: string,
	project: string,
	level: Level,
	by: string
): Promise<void> {
	if (level === 'none') {
		await db
			.prepare('DELETE FROM grants WHERE member = ? AND project = ?')
			.bind(member, project)
			.run();
		return;
	}
	await db
		.prepare(
			`INSERT INTO grants (member, project, level, granted_by, granted_at)
			 VALUES (?, ?, ?, ?, unixepoch())
			 ON CONFLICT(member, project) DO UPDATE SET level = excluded.level,
			   granted_by = excluded.granted_by, granted_at = excluded.granted_at`
		)
		.bind(member, project, level, by)
		.run();
}

export async function setRole(db: D1Database, member: string, role: Role): Promise<void> {
	await db.prepare('UPDATE members SET role = ? WHERE id = ?').bind(role, member).run();
}

/** The viewer a board is filtered for: the member, their grants, their projects. */
export function viewerOf(member: Member, grants: Grant[], board: Board): Viewer {
	return {
		id: member.id,
		name: member.name,
		avatar: member.avatar,
		role: member.role,
		projects: visibleProjects(board, member.role, grants),
		everywhere: levelFor(
			'guest',
			grants.filter((g) => g.project === '*'),
			'*'
		)
	};
}

/** Paths the owner gate leaves open: the ticket's landing, the build's
 * static files, and the daemon's own token-checked `/api/link/*`. */
export const OPEN_PATHS = [
	'/auth/sso',
	'/api/link/',
	'/_app/',
	'/favicon',
	'/robots.txt',
	// The Discord Activity's door: the page that runs the handshake and the
	// endpoint that spends its code. Both are how a person gets a pass, not
	// anything a pass protects.
	'/activity',
	'/api/activity/',
	// The preview's browser door (docs/preview.md): it signs in, checks
	// `mayPreview` and answers 403 itself, and its `/standing` asks for the
	// gate's key.
	'/auth/preview/'
];

/**
 * Whether a request is Discord opening the Activity. Discord loads the
 * mapped root with its frame and instance ids in the query; nothing else
 * arrives at `/` carrying a `frame_id`. The owner gate sends such a request
 * to the Activity's door before it can send it to the hub's login, which a
 * sandboxed iframe could never show.
 */
export function isActivityLaunch(url: URL): boolean {
	return url.pathname === '/' && url.searchParams.has('frame_id');
}

/**
 * Where a guest with a grant may go (2026-11-09, plans/client-projects.md
 * §3.5): the board and Live pages, the board's API, the intents API, and the
 * faces. Everything else — the access page, the GitHub chat, the voice
 * assistant, saved sessions — is the owner's, and a guest is refused it at
 * the gate whatever the route itself would say.
 */
export const GUEST_PATHS = ['/', '/board', '/live', '/api/board', '/api/intents'];
// `/api/preview/<project>` answers per project itself (`mayPreview`).
export const GUEST_PREFIXES = ['/api/face/', '/api/preview/'];

/**
 * The gate's decision for one request (`hooks.server.ts`): `open` for a path
 * nobody needs to sign in for, `pass` for the owner, `guest` for somebody
 * holding at least one grant (or the admin role) on a path a guest may use,
 * `login` for somebody signed out of a page, `unauthorized` for somebody
 * signed out of an API, `deny` for anybody else. No owner named means no
 * owner passes; a guest still needs their grant.
 */
export function gate(
	path: string,
	id: string | null,
	owners: string[],
	granted = false
): 'open' | 'pass' | 'guest' | 'login' | 'unauthorized' | 'deny' {
	if (OPEN_PATHS.some((o) => path === o || path.startsWith(o))) return 'open';
	if (!id) return path.startsWith('/api/') ? 'unauthorized' : 'login';
	if (owners.includes(id)) return 'pass';
	if (!granted) return 'deny';
	const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
	if (GUEST_PATHS.includes(p) || GUEST_PREFIXES.some((x) => p.startsWith(x))) return 'guest';
	return 'deny';
}

/** Whether a signed-in non-owner may be let past the gate: an admin, or a
 * guest holding at least one grant. */
export async function hasStanding(db: D1Database | undefined, id: string): Promise<boolean> {
	if (!db) return false;
	const row = await db
		.prepare(
			`SELECT (SELECT role FROM members WHERE id = ?1) AS role,
			        (SELECT count(*) FROM grants WHERE member = ?1 AND level IN ('view','member','manager')) AS n`
		)
		.bind(id)
		.first<{ role: string | null; n: number }>();
	return row?.role === 'admin' || Number(row?.n ?? 0) > 0;
}

/**
 * The daemon's grants as the snapshot carries them (`access`, apollod
 * `board.rs`, plans/client-projects.md §3.3 "out"), checked and turned into
 * D1 rows. The daemon's `access_grants` is the one source of truth; D1's
 * `grants` holds a copy, each row marked `granted_by = 'daemon:<who gave
 * it>'` so a later push can take back what the daemon took back without
 * touching a grant the owner made on the web. Anything malformed is dropped,
 * never guessed at: a member is `discord:<digits>`, a level is one of the
 * three, a project is a non-empty name.
 */
export function daemonGrants(access: unknown): Grant[] | null {
	if (!Array.isArray(access)) return null;
	const out = new Map<string, Grant>();
	for (const a of access as Record<string, unknown>[]) {
		const member = typeof a?.member === 'string' ? a.member.trim() : '';
		const project = typeof a?.project === 'string' ? a.project.trim() : '';
		const level = a?.level as Level;
		if (!/^discord:\d{1,25}$/.test(member)) continue;
		if (!project || project.length > 200) continue;
		if (level !== 'view' && level !== 'member' && level !== 'manager') continue;
		const by = typeof a?.by === 'string' ? a.by.slice(0, 100) : '';
		const at = Number(a?.at);
		out.set(`${member}\u0000${project}`, {
			member,
			project,
			level,
			granted_by: `daemon:${by}`,
			granted_at: Number.isFinite(at) ? Math.floor(at) : 0
		});
	}
	return [...out.values()];
}

/** Replace D1's copy of the daemon's grants with this push's. */
export async function syncDaemonGrants(db: D1Database, grants: Grant[]): Promise<void> {
	const stmts = [
		db
			.prepare(
				`DELETE FROM grants WHERE granted_by LIKE 'daemon:%' AND (member || char(0) || project) NOT IN (SELECT value FROM json_each(?))`
			)
			.bind(JSON.stringify(grants.map((g) => `${g.member}\u0000${g.project}`))),
		...grants.map((g) =>
			db
				.prepare(
					`INSERT INTO grants (member, project, level, granted_by, granted_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON CONFLICT(member, project) DO UPDATE SET level = excluded.level,
					   granted_by = excluded.granted_by, granted_at = excluded.granted_at`
				)
				.bind(g.member, g.project, g.level, g.granted_by, g.granted_at)
		)
	];
	await db.batch(stmts);
}
