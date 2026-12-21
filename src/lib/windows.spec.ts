import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	hasFiveHour,
	headlineWindow,
	readout,
	seriesOf,
	shownWindows,
	type WindowPoint
} from './windows';

const point = (five: number | null, weekly = 52, scoped = 35): WindowPoint => ({
	at: '2026-12-21T05:00:06Z',
	five_hour: five,
	weekly,
	scoped
});

describe('an account with no 5-hour window', () => {
	// The owner, 2026-12-21: "There is no 5 hour window on my account so this
	// shouldn't show here."
	it('shows the week on the Live card', () => {
		const m = { five_hour: 0, has_five_hour: false, weekly_all: 52 };
		expect(hasFiveHour(m)).toBe(false);
		expect(headlineWindow(m)).toEqual({ name: 'Weekly window', pct: 52 });
	});

	it('draws no 5-hour line and prints no 5-hour figure', () => {
		const pts = [point(null), point(null, 53)];
		expect(shownWindows(pts)).toEqual(['weekly', 'scoped']);
		expect(seriesOf(pts, 'five_hour')).toEqual([]);
		expect(readout(pts[0])).toBe('weekly 52% · Fable 35%');
	});

	it('still shows the window on an account that has one', () => {
		expect(headlineWindow({ five_hour: 12, has_five_hour: true, weekly_all: 52 })).toEqual({
			name: '5-hour window',
			pct: 12
		});
		// A daemon older than this page sends no flag: nothing changes for it.
		expect(hasFiveHour({ five_hour: 12, weekly_all: 52 })).toBe(true);
		expect(shownWindows([point(0), point(3)])).toEqual(['five_hour', 'weekly', 'scoped']);
		expect(readout(point(3))).toBe('5-hour 3% · weekly 52% · Fable 35%');
		expect(headlineWindow(null)).toBeNull();
	});

	const pointArb = fc.record({
		at: fc.constant('2026-12-21T05:00:06Z'),
		five_hour: fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: null }),
		weekly: fc.double({ min: 0, max: 100, noNaN: true }),
		scoped: fc.double({ min: 0, max: 100, noNaN: true })
	});

	it('never names a window that no sample has', () => {
		fc.assert(
			fc.property(fc.array(pointArb, { maxLength: 30 }), (pts) => {
				const any = pts.some((p) => p.five_hour !== null);
				expect(shownWindows(pts).includes('five_hour')).toBe(any);
				expect(seriesOf(pts, 'five_hour').length).toBe(
					pts.filter((p) => p.five_hour !== null).length
				);
				expect(seriesOf(pts, 'weekly').length).toBe(pts.length);
				for (const p of pts) {
					expect(readout(p).includes('5-hour')).toBe(p.five_hour !== null);
				}
			})
		);
	});

	it('never puts a missing window on the Live card, whatever figure it carries', () => {
		fc.assert(
			fc.property(
				fc.double({ min: 0, max: 200, noNaN: true }),
				fc.double({ min: 0, max: 200, noNaN: true }),
				(five, weekly) => {
					const h = headlineWindow({ five_hour: five, has_five_hour: false, weekly_all: weekly });
					expect(h).toEqual({ name: 'Weekly window', pct: weekly });
				}
			)
		);
	});
});
