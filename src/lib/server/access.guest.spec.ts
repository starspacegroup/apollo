/**
 * The web gate opened to the grant ladder (plans/client-projects.md §3.5,
 * 2026-11-09): a client holding a grant on their project sees that project
 * and nothing of any other — in any field of the board, in the intents, in
 * what they may ask for. Example tests for the shapes we know, property
 * tests (fast-check) over random grant sets for the ones we did not think of.
 */
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { emptyBoard, type Board } from '$lib/board';
import {
	bindIntent,
	covers,
	daemonGrants,
	gate,
	levelFor,
	mayAsk,
	seesIntent,
	viewerOf,
	visibleBoard,
	type Grant,
	type Level,
	type Member
} from './access';

const OWNER = 'discord:293484886726279168';
const NULL_ID = 'discord:131562486674620416';

const grant = (project: string, level: Level, member = NULL_ID): Grant => ({
	member,
	project,
	level,
	granted_by: 'daemon:293484886726279168',
	granted_at: 0
});

const guest = (id = NULL_ID): Member => ({
	id,
	name: 'null',
	avatar: null,
	role: 'guest',
	first_seen: 0,
	last_seen: 0
});

/**
 * A board with a full set of facts for every named project, each fact carrying
 * the project's own marker `secret-<i>;` so a leak is findable as a substring
 * whatever field it hides in. `i` is the project's index in `names`.
 */
