import { Router, Request, Response } from 'express';
import { env } from '../config/env';
import logger from '../utils/logger';

const router = Router();

// Keyless access was retired on 2026-07-31; an allowlisted API key is required:
// https://linktr.ee/help/articles/15201827-sunsetting-the-songlink-odesli-public-api
const ODESLI_LINKS_PATH = '/v1-alpha.1/links';

const ACCESS_REJECTED_STATUSES = new Set([401, 403, 410]);

/** Upstream error code (e.g. PUBLIC_API_ACCESS_DEPRECATED), if it is a plain identifier. */
function readUpstreamCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || !('code' in body)) return undefined;
  const { code } = body;
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : undefined;
}

/** Map an upstream failure to our response, so callers never mistake it for our own auth failing. */
function classifyUpstreamError(status: number): { status: number; code: string; error: string } {
  if (ACCESS_REJECTED_STATUSES.has(status)) {
    return { status: 502, code: 'ODESLI_ACCESS_REJECTED', error: 'Odesli rejected the API key' };
  }
  if (status === 429) {
    return { status: 429, code: 'ODESLI_RATE_LIMITED', error: 'Odesli rate limit reached' };
  }
  return {
    status: status >= 500 ? 502 : status,
    code: 'ODESLI_UPSTREAM_ERROR',
    error: 'Odesli API request failed',
  };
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
      host.includes('song.link') ||
      host.includes('odesli.co')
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
 *     description: Queries the Odesli (Songlink) API with a Spotify or other streaming link and returns the universal links response. Requires ODESLI_API_KEY, an allowlisted key issued by Odesli.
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
 *         description: Odesli API response with platform links and entity info
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               description: Raw response from Odesli API (entityByUniqueId, linksByPlatform, etc.)
 *       400:
 *         description: Missing or invalid url parameter
 *       401:
 *         description: Unauthorized
 *       429:
 *         description: Odesli rate limit reached (code ODESLI_RATE_LIMITED)
 *       502:
 *         description: Odesli rejected the API key (code ODESLI_ACCESS_REJECTED), returned an error, or is unreachable
 *       503:
 *         description: ODESLI_API_KEY is not configured (code ODESLI_KEY_MISSING)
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
      details: 'The url must be a supported streaming link (e.g. Spotify, Apple Music, Deezer, Tidal, YouTube, SoundCloud, Amazon Music, or song.link/odesli.co).',
    });
    return;
  }

  if (!env.ODESLI_API_KEY) {
    logger.error('ODESLI_API_KEY is not configured');
    res.status(503).json({
      error: 'Odesli API key is not configured',
      code: 'ODESLI_KEY_MISSING',
    });
    return;
  }

  // The key travels in the query string, so the full upstream URL must never be logged.
  const odesliUrl = new URL(`${env.ODESLI_API_BASE_URL.replace(/\/$/, '')}${ODESLI_LINKS_PATH}`);
  odesliUrl.searchParams.set('url', url);
  odesliUrl.searchParams.set('key', env.ODESLI_API_KEY);

  try {
    const response = await fetch(odesliUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    const data: unknown = await response.json().catch(() => ({}));

    if (!response.ok) {
      const failure = classifyUpstreamError(response.status);
      const upstreamCode = readUpstreamCode(data);
      logger.warn(
        { status: response.status, url, code: failure.code, upstreamCode },
        'Odesli API error'
      );
      res.status(failure.status).json({
        error: failure.error,
        code: failure.code,
        status: response.status,
        details: { statusCode: response.status, code: upstreamCode },
      });
      return;
    }

    res.json(data);
  } catch (err) {
    logger.error(
      { error: err instanceof Error ? err.name : 'Unknown error', url },
      'Odesli API request failed'
    );
    res.status(502).json({ error: 'Odesli API unreachable', code: 'ODESLI_UNREACHABLE' });
  }
});

export default router;
