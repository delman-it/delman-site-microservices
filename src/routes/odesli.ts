import { Router, Request, Response } from 'express';
import { addMissingLinks } from '../utils/extraLinks';
import logger from '../utils/logger';
import { parseSongLinkPage } from '../utils/songLinkPage';

const router = Router();

// The keyless Odesli API was retired on 2026-07-31. Its landing pages need no key and embed the
// same release data: https://linktr.ee/help/articles/15201827-sunsetting-the-songlink-odesli-public-api
const SONG_LINK_ORIGIN = 'https://song.link';
const LANDING_PAGE_HOSTS = new Set(['song.link', 'album.link']);
const REQUEST_TIMEOUT_MS = 30000;

function buildLandingPageUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = '';
  if (LANDING_PAGE_HOSTS.has(parsed.hostname)) return `https://${parsed.hostname}${parsed.pathname}`;
  return `${SONG_LINK_ORIGIN}/${parsed.href}`;
}

/**
 * Validates that the given string looks like a music link (Spotify, Apple, etc.).
 * Allows common streaming URLs; Odesli will reject unsupported ones.
 */
function isValidMusicLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host.includes('spotify.com') ||
      host.includes('apple.com') ||
      host.includes('music.apple.com') ||
      host.includes('deezer.com') ||
      host.includes('tidal.com') ||
      host.includes('youtube.com') ||
      host.includes('youtu.be') ||
      host.includes('soundcloud.com') ||
      host.includes('amazon.com') ||
      host.includes('music.amazon') ||
      LANDING_PAGE_HOSTS.has(host)
    );
  } catch {
    return false;
  }
}

/**
 * @openapi
 * /v1/odesli:
 *   get:
 *     summary: Get Odesli links for a music URL
 *     description: Reads the public song.link page for a Spotify or other streaming link and returns its title, artist, artwork, release date and platform links. Apple Music and YouTube links, which song.link leaves out, come from their own search APIs; linkLookups reports the result of each.
 *     tags:
 *       - Odesli
 *     security:
 *       - ApiKeyAuth: []
 *     parameters:
 *       - name: url
 *         in: query
 *         required: true
 *         description: Full music URL (e.g. Spotify track/album/artist link)
 *         schema:
 *           type: string
 *           example: "https://open.spotify.com/track/1GZH9Sv6zCIse2GKihRHKy"
 *     responses:
 *       200:
 *         description: Release info and platform links
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               description: entityUniqueId, entitiesByUniqueId, linksByPlatform, pageUrl and linkLookups (found, no-match, failed or not-configured per platform)
 *       400:
 *         description: Missing or invalid url parameter
 *       401:
 *         description: Unauthorized
 *       404:
 *         description: song.link has no match (code ODESLI_NOT_FOUND)
 *       429:
 *         description: song.link is rate limiting requests (code ODESLI_RATE_LIMITED)
 *       502:
 *         description: song.link failed (ODESLI_UPSTREAM_ERROR), is unreachable (ODESLI_UNREACHABLE), or its page could not be read (ODESLI_PAGE_UNREADABLE)
 */
router.get('/odesli', async (req: Request, res: Response): Promise<void> => {
  const rawUrl = req.query.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    res.status(400).json({
      error: 'Missing or invalid query parameter',
      details: 'Query parameter "url" is required and must be a non-empty string (e.g. a Spotify track URL).',
    });
    return;
  }

  const url = rawUrl.trim();
  if (!isValidMusicLink(url)) {
    res.status(400).json({
      error: 'Invalid music link',
      details: 'The url must be a supported streaming link (e.g. Spotify, Apple Music, Deezer, Tidal, YouTube, SoundCloud, Amazon Music, song.link or album.link).',
    });
    return;
  }

  const pageUrl = buildLandingPageUrl(url);

  try {
    const response = await fetch(pageUrl, {
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 404 || new URL(response.url).pathname === '/not-found') {
      res.status(404).json({ error: 'No match on song.link', code: 'ODESLI_NOT_FOUND' });
      return;
    }

    if (!response.ok) {
      logger.warn({ status: response.status, url: pageUrl }, 'song.link error');
      const rateLimited = response.status === 429;
      res.status(rateLimited ? 429 : 502).json({
        error: rateLimited ? 'song.link rate limit reached' : 'song.link request failed',
        code: rateLimited ? 'ODESLI_RATE_LIMITED' : 'ODESLI_UPSTREAM_ERROR',
        status: response.status,
      });
      return;
    }

    const page = parseSongLinkPage(await response.text());
    if (!page) {
      logger.error({ url: pageUrl }, 'song.link page could not be read');
      res.status(502).json({
        error: 'song.link page could not be read',
        code: 'ODESLI_PAGE_UNREADABLE',
      });
      return;
    }

    res.json(await addMissingLinks(page.links, page.release));
  } catch (err) {
    logger.error({ err, url: pageUrl }, 'song.link request failed');
    res.status(502).json({ error: 'song.link unreachable', code: 'ODESLI_UNREACHABLE' });
  }
});

export default router;