function boardOf(names: string[]): Board {
	const b = emptyBoard('none');
	const tag = (n: string) => `secret-${names.indexOf(n)};`;
	const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-');
	b.caveats = ['One scope could not be searched (org:hidden-org)'];
	b.meters = {
		five_hour: 1,
		five_hour_resets_at: null,
		weekly_all: 1,
		weekly_resets_at: null,
		weekly_scoped: 1,
		credits_used: 4242.17,
		credits_limit: 9999,
		sampled_at: '',
		sample_age_minutes: 0
	};
	b.reconciled = { local: 206, remote: 236, matched: 48, ghosts: 88, orphans: 186, ambiguous: 70 };
	b.projects = names.map((n) => ({
		name: n,
		path: `/home/d/_Projects/client/${n}`,
		remote: `clients/${slug(n)}`,
		branch: 'main',
		ahead: 0,
		behind: 0,
		dirty: 0,
		dirty_for_minutes: null,
		last_commit_at: null,
		last_commit_summary: `commit ${tag(n)}`,
		sessions: 0,
		error: null,
		lane: 'quiet' as const,
		logo: null,
		color: null
	}));
	b.attention = names.map(
		(n, i) => ({ id: 100 + i, kind: 'held', subject: n, detail: `held ${tag(n)}`, at: '' }) as never
	);
	b.decisions = names.map(
		(n) =>
			({
				at: '',
				handle: 'x',
				project: n,
				verdict: 'ran',
				reason: `r ${tag(n)}`,
				repeats: 0
			}) as never
	);
	b.actors = names.map(
		(n, i) =>
			({
				name: `a${i}`,
				pid: i,
				home: `/home/d/_Projects/client/${n}`,
				model: null,
				doing: `doing ${tag(n)}`,
				character: null,
				last_activity: null,
				idle_minutes: null,
				started_at: null,
				state: 'working'
			}) as never
	);
	const cards = names.map((n, i) => ({
		key: `clients/${slug(n)}#${i + 1}`,
		repo: `clients/${slug(n)}`,
		number: i + 1,
		title: `pr ${tag(n)}`,
		url: `https://github.com/clients/${slug(n)}/pull/${i + 1}`,
		author: 'x',
		bucket: 'ready',
		score: 1,
		merge_state: '',
		review: '',
		adds: 1,
		dels: 1,
		age_days: 1,
		idle_days: 1
	}));
	b.pull_requests = {
		generated_at: '',
		age_minutes: 0,
		stale: false,
		counts: { open: names.length, ready: names.length },
		unsearchable_scopes: ['org:hidden-org'],
		cards,
		verdicts: cards.map((c, i) => ({
			key: c.key,
			word: 'good',
			summary: `v ${tag(names[i])}`,
			by: 'x',
			at: '',
			posted: false
		})),
		orders: cards.map((c, i) => ({ key: c.key, how: `o ${tag(names[i])}`, by: 'x', at: null }))
	} as never;
	b.switches = {
		off: [],
		capabilities: [['push', 'pushes']],
		projects: names.map((n) => ({
			name: n,
			focus: 'paused',
			autonomy: null,
			off: [],
			merge: null,
			team: [`t ${tag(n)}`]
		})),
		templates: [{ key: 'k', name: 'n', what: 'w', members: [], size: 1 }],
		characters: [{ handle: 'h', autonomy: null, off: [] }]
	};
	b.rooms = names.map((n, i) => ({
		room: n,
		project: n,
		channel: `9000${i}`,
		team: [
			{ handle: 'amy', name: 'Amy', tag: 'Gate', purpose: 'p', face: `${slug(n)}-amy.${i}abc` }
		],
		bench: [],
		lines: [
			{
				id: 1000 + i,
				at: '',
				who: 'x',
				name: 'x',
				tag: null,
				kind: 'said',
				provenance: 'outside',
				text: `line ${tag(n)}`,
				reference: null,
				files: []
			}
		],
		proposals: [{ id: 500 + i, at: '', character: 'x', name: 'x', note: `p ${tag(n)}` }],
		runs: [
			{
				id: `run${i}x`,
				character: 'x',
				name: 'x',
				state: 'running',
				started_at: '',
				ended_at: null,
				prompt: `run ${tag(n)}`,
				branch: null
			}
		]
	}));
	b.discord = {
		channels: names.map((n, i) => ({
			id: `9000${i}`,
			project: n,
			room: n,
			kind: 'text' as const
		}))
	};
	b.live = { feed: [`live ${names.map(tag).join(' ')}`] } as never;
	b.usage = { windows: [], tokens_by_model: [], ollama: [], whisper: [] };
	b.voice = {
		channel: 'v',
		project: names[names.length - 1],
		since: 0,
		people: [{ id: '1', name: `who ${tag(names[names.length - 1])}` }],
		hearing: [],
		speaking: null,
		thinking: false,
		heard: [],
		updated: 0
	};
	// The daemon's grant copy and anything it adds tomorrow.
	(b as unknown as Record<string, unknown>).access = names.map((n) => ({
		member: 'discord:1',
		project: n,
		level: 'manager',
		by: `g ${tag(n)}`
	}));
	(b as unknown as Record<string, unknown>).tomorrow = `new field ${names.map(tag).join(' ')}`;
	return b;
}

const seen = (board: Board, grants: Grant[]) =>
	visibleBoard(board, viewerOf(guest(), grants, board));

/** Every identifying fact of project `n` that must never reach a guest without it. */
function factsOf(board: Board, n: string): string[] {
	const i = board.projects.findIndex((p) => p.name === n);
	const p = board.projects[i];
	return [`secret-${i};`, JSON.stringify(p.remote), `"9000${i}"`, `"run${i}x"`];
}

