import type { VoiceView } from './board';

/** No one sentence is read aloud for longer than this; a "speaking" older than it ended unannounced. */
export const SPEAKING_STALE_MS = 30_000;

/**
 * Whose line the voice channel is saying, or null when the snapshot that says so is older than a
 * sentence. The snapshot can sit in a cache after the voice stopped writing; a face must not stay
 * lit on it (David, 2026-11-11: Jamal showed as speaking with nobody talking).
 */
export function liveSpeaker(
	live: Pick<VoiceView, 'speaking' | 'updated' | 'speakingSince'> | null,
	nowMs: number
): string | null {
	if (!live?.speaking) return null;
	const since = Math.min(live.speakingSince ?? live.updated, live.updated);
	return nowMs - since * 1000 > SPEAKING_STALE_MS ? null : live.speaking;
}
