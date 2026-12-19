import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MemoryD1 } from './d1-memory';
import { emptyBoard } from '$lib/board';
import {
	isActivityLaunch,
	levelFor,
	mayAsk,
	memberId,
	addPerson,
	parseDiscordId,
	parseOwners,
	sessionMemberId,
	viewerOf,
	visibleBoard,
	type Grant
} from './access';

const g = (member: string, project: string, level: Grant['level']): Grant => ({
	member,
	project,
	level,
	granted_by: 'discord:1',
	granted_at: 0
});

describe('who holds what', () => {
	it('names a member by the door they came in', () => {
		expect(memberId('discord', '42')).toBe('discord:42');
		expect(sessionMemberId({ id: '42', provider: 'discord' })).toBe('discord:42');
		expect(sessionMemberId({ id: '7' })).toBe('github:7');
		expect(sessionMemberId({})).toBeNull();
		expect(parseOwners(' discord:1, discord:2 ,')).toEqual(['discord:1', 'discord:2']);
		expect(parseOwners(undefined)).toEqual([]);
	});

	it('the owner and an admin manage everything; a guest has their grants', () => {
		expect(levelFor('owner', [], 'Anzu')).toBe('manager');
		expect(levelFor('admin', [], 'Anzu')).toBe('manager');
		expect(levelFor('guest', [], 'Anzu')).toBe('none');
		const grants = [g('discord:9', 'Anzu', 'member'), g('discord:9', '*', 'view')];
		expect(levelFor('guest', grants, 'Anzu')).toBe('member');
		expect(levelFor('guest', grants, 'Apollo')).toBe('view');
	});
});

describe('who may ask for what', () => {
	const jay = [g('discord:9', 'CustomPerfections', 'member'), g('discord:9', 'Anzu', 'manager')];

	it('a member may ask for work on their project and nothing more', () => {
		expect(mayAsk('work.request', { project: 'CustomPerfections' }, 'guest', jay)).toBeNull();
		expect(mayAsk('work.request', { project: 'Apollo' }, 'guest', jay)).toMatch(/not a member/);
		expect(mayAsk('project.pause', { project: 'CustomPerfections' }, 'guest', jay)).toMatch(
			/manage/
		);
		expect(mayAsk('work.request', {}, 'guest', jay)).toMatch(/names a project/);
	});

	it('a manager may lower their project and never the fleet', () => {
		expect(mayAsk('project.pause', { project: 'Anzu' }, 'guest', jay)).toBeNull();
		expect(mayAsk('switch.off', { capability: 'push', project: 'Anzu' }, 'guest', jay)).toBeNull();
		expect(mayAsk('team.set', { project: 'Anzu', template: 'lean' }, 'guest', jay)).toBeNull();
		expect(mayAsk('autonomy.lower', { level: 'off' }, 'guest', jay)).toMatch(/owner/);
		expect(mayAsk('switch.off', { capability: 'push' }, 'guest', jay)).toMatch(/owner/);
		expect(mayAsk('pause', { minutes: 60 }, 'guest', jay)).toMatch(/owner/);
		expect(mayAsk('attention.resolve', { id: 3, project: 'Anzu' }, 'guest', jay)).toBeNull();
		expect(mayAsk('attention.resolve', { id: 3 }, 'guest', jay)).toMatch(/not on your board/);
		expect(mayAsk('attention.resolve', { id: 3, project: 'Anzu' }, 'guest', [jay[0]])).toMatch(
			/do not manage/
		);
		expect(mayAsk('run', {}, 'guest', jay)).toMatch(/not something/);
	});

	it('the owner and an admin may ask for anything the wire allows', () => {
		expect(mayAsk('pause', { minutes: 60 }, 'owner', [])).toBeNull();
		expect(mayAsk('autonomy.lower', { level: 'off' }, 'admin', [])).toBeNull();
	});
});

