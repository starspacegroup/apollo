#!/usr/bin/env bash
# The live preview for one project, as three transient user units
# (docs/preview.md):
#
#   bash preview-gate/preview.sh <Project> up|down|status
#
#   apollo-preview-<slug>-dev     the dev server, APOLLO_PREVIEW_BASE=/preview/<slug>
#   apollo-preview-<slug>-gate    the key-checking gate (gate.ts)
#   apollo-preview-<slug>-tunnel  cloudflared, ingress → the gate, never the dev server
#
# Transient (systemd-run), so nothing is enabled and a reboot takes the
# preview down rather than republishing it. Order is dev, gate, tunnel.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
project="${1:?usage: preview.sh <Project> up|down|status}"
action="${2:-status}"

cfg="$(cd "$here" && bun -e '
import { PREVIEWS } from "../src/lib/server/previews.config";
const n = process.argv[1].toLowerCase();
const e = Object.entries(PREVIEWS).find(([k]) => k.toLowerCase() === n);
if (!e) process.exit(3);
const s = e[1];
console.log([s.slug, s.devPort ?? "", s.gatePort ?? "", s.cwd ?? "", s.tunnelConfig ?? "", s.dev ?? "", s.root ? "root" : ""].join("\t"));
' "$project")" || { echo "no preview named $project in previews.config.ts" >&2; exit 2; }
IFS=$'\t' read -r slug devport gateport cwd tunnelcfg devcmd mode <<<"$cfg"
u="apollo-preview-$slug"
# A root-served site (previews.config `root`) runs with no base path.
baseenv=(--setenv "APOLLO_PREVIEW_BASE=/preview/$slug")
if [[ "$mode" == root ]]; then baseenv=(); fi

case "$action" in
up)
	[[ -n "$devport" && -n "$gateport" && -n "$cwd" && -n "$tunnelcfg" ]] || {
		echo "$project has no dev server configured yet" >&2
		exit 2
	}
	grep -q "localhost:$gateport" "$tunnelcfg" || {
		echo "$tunnelcfg does not point at the gate (localhost:$gateport); refusing" >&2
		exit 2
	}
	systemctl --user is-active -q "$u-dev" || systemd-run --user --unit "$u-dev" --collect \
		--working-directory "$cwd" "${baseenv[@]}" \
		--setenv "PATH=$PATH" bash -lc "exec $devcmd"
	for _ in $(seq 60); do curl -s -o /dev/null "http://127.0.0.1:$devport/" && break; sleep 1; done
	systemctl --user is-active -q "$u-gate" || systemd-run --user --unit "$u-gate" --collect \
		--working-directory "$(dirname "$here")" --setenv "PATH=$PATH" bun preview-gate/gate.ts "$project"
	systemctl --user is-active -q "$u-tunnel" || systemd-run --user --unit "$u-tunnel" --collect \
		cloudflared tunnel --no-autoupdate --config "$tunnelcfg" run
	echo "up: dev :$devport → gate :$gateport → tunnel ($tunnelcfg)"
	;;
down)
	systemctl --user stop "$u-tunnel" "$u-gate" "$u-dev" 2>/dev/null || true
	echo "down: $u-{tunnel,gate,dev}"
	;;
status)
	for x in dev gate tunnel; do
		printf '%-8s %s\n' "$x" "$(systemctl --user is-active "$u-$x" 2>/dev/null || true)"
	done
	;;
*)
	echo "usage: preview.sh <Project> up|down|status" >&2
	exit 2
	;;
esac