describe('the motivating case: null, a member of StillformGlass', () => {
	const names = [
		'StillformGlass',
		'StillformGlass/site',
		'CustomPerfections',
		'CustomPerfections/site'
	];
	const board = boardOf(names);
	const grants = [grant('StillformGlass', 'member')];
	const v = seen(board, grants);
	const text = JSON.stringify(v);

	it('sees StillformGlass and its site, as a member', () => {
		expect(v.projects.map((p) => p.name)).toEqual(['StillformGlass', 'StillformGlass/site']);
		expect(v.viewer?.projects).toEqual({
			StillformGlass: 'member',
			'StillformGlass/site': 'member'
		});
		expect(v.rooms?.map((r) => r.room)).toEqual(['StillformGlass', 'StillformGlass/site']);
	});

	it('finds nothing of CustomPerfections in any field', () => {
		expect(text.toLowerCase()).not.toContain('customperfections');
		for (const n of ['CustomPerfections', 'CustomPerfections/site'])
			for (const f of factsOf(board, n)) expect(text).not.toContain(f);
	});

	it('every array is cut', () => {
		expect(v.attention.map((a) => (a as { subject: string }).subject)).toEqual([
			'StillformGlass',
			'StillformGlass/site'
		]);
		expect(v.decisions.length).toBe(2);
		expect(v.actors.length).toBe(2);
		expect(v.pull_requests?.cards.length).toBe(2);
		expect(v.pull_requests?.verdicts?.length).toBe(2);
		expect(v.pull_requests?.orders?.length).toBe(2);
		expect(v.pull_requests?.counts).toEqual({ open: 2, ready: 2 });
		expect(v.pull_requests?.unsearchable_scopes).toEqual([]);
		expect(v.switches?.projects.length).toBe(2);
		expect(v.discord?.channels.length).toBe(2);
	});

	it('the fleet-only and money fields stay home', () => {
		expect(v.live).toBeUndefined();
		expect(v.usage).toBeUndefined();
		expect(v.meters).toBeNull();
		expect(text).not.toContain('4242.17');
		expect(text).not.toContain('hidden-org');
		expect(v.reconciled.orphans).toBe(0);
		expect('access' in v).toBe(false);
		expect('tomorrow' in v).toBe(false);
		expect(v.switches?.templates).toBeUndefined();
		expect(v.switches?.characters).toEqual([]);
	});

	it('the voice view only when it is in his project', () => {
		expect(v.voice).toBeUndefined();
		const here = { ...board, voice: { ...board.voice!, project: 'StillformGlass' } };
		expect(seen(here, grants).voice?.project).toBe('StillformGlass');
	});

	it('the owner still sees the board whole', () => {
		const owner = { ...guest(OWNER), role: 'owner' as const };
		const w = visibleBoard(board, viewerOf(owner, [], board));
		expect(w.projects.length).toBe(4);
		expect(w.live).toBeDefined();
		expect(w.meters?.credits_used).toBe(4242.17);
	});
});

describe('nesting', () => {
	it('a grant covers the project and what is under it, and nothing that only starts alike', () => {
		expect(covers('StillformGlass', 'StillformGlass')).toBe(true);
		expect(covers('StillformGlass', 'stillformglass/site')).toBe(true);
		expect(covers('StillformGlass', 'StillformGlassy')).toBe(false);
		expect(covers('Still', 'StillformGlass')).toBe(false);
		expect(covers('StillformGlass/site', 'StillformGlass')).toBe(false);
		expect(covers('', 'x')).toBe(false);
		expect(covers('*', 'anything')).toBe(true);
	});
});