describe('the board a person sees', () => {
	function board() {
		const b = emptyBoard('none');
		const project = (name: string, remote: string | null) => ({
			name,
			path: `/home/d/${name}`,
			remote,
			branch: 'main',
			ahead: 0,
			behind: 0,
			dirty: 0,
			dirty_for_minutes: null,
			last_commit_at: null,
			last_commit_summary: null,
			sessions: 0,
			error: null,
			lane: 'quiet' as const,
			logo: null,
			color: null
		});
		b.projects = [project('Anzu', 'davis9001/anzu'), project('Apollo', 'starspacegroup/apollo')];
		b.attention = [
			{ subject: 'Anzu' } as unknown as (typeof b.attention)[number],
			{ subject: 'Apollo' } as unknown as (typeof b.attention)[number]
		];
		b.decisions = [{ project: 'Apollo' } as unknown as (typeof b.decisions)[number]];
		b.actors = [
			{ home: '/home/d/Anzu/x' } as unknown as (typeof b.actors)[number],
			{ home: '/home/d/Apollo' } as unknown as (typeof b.actors)[number]
		];
		b.pull_requests = {
			generated_at: '',
			age_minutes: 0,
			cards: [
				{ repo: 'davis9001/anzu' } as unknown as NonNullable<
					typeof b.pull_requests
				>['cards'][number],
				{ repo: 'starspacegroup/apollo' } as unknown as NonNullable<
					typeof b.pull_requests
				>['cards'][number]
			]
		} as NonNullable<typeof b.pull_requests>;
		b.switches = {
			off: [],
			capabilities: [],
			projects: [{ name: 'Apollo', focus: 'paused', autonomy: null, off: [], merge: null }],
			characters: []
		};
		return b;
	}

	it('a guest sees their projects and nothing about the others', () => {
		const me = {
			id: 'discord:9',
			name: 'Jay',
			avatar: null,
			role: 'guest' as const,
			first_seen: 0,
			last_seen: 0
		};
		const grants = [g('discord:9', 'Anzu', 'member')];
		const v = visibleBoard(board(), viewerOf(me, grants, board()));
		expect(v.projects.map((p) => p.name)).toEqual(['Anzu']);
		expect(v.attention.length).toBe(1);
		expect(v.decisions.length).toBe(0);
		expect(v.actors.length).toBe(1);
		expect(v.pull_requests?.cards.length).toBe(1);
		expect(v.switches?.projects.length).toBe(0);
		expect(v.viewer?.projects).toEqual({ Anzu: 'member' });
		expect(v.viewer?.everywhere).toBe('none');
	});

	it('a guest with nothing is told so, and the owner sees the whole board', () => {
		const nobody = {
			id: 'discord:8',
			name: 'X',
			avatar: null,
			role: 'guest' as const,
			first_seen: 0,
			last_seen: 0
		};
		const v = visibleBoard(board(), viewerOf(nobody, [], board()));
		expect(v.projects).toEqual([]);
		expect(v.caveats.some((c) => c.includes('no access'))).toBe(true);
		const owner = { ...nobody, role: 'owner' as const };
		const w = visibleBoard(board(), viewerOf(owner, [], board()));
		expect(w.projects.length).toBe(2);
		expect(w.viewer?.role).toBe('owner');
	});
});

describe('the owner gate', async () => {
	const { gate } = await import('./access');
	const owners = ['discord:293484886726279168'];
	it('lets the owner in, everywhere', () => {
		expect(gate('/live', 'discord:293484886726279168', owners)).toBe('pass');
		expect(gate('/api/board', 'discord:293484886726279168', owners)).toBe('pass');
	});
	it('refuses anybody else who is signed in', () => {
		expect(gate('/live', 'discord:1', owners)).toBe('deny');
		expect(gate('/api/board', 'github:1', owners)).toBe('deny');
	});
	it('sends the signed out to log in, and tells an API caller 401', () => {
		expect(gate('/live', null, owners)).toBe('login');
		expect(gate('/', null, owners)).toBe('login');
		expect(gate('/api/board', null, owners)).toBe('unauthorized');
	});
	it('leaves the ticket landing, static files and the daemon link open', () => {
		expect(gate('/auth/sso', null, owners)).toBe('open');
		expect(gate('/_app/immutable/x.js', null, owners)).toBe('open');
		expect(gate('/api/link/snapshot', null, owners)).toBe('open');
	});
	it('fails closed when no owner is named', () => {
		expect(gate('/live', 'discord:293484886726279168', [])).toBe('deny');
	});
	it('does not open a path that merely starts like an open one', () => {
		expect(gate('/api/linked', null, owners)).toBe('unauthorized');
		expect(gate('/auth/signin', null, owners)).toBe('login');
	});
});

