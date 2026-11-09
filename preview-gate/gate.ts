/**
 * The machine half of the live preview (docs/preview.md): the only thing the
 * preview tunnel reaches.
 *
 *   bun preview-gate/gate.ts <Project>
 *
 * It listens on 127.0.0.1:<gatePort> and refuses every request that does not
 * carry the Worker's key (`x-apollo-preview-key`, compared in constant time
 * against APOLLO_PREVIEW_KEY or ~/.config/apollo/preview.key). What passes is
 * handed to the dev server on 127.0.0.1:<devPort> with the key and the
 * Host set to the preview hostname (never localhost, so dev-only powers stay off),
 * WebSockets (hot reload) included. `/__apollo/status`
 * answers whether the dev server is up and when the watched source last
 * changed. The dev server itself has no login, so the tunnel never points at
 * it: it points here.
 *
 * A request without the key is a browser (2026-11-09): it passes only with a
 * preview cookie this gate set after spending a ticket from Apollo's Worker,
 * re-asked of the Worker every few minutes (`previewDoor.ts`). Without one, a
 * page is sent to Apollo's Discord sign-in. `/__apollo/status` stays key-only.
 */
import { readFileSync, statSync, watch } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { PREVIEWS } from '../src/lib/server/previews.config';
import { devPathAllowed, door } from '../src/lib/server/previewDoor';
import { withoutOurCookie } from '../src/lib/server/previewTicket';

const KEY_HEADER = 'x-apollo-preview-key';
const name = process.argv[2];
const site = Object.entries(PREVIEWS).find(([n]) => n.toLowerCase() === name?.toLowerCase())?.[1];
if (!site || !site.devPort || !site.gatePort) {
	console.error(`no runnable preview for ${name ?? '(none)'} in previews.config.ts`);
	process.exit(2);
}
const devPort = site.devPort;
const publicHost = site.origin ? new URL(site.origin).host : 'preview.invalid';
const project = Object.keys(PREVIEWS).find((n) => n.toLowerCase() === name.toLowerCase())!;
const APOLLO = process.env.APOLLO_ORIGIN ?? 'https://apollo.starspace.group';

function loadKey(): string {
	const k =
		process.env.APOLLO_PREVIEW_KEY ??
		readFileSync(join(homedir(), '.config/apollo/preview.key'), 'utf8');
	const key = k.trim();
	if (key.length < 32) {
		console.error('the preview key is missing or too short');
		process.exit(2);
	}
	return key;
}
const keyText = loadKey();
const key = Buffer.from(keyText);

// Spent ticket nonces, held until the ticket would have expired anyway.
const spent = new Map<string, number>();
const confirmed = new Map<string, number>();
const now = () => Math.floor(Date.now() / 1000);
function spend(n: string, exp: number): boolean {
	const t = now();
	for (const [k, e] of spent) if (e <= t) spent.delete(k);
	if (spent.has(n)) return false;
	spent.set(n, exp);
	return true;
}
async function standing(member: string): Promise<boolean | null> {
	try {
		const u = new URL(`/auth/preview/${site!.slug}/standing`, APOLLO);
		u.searchParams.set('m', member);
		const r = await fetch(u, {
			headers: { [KEY_HEADER]: keyText },
			signal: AbortSignal.timeout(4000),
			redirect: 'manual'
		});
		if (r.status === 200) return ((await r.json()) as { ok?: boolean }).ok === true;
		if (r.status === 403) return false;
		return null;
	} catch {
		return null;
	}
}
const doorDeps = {
	key: keyText,
	project,
	slug: site.slug,
	apollo: APOLLO,
	now,
	spend,
	standing,
	confirmed
};

function keyOk(h: string | null): boolean {
	if (!h) return false;
	const b = Buffer.from(h);
	return b.length === key.length && timingSafeEqual(b, key);
}

// ── Last change ─────────────────────────────────────────────────────────────
const watchDir = site.watch ?? (site.cwd ? join(site.cwd, 'src') : null);
let lastChange: number | null = null;

async function newest(dir: string, depth = 0): Promise<number> {
	let best = 0;
	if (depth > 8) return best;
	for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
		if (e.name.startsWith('.') || e.name === 'node_modules') continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) best = Math.max(best, await newest(p, depth + 1));
		else best = Math.max(best, (await stat(p).catch(() => null))?.mtimeMs ?? 0);
	}
	return best;
}
if (watchDir) {
	try {
		statSync(watchDir);
		lastChange = Math.floor((await newest(watchDir)) / 1000) || null;
		watch(watchDir, { recursive: true }, () => {
			lastChange = Math.floor(Date.now() / 1000);
		});
	} catch {
		lastChange = null;
	}
}

