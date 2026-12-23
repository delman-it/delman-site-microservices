import { z } from 'zod';
import type { Track } from './trackMatch';

const PAGE_DATA_PATTERN = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/;

const pageSchema = z.object({
  props: z.object({
    pageProps: z.object({
      pageData: z.object({
        entityUniqueId: z.string().min(1),
        pageUrl: z.string().nullish(),
        entityData: z.object({
          title: z.string().min(1),
          artistName: z.string().min(1),
          type: z.string().nullish(),
          duration: z.number().nullish(),
          numTracks: z.number().nullish(),
          upc: z.string().nullish(),
          thumbnailUrl: z.string().nullish(),
          // `month` is zero-based, as in JavaScript dates.
          releaseDate: z
            .object({ year: z.number(), month: z.number(), day: z.number() })
            .nullish(),
        }),
        sections: z.array(
          z.object({
            links: z
              .array(
                z.object({
                  platform: z.string().nullish(),
                  uniqueId: z.string().nullish(),
                  url: z.string().nullish(),
                })
              )
              .nullish(),
          })
        ),
      }),
    }),
  }),
});

export type OdesliLinks = {
  entityUniqueId: string;
  pageUrl?: string;
  entitiesByUniqueId: Record<
    string,
    {
      title: string;
      artistName: string;
      type?: string;
      thumbnailUrl?: string;
      releaseDate?: string;
    }
  >;
  linksByPlatform: Record<string, { url: string; entityUniqueId?: string }>;
};

/** What identifies the release when searching other services. */
export type Release = Track & { type?: string; numTracks?: number; upc?: string };

/**
 * Read the release data that a song.link or album.link page embeds for its own rendering.
 * Returns null when the page does not have the expected structure.
 */
export function parseSongLinkPage(html: string): { links: OdesliLinks; release: Release } | null {
  const json = PAGE_DATA_PATTERN.exec(html)?.[1];
  if (!json) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = pageSchema.safeParse(raw);
  if (!parsed.success) return null;

  const { entityUniqueId, pageUrl, entityData, sections } = parsed.data.props.pageProps.pageData;
  const { title, artistName, type, thumbnailUrl, releaseDate } = entityData;

  // The page lists every platform it knows; those without a match have no url.
  const linksByPlatform: OdesliLinks['linksByPlatform'] = {};
  for (const { platform, url, uniqueId } of sections.flatMap((section) => section.links ?? [])) {
    if (platform && url) {
      linksByPlatform[platform] = { url, entityUniqueId: uniqueId ?? undefined };
    }
  }

  const links: OdesliLinks = {
    entityUniqueId,
    pageUrl: pageUrl ?? undefined,
    entitiesByUniqueId: {
      [entityUniqueId]: {
        title,
        artistName,
        type: type ?? undefined,
        // Deezer artwork comes as http, which callers refuse; its CDN also serves https.
        thumbnailUrl: thumbnailUrl?.replace(/^http:/, 'https:'),
        releaseDate: releaseDate
          ? new Date(Date.UTC(releaseDate.year, releaseDate.month, releaseDate.day)).toISOString()
          : undefined,
      },
    },
    linksByPlatform,
  };
  const release: Release = {
    title,
    artistName,
    type: type ?? undefined,
    durationMs: entityData.duration ?? undefined,
    numTracks: entityData.numTracks ?? undefined,
    upc: entityData.upc ?? undefined,
  };
  return { links, release };
}