describe('what a guest may ask for, bound to the board', () => {
	const board = boardOf(['StillformGlass', 'CustomPerfections']);
	const member = [grant('StillformGlass', 'member')];
	const manager = [grant('StillformGlass', 'manager')];
	const ask = (kind: string, payload: Record<string, unknown>, grants: Grant[]) =>
		mayAsk(kind, bindIntent(kind, payload, board), 'guest', grants);

	it('a member speaks in his own room, never in another by naming his project beside it', () => {
		expect(
			ask('room.say', { project: 'StillformGlass', room: 'StillformGlass', text: 'hi' }, member)
		).toBeNull();
		expect(
			ask('room.say', { project: 'StillformGlass', room: 'CustomPerfections', text: 'hi' }, member)
		).not.toBeNull();
		expect(
			ask('room.say', { project: 'StillformGlass', room: 'nowhere', text: 'hi' }, member)
		).not.toBeNull();
	});

	it('a member may ask for work on his project, not manage it', () => {
		expect(ask('work.request', { project: 'StillformGlass', character: 'x' }, member)).toBeNull();
		expect(
			ask('work.request', { project: 'CustomPerfections', character: 'x' }, member)
		).not.toBeNull();
		expect(ask('project.pause', { project: 'StillformGlass' }, member)).not.toBeNull();
		expect(ask('proposal.approve', { project: 'StillformGlass', id: 500 }, member)).not.toBeNull();
	});

	it('view is read only', () => {
		const view = [grant('StillformGlass', 'view')];
		for (const [k, p] of [
			['room.say', { room: 'StillformGlass', text: 'x' }],
			['work.request', { project: 'StillformGlass', character: 'x' }],
			['run.stop', { id: 'run0x' }]
		] as const)
			expect(ask(k, { ...p }, view)).not.toBeNull();
	});

	it('a manager acts on his own ids only, whatever project he writes', () => {
		expect(ask('proposal.approve', { project: 'StillformGlass', id: 500 }, manager)).toBeNull();
		expect(ask('proposal.approve', { project: 'StillformGlass', id: 501 }, manager)).not.toBeNull();
		expect(ask('proposal.reject', { project: 'StillformGlass', id: 501 }, manager)).not.toBeNull();
		expect(ask('run.stop', { project: 'StillformGlass', id: 'run0x' }, manager)).toBeNull();
		expect(ask('run.stop', { project: 'StillformGlass', id: 'run1x' }, manager)).not.toBeNull();
		expect(ask('attention.resolve', { id: 100 }, manager)).toBeNull();
		expect(
			ask('attention.resolve', { project: 'StillformGlass', id: 101 }, manager)
		).not.toBeNull();
		expect(ask('pause', {}, manager)).not.toBeNull();
		expect(ask('character.on', { project: 'StillformGlass' }, manager)).not.toBeNull();
	});

	it('a guest sees only the intents asked on his projects', () => {
		expect(seesIntent({ project: 'StillformGlass/site' }, 'guest', member)).toBe(true);
		expect(seesIntent({ project: 'CustomPerfections' }, 'guest', member)).toBe(false);
		expect(seesIntent({}, 'guest', member)).toBe(false);
		expect(seesIntent({}, 'owner', [])).toBe(true);
	});
});

describe('the gate opened to the ladder', () => {
	const owners = [OWNER];
	const guestPages = ['/', '/live', '/board', '/api/board', '/api/intents', '/api/face/x-amy.1'];
	const ownerOnly = [
		'/access',
		'/api/access',
		'/chat',
		'/voice',
		'/c/1',
		'/api/voice',
		'/api/github',
		'/api/sessions',
		'/api/sessions/1/messages',
		'/api/boardx',
		'/livex'
	];

	it('owner unchanged', () => {
		for (const p of [...guestPages, ...ownerOnly]) expect(gate(p, OWNER, owners)).toBe('pass');
	});
	it('signed out: login or 401, as before', () => {
		expect(gate('/live', null, owners, true)).toBe('login');
		expect(gate('/api/board', null, owners, true)).toBe('unauthorized');
	});
	it('signed in with no grant: the private-board refusal everywhere', () => {
		for (const p of [...guestPages, ...ownerOnly])
			expect(gate(p, NULL_ID, owners, false)).toBe('deny');
	});
	it('signed in with a grant: the board and its APIs, nothing else', () => {
		for (const p of guestPages) expect(gate(p, NULL_ID, owners, true)).toBe('guest');
		for (const p of ownerOnly) expect(gate(p, NULL_ID, owners, true)).toBe('deny');
	});
	it('no owner named still lets nobody pass as owner', () => {
		expect(gate('/access', OWNER, [], false)).toBe('deny');
	});
	it('property: no path reaches past the gate for a guest outside the list', () => {
		fc.assert(
			fc.property(fc.webPath(), fc.boolean(), (raw, granted) => {
				const path = raw || '/';
				const v = gate(path, NULL_ID, owners, granted);
				if (v === 'guest') {
					expect(granted).toBe(true);
					const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
					expect(guestPages.includes(p) || p.startsWith('/api/face/')).toBe(true);
				}
				expect(v).not.toBe('pass');
			}),
			{ numRuns: 500 }
		);
	});
});

