/**
 * Which projects have a live dev preview in the Activity, and where it is.
 *
 * David, 2026-11-09: "the activity should have a screen where we can see a
 * local dev build live of the site". The full shape, the security model and
 * how to add a project: docs/preview.md. In one paragraph:
 *
 *   Activity iframe → Worker `/preview/<slug>/~<token>/…` (checks the token,
 *   which is minted only for somebody who may see the project) → `origin`
 *   (a cloudflared tunnel) → the preview gate on `gatePort` (checks the
 *   Worker's shared key, refuses everything else) → the dev server on
 *   `devPort`, which serves the site under the base path `/preview/<slug>`.
 *
 * The tunnel points at the gate, never at the dev server (the spy/remote
 * rule in dirac CLAUDE.md): a dev server has no login of its own.
 *
 * This file is read by the Worker (`preview.ts`) and by the machine side
 * (`preview-gate/gate.ts`, `preview-gate/preview.sh`), so both ends agree on
 * one table. Keys are project names as the board names them; a grant on the
 * project (or on a parent it is nested under) is what lets a guest see it.
 */
export interface PreviewSite {
	/** The path segment: `/preview/<slug>`. Lowercase letters, digits and dashes. */
	slug: string;
	/** The tunnel hostname that reaches the gate, `https://…`; null when no dev server exists yet. */
	origin: string | null;
	/** The local dev server's port. */
	devPort?: number;
	/** The preview gate's port (127.0.0.1 only); the tunnel's ingress points here. */
	gatePort?: number;
	/** Where the dev command runs. */
	cwd?: string;
	/** The dev command; it is run with `APOLLO_PREVIEW_BASE=/preview/<slug>` in its environment. */
	dev?: string;
	/** A directory whose newest change is reported as the last build (defaults to `cwd/src`). */
	watch?: string;
	/** The cloudflared config the tunnel unit runs (`~/.cloudflared/apollo-preview-<slug>.yml`). */
	tunnelConfig?: string;
	/**
	 * The dev server serves at `/`, not under `/preview/<slug>` (David,
	 * 2026-11-09: "it should be at the root url"). The browser tab on the
	 * preview hostname then works with every absolute link the site has; the
	 * gate strips the base off the Worker's requests, and the Activity frame is
	 * a best-effort fallback (docs/preview.md).
	 */
	root?: boolean;
	/**
	 * The preview hostname is open to anybody with the URL: no Discord door
	 * (David, 2026-11-09: "just drop the discord login thing for the preview
	 * site"). The gate still refuses secrets and /@fs/ outside the project
	 * (`previewDoor.ts` `devPathAllowed`). Off by default: every other preview
	 * stays behind the sign-in.
	 */
	public?: boolean;
	/** Said in the Activity when there is nothing to show. */
	note?: string;
}

export const PREVIEWS: Record<string, PreviewSite> = {
	StillformGlass: {
		slug: 'stillformglass',
		root: true,
		public: true,
		origin: 'https://dev-stillformglass.davis9001.dev',
		devPort: 4280,
		gatePort: 4281,
		cwd: '/home/davis9001/_Projects/client/RobbieSchroeder/StillformGlass/nebulakit-stillformglass-site',
		// The site pins its own port (4277) in site.config.ts; the CLI flag wins.
		dev: 'bun run dev --port 4280 --strictPort',
		tunnelConfig: '/home/davis9001/.cloudflared/apollo-preview-stillformglass.yml'
	},
	// The verified example (2026-11-09). It shares the tunnel and hostname of
	// ~/.cloudflared/nebulakit-site-dev.yml, whose ingress points straight at
	// the dev server, so only one of the two configs may run at a time — and
	// this one is the gated one.
	NebulaKit: {
		slug: 'nebulakit',
		origin: 'https://dev-nebulakit-5e7ddd.starspace.group',
		devPort: 4278,
		gatePort: 4279,
		cwd: '/home/davis9001/_Projects/StarSpace/NebulaKit/nebulakit-site',
		dev: 'bun run dev',
		tunnelConfig: '/home/davis9001/.cloudflared/apollo-preview-nebulakit.yml'
	}
};
