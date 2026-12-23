export type Track = { title: string; artistName: string; durationMs?: number };

const MAX_DURATION_DIFFERENCE_MS = 3000;
const FEATURED_PATTERN = /[([]?\s*\b(?:feat\.?|ft\.?|featuring)\s+([^)\]]+)[)\]]?|[([]with\s+([^)\]]+)[)\]]/giu;
const REMASTER_PATTERN = /\s+-\s+[^-]*\bremaster(?:ed)?\b.*$|[([][^)\]]*\bremaster(?:ed)?\b[^)\]]*[)\]]/giu;

export function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function splitArtists(value: string): string[] {
  return value.split(/\s*(?:,|&|;|\/|\s+x\s+|\s+and\s+)\s*/iu).map(normalizeText).filter(Boolean);
}

/** Title without credits or remaster notes, plus every credited artist in a stable order. */
function describe(track: Track): { title: string; artists: string } {
  const featured = [...track.title.matchAll(FEATURED_PATTERN)].map((m) => m[1] ?? m[2]);
  const artistName = track.artistName.replace(/\s+(?:feat\.?|ft\.?|featuring)\s+/giu, ', ');
  const artists = new Set([artistName, ...featured].flatMap(splitArtists));
  return {
    title: normalizeText(track.title.replace(FEATURED_PATTERN, ' ').replace(REMASTER_PATTERN, ' ')),
    artists: [...artists].sort().join('|'),
  };
}

export function isSameWork(a: Track, b: Track): boolean {
  const left = describe(a);
  const right = describe(b);
  return left.title !== '' && left.title === right.title && left.artists === right.artists;
}

/** The candidate for the same recording with the closest length, or null if none is close enough. */
export function pickRecording<T extends Track>(wanted: Track, candidates: T[]): T | null {
  const wantedMs = wanted.durationMs;
  if (!wantedMs) return null;
  const difference = (candidate: T) => Math.abs((candidate.durationMs ?? Infinity) - wantedMs);
  const matches = candidates.filter(
    (candidate) =>
      difference(candidate) <= MAX_DURATION_DIFFERENCE_MS && isSameWork(wanted, candidate)
  );
  return matches.sort((a, b) => difference(a) - difference(b))[0] ?? null;
}