describe('the daemon grant copy', () => {
	it('keeps well-formed grants and drops anything else', () => {
		const out = daemonGrants([
			{ member: NULL_ID, project: 'StillformGlass', level: 'member', by: '2934', at: 1794234609 },
			{ member: 'discord:x', project: 'A', level: 'member' },
			{ member: 'github:1', project: 'A', level: 'member' },
			{ member: 'discord:1', project: '', level: 'member' },
			{ member: 'discord:1', project: 'A', level: 'owner' },
			{ member: 'discord:1', project: 'A', level: 'none' },
			null
		]);
		expect(out).toEqual([
			{
				member: NULL_ID,
				project: 'StillformGlass',
				level: 'member',
				granted_by: 'daemon:2934',
				granted_at: 1794234609
			}
		]);
		expect(daemonGrants(undefined)).toBeNull();
		expect(daemonGrants([])).toEqual([]);
	});
});

describe('property: a guest never sees an ungranted project', () => {
	const pool = ['Alpha', 'Alpha/site', 'Beta', 'Beta/site', 'Gamma', 'Delta/site', 'Delta'];
	const levels: Level[] = ['view', 'member', 'manager'];
	const grantsArb = fc.array(
		fc.record({
			project: fc.constantFrom(...pool, 'alpha', 'Bet', 'Gamma/site'),
			level: fc.constantFrom(...levels)
		}),
		{ maxLength: 5 }
	);

	it('no id, name, remote, path, room, channel, run or line of it, in any field', () => {
		fc.assert(
			fc.property(fc.shuffledSubarray(pool, { minLength: 1 }), grantsArb, (names, gs) => {
				const board = boardOf(names);
				const grants = gs.map((x) => grant(x.project, x.level));
				const v = seen(board, grants);
				const text = JSON.stringify(v);
				for (const n of names) {
					const visible = levelFor('guest', grants, n) !== 'none';
					const facts = factsOf(board, n);
					if (visible) {
						expect(v.projects.some((p) => p.name === n)).toBe(true);
					} else {
						for (const f of facts) expect(text).not.toContain(f);
						const p = board.projects.find((x) => x.name === n)!;
						// The name and path as whole values: a nested project's
						// own path contains its parent's, so whole strings only.
						expect(text).not.toContain(JSON.stringify(n));
						expect(text).not.toContain(JSON.stringify(p.path));
					}
				}
				expect(v.meters).toBeNull();
				expect(v.live).toBeUndefined();
				expect(v.usage).toBeUndefined();
				expect('access' in v).toBe(false);
				expect('tomorrow' in v).toBe(false);
			}),
			{ numRuns: 300 }
		);
	});

	it('what a guest may ask is never more than the board shows them', () => {
		const kinds = [
			'room.say',
			'work.request',
			'proposal.approve',
			'proposal.reject',
			'run.stop',
			'attention.resolve',
			'project.pause',
			'switch.off',
			'team.set',
			'character.off'
		];
		fc.assert(
			fc.property(
				fc.shuffledSubarray(pool, { minLength: 1 }),
				grantsArb,
				fc.constantFrom(...kinds),
				fc.constantFrom(...pool),
				fc.constantFrom(...pool),
				(names, gs, kind, claimed, target) => {
					const board = boardOf(names);
					const grants = gs.map((x) => grant(x.project, x.level));
					const i = names.indexOf(target);
					const payload: Record<string, unknown> = {
						project: claimed,
						room: target,
						id: kind.startsWith('proposal') ? 500 + i : kind === 'run.stop' ? `run${i}x` : 100 + i,
						character: 'x',
						text: 'x'
					};
					const bound = bindIntent(kind, payload, board);
					if (mayAsk(kind, bound, 'guest', grants) === null) {
						const project = String(bound.project);
						expect(levelFor('guest', grants, project)).not.toBe('none');
						if (
							[
								'room.say',
								'proposal.approve',
								'proposal.reject',
								'run.stop',
								'attention.resolve'
							].includes(kind)
						) {
							// Bound to what the id or room really belongs to.
							expect(project).toBe(target);
							expect(names).toContain(target);
						}
					}
				}
			),
			{ numRuns: 500 }
		);
	});
});
