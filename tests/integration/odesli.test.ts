import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { env } from '../../src/config/env';
import { app } from '../../src/index';

const TRACK = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';

// Trimmed from the live song.link page for TRACK.
const PAGE_DATA = {
  entityUniqueId: 'spotify|song|4cOdK2wGLETKBW3PvgPWqT',
  pageUrl: 'https://song.link/s/4cOdK2wGLETKBW3PvgPWqT',
  entityData: {
    title: 'Never Gonna Give You Up',
    artistName: 'Rick Astley',
    type: 'song',
    duration: 213573,
    thumbnailUrl: 'https://i.scdn.co/image/ab67616d0000b273baf89eb11ec7c657805d2da0',
    releaseDate: { year: 1987, month: 10, day: 12, hour: 0, minute: 0 },
  },
  sections: [
    { sectionId: 'section|auto|albumArt' },
    {
      sectionId: 'section|auto|links|listen',
      links: [
        { platform: 'spotify', uniqueId: 'spotify|song|4cOdK2wGLETKBW3PvgPWqT', url: TRACK },
        { platform: 'appleMusic', show: true },
        {
          platform: 'deezer',
          uniqueId: 'deezer|song|781592622',
          url: 'https://www.deezer.com/track/781592622',
        },
      ],
    },
  ],
};