describe('the Activity door', async () => {
	const { gate } = await import('./access');
	const owners = ['discord:293484886726279168'];
	it('is open to a stranger, because it is how they get a pass', () => {
		expect(gate('/activity', null, owners)).toBe('open');
		expect(gate('/api/activity/token', null, owners)).toBe('open');
	});
	it('recognises Discord opening the mapped root', () => {
		expect(isActivityLaunch(new URL('https://x.discordsays.com/?frame_id=a&instance_id=b'))).toBe(
			true
		);
		expect(isActivityLaunch(new URL('https://apollo.starspace.group/'))).toBe(false);
		expect(isActivityLaunch(new URL('https://apollo.starspace.group/live?frame_id=a'))).toBe(false);
	});
});

describe('adding a person by Discord id', () => {
	it('reads an id however it was pasted, and nothing that is not one', () => {
		expect(parseDiscordId('562402753041793048')).toBe('discord:562402753041793048');
		expect(parseDiscordId(' <@562402753041793048> ')).toBe('discord:562402753041793048');
		expect(parseDiscordId('<@!562402753041793048>')).toBe('discord:562402753041793048');
		expect(parseDiscordId('discord:562402753041793048')).toBe('discord:562402753041793048');
		for (const bad of ['', 'jay', '12345', '<@abc>', '5624027530417930481234567', 'github:5']) {
			expect(parseDiscordId(bad)).toBeNull();
		}
	});
});

describe('addPerson', () => {
	const schema = readFileSync(
		fileURLToPath(new URL('../../../migrations/0002_access.sql', import.meta.url)),
		'utf8'
	);
	const open = () => {
		const d = new MemoryD1(schema);
		return { d, db: d as unknown as Parameters<typeof addPerson>[0] };
	};
	const rows = (d: MemoryD1, sql: string) =>
		(d.prepare(sql) as unknown as { all: () => Promise<{ results: unknown[] }> }).all();

	it('makes a guest who has never signed in, with a grant on each project', async () => {
		const { d, db } = open();
		await addPerson(
			db,
			{ id: 'discord:562402753041793048', name: 'Jay', projects: ['Anzu', '*'], level: 'view' },
			'discord:1'
		);
		const m = (await rows(d, 'SELECT id, name, role, last_seen FROM members')).results;
		expect(m).toEqual([
			{ id: 'discord:562402753041793048', name: 'Jay', role: 'guest', last_seen: 0 }
		]);
		const g = (await rows(d, 'SELECT project, level FROM grants ORDER BY project')).results;
		expect(g).toEqual([
			{ project: '*', level: 'view' },
			{ project: 'Anzu', level: 'view' }
		]);
	});

	it('never demotes or renames somebody who is already a member', async () => {
		const { d, db } = open();
		await d.exec(
			"INSERT INTO members VALUES ('discord:5624027530417930', 'Real Name', NULL, 'admin', 1, 2)"
		);
		await addPerson(
			db,
			{ id: 'discord:5624027530417930', name: 'x', projects: ['Anzu'], level: 'manager' },
			'discord:1'
		);
		const m = (await rows(d, 'SELECT name, role, last_seen FROM members')).results;
		expect(m).toEqual([{ name: 'Real Name', role: 'admin', last_seen: 2 }]);
	});
});
