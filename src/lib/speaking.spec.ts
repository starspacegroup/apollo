import { describe, expect, it } from 'vitest';
import { liveSpeaker, SPEAKING_STALE_MS } from './speaking';

describe('liveSpeaker', () => {
	const now = 1_794_365_528_000;
	const at = (msAgo: number) => Math.floor((now - msAgo) / 1000);

	it('names the speaker while the line is fresh', () => {
		expect(
			liveSpeaker({ speaking: 'owner', updated: at(2000), speakingSince: at(2000) }, now)
		).toBe('owner');
	});

	it('drops a speaker whose line outlived any sentence, however fresh the rest of the snapshot', () => {
		const old = at(SPEAKING_STALE_MS + 5000);
		expect(
			liveSpeaker({ speaking: 'owner', updated: at(1000), speakingSince: old }, now)
		).toBeNull();
		expect(liveSpeaker({ speaking: 'owner', updated: old }, now)).toBeNull();
	});

	it('is nobody with no voice or no speaker', () => {
		expect(liveSpeaker(null, now)).toBeNull();
		expect(liveSpeaker({ speaking: null, updated: at(0) }, now)).toBeNull();
	});
});
