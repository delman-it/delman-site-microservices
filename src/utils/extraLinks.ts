import { z } from 'zod';
import { env } from '../config/env';
import logger from './logger';
import type { OdesliLinks, Release } from './songLinkPage';
import { isSameWork, pickRecording } from './trackMatch';

// song.link no longer matches these two services, so their links come from their own search APIs.
const ITUNES_ORIGIN = 'https://itunes.apple.com';
const YOUTUBE_ORIGIN = 'https://www.googleapis.com/youtube/v3';
const STORE_COUNTRY = 'IT';
const REQUEST_TIMEOUT_MS = 5000;
const TOPIC_SUFFIX = ' - Topic';

export type LinkLookupStatus = 'found' | 'no-match' | 'failed' | 'not-configured';
type LookupResult = { status: LinkLookupStatus; url?: string };

async function fetchJson(url: URL, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url.hostname} returned ${response.status}`);
  return response.json();
}

function buildUrl(base: string, params: Record<string, string>): URL {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

const itunesSchema = z.object({
  results: z.array(
    z.object({
      trackName: z.string().optional(),
      collectionName: z.string().optional(),
      artistName: z.string().optional(),
      trackTimeMillis: z.number().optional(),
      trackCount: z.number().optional(),
      trackViewUrl: z.string().optional(),
      collectionViewUrl: z.string().optional(),
    })
  ),
});

async function queryItunes(path: string, params: Record<string, string>) {
  const url = buildUrl(`${ITUNES_ORIGIN}/${path}`, { country: STORE_COUNTRY, ...params });
  return itunesSchema.parse(await fetchJson(url)).results;
}

/** geo.music.apple.com sends each visitor to their own country's store. */
function toGeoLink(link: string): string {
  const url = new URL(link);
  url.hostname = 'geo.music.apple.com';
  url.searchParams.delete('uo');
  return url.href;
}

async function findAppleMusicUrl(release: Release): Promise<string | undefined> {
  const { title, artistName } = release;
  const term = `${artistName} ${title}`;

  if (release.type === 'album') {
    if (release.upc) {
      const [album] = await queryItunes('lookup', { upc: release.upc });
      if (album?.collectionViewUrl) return album.collectionViewUrl;
    }
    const albums = await queryItunes('search', { media: 'music', entity: 'album', limit: '50', term });
    return albums.find(
      (album) =>
        release.numTracks !== undefined &&
        album.trackCount === release.numTracks &&
        isSameWork(release, {
          title: (album.collectionName ?? '').replace(/ - (?:Single|EP)$/, ''),
          artistName: album.artistName ?? '',
        })
    )?.collectionViewUrl;
  }

  const songs = await queryItunes('search', { media: 'music', entity: 'song', limit: '50', term });
  return pickRecording(
    release,
    songs.map((song) => ({
      title: song.trackName ?? '',
      artistName: song.artistName ?? '',
      durationMs: song.trackTimeMillis,
      url: song.trackViewUrl,
    }))
  )?.url;
}

const youtubeSearchSchema = z.object({
  items: z.array(z.object({ id: z.object({ videoId: z.string() }) })),
});

const youtubeVideosSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      snippet: z.object({ title: z.string(), channelTitle: z.string() }),
      contentDetails: z.object({ duration: z.string() }),
    })
  ),
});

function parseIsoDurationMs(value: string): number | undefined {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);
  if (!match) return undefined;
  const [hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

/** Find the official audio that YouTube publishes on the artist's auto-generated Topic channel. */
async function findYoutubeTopicUrl(release: Release, apiKey: string): Promise<string | undefined> {
  // Sent as a header so the key never appears in a URL.
  const headers = { 'X-Goog-Api-Key': apiKey };
  const search = youtubeSearchSchema.parse(
    await fetchJson(
      buildUrl(`${YOUTUBE_ORIGIN}/search`, {
        part: 'id',
        type: 'video',
        maxResults: '25',
        q: `${release.artistName}${TOPIC_SUFFIX} ${release.title}`,
      }),
      headers
    )
  );
  if (search.items.length === 0) return undefined;

  const videos = youtubeVideosSchema.parse(
    await fetchJson(
      buildUrl(`${YOUTUBE_ORIGIN}/videos`, {
        part: 'snippet,contentDetails',
        id: search.items.map((item) => item.id.videoId).join(','),
      }),
      headers
    )
  );

  // A Topic channel names one artist, so compare it with the first credited artist only.
  const [mainArtist] = release.artistName.split(/\s*(?:,|&)\s*/);
  const candidates = videos.items
    .filter((video) => video.snippet.channelTitle.endsWith(TOPIC_SUFFIX))
    .map((video) => ({
      id: video.id,
      channelArtist: video.snippet.channelTitle.slice(0, -TOPIC_SUFFIX.length),
      title: video.snippet.title,
      artistName: release.artistName,
      durationMs: parseIsoDurationMs(video.contentDetails.duration),
    }))
    .filter((video) =>
      [release.artistName, mainArtist].some((artistName) =>
        isSameWork({ title: 'x', artistName }, { title: 'x', artistName: video.channelArtist })
      )
    );
  const match = pickRecording(release, candidates);
  return match ? `https://www.youtube.com/watch?v=${match.id}` : undefined;
}

async function runLookup(
  name: string,
  find: () => Promise<string | undefined>
): Promise<LookupResult> {
  try {
    const url = await find();
    return url ? { status: 'found', url } : { status: 'no-match' };
  } catch (err) {
    logger.warn({ err, service: name }, 'Link lookup failed');
    return { status: 'failed' };
  }
}

/**
 * Add the Apple Music and YouTube links that song.link leaves out. Only confident matches are
 * added, and `linkLookups` says what happened so that a missing link is never silent.
 */
export async function addMissingLinks(
  links: OdesliLinks,
  release: Release
): Promise<OdesliLinks & { linkLookups: Record<string, LinkLookupStatus> }> {
  const { linksByPlatform } = links;
  const pending: Record<string, Promise<LookupResult>> = {};

  if (!linksByPlatform.appleMusic) {
    pending.appleMusic = runLookup('appleMusic', async () => {
      const url = await findAppleMusicUrl(release);
      return url && toGeoLink(url);
    });
  }
  // YouTube has no Topic video for a whole album.
  if (!linksByPlatform.youtube && !linksByPlatform.youtubeMusic && release.type !== 'album') {
    const apiKey = env.YOUTUBE_API_KEY;
    pending.youtube = apiKey
      ? runLookup('youtube', () => findYoutubeTopicUrl(release, apiKey))
      : Promise.resolve({ status: 'not-configured' });
  }

  const added: OdesliLinks['linksByPlatform'] = {};
  const linkLookups: Record<string, LinkLookupStatus> = {};
  for (const [platform, lookup] of Object.entries(pending)) {
    const { status, url } = await lookup;
    linkLookups[platform] = status;
    if (url) added[platform] = { url };
  }
  return { ...links, linksByPlatform: { ...linksByPlatform, ...added }, linkLookups };
}