const page = (pageProps: unknown) =>
  `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;

function lookup(url = TRACK) {
  return request(app).get('/v1/odesli').query({ url }).set('X-Api-Key', 'test-api-key');
}

const json = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) });

type MockOptions = {
  status?: number;
  url?: string;
  itunes?: unknown;
  youtubeSearch?: unknown;
  youtubeVideos?: unknown;
};

function mockPage(html: string, options: MockOptions = {}) {
  const { status = 200, url = PAGE_DATA.pageUrl } = options;
  const fetchMock = vi.fn(async (input: string | URL) => {
    const target = new URL(String(input));
    if (target.hostname === 'itunes.apple.com') return json(options.itunes ?? { results: [] });
    if (target.pathname === '/youtube/v3/search') return json(options.youtubeSearch);
    if (target.pathname === '/youtube/v3/videos') return json(options.youtubeVideos);
    return { ok: status >= 200 && status < 300, status, url, text: async () => html };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('GET /v1/odesli', () => {
  afterEach(() => {
    env.YOUTUBE_API_KEY = undefined;
    vi.unstubAllGlobals();
  });

  it('returns release info and only the platforms that have a link', async () => {
    const fetchMock = mockPage(page({ pageData: PAGE_DATA }));
    const response = await lookup();
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://song.link/${TRACK}`);
    expect(response.body).toEqual({
      entityUniqueId: PAGE_DATA.entityUniqueId,
      pageUrl: PAGE_DATA.pageUrl,
      entitiesByUniqueId: {
        [PAGE_DATA.entityUniqueId]: {
          title: 'Never Gonna Give You Up',
          artistName: 'Rick Astley',
          type: 'song',
          thumbnailUrl: PAGE_DATA.entityData.thumbnailUrl,
          releaseDate: '1987-11-12T00:00:00.000Z',
        },
      },
      linksByPlatform: {
        spotify: { url: TRACK, entityUniqueId: PAGE_DATA.entityUniqueId },
        deezer: {
          url: 'https://www.deezer.com/track/781592622',
          entityUniqueId: 'deezer|song|781592622',
        },
      },
      linkLookups: { appleMusic: 'no-match', youtube: 'not-configured' },
    });
  });

  it('returns https artwork and tolerates missing optional fields', async () => {
    const entityData = {
      title: 'Discovery',
      artistName: 'Daft Punk',
      thumbnailUrl: 'http://cdn-images.dzcdn.net/cover.jpg',
      releaseDate: null,
    };
    mockPage(page({ pageData: { ...PAGE_DATA, pageUrl: null, entityData } }));
    const response = await lookup();
    expect(response.status).toBe(200);
    expect(response.body.entitiesByUniqueId[PAGE_DATA.entityUniqueId]).toEqual({
      title: 'Discovery',
      artistName: 'Daft Punk',
      thumbnailUrl: 'https://cdn-images.dzcdn.net/cover.jpg',
    });
  });

  it.each([
    [
      'https://music.apple.com/us/album/x/1559523357?i=1559523359#top',
      'https://song.link/https://music.apple.com/us/album/x/1559523357?i=1559523359',
    ],
    ['https://album.link/d/302127?ref=x', 'https://album.link/d/302127'],
  ])('looks up %s at %s', async (input, expected) => {
    const fetchMock = mockPage(page({ pageData: PAGE_DATA }));
    await lookup(input);
    expect(fetchMock.mock.calls[0][0]).toBe(expected);
  });

  it('rejects a look-alike song.link host', async () => {
    const fetchMock = mockPage('');
    const response = await lookup('https://song.link.example.com/s/1');
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds the closest Apple Music recording and the YouTube Topic video', async () => {
    env.YOUTUBE_API_KEY = 'yt-secret';
    const song = (trackName: string, trackTimeMillis: number, id: number) => ({
      trackName,
      trackTimeMillis,
      artistName: 'Rick Astley',
      trackViewUrl: `https://music.apple.com/it/album/x/${id}?i=${id}&uo=4`,
    });
    const video = (id: string, channelTitle: string) => ({
      id,
      snippet: { title: 'Never Gonna Give You Up', channelTitle },
      contentDetails: { duration: 'PT3M34S' },
    });
    const fetchMock = mockPage(page({ pageData: PAGE_DATA }), {
      itunes: {
        results: [
          song('Never Gonna Give You Up', 214720, 1),
          song('Never Gonna Give You Up (2022 Remaster)', 213560, 2),
          song('Never Gonna Give You Up (Pianoforte)', 213573, 3),
        ],
      },
      youtubeSearch: { items: [{ id: { videoId: 'official' } }, { id: { videoId: 'topic' } }] },
      youtubeVideos: {
        items: [video('official', 'Rick Astley'), video('topic', 'Rick Astley - Topic')],
      },
    });
    const { body } = await lookup();
    expect(body.linksByPlatform.appleMusic.url).toBe('https://geo.music.apple.com/it/album/x/2?i=2');
    expect(body.linksByPlatform.youtube.url).toBe('https://www.youtube.com/watch?v=topic');
    expect(body.linkLookups).toEqual({ appleMusic: 'found', youtube: 'found' });
    expect(fetchMock.mock.calls.map(([url]) => String(url)).join()).not.toContain('yt-secret');
  });

  it('finds an Apple Music album by UPC and skips YouTube', async () => {
    const entityData = {
      title: 'Discovery',
      artistName: 'Daft Punk',
      type: 'album',
      upc: '724384960650',
    };
    const fetchMock = mockPage(page({ pageData: { ...PAGE_DATA, entityData } }), {
      itunes: {
        results: [
          { collectionViewUrl: 'https://music.apple.com/it/album/discovery/697194953?uo=4' },
        ],
      },
    });
    const { body } = await lookup();
    expect(body.linksByPlatform.appleMusic.url).toBe(
      'https://geo.music.apple.com/it/album/discovery/697194953'
    );
    expect(body.linkLookups).toEqual({ appleMusic: 'found' });
    expect(String(fetchMock.mock.calls[1][0])).toContain('upc=724384960650');
  });

  it('still returns the release and reports the failure when a search fails', async () => {
    mockPage(page({ pageData: PAGE_DATA }), { itunes: { error: 'changed' } });
    const response = await lookup();
    expect(response.status).toBe(200);
    expect(response.body.linkLookups.appleMusic).toBe('failed');
  });

  it('returns 404 when song.link redirects to its not-found page', async () => {
    mockPage(page({}), { url: 'https://song.link/not-found' });
    const response = await lookup();
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('ODESLI_NOT_FOUND');
  });

  it.each([
    [429, 429, 'ODESLI_RATE_LIMITED'],
    [403, 502, 'ODESLI_UPSTREAM_ERROR'],
    [500, 502, 'ODESLI_UPSTREAM_ERROR'],
  ])('maps upstream %i to %i %s', async (status, expected, code) => {
    mockPage('', { status });
    const response = await lookup();
    expect(response.status).toBe(expected);
    expect(response.body).toMatchObject({ code, status });
  });

  it.each([
    ['no embedded data', '<html></html>'],
    ['invalid JSON', '<script id="__NEXT_DATA__" type="application/json">{</script>'],
    ['no artist', page({ pageData: { ...PAGE_DATA, entityData: { title: 'x' } } })],
  ])('reports an unreadable page: %s', async (_name, html) => {
    mockPage(html);
    const response = await lookup();
    expect(response.status).toBe(502);
    expect(response.body.code).toBe('ODESLI_PAGE_UNREADABLE');
  });

  it('returns 502 when song.link is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    const response = await lookup();
    expect(response.status).toBe(502);
    expect(response.body.code).toBe('ODESLI_UNREACHABLE');
  });
});