async function devUp(): Promise<boolean> {
	try {
		await fetch(`http://127.0.0.1:${devPort}/`, {
			signal: AbortSignal.timeout(1500),
			redirect: 'manual'
		});
		return true;
	} catch {
		return false;
	}
}

function forwardHeaders(from: Headers): Headers {
	const h = new Headers();
	from.forEach((v, k) => {
		const l = k.toLowerCase();
		if (l === KEY_HEADER || l === 'host' || l.startsWith('cf-') || l === 'cdn-loop') return;
		if (l === 'x-forwarded-for' || l === 'x-forwarded-proto') return;
		if (l === 'cookie') {
			const rest = withoutOurCookie(v);
			if (rest) h.set(k, rest);
			return;
		}
		h.set(k, v);
	});
	// The real hostname, never localhost: a site that turns on dev-only
	// powers for a local host (NebulaKit's dev-auth simulation mints an owner
	// session) must not see the tunnel as local.
	h.set('host', publicHost);
	return h;
}

interface Pipe {
	path: string;
	protocol: string | null;
	up?: WebSocket;
	queue: (string | Buffer)[];
}

const server = Bun.serve<Pipe>({
	hostname: '127.0.0.1',
	// APOLLO_GATE_PORT: a second gate beside the live one, for a local test only.
	port: Number(process.env.APOLLO_GATE_PORT) || site.gatePort,
	async fetch(req, srv) {
		const url = new URL(req.url);
		const viaWorker = keyOk(req.headers.get(KEY_HEADER));
		if (!viaWorker) {
			// A wrong key is not a browser: refused as before.
			if (req.headers.has(KEY_HEADER) || url.pathname === '/__apollo/status') {
				return new Response('forbidden', { status: 403 });
			}
			if (!site!.public) {
				const v = await door(req, doorDeps);
				if (!v.pass) return v.response;
			}
		}
		if (!devPathAllowed(url.pathname, site!.cwd)) {
			return new Response('not found', { status: 404 });
		}
		// A root-served site: the Worker still asks for `/preview/<slug>/…`;
		// the dev server has it at `/…`. A browser tab asks for `/…` already.
		const base = `/preview/${site!.slug}`;
		if (site!.root && viaWorker && (url.pathname === base || url.pathname.startsWith(base + '/'))) {
			url.pathname = url.pathname.slice(base.length) || '/';
		}
		if (url.pathname === '/__apollo/status') {
			return Response.json({ dev_up: await devUp(), last_change: lastChange, port: devPort });
		}
		if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
			const protocol = req.headers.get('sec-websocket-protocol');
			const ok = srv.upgrade(req, {
				data: { path: url.pathname + url.search, protocol, queue: [] },
				headers: protocol ? { 'sec-websocket-protocol': protocol.split(',')[0].trim() } : {}
			});
			return ok ? undefined : new Response('upgrade failed', { status: 400 });
		}
		try {
			const r = await fetch(`http://127.0.0.1:${devPort}${url.pathname}${url.search}`, {
				method: req.method,
				headers: forwardHeaders(req.headers),
				body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
				redirect: 'manual'
			});
			const h = new Headers(r.headers);
			const loc = h.get('location');
			h.delete('content-encoding');
			h.delete('content-length');
			return new Response(r.body, { status: r.status, headers: h });
		} catch {
			return new Response('the dev server is not running', { status: 502 });
		}
	},
	websocket: {
		open(ws) {
			const d = ws.data;
			const proto = d.protocol ? d.protocol.split(',').map((s) => s.trim()) : undefined;
			const up = new WebSocket(`ws://127.0.0.1:${devPort}${d.path}`, proto);
			d.up = up;
			up.binaryType = 'nodebuffer' as BinaryType;
			up.onopen = () => {
				for (const m of d.queue) up.send(m);
				d.queue = [];
			};
			up.onmessage = (e) => ws.send(e.data as string);
			up.onclose = () => ws.close();
			up.onerror = () => ws.close();
		},
		message(ws, msg) {
			const up = ws.data.up;
			if (up?.readyState === WebSocket.OPEN) up.send(msg);
			else ws.data.queue.push(msg);
		},
		close(ws) {
			ws.data.up?.close();
		}
	}
});

console.log(`apollo preview gate for ${name}: 127.0.0.1:${server.port} → 127.0.0.1:${devPort}`);
