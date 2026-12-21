/**
 * Which Claude usage windows the page shows.
 *
 * An account can have no 5-hour window: the sampler then writes `null`, the
 * daemon sends `has_five_hour: false`, and each point of the usage series
 * carries `five_hour: null`. The page used to print "5-hour window at 0%"
 * for such an account (2026-12-21). Every screen asks these functions, so a
 * window the account does not have is named nowhere.
 */

export type WindowKey = 'five_hour' | 'weekly' | 'scoped';

export interface WindowPoint {
	at: string;
	five_hour: number | null;
	weekly: number;
	scoped: number;
}

export interface WindowMeters {
	five_hour: number;
	/** Absent from a daemon older than 2026-12-21, which means "has one". */
	has_five_hour?: boolean;
	weekly_all: number;
}

export const WINDOW_NAMES: Record<WindowKey, { name: string; short: string }> = {
	five_hour: { name: '5-hour window', short: '5-hour' },
	weekly: { name: 'Weekly, all models', short: 'weekly' },
	scoped: { name: 'Weekly, Fable', short: 'Fable' }
};

const ORDER: WindowKey[] = ['five_hour', 'weekly', 'scoped'];

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Does this account have a 5-hour window? */
export function hasFiveHour(m: WindowMeters | null | undefined): boolean {
	return !!m && m.has_five_hour !== false;
}

/**
 * The window a person watches: the 5-hour one where the account has it,
 * else the week.
 */
export function headlineWindow(m: WindowMeters | null | undefined): {
	name: string;
	pct: number;
} | null {
	if (!m) return null;
	return hasFiveHour(m)
		? { name: '5-hour window', pct: m.five_hour }
		: { name: 'Weekly window', pct: m.weekly_all };
}

/** The windows to draw: the 5-hour one only if some point has a figure. */
export function shownWindows(points: WindowPoint[]): WindowKey[] {
	return ORDER.filter((k) => k !== 'five_hour' || points.some((p) => isNumber(p.five_hour)));
}

/** A window's points, without the samples that have no such window. */
export function seriesOf(points: WindowPoint[], key: WindowKey): { at: string; pct: number }[] {
	const out: { at: string; pct: number }[] = [];
	for (const p of points) {
		const v = p[key];
		if (isNumber(v)) out.push({ at: p.at, pct: v });
	}
	return out;
}

/** One sample in words: `weekly 52% · Fable 35%`, with the 5-hour figure first if it has one. */
export function readout(p: WindowPoint): string {
	return ORDER.filter((k) => isNumber(p[k]))
		.map((k) => `${WINDOW_NAMES[k].short} ${p[k]}%`)
		.join(' · ');
}
