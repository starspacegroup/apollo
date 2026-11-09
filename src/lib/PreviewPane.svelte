<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '$lib/activity';

	/**
	 * The live dev preview of a project (docs/preview.md): the site as the
	 * machine is building it, in a sandboxed frame, with a reload, a phone or
	 * desktop width, and a plain word on whether the dev server is up.
	 *
	 * The frame is sandboxed without `allow-same-origin` (and the Worker
	 * sandboxes every preview response as well): the preview is the project's
	 * own code, and it must not be able to read this page's pass. What lets it
	 * load is the token in its address, which `/api/preview/<project>` only
	 * gives somebody who may see the project.
	 */
	let { project }: { project: string } = $props();

	interface Status {
		configured: boolean;
		note: string | null;
		state: 'none' | 'up' | 'dev-down' | 'tunnel-down';
		last_change: number | null;
		checked_at: number;
		src: string | null;
	}

	let status = $state<Status | null>(null);
	let error = $state<string | null>(null);
	let src = $state<string | null>(null);
	let device = $state<'phone' | 'desktop'>('phone');
	let auto = $state(true);
	let shown = $state<number | null>(null);
	let width = $state(0);
	let now = $state(Math.floor(Date.now() / 1000));

	const PHONE = 390;
	const DESKTOP = 1280;
	const logical = $derived(device === 'phone' ? PHONE : DESKTOP);
	const scale = $derived(width > 0 ? Math.min(1, width / logical) : 1);

	function ago(t: number | null): string {
		if (!t) return 'unknown';
		const s = Math.max(0, now - t);
		if (s < 60) return `${s}s ago`;
		if (s < 3600) return `${Math.floor(s / 60)}m ago`;
		if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
		return new Date(t * 1000).toLocaleDateString();
	}

	async function read() {
		try {
			const r = await api(`/api/preview/${encodeURIComponent(project)}`);
			if (r.status === 404) {
				error = 'No preview for this project.';
				return;
			}
			if (!r.ok) {
				error = `The preview did not answer (${r.status}).`;
				return;
			}
			error = null;
			const s = (await r.json()) as Status;
			const wasUp = status?.state === 'up';
			status = s;
			now = s.checked_at;
			if (s.state !== 'up' || !s.src) return;
			// First sight, coming back up, or (with auto on) a change since the frame loaded.
			if (!src || !wasUp || (auto && s.last_change && shown && s.last_change > shown)) {
				load(s);
			}
		} catch {
			error = 'Could not reach Apollo.';
		}
	}

	function load(s: Status) {
		if (!s.src) return;
		src = `${s.src}${s.src.includes('?') ? '&' : '?'}_r=${Date.now()}`;
		shown = s.last_change ?? s.checked_at;
	}

	async function reload() {
		src = null;
		await read();
		if (status?.state === 'up' && status.src) load(status);
	}

	onMount(() => {
		read();
		const r = setInterval(read, 5000);
		const t = setInterval(() => (now += 1), 1000);
		return () => {
			clearInterval(r);
			clearInterval(t);
		};
	});
</script>

<section class="preview">
	<div class="bar">
		<span class="dot {status?.state ?? 'none'}" aria-hidden="true"></span>
		<span class="what">
			{#if error}{error}
			{:else if !status}Checking…
			{:else if !status.configured}No dev server yet
			{:else if status.state === 'up'}Live · changed {ago(status.last_change)}
			{:else if status.state === 'dev-down'}The dev server is not running
			{:else}The preview tunnel is down{/if}
		</span>
		{#if status?.configured}
			<div class="seg" role="group" aria-label="Width">
				<button class:active={device === 'phone'} onclick={() => (device = 'phone')}>Phone</button>
				<button class:active={device === 'desktop'} onclick={() => (device = 'desktop')}
					>Desktop</button
				>
			</div>
			<label class="auto" title="Reload when the source changes"
				><input type="checkbox" bind:checked={auto} /> Auto</label
			>
			<button class="ghost" onclick={reload} aria-label="Reload" title="Reload">↻</button>
		{/if}
	</div>

	<div class="stage" bind:clientWidth={width}>
		{#if status && status.state === 'up' && src}
			<div
				class="frame"
				style:width="{logical}px"
				style:height="{100 / scale}%"
				style:transform="scale({scale})"
				class:phone={device === 'phone'}
			>
				<iframe
					title="{project} preview"
					{src}
					sandbox="allow-scripts allow-forms allow-popups allow-modals"
					referrerpolicy="no-referrer"
				></iframe>
			</div>
		{:else if status && !status.configured}
			<div class="empty">
				<p><b>{project}</b> has no dev server to preview yet.</p>
				{#if status.note}<p class="dim">{status.note}</p>{/if}
			</div>
		{:else if status && status.state === 'dev-down'}
			<div class="empty">
				<p>{project}'s dev server is down.</p>
				<p class="dim">Start it on the machine and this reloads by itself.</p>
			</div>
		{:else if status && status.state === 'tunnel-down'}
			<div class="empty">
				<p>{project}'s preview is down: the machine is not answering.</p>
				<p class="dim">The preview gate or its tunnel is not running.</p>
			</div>
		{/if}
	</div>
</section>

<style>
	.preview {
		display: flex;
		flex-direction: column;
		flex: 1;
		min-height: 0;
		padding: 0 12px 12px;
		gap: 8px;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 14px;
	}
	.dot {
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--dimc, #6b7a90);
		flex: none;
	}
	.dot.up {
		background: #3ddc84;
		box-shadow: 0 0 0 3px color-mix(in srgb, #3ddc84 25%, transparent);
	}
	.dot.dev-down,
	.dot.tunnel-down {
		background: #ff6b6b;
	}
	.what {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.seg {
		display: inline-flex;
		border: 1px solid var(--line, #2a3340);
		border-radius: 999px;
		overflow: hidden;
	}
	.seg button {
		background: none;
		border: 0;
		color: inherit;
		font: inherit;
		font-size: 13px;
		padding: 6px 12px;
		min-height: 32px;
		cursor: pointer;
	}
	.seg button.active {
		background: var(--c, #59d9ff);
		color: #0b0e14;
	}
	.auto {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-size: 13px;
	}
	.ghost {
		background: none;
		border: 1px solid var(--line, #2a3340);
		color: inherit;
		border-radius: 999px;
		min-width: 36px;
		min-height: 32px;
		font-size: 16px;
		cursor: pointer;
	}
	.stage {
		flex: 1;
		min-height: 360px;
		position: relative;
		overflow: hidden;
		border: 1px solid var(--line, #2a3340);
		border-radius: 12px;
		background: color-mix(in srgb, var(--fg, #e6ebf2) 4%, transparent);
	}
	.frame {
		position: absolute;
		top: 0;
		left: 50%;
		translate: -50% 0;
		transform-origin: top center;
		background: #fff;
	}
	.frame.phone {
		border-left: 1px solid var(--line, #2a3340);
		border-right: 1px solid var(--line, #2a3340);
	}
	iframe {
		border: 0;
		width: 100%;
		height: 100%;
		display: block;
	}
	.empty {
		display: grid;
		place-content: center;
		text-align: center;
		height: 100%;
		min-height: 360px;
		padding: 16px;
		gap: 4px;
	}
	.empty p {
		margin: 0;
	}
	.dim {
		color: var(--dimc, #6b7a90);
		font-size: 14px;
	}
</style>
