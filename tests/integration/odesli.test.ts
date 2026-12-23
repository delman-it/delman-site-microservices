import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { env } from '../../src/config/env';
import { app } from '../../src/index';
import logger from '../../src/utils/logger';

const KEY = 'odesli-secret-key';
const TRACK = 'https://open.spotify.com/track/1GZH9Sv6zCIse2GKihRHKy';

function lookup() {
  return request(app).get('/v1/odesli').query({ url: TRACK }).set('X-Api-Key', 'test-api-key');
}

function mockUpstream(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('GET /v1/odesli upstream access', () => {
  beforeEach(() => {
    env.ODESLI_API_KEY = KEY;
  });

  afterEach(() => {
    env.ODESLI_API_KEY = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns 503 without calling Odesli when no key is configured', async () => {
    env.ODESLI_API_KEY = undefined;
    const fetchMock = mockUpstream(200, {});
    const response = await lookup();
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('ODESLI_KEY_MISSING');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the key and returns the Odesli response', async () => {
    const body = { linksByPlatform: { spotify: { url: TRACK } } };
    const fetchMock = mockUpstream(200, body);
    const response = await lookup();
    expect(response.status).toBe(200);
    expect(response.body).toEqual(body);
    const sent = new URL(String(fetchMock.mock.calls[0][0]));
    expect(sent.pathname).toBe('/v1-alpha.1/links');
    expect(sent.searchParams.get('url')).toBe(TRACK);
    expect(sent.searchParams.get('key')).toBe(KEY);
  });

  it.each([
    [401, 502, 'ODESLI_ACCESS_REJECTED'],
    [403, 502, 'ODESLI_ACCESS_REJECTED'],
    [410, 502, 'ODESLI_ACCESS_REJECTED'],
    [429, 429, 'ODESLI_RATE_LIMITED'],
    [404, 404, 'ODESLI_UPSTREAM_ERROR'],
    [500, 502, 'ODESLI_UPSTREAM_ERROR'],
  ])('maps upstream %i to %i %s', async (upstream, expected, code) => {
    mockUpstream(upstream, { statusCode: upstream });
    const response = await lookup();
    expect(response.status).toBe(expected);
    expect(response.body).toMatchObject({ code, status: upstream });
  });

  it('keeps the upstream code but never returns or logs the key', async () => {
    const warn = vi.spyOn(logger, 'warn');
    mockUpstream(401, {
      statusCode: 401,
      code: 'PUBLIC_API_ACCESS_DEPRECATED',
      message: `bad key ${KEY}`,
    });
    const response = await lookup();
    expect(response.body.details).toEqual({
      statusCode: 401,
      code: 'PUBLIC_API_ACCESS_DEPRECATED',
    });
    expect(JSON.stringify(response.body)).not.toContain(KEY);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY);
  });

  it('never returns or logs the key when Odesli is unreachable', async () => {
    const error = vi.spyOn(logger, 'error');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(`failed ?key=${KEY}`)));
    const response = await lookup();
    expect(response.status).toBe(502);
    expect(response.body.code).toBe('ODESLI_UNREACHABLE');
    expect(JSON.stringify(response.body)).not.toContain(KEY);
    expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
  });
});
