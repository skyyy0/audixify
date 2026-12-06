import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import type {
  AlbumDetailPayload,
  AlbumSummary,
  ArtistDetailPayload,
  ArtistRelatedItem,
  ArtistSummary,
  ArtistVideoItem,
  DiscoverPayload,
  LyricSearchHit,
  LyricSearchPayload,
  LyricsPayload,
  MusicVideoResult,
  QuickMix,
  RegionScope,
  ReleaseRadarPayload,
  SearchPayload,
  StreamResolution,
  SyncedLyricLine,
  Track,
} from '../src/types/music.ts';

const HAS_FFMPEG = (() => {
  if (process.env.VERCEL === '1') return false;
  try {
    execFileSync('which', ['ffmpeg'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const cache = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

async function withCache<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value as T;
  }

  const running = inflight.get(key);
  if (running) {
    return running as Promise<T>;
  }

  const promise = loader()
    .then((value) => {
      cache.set(key, { expiresAt: Date.now() + ttlMs, value });
      inflight.delete(key);
      return value;
    })
    .catch((err) => {
      inflight.delete(key);
      throw err;
    });

  inflight.set(key, promise);
  return promise;
}

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 8500): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/json, text/plain, */*',
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return (await res.json()) as T;
}

async function fetchText(url: string, init?: RequestInit, timeoutMs = 8500): Promise<string> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'User-Agent': USER_AGENT,
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return await res.text();
}

// ============================================================================
// SSRF-Safe Media Host Validation
// ============================================================================

const ALLOWED_MEDIA_HOST_SUFFIXES = [
  'soundcloud.cloud',
  'sndcdn.com',
  'soundcloud.com',
  'saavncdn.com',
  'mzstatic.com',
  'apple.com',
  'dzcdn.net',
  'deezer.com',
  'dailymotion.com',
  'dmcdn.net',
  'bilivideo.com',
  'bilivideo.cn',
  'biliapi.net',
  'hdslb.com',
  'akamaized.net',
  'scdn.co',
  'spotifycdn.com',
  'googlevideo.com',
];

export function isValidExternalMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return ALLOWED_MEDIA_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`),
    );
  } catch {
    return false;
  }
}

// ============================================================================
// Normalization & Deduplication Utilities
// ============================================================================

function normalizeText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|official|audio|video|lyrics|mv|remastered)\b\.?/gi, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function makeDedupeKey(title: string, artist: string): string {
  const primaryArtist = artist.split(/,|&|feat\.|ft\.|x\s/i)[0]?.trim() || artist;
  return `${normalizeText(title)}::${normalizeText(primaryArtist)}`;
}

function deduplicateTracks(tracks: Track[]): Track[] {
  const seen = new Map<string, Track>();
  const seenIds = new Set<string>();
  for (const track of tracks) {
    if (!track.title || !track.artist || !track.id) continue;
    if (seenIds.has(track.id)) continue;
    const key = makeDedupeKey(track.title, track.artist);
    const existing = seen.get(key);
    if (!existing) {
      seenIds.add(track.id);
      seen.set(key, track);
    } else {
      // Merge previewUrl or artwork or rank if missing
      if (!existing.previewUrl && track.previewUrl) {
        existing.previewUrl = track.previewUrl;
      }
      if (!existing.durationSec && track.durationSec) {
        existing.durationSec = track.durationSec;
      }
      if (!existing.scTrackId && track.scTrackId) {
        existing.scTrackId = track.scTrackId;
      }
      if (!existing.playCountText && track.playCountText) {
        existing.playCountText = track.playCountText;
      }
      if (!existing.explicit && track.explicit) {
        existing.explicit = track.explicit;
      }
      if (!existing.collectionId && track.collectionId) {
        existing.collectionId = track.collectionId;
      }
      if (!existing.trackNumber && track.trackNumber) {
        existing.trackNumber = track.trackNumber;
      }
    }
  }
  return Array.from(seen.values());
}

function upscaleItunesArt(url?: string): string {
  if (!url) return '';
  return url
    .replace(/\/\d+x\d+bb\.(jpg|jpeg|png|webp)/i, '/600x600bb.$1')
    .replace(/\/\d+x\d+-\d+\.(jpg|jpeg|png|webp)/i, '/600x600bb.$1');
}

function parseDurationLabel(label?: string): number {
  if (!label) return 0;
  const parts = label.trim().split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function inferRegion(artist: string, genre: string, fallback: 'ID' | 'ASIA' | 'GLOBAL'): 'ID' | 'ASIA' | 'GLOBAL' {
  const combined = `${artist} ${genre}`.toLowerCase();
  if (
    /indonesia|indo|dangdut|koplo|jawa|sunda|tulus|hindia|bernadya|mahalini|raisa|sheila on 7|dewa 19|juicy luicy|sal priadi|denny caknan|lyodra|tiara andini|nidji|noah|peterpan|feast|pamungkas|fiersa|payung teduh|fourtwnty|virgoun|budi doremi|rizky febian|yura yunita|isyana|afgan|rossa|kunto aji|barasuara|reality club/.test(
      combined,
    )
  ) {
    return 'ID';
  }
  if (
    /k-pop|kpop|j-pop|jpop|c-pop|cpop|mandopop|cantopop|anime|newjeans|aespa|bts|blackpink|ive|seventeen|stray kids|twice|le sserafim|yoasobi|fujii kaze|kenshi yonezu|ado|official hige|jay chou|eric chou|g-dragon|iu|baekhyun|day6|babymonster|illit|bini|jeff satur/.test(
      combined,
    ) ||
    /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(combined)
  ) {
    return 'ASIA';
  }
  return fallback;
}

// ============================================================================
// Apple RSS & iTunes Scraper
// ============================================================================

interface AppleRssResult {
  feed?: {
    results?: Array<{
      id: string;
      name: string;
      artistName: string;
      artworkUrl100?: string;
      releaseDate?: string;
      genres?: Array<{ name: string }>;
    }>;
  };
}

async function scrapeAppleChart(
  country: 'id' | 'jp' | 'kr' | 'us' | 'tw',
  regionTag: 'ID' | 'ASIA' | 'GLOBAL',
  limit = 25,
): Promise<Track[]> {
  return withCache(`apple_chart:${country}:${limit}`, 15 * 60 * 1000, async () => {
    const data = await fetchJson<AppleRssResult>(
      `https://rss.applemarketingtools.com/api/v2/${country}/music/most-played/${limit}/songs.json`,
      undefined,
      6500,
    );
    const items = data.feed?.results ?? [];
    return items.map((item, idx) => ({
      id: `apple-${country}-${item.id}`,
      title: item.name,
      artist: item.artistName,
      album: 'Top Charts',
      durationSec: 0,
      artwork: upscaleItunesArt(item.artworkUrl100),
      region: inferRegion(item.artistName, item.genres?.[0]?.name ?? '', regionTag),
      genre: item.genres?.[0]?.name ?? (regionTag === 'ID' ? 'Pop Indonesia' : 'Pop'),
      source: 'itunes' as const,
      releaseYear: item.releaseDate?.slice(0, 4),
      rank: idx + 1,
    }));
  });
}

interface ItunesSearchResult {
  results?: Array<{
    wrapperType?: string;
    trackId?: number;
    collectionId?: number;
    trackName?: string;
    artistName?: string;
    collectionName?: string;
    trackTimeMillis?: number;
    artworkUrl100?: string;
    previewUrl?: string;
    primaryGenreName?: string;
    releaseDate?: string;
    trackNumber?: number;
    trackExplicitness?: string;
    copyright?: string;
    trackCount?: number;
  }>;
}

async function scrapeItunesSearch(
  term: string,
  country: 'id' | 'jp' | 'kr' | 'us' | 'tw' = 'id',
  regionTag: 'ID' | 'ASIA' | 'GLOBAL' = 'GLOBAL',
  limit = 15,
): Promise<Track[]> {
  return withCache(`itunes:${country}:${term}:${limit}`, 15 * 60 * 1000, async () => {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&country=${country}&media=music&entity=song&limit=${limit}`;
    const data = await fetchJson<ItunesSearchResult>(url, undefined, 7000);
    const results = data.results ?? [];
    return results
      .filter((r) => r.trackId && r.trackName && r.artistName)
      .map((r) => ({
        id: `itunes-${r.trackId}`,
        title: r.trackName!,
        artist: r.artistName!,
        album: r.collectionName || 'Single',
        durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
        artwork: upscaleItunesArt(r.artworkUrl100),
        region: inferRegion(r.artistName!, r.primaryGenreName ?? '', regionTag),
        genre: r.primaryGenreName || 'Music',
        source: 'itunes' as const,
        previewUrl: r.previewUrl,
        releaseYear: r.releaseDate?.slice(0, 4),
        explicit: r.trackExplicitness === 'explicit',
        trackNumber: r.trackNumber,
        collectionId: r.collectionId,
      }));
  });
}

// ============================================================================
// Deezer Chart & Search Scraper
// ============================================================================

interface DeezerTrack {
  id: number;
  title: string;
  duration: number;
  preview?: string;
  explicit_lyrics?: boolean;
  rank?: number;
  artist?: { id: number; name: string; picture_big?: string; picture_medium?: string };
  album?: { id: number; title: string; cover_xl?: string; cover_big?: string; cover_medium?: string };
}

async function scrapeDeezerChart(limit = 25): Promise<Track[]> {
  return withCache(`deezer_chart:${limit}`, 15 * 60 * 1000, async () => {
    const data = await fetchJson<{ data?: DeezerTrack[] }>(
      `https://api.deezer.com/chart/0/tracks?limit=${limit}`,
      undefined,
      6500,
    );
    return (data.data ?? []).map((t, idx) => ({
      id: `deezer-${t.id}`,
      title: t.title,
      artist: t.artist?.name ?? 'Unknown Artist',
      album: t.album?.title ?? 'Single',
      durationSec: t.duration || 0,
      artwork: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || '',
      region: inferRegion(t.artist?.name ?? '', '', 'GLOBAL'),
      genre: 'Global Chart',
      source: 'deezer' as const,
      previewUrl: t.preview,
      rank: idx + 1,
      explicit: Boolean(t.explicit_lyrics),
    }));
  });
}

async function scrapeDeezerSearch(
  query: string,
  regionTag: 'ID' | 'ASIA' | 'GLOBAL' = 'GLOBAL',
  limit = 15,
): Promise<Track[]> {
  return withCache(`deezer_search:${query}:${limit}`, 10 * 60 * 1000, async () => {
    const data = await fetchJson<{ data?: DeezerTrack[] }>(
      `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`,
      undefined,
      6500,
    );
    return (data.data ?? []).map((t) => ({
      id: `deezer-${t.id}`,
      title: t.title,
      artist: t.artist?.name ?? 'Unknown Artist',
      album: t.album?.title ?? 'Single',
      durationSec: t.duration || 0,
      artwork: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || '',
      region: inferRegion(t.artist?.name ?? '', '', regionTag),
      genre: 'Music',
      source: 'deezer' as const,
      previewUrl: t.preview,
      explicit: Boolean(t.explicit_lyrics),
    }));
  });
}

// ============================================================================
// YouTube Music InnerTube (WEB_REMIX) Catalog Scraper
// ============================================================================

function extractTextRuns(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const runs = (node as { runs?: Array<{ text?: string }> }).runs;
  if (!Array.isArray(runs)) return '';
  return runs.map((r) => r.text ?? '').join('').trim();
}

function collectYtmRenderers(node: unknown, out: Record<string, unknown>[]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectYtmRenderers(item, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (rec.musicResponsiveListItemRenderer && typeof rec.musicResponsiveListItemRenderer === 'object') {
    out.push(rec.musicResponsiveListItemRenderer as Record<string, unknown>);
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      collectYtmRenderers(val, out);
    }
  }
}

async function scrapeYTMusicSearch(
  query: string,
  gl: 'ID' | 'KR' | 'JP' | 'US' = 'ID',
  regionTag: 'ID' | 'ASIA' | 'GLOBAL' = 'GLOBAL',
): Promise<Track[]> {
  return withCache(`ytm_search_v2:${gl}:${query}`, 10 * 60 * 1000, async () => {
    const runSearch = async (withSongsFilter: boolean) => {
      const body: Record<string, unknown> = {
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250219.01.00',
            hl: gl === 'ID' ? 'id' : 'en',
            gl,
          },
        },
        query,
      };
      if (withSongsFilter) {
        body.params = 'EgWKAQIIAWoMEAMQBBAJEAoQBRAV';
      }

      return fetchJson<unknown>(
        'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://music.youtube.com',
            Referer: 'https://music.youtube.com/',
          },
          body: JSON.stringify(body),
        },
        7500,
      );
    };

    let data = await runSearch(true);
    const renderers: Record<string, unknown>[] = [];
    collectYtmRenderers(data, renderers);

    if (renderers.length === 0) {
      data = await runSearch(false).catch(() => null);
      if (data) collectYtmRenderers(data, renderers);
    }

    const tracks: Track[] = [];
    for (const r of renderers) {
      const navWatch = (
        r.overlay as {
          musicItemThumbnailOverlayRenderer?: {
            content?: {
              musicPlayButtonRenderer?: {
                playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
              };
            };
          };
        }
      )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
        ?.watchEndpoint?.videoId;
      const playlistItemData = r.playlistItemData as { videoId?: string } | undefined;
      const videoId = playlistItemData?.videoId || navWatch;
      if (!videoId) continue;

      const flexCols = (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) ?? [];
      const title = extractTextRuns(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const subtext = extractTextRuns(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);

      // Subtext typically looks like: "Artist • Album • 3:42" or "Song • Artist • 3:42"
      const parts = subtext.split('•').map((s) => s.trim()).filter(Boolean);
      let artist = 'Unknown Artist';
      let album = 'Single';
      let durationSec = 0;

      for (const part of parts) {
        if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(part)) {
          durationSec = parseDurationLabel(part);
        }
      }
      const nonTimeParts = parts.filter(
        (p) =>
          !/^\d{1,2}:\d{2}(:\d{2})?$/.test(p) &&
          !/^(Song|Video|Lagu|Single|EP|Album|Playlist|Podcast)$/i.test(p) &&
          !/\b(plays?|views?|ditonton|kali diputar)\b/i.test(p),
      );
      if (nonTimeParts.length >= 1) artist = nonTimeParts[0];
      if (nonTimeParts.length >= 2) album = nonTimeParts[1];

      const thumbs = (
        r.thumbnail as { musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } } }
      )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      const rawArt = thumbs?.[thumbs.length - 1]?.url || thumbs?.[0]?.url || '';
      const artwork = rawArt.replace(/=w\d+-h\d+[^=]*/, '=w544-h544-l90-rj');

      if (!title || !artist) continue;
      tracks.push({
        id: `ytm-${videoId}`,
        title,
        artist,
        album,
        durationSec,
        artwork,
        region: inferRegion(artist, '', regionTag),
        genre: regionTag === 'ID' ? 'Pop Indonesia' : regionTag === 'ASIA' ? 'Asian Hits' : 'Global',
        source: 'ytmusic',
      });
    }

    return tracks.slice(0, 20);
  });
}

async function scrapeYTMusicCharts(
  gl: 'ID' | 'KR' | 'JP' | 'US' = 'ID',
  regionTag: 'ID' | 'ASIA' | 'GLOBAL' = 'ID',
): Promise<Track[]> {
  return withCache(`ytm_charts:${gl}`, 20 * 60 * 1000, async () => {
    const data = await fetchJson<unknown>(
      'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20250219.01.00',
              hl: 'en',
              gl,
            },
          },
          browseId: 'FEmusic_charts',
        }),
      },
      7500,
    );

    const renderers: Record<string, unknown>[] = [];
    collectYtmRenderers(data, renderers);

    const tracks: Track[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < renderers.length; i++) {
      const r = renderers[i];
      const videoId = (r.playlistItemData as { videoId?: string } | undefined)?.videoId;
      if (!videoId || seen.has(videoId)) continue;
      const flexCols =
        (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) ??
        [];
      const title = extractTextRuns(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const subtext = extractTextRuns(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
      if (!title || !subtext) continue;

      const parts = subtext
        .split('•')
        .map((s) => s.trim())
        .filter(
          (p) =>
            Boolean(p) &&
            !/^\d{1,2}:\d{2}(:\d{2})?$/.test(p) &&
            !/^(Song|Video|Single|EP)$/i.test(p) &&
            !/\b(plays?|views?)\b/i.test(p),
        );
      const artist = parts[0] || '';
      if (!artist) continue;

      const thumbs = (
        r.thumbnail as {
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
        }
      )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      const rawArt = thumbs?.[thumbs.length - 1]?.url || thumbs?.[0]?.url || '';
      const artwork = rawArt.replace(/=w\d+-h\d+[^=]*/, '=w544-h544-l90-rj');

      seen.add(videoId);
      tracks.push({
        id: `ytm-${videoId}`,
        title,
        artist,
        album: 'YouTube Music Charts',
        durationSec: 0,
        artwork,
        region: inferRegion(artist, '', regionTag),
        genre: regionTag === 'ID' ? 'Pop Indonesia' : 'Top Charts',
        source: 'ytmusic',
        rank: tracks.length + 1,
      });
    }

    return tracks.slice(0, 25);
  });
}

// ============================================================================
// Spotify Public Embed Scraper (Top 50 Charts + Track / Album / Playlist URLs)
// ============================================================================

interface SpotifyEmbedTrackItem {
  uri?: string;
  title?: string;
  subtitle?: string;
  isExplicit?: boolean;
  duration?: number;
  audioPreview?: { url?: string };
}

interface SpotifyEmbedEntity {
  type?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  releaseDate?: { isoString?: string };
  duration?: number;
  isExplicit?: boolean;
  artists?: Array<{ name?: string }>;
  audioPreview?: { url?: string };
  coverArt?: { sources?: Array<{ url?: string; width?: number; height?: number }> };
  visualIdentity?: { image?: Array<{ url?: string; maxWidth?: number; maxHeight?: number }> };
  trackList?: SpotifyEmbedTrackItem[];
}

export function parseSpotifyUrlOrUri(
  input: string,
): { kind: 'track' | 'album' | 'playlist'; id: string } | null {
  const urlMatch = input.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist)\/([A-Za-z0-9]{22})/i);
  if (urlMatch) {
    return {
      kind: urlMatch[1].toLowerCase() as 'track' | 'album' | 'playlist',
      id: urlMatch[2],
    };
  }
  const uriMatch = input.match(/^spotify:(track|album|playlist):([A-Za-z0-9]{22})$/i);
  if (uriMatch) {
    return {
      kind: uriMatch[1].toLowerCase() as 'track' | 'album' | 'playlist',
      id: uriMatch[2],
    };
  }
  return null;
}

function pickBestSpotifyImage(entity: SpotifyEmbedEntity): string {
  const vi = entity.visualIdentity?.image ?? [];
  if (vi.length > 0) {
    const sorted = [...vi].sort((a, b) => (b.maxWidth || 0) - (a.maxWidth || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  const ca = entity.coverArt?.sources ?? [];
  if (ca.length > 0) {
    const sorted = [...ca].sort((a, b) => (b.width || 0) - (a.width || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  return '';
}

async function fetchSpotifyOembedArtwork(spotifyUrl: string): Promise<string> {
  return withCache(`sp_oembed:${spotifyUrl}`, 60 * 60 * 1000, async () => {
    try {
      const data = await fetchJson<{ thumbnail_url?: string }>(
        `https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyUrl)}`,
        undefined,
        3500,
      );
      return data.thumbnail_url || '';
    } catch {
      return '';
    }
  });
}

async function scrapeSpotifyEmbed(
  kind: 'track' | 'album' | 'playlist',
  id: string,
  regionFallback: 'ID' | 'ASIA' | 'GLOBAL' = 'GLOBAL',
  enrichTopArtworks = false,
): Promise<{
  entityTitle: string;
  entitySubtitle: string;
  artwork: string;
  tracks: Track[];
}> {
  return withCache(`spotify_embed_v1:${kind}:${id}:${enrichTopArtworks ? 'art' : 'raw'}`, 20 * 60 * 1000, async () => {
    const html = await fetchText(`https://open.spotify.com/embed/${kind}/${id}`, undefined, 6500);
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match?.[1]) {
      throw new Error('Spotify embed metadata unavailable');
    }

    const parsed = JSON.parse(match[1]) as {
      props?: { pageProps?: { state?: { data?: { entity?: SpotifyEmbedEntity } } } };
    };
    const entity = parsed.props?.pageProps?.state?.data?.entity;
    if (!entity) {
      throw new Error('Spotify entity missing');
    }

    const entityArtwork = pickBestSpotifyImage(entity);
    const entityTitle = (entity.name || entity.title || 'Spotify').trim();
    const entitySubtitle = (entity.subtitle || '').trim();
    const releaseYear = entity.releaseDate?.isoString?.slice(0, 4);

    if (kind === 'track') {
      const artistNames =
        (entity.artists ?? [])
          .map((a) => a.name?.trim())
          .filter((x): x is string => Boolean(x))
          .join(', ') || entitySubtitle || 'Unknown Artist';
      const previewUrl =
        entity.audioPreview?.url && isValidExternalMediaUrl(entity.audioPreview.url)
          ? entity.audioPreview.url
          : undefined;
      const singleTrack: Track = {
        id: `spotify-${id}`,
        title: entityTitle,
        artist: artistNames,
        album: 'Single',
        durationSec: entity.duration ? Math.round(entity.duration / 1000) : 0,
        artwork: entityArtwork,
        region: inferRegion(artistNames, '', regionFallback),
        genre: regionFallback === 'ID' ? 'Pop Indonesia' : 'Spotify',
        source: 'spotify',
        previewUrl,
        releaseYear,
        explicit: Boolean(entity.isExplicit),
      };
      return {
        entityTitle,
        entitySubtitle: artistNames,
        artwork: entityArtwork,
        tracks: [singleTrack],
      };
    }

    const rawItems = entity.trackList ?? [];
    const baseTracks: Track[] = rawItems
      .filter((item) => Boolean(item.title))
      .map((item, idx) => {
        const spId = item.uri?.split(':').pop() || `${id}-${idx}`;
        const artist = (item.subtitle || entitySubtitle || 'Unknown Artist').trim();
        const previewUrl =
          item.audioPreview?.url && isValidExternalMediaUrl(item.audioPreview.url)
            ? item.audioPreview.url
            : undefined;
        return {
          id: `spotify-${spId}`,
          title: item.title!.trim(),
          artist,
          album: kind === 'album' ? entityTitle : entityTitle || 'Spotify Chart',
          durationSec: item.duration ? Math.round(item.duration / 1000) : 0,
          artwork: entityArtwork,
          region: inferRegion(artist, '', regionFallback),
          genre: regionFallback === 'ID' ? 'Pop Indonesia' : 'Spotify Top Charts',
          source: 'spotify',
          previewUrl,
          releaseYear,
          rank: kind === 'playlist' ? idx + 1 : undefined,
          trackNumber: kind === 'album' ? idx + 1 : undefined,
          explicit: Boolean(item.isExplicit),
        };
      });

    if (enrichTopArtworks && kind === 'playlist' && baseTracks.length > 0) {
      const enrichCount = Math.min(10, baseTracks.length);
      const artPromises = baseTracks.slice(0, enrichCount).map(async (tr) => {
        const spTrackId = tr.id.replace(/^spotify-/, '');
        if (!/^[A-Za-z0-9]{22}$/.test(spTrackId)) return tr.artwork;
        const art = await fetchSpotifyOembedArtwork(`https://open.spotify.com/track/${spTrackId}`);
        return art || tr.artwork;
      });
      const resolvedArts = await Promise.all(artPromises);
      for (let i = 0; i < enrichCount; i++) {
        if (resolvedArts[i]) {
          baseTracks[i] = { ...baseTracks[i], artwork: resolvedArts[i] };
        }
      }
    }

    return {
      entityTitle,
      entitySubtitle,
      artwork: entityArtwork,
      tracks: baseTracks,
    };
  });
}

async function scrapeSpotifyChartPlaylist(
  playlistId: string,
  regionFallback: 'ID' | 'ASIA' | 'GLOBAL',
  limit = 25,
): Promise<Track[]> {
  const res = await scrapeSpotifyEmbed('playlist', playlistId, regionFallback, true);
  return res.tracks.slice(0, limit);
}

// ============================================================================
// SoundCloud Client ID Scraper & Track Search
// ============================================================================

interface SoundCloudTranscoding {
  url: string;
  preset?: string;
  duration?: number;
  snipped?: boolean;
  format?: { protocol?: string; mime_type?: string };
}

interface SoundCloudTrack {
  id: number;
  title: string;
  duration: number;
  artwork_url?: string | null;
  policy?: string;
  genre?: string;
  tag_list?: string;
  description?: string;
  publisher_metadata?: {
    artist?: string;
    release_title?: string;
  };
  playback_count?: number;
  likes_count?: number;
  user?: {
    username?: string;
    avatar_url?: string;
    verified?: boolean;
  };
  media?: { transcodings?: SoundCloudTranscoding[] };
}

let cachedScClientId: { value: string; expiresAt: number } | null = null;
let inflightScClientId: Promise<string> | null = null;

async function getSoundCloudClientId(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedScClientId && cachedScClientId.expiresAt > Date.now()) {
    return cachedScClientId.value;
  }
  if (!forceRefresh && inflightScClientId) {
    return inflightScClientId;
  }

  const task = (async () => {
    const html = await fetchText('https://soundcloud.com', undefined, 5000);
    const scriptMatches = Array.from(
      html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^\s"']+\.js/g),
    ).map((m) => m[0]);

    const targets = scriptMatches.slice(-6).reverse();
    if (targets.length === 0) {
      throw new Error('No SoundCloud script bundles found');
    }

    const extractFromScript = async (scriptUrl: string): Promise<string> => {
      const js = await fetchText(scriptUrl, undefined, 4500);
      const match =
        js.match(/client_id\s*:\s*"([a-zA-Z0-9]{32})"/) ||
        js.match(/"client_id"\s*:\s*"([a-zA-Z0-9]{32})"/);
      if (match?.[1]) return match[1];
      throw new Error('client_id not in bundle');
    };

    try {
      const cid = await Promise.any(targets.map(extractFromScript));
      cachedScClientId = {
        value: cid,
        expiresAt: Date.now() + 4 * 60 * 60 * 1000,
      };
      return cid;
    } catch {
      throw new Error('Unable to extract SoundCloud client_id');
    }
  })().finally(() => {
    inflightScClientId = null;
  });

  inflightScClientId = task;
  return task;
}

async function searchSoundCloudRaw(
  query: string,
  limit = 15,
  offset = 0,
): Promise<SoundCloudTrack[]> {
  let cid = await getSoundCloudClientId(false);
  const doSearch = async (clientId: string) =>
    fetchJson<{ collection?: SoundCloudTrack[] }>(
      `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=${limit}&offset=${offset}`,
      undefined,
      5000,
    );

  try {
    const data = await doSearch(cid);
    return data.collection ?? [];
  } catch {
    cid = await getSoundCloudClientId(true);
    const data = await doSearch(cid);
    return data.collection ?? [];
  }
}

async function scrapeSoundCloudTracks(
  query: string,
  regionTag: 'ID' | 'ASIA' | 'GLOBAL' = 'GLOBAL',
  limit = 10,
): Promise<Track[]> {
  return withCache(`sc_search:${query}:${limit}`, 10 * 60 * 1000, async () => {
    const items = await searchSoundCloudRaw(query, limit);
    return items
      .filter((t) => t.title && t.user?.username && t.duration >= 45000 && t.policy !== 'BLOCK')
      .map((t) => {
        const rawArt = t.artwork_url || t.user?.avatar_url || '';
        const artwork = rawArt.replace('-large.', '-t500x500.');
        return {
          id: `sc-${t.id}`,
          scTrackId: t.id,
          title: t.title,
          artist: t.user?.username || 'Independent Artist',
          album: 'SoundCloud',
          durationSec: Math.round((t.duration || 0) / 1000),
          artwork,
          region: inferRegion(`${t.user?.username ?? ''} ${t.genre ?? ''}`, t.genre ?? '', regionTag),
          genre: t.genre || 'Music',
          source: 'soundcloud' as const,
        };
      });
  });
}

// ============================================================================
// Version Authenticity & Unofficial Edit / DJ / Remix Detection
// ============================================================================

function normalizeForModifierCheck(raw: string): string {
  return ` ${raw
    .toLowerCase()
    .replace(/[_+\-./()[\]{}|#!?,:;'"~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

const UNWANTED_VERSION_RULES: Array<{ allowPattern: RegExp; rejectPattern: RegExp }> = [
  { allowPattern: /\bdj\b/, rejectPattern: /\bdj\b|\bd j\b/ },
  { allowPattern: /\bjedag\b|\bjedug\b|\bjj\b/, rejectPattern: /\bjedag\b|\bjedug\b|\bjedagjedug\b|\bjj\b/ },
  { allowPattern: /\bhoreg\b|\bglerr?\b|\bfull bass\b/, rejectPattern: /\bhoreg\b|\bglerr?\b|\bfull bass\b|\bbass gler\b|\bbass boosted\b|\bbassboosted\b/ },
  { allowPattern: /\bfunkot\b|\bbreakbeat\b/, rejectPattern: /\bfunkot\b|\bbreakbeat\b|\bbrkbt\b/ },
  { allowPattern: /\bremix\b|\bre?mixed\b/, rejectPattern: /\bremix(?:es|ed|ing)?\b|\brmx\b|\bmegamix\b|\bclub mix\b|\bvip mix\b|\bparty mix\b|\bextended mix\b/ },
  { allowPattern: /\bbootleg\b|\bmashup\b|\bmedley\b/, rejectPattern: /\bbootleg\b|\bmashup\b|\bmash up\b|\bmedley\b/ },
  { allowPattern: /\bedit\b/, rejectPattern: /\bedit\b|\brecut\b|\bre cut\b|\brefix\b|\brework\b|\bremake\b|\bremade\b|\bflip\b/ },
  { allowPattern: /\bextended\b/, rejectPattern: /\bextended\b|\b1 ?hour\b|\b10 ?hour\b|\b1 ?jam\b|\bloop\b|\bfull album\b/ },
  { allowPattern: /\bcover\b/, rejectPattern: /\bcover(?:ed|s)?\b|\btribute\b|\bparod[yi]\b/ },
  { allowPattern: /\bkaraoke\b|\binstrumental\b/, rejectPattern: /\bkaraoke\b|\binstrumental\b|\bminus one\b|\bno vocals?\b|\bbacking track\b|\bacapella\b|\ba capella\b/ },
  { allowPattern: /\bpiano\b|\bguitar\b|\bviolin\b|\bsax\b/, rejectPattern: /\bpiano\b|\bguitar\b|\bgitar\b|\bviolin\b|\bbiola\b|\bsaxophone\b|\bsax\b|\bukulele\b|\borchestra\b/ },
  { allowPattern: /\bacoustic\b|\bakustik\b|\bunplugged\b/, rejectPattern: /\bacoustic\b|\bakustik\b|\bunplugged\b/ },
  { allowPattern: /\blive\b/, rejectPattern: /\blive\b|\bkonser\b|\bconcert\b/ },
  { allowPattern: /\bpunk\b|\bpop punk\b/, rejectPattern: /\bpop punk\b|\bpunk\b|\brock version\b|\bmetal version\b/ },
  { allowPattern: /\bkoplo\b|\bdangdut\b/, rejectPattern: /\bkoplo\b|\bdangdut\b/ },
  { allowPattern: /\bamapiano\b|\breggae\b|\bska\b|\bkeroncong\b|\bsholawat\b|\bangklung\b|\bgamelan\b/, rejectPattern: /\bamapiano\b|\breggae\b|\bska\b|\bkeroncong\b|\bsholawat\b|\bangklung\b|\bgamelan\b/ },
  { allowPattern: /\bslowed\b|\breverb\b/, rejectPattern: /\bslowed\b|\breverb(?:ed)?\b|\bmellow\b/ },
  { allowPattern: /\bsped up\b|\bspeed up\b|\bnightcore\b/, rejectPattern: /\bsped up\b|\bspeed up\b|\bspedups\b|\bnightcore\b|\bchipmunk\b|\bpitch(?:ed)?\b/ },
  { allowPattern: /\b8d\b|\b16d\b|\b32d\b/, rejectPattern: /\b8d\b|\b16d\b|\b32d\b/ },
  { allowPattern: /\blofi\b|\blo fi\b/, rejectPattern: /\blofi\b|\blo fi\b/ },
  { allowPattern: /\btiktok\b|\btik tok\b|\bfyp\b/, rejectPattern: /\btik ?tok\b|\bfyp\b|\bfypp\b|\bfree dl\b|\bdownload\b|\bteaser\b|\bsnippet\b/ },
  { allowPattern: /\bversion\b|\bversi\b/, rejectPattern: /\bversi\b|\bversion\b/ },
  { allowPattern: /\btechno\b|\bhardstyle\b|\bdubstep\b|\bhouse\b|\btrance\b|\bdrill\b/, rejectPattern: /\btechno\b|\bhardstyle\b|\bdubstep\b|\bhouse mix\b|\btrance\b|\bdrill\b/ },
];

function hasUnwantedVersionMarker(
  candidateTitle: string,
  candidateUser: string,
  candidateExtra: string,
  targetTitle: string,
  targetArtist: string,
): boolean {
  const targetCheck = normalizeForModifierCheck(`${targetTitle} ${targetArtist}`);
  const candCheck = normalizeForModifierCheck(`${candidateTitle} ${candidateUser} ${candidateExtra}`);

  for (const rule of UNWANTED_VERSION_RULES) {
    if (rule.rejectPattern.test(candCheck) && !rule.allowPattern.test(targetCheck)) {
      return true;
    }
  }

  // Catch mashup patterns like "Song A x Song B" or "CoverArtist - Title (by. OrigArtist)"
  if (
    (/\s[x+]\s/i.test(candidateTitle) && !/\s[x+]\s/i.test(`${targetTitle} ${targetArtist}`)) ||
    /\(\s*(?:by\.?|orig(?:inally)?\s+by)\b/i.test(candidateTitle)
  ) {
    return true;
  }

  return false;
}

const UNWANTED_DESCRIPTION_REGEX =
  /\b(dj\b|jedag|jedug|funkot|breakbeat|remix(?:es|ed|ing)?|bootleg|mashup|karaoke|instrumental|minus one|slowed|sped up|speed up|nightcore|cover by|covered by|my cover|guitar cover|piano cover|acoustic cover|akustik cover|version from me|versi saya|tiktok remix|amapiano|koplo)\b/i;

function hasUnwantedDescriptionMarker(
  description: string,
  targetTitle: string,
  targetArtist: string,
): boolean {
  if (!description) return false;
  const normalizedDesc = normalizeForModifierCheck(description.slice(0, 300));
  const match = normalizedDesc.match(UNWANTED_DESCRIPTION_REGEX);
  if (!match) return false;
  const targetCheck = normalizeForModifierCheck(`${targetTitle} ${targetArtist}`);
  const hit = match[1].toLowerCase();
  return !targetCheck.includes(` ${hit} `);
}

const UNWANTED_GENRE_REGEX =
  /\b(dj|remix|karaoke|piano|amapiano|reggae|hardstyle|dubstep|drum\s*&\s*bass|house|techno|trance|dancehall)\b/i;

const SAFE_CATALOG_EXTRA_TOKENS = new Set([
  'official',
  'audio',
  'music',
  'video',
  'lyric',
  'lyrics',
  'lirik',
  'hd',
  'hq',
  'full',
  'mp3',
  'm4a',
  'wav',
  'original',
  'album',
  'single',
  'band',
  'explicit',
  'clean',
  'feat',
  'ft',
  'featuring',
  'the',
  'and',
  'new',
]);

// ============================================================================
// JioSaavn Fallback Full-Track Resolver (320/160kbps AAC/MP4)
// ============================================================================

interface SaavnSearchResult {
  results?: Array<{
    id: string;
    song?: string;
    primary_artists?: string;
  }>;
}

interface SaavnDetailResult {
  [id: string]: {
    song?: string;
    primary_artists?: string;
    singers?: string;
    duration?: string;
    encrypted_media_url?: string;
    '320kbps'?: string;
  };
}

function decryptSaavnMediaUrl(encrypted: string): string {
  const key = Buffer.from('38346591', 'utf8');
  const decipher = crypto.createDecipheriv('des-ecb', key, null);
  decipher.setAutoPadding(true);
  let decrypted = decipher.update(encrypted, 'base64', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted.replace('_96.mp4', '_160.mp4').replace('http://', 'https://');
}

function splitArtistNames(raw: string): string[] {
  return raw
    .split(/,|&|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\/|×|\sx\s/i)
    .map((s) => normalizeText(s))
    .filter(Boolean);
}

async function resolveJioSaavnStream(title: string, artist: string, expectedDur: number): Promise<StreamResolution | null> {
  try {
    const primaryArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
    const query = `${title} ${primaryArtist}`.trim();
    const sr = await fetchJson<SaavnSearchResult>(
      `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&ctx=web6dot0&q=${encodeURIComponent(query)}`,
      undefined,
      5500,
    );
    const ids = (sr.results ?? [])
      .map((r) => r.id)
      .filter(Boolean)
      .slice(0, 8);
    if (ids.length === 0) return null;

    const detail = await fetchJson<SaavnDetailResult>(
      `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0%3F_marker%3D0&_format=json&pids=${encodeURIComponent(ids.join(','))}`,
      undefined,
      5500,
    );

    const targetTitleNorm = normalizeText(title);
    const targetTitleTokens = targetTitleNorm.split(' ').filter((w) => w.length >= 2);
    const targetArtistNorm = normalizeText(primaryArtist);
    const targetArtistTokens = targetArtistNorm.split(' ').filter((w) => w.length >= 2);

    for (const id of ids) {
      const item = detail[id];
      if (!item?.encrypted_media_url || !item.song) continue;

      const dur = Number(item.duration || 0);
      if (expectedDur > 40 && dur > 40 && Math.abs(dur - expectedDur) > 25) {
        continue;
      }

      const candTitleRaw = item.song;
      const candArtistsRaw = `${item.primary_artists || ''} ${item.singers || ''}`.trim();
      if (hasUnwantedVersionMarker(candTitleRaw, candArtistsRaw, '', title, artist)) {
        continue;
      }

      const candTitleNorm = normalizeText(candTitleRaw);
      const candTitleWords = candTitleNorm.split(' ').filter(Boolean);
      const titleExact = candTitleNorm === targetTitleNorm;
      const titleMatched =
        titleExact ||
        (targetTitleTokens.length > 0 &&
          targetTitleTokens.every((tok) => candTitleWords.includes(tok)));
      if (!titleMatched) continue;

      // Reject unrelated cover artists: primary artist MUST match JioSaavn credits
      const candArtistNorm = normalizeText(candArtistsRaw);
      const candArtistNames = splitArtistNames(candArtistsRaw);
      const artistMatched =
        candArtistNames.includes(targetArtistNorm) ||
        (targetArtistTokens.length > 0 &&
          targetArtistTokens.every((tok) => candArtistNorm.split(' ').includes(tok)));
      if (!artistMatched) continue;

      let url = decryptSaavnMediaUrl(item.encrypted_media_url);
      if (item['320kbps'] === 'true') {
        url = url.replace('_160.mp4', '_320.mp4');
      }
      if (!isValidExternalMediaUrl(url)) continue;

      return {
        streamUrl: `/api/audio-proxy?url=${encodeURIComponent(url)}`,
        mode: 'audio',
        source: 'jiosaavn',
        fullLength: true,
        durationSec: dur || expectedDur,
      };
    }

    return null;
  } catch {
    return null;
  }
}

// ============================================================================
// Smart Full-Track Stream Resolution
// ============================================================================

function isPlayableScTranscoding(tr: SoundCloudTranscoding): boolean {
  const proto = (tr.format?.protocol || '').toLowerCase();
  const urlLower = (tr.url || '').toLowerCase();
  if (!urlLower) return false;
  if (
    proto.includes('encrypt') ||
    proto.includes('cbc') ||
    proto.includes('ctr') ||
    proto.includes('drm') ||
    urlLower.includes('/cbcs/') ||
    urlLower.includes('encrypted')
  ) {
    return false;
  }
  return proto === 'progressive' || proto === 'hls';
}

function scoreSoundCloudCandidate(
  cand: SoundCloudTrack,
  title: string,
  artist: string,
  expectedDur: number,
): number {
  const transcodings = cand.media?.transcodings ?? [];
  if (!transcodings.some(isPlayableScTranscoding) || cand.policy === 'BLOCK') return -1000;
  if (cand.policy === 'SNIP') return -1000;

  const durSec = Math.round((cand.duration || 0) / 1000);
  if (durSec <= 40 || durSec > 600) return -1000;

  // Hard duration window check when canonical track duration is known (±8%, clamped 10s..18s)
  if (expectedDur > 45) {
    const maxAllowedDiff = Math.min(18, Math.max(10, Math.round(expectedDur * 0.08)));
    if (Math.abs(durSec - expectedDur) > maxAllowedDiff) {
      return -1000;
    }
  }

  // Hard reject DJ / remix / jedag-jedug / slowed / sped-up / cover / karaoke / mashup uploads
  if (
    hasUnwantedVersionMarker(
      cand.title || '',
      cand.user?.username || '',
      cand.tag_list || '',
      title,
      artist,
    ) ||
    hasUnwantedDescriptionMarker(cand.description || '', title, artist)
  ) {
    return -1000;
  }

  const targetArtistList = splitArtistNames(artist);
  const primaryArtistNorm = targetArtistList[0] || normalizeText(artist);
  const candTitleNorm = normalizeText(cand.title || '');
  const candUserNorm = normalizeText(cand.user?.username || '');
  const candPubArtistNorm = normalizeText(cand.publisher_metadata?.artist || '');
  const targetTitleNorm = normalizeText(title);

  const isArtistOwned = Boolean(
    cand.user?.verified ||
      (primaryArtistNorm &&
        (candUserNorm === primaryArtistNorm || candPubArtistNorm === primaryArtistNorm)),
  );

  // Reject ultra-low-play third-party bedroom covers/bootlegs masquerading with original titles
  if (!isArtistOwned && (cand.playback_count ?? 0) < 600) {
    return -1000;
  }

  // When canonical duration is unknown, reject short 60s TikTok clips from unverified third parties
  if (expectedDur <= 45 && durSec < 105 && !isArtistOwned) {
    return -1000;
  }

  // Check genre: reject EDM/remix/karaoke/reggae genre tags unless target artist matches or verified
  const genreStr = (cand.genre || '').trim();
  if (
    genreStr &&
    UNWANTED_GENRE_REGEX.test(genreStr) &&
    !UNWANTED_GENRE_REGEX.test(`${title} ${artist}`) &&
    !(cand.user?.verified && candUserNorm === primaryArtistNorm)
  ) {
    return -1000;
  }

  // Require high title token coverage (whole-word matching)
  const candTitleWords = new Set(candTitleNorm.split(' ').filter(Boolean));
  const titleWords = targetTitleNorm.split(' ').filter((w) => w.length >= 2);
  const effectiveTitleWords =
    titleWords.length > 0 ? titleWords : targetTitleNorm.split(' ').filter(Boolean);
  if (effectiveTitleWords.length === 0) return -1000;

  const matchedTitleCount = effectiveTitleWords.filter((w) => candTitleWords.has(w)).length;
  const titleCoverage = matchedTitleCount / effectiveTitleWords.length;
  if (effectiveTitleWords.length <= 2 ? titleCoverage < 1 : titleCoverage < 0.8) {
    return -1000;
  }

  // Require authentic artist match in title, uploader username, or publisher_metadata (including compact Dewa19/Dewa 19)
  const primaryArtistTokens = primaryArtistNorm.split(' ').filter((w) => w.length >= 2);
  const effectiveArtistTokens =
    primaryArtistTokens.length > 0
      ? primaryArtistTokens
      : primaryArtistNorm.split(' ').filter(Boolean);
  const compactPrimaryArtist = primaryArtistNorm.replace(/\s+/g, '');

  const candMetaWords = new Set(
    `${candTitleNorm} ${candUserNorm} ${candPubArtistNorm}`.split(' ').filter(Boolean),
  );
  const candTitleCompact = candTitleNorm.replace(/\s+/g, '');
  const candMetaCompact = `${candTitleNorm} ${candUserNorm} ${candPubArtistNorm}`.replace(/\s+/g, '');

  const artistMatchedInTitle =
    Boolean(primaryArtistNorm) &&
    (candTitleNorm.includes(primaryArtistNorm) ||
      (compactPrimaryArtist.length >= 4 && candTitleCompact.includes(compactPrimaryArtist)) ||
      (effectiveArtistTokens.length > 0 &&
        effectiveArtistTokens.every((tok) => candTitleWords.has(tok))));
  const artistMatchedInUserOrPub =
    Boolean(primaryArtistNorm) &&
    (candUserNorm === primaryArtistNorm ||
      candPubArtistNorm === primaryArtistNorm ||
      (compactPrimaryArtist.length >= 4 && candMetaCompact.includes(compactPrimaryArtist)) ||
      (effectiveArtistTokens.length > 0 &&
        effectiveArtistTokens.every((tok) => candMetaWords.has(tok))));

  if (!artistMatchedInTitle && !artistMatchedInUserOrPub) {
    return -1000;
  }

  // Detect hidden cover attributions like "Lantas Juicy Luicy - Billy Joe Ava"
  const knownWords = new Set<string>([
    ...targetTitleNorm.split(' ').filter(Boolean),
    ...targetArtistList.flatMap((a) => a.split(' ').filter(Boolean)),
  ]);
  let extraUnknownWords = 0;
  for (const w of candTitleWords) {
    if (w.length <= 1) continue;
    if (!knownWords.has(w) && !SAFE_CATALOG_EXTRA_TOKENS.has(w)) {
      extraUnknownWords++;
    }
  }
  if (extraUnknownWords >= 3) {
    return -1000;
  }

  let score = 0;
  if (cand.policy === 'ALLOW' || cand.policy === 'MONETIZE') score += 45;
  score += Math.round(titleCoverage * 55);
  if (
    candTitleNorm === targetTitleNorm ||
    candTitleNorm === `${primaryArtistNorm} ${targetTitleNorm}` ||
    candTitleNorm === `${targetTitleNorm} ${primaryArtistNorm}`
  ) {
    score += 35;
  }
  if (artistMatchedInTitle) score += 30;
  if (candPubArtistNorm === primaryArtistNorm || (cand.user?.verified && candUserNorm.includes(primaryArtistNorm))) {
    score += 120;
  }

  const plays = cand.playback_count ?? 0;
  if (plays >= 100_000) score += 30;
  else if (plays >= 15_000) score += 20;
  else if (plays >= 3_000) score += 10;

  if (expectedDur > 45) {
    const diff = Math.abs(durSec - expectedDur);
    if (diff <= 4) score += 75;
    else if (diff <= 10) score += 55;
    else if (diff <= 18) score += 30;
  } else if (durSec >= 120 && durSec <= 420) {
    score += 35;
  }

  score -= extraUnknownWords * 25;

  const hasFullTranscoding = transcodings.some((tr) => !tr.snipped && isPlayableScTranscoding(tr));
  if (hasFullTranscoding) score += 20;

  return score;
}

async function resolveScTranscoding(track: SoundCloudTrack): Promise<StreamResolution | null> {
  const cid = await getSoundCloudClientId(false);
  const playable = (track.media?.transcodings ?? []).filter(isPlayableScTranscoding);
  if (playable.length === 0) return null;

  const nonSnipped = playable.filter((tr) => !tr.snipped);
  const candidates = nonSnipped.length ? nonSnipped : playable;

  // Prefer progressive MP3/MP4 first, then HLS AAC (audio/mp4), then HLS MP3 (audio/mpegurl)
  const ordered = [...candidates].sort((a, b) => {
    const rank = (tr: SoundCloudTranscoding) => {
      if (tr.format?.protocol === 'progressive') return 0;
      if (tr.format?.protocol === 'hls' && tr.format?.mime_type?.includes('mp4')) return 1;
      if (tr.format?.protocol === 'hls') return 2;
      return 3;
    };
    return rank(a) - rank(b);
  });

  for (const tr of ordered) {
    try {
      const sep = tr.url.includes('?') ? '&' : '?';
      const resolved = await fetchJson<{ url?: string }>(`${tr.url}${sep}client_id=${cid}`, undefined, 4500);
      if (!resolved.url || !isValidExternalMediaUrl(resolved.url)) continue;

      const resolvedLower = resolved.url.toLowerCase();
      if (
        resolvedLower.includes('/cbcs/') ||
        resolvedLower.includes('/ctr/') ||
        resolvedLower.includes('skd://')
      ) {
        continue;
      }

      const isHls = tr.format?.protocol === 'hls' || resolvedLower.includes('.m3u8');
      const isFull =
        track.policy !== 'SNIP' &&
        !tr.snipped &&
        !resolvedLower.includes('/preview/') &&
        (track.duration || 0) > 40000;

      if (isHls && !HAS_FFMPEG) {
        return {
          streamUrl: `/api/hls-proxy?url=${encodeURIComponent(resolved.url)}`,
          mode: 'hls',
          source: 'soundcloud',
          fullLength: isFull,
          durationSec: Math.round((track.duration || 0) / 1000),
        };
      }

      return {
        streamUrl: isHls
          ? `/api/hls-audio?url=${encodeURIComponent(resolved.url)}`
          : `/api/audio-proxy?url=${encodeURIComponent(resolved.url)}`,
        mode: 'audio',
        source: 'soundcloud',
        fullLength: isFull,
        durationSec: Math.round((track.duration || 0) / 1000),
      };
    } catch {
      // Try next transcoding
    }
  }
  return null;
}

function findMatchingCatalogTrack(
  pool: Track[],
  title: string,
  artist: string,
): Track | undefined {
  const targetTitleNorm = normalizeText(title);
  const targetArtistNorm = normalizeText(artist.split(/,|&|feat\.|ft\./i)[0] || artist);
  const titleWords = targetTitleNorm.split(' ').filter((w) => w.length >= 2);

  const valid = pool.filter((t) => {
    if (!t.title || !t.artist) return false;
    if (hasUnwantedVersionMarker(t.title, t.artist, '', title, artist)) return false;
    const tTitleNorm = normalizeText(t.title);
    const tTitleWords = tTitleNorm.split(' ').filter(Boolean);
    const titleOk =
      tTitleNorm === targetTitleNorm ||
      (titleWords.length > 0 && titleWords.every((w) => tTitleWords.includes(w)));
    const artists = splitArtistNames(t.artist);
    const artistOk =
      artists.includes(targetArtistNorm) ||
      normalizeText(t.artist).includes(targetArtistNorm);
    return titleOk && artistOk;
  });

  return (
    valid.find((t) => normalizeText(t.title) === targetTitleNorm && t.previewUrl) ||
    valid.find((t) => Boolean(t.previewUrl)) ||
    valid[0]
  );
}

const NON_ORIGINAL_AV_REGEX =
  /\b(reaction|tutorial|chord|chords|trailer|interview|news|berita|pemerintah|review|lesson|how to play|dance challenge|fancam|choreo|choreography)\b/i;

async function resolveDailymotionAudioStream(
  title: string,
  artist: string,
  expectedDur: number,
): Promise<StreamResolution | null> {
  try {
    const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
    const queries = [
      `${cleanArtist} ${title} official audio`,
      `${cleanArtist} ${title} lyrics`,
    ];

    const settled = await Promise.allSettled(
      queries.map((q) =>
        fetchJson<{ list?: DailymotionListItem[] }>(
          `https://api.dailymotion.com/videos?search=${encodeURIComponent(q)}&fields=id,title,duration,owner.username&limit=8`,
          undefined,
          5000,
        ),
      ),
    );

    const seenIds = new Set<string>();
    const pool: DailymotionListItem[] = [];
    for (const r of settled) {
      if (r.status !== 'fulfilled') continue;
      for (const item of r.value.list ?? []) {
        if (item.id && !seenIds.has(item.id)) {
          seenIds.add(item.id);
          pool.push(item);
        }
      }
    }
    if (pool.length === 0) return null;

    const targetTitleNorm = normalizeText(title);
    const targetTitleTokens = targetTitleNorm.split(' ').filter((w) => w.length >= 2);
    const effectiveTitleTokens =
      targetTitleTokens.length > 0 ? targetTitleTokens : targetTitleNorm.split(' ').filter(Boolean);
    const targetArtistNorm = normalizeText(cleanArtist);
    const targetArtistTokens = targetArtistNorm.split(' ').filter((w) => w.length >= 2);
    const compactArtist = targetArtistNorm.replace(/\s+/g, '');

    const scored = pool
      .map((item) => {
        const rawTitle = item.title || '';
        const owner = item['owner.username'] || '';
        const durSec = item.duration || 0;
        if (!rawTitle || durSec < 60 || durSec > 540) return { item, score: -1000 };
        if (expectedDur > 45) {
          const maxDiff = Math.min(20, Math.max(12, Math.round(expectedDur * 0.08)));
          if (Math.abs(durSec - expectedDur) > maxDiff) return { item, score: -1000 };
        }
        if (hasUnwantedVersionMarker(rawTitle, owner, '', title, artist)) {
          return { item, score: -1000 };
        }
        if (NON_ORIGINAL_AV_REGEX.test(rawTitle) && !NON_ORIGINAL_AV_REGEX.test(`${title} ${artist}`)) {
          return { item, score: -1000 };
        }

        const candNorm = normalizeText(rawTitle);
        const candWords = new Set(candNorm.split(' ').filter(Boolean));
        const candCompact = candNorm.replace(/\s+/g, '');
        const titleMatchedCount = effectiveTitleTokens.filter((w) => candWords.has(w)).length;
        const titleCov =
          effectiveTitleTokens.length > 0 ? titleMatchedCount / effectiveTitleTokens.length : 0;
        if (effectiveTitleTokens.length <= 2 ? titleCov < 1 : titleCov < 0.8) {
          return { item, score: -1000 };
        }

        const artistMatched =
          Boolean(targetArtistNorm) &&
          (candNorm.includes(targetArtistNorm) ||
            (compactArtist.length >= 4 && candCompact.includes(compactArtist)) ||
            (targetArtistTokens.length > 0 && targetArtistTokens.every((w) => candWords.has(w))));
        if (!artistMatched) return { item, score: -1000 };

        let score = 50;
        const lower = rawTitle.toLowerCase();
        if (lower.includes('official audio')) score += 80;
        else if (/\baudio\b/.test(lower)) score += 40;
        if (lower.includes('lyrics') || lower.includes('lyric') || lower.includes('lirik')) score += 35;
        if (lower.includes('official')) score += 20;
        if (expectedDur > 45) {
          const diff = Math.abs(durSec - expectedDur);
          if (diff <= 4) score += 60;
          else if (diff <= 10) score += 35;
        }
        return { item, score };
      })
      .filter((x) => x.score >= 70)
      .sort((a, b) => b.score - a.score);

    for (const { item } of scored.slice(0, 3)) {
      try {
        const meta = await fetchJson<DailymotionMetadata>(
          `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(item.id)}`,
          undefined,
          5000,
        );
        const autoStream = meta.qualities?.auto?.find(
          (q) => q.url && isValidExternalMediaUrl(q.url),
        )?.url;
        if (!autoStream) continue;

        const dur = meta.duration || item.duration || expectedDur;
        if (HAS_FFMPEG) {
          return {
            streamUrl: `/api/hls-audio?url=${encodeURIComponent(autoStream)}`,
            mode: 'audio',
            source: 'dailymotion',
            fullLength: true,
            durationSec: dur,
          };
        }
        return {
          streamUrl: `/api/hls-proxy?url=${encodeURIComponent(autoStream)}`,
          mode: 'hls',
          source: 'dailymotion',
          fullLength: true,
          durationSec: dur,
        };
      } catch {
        // Try next candidate
      }
    }
    return null;
  } catch {
    return null;
  }
}

function parseClockDuration(raw: string | number | undefined): number {
  if (typeof raw === 'number') return raw;
  if (!raw) return 0;
  const parts = String(raw)
    .split(':')
    .map((p) => Number(p.trim()))
    .filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return Number(raw) || 0;
}

const BILIBILI_NON_ORIGINAL_REGEX =
  /翻唱|伴奏|纯音乐|卡拉OK|教学|编舞|直拍|吉他|钢琴|架子鼓|交响|现场|合集|串烧|动态鼓谱|五线谱|钢琴版|中文版|翻跳|鬼畜|改词|填词|恶搞|洗脑|反应|\b(cover|remix|karaoke|ktv|instrumental|piano|guitar|drum|midi|orchestra|live|fancam|dance|choreo|tutorial|reaction)\b/i;

function decodeBasicHtmlEntities(raw: string): string {
  return raw
    .replace(/&#x27;|&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

async function getBilibiliCookieHeader(): Promise<string> {
  return withCache('bili:spi_cookie', 6 * 60 * 60 * 1000, async () => {
    try {
      const spi = await fetchJson<{ data?: { b_3?: string; b_4?: string } }>(
        'https://api.bilibili.com/x/frontend/finger/spi',
        { headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': USER_AGENT } },
        4000,
      );
      const b3 = spi.data?.b_3;
      const b4 = spi.data?.b_4;
      if (b3 && b4) return `buvid3=${b3}; buvid4=${b4}`;
      if (b3) return `buvid3=${b3}`;
    } catch {
      // Proceed without SPI cookie if endpoint unreachable
    }
    return '';
  });
}

const TRAD_TO_SIMP_MAP: Record<string, string> = {
  倫: '伦', 愛: '爱', 沒: '没', 聽: '听', 媽: '妈', 話: '话', 這: '这', 說: '说',
  對: '对', 氣: '气', 後: '后', 來: '来', 開: '开', 為: '为', 與: '与', 時: '时',
  國: '国', 夢: '梦', 華: '华', 風: '风', 雲: '云', 電: '电', 飛: '飞', 頭: '头',
  錯: '错', 離: '离', 誰: '谁', 點: '点', 紅: '红', 藍: '蓝', 葉: '叶', 淚: '泪',
  無: '无', 經: '经', 過: '过', 見: '见', 親: '亲', 難: '难', 樂: '乐', 動: '动',
  邊: '边', 還: '还', 進: '进', 遠: '远', 聲: '声', 問: '问', 間: '间', 門: '门',
  長: '长', 記: '记', 許: '许', 認: '认', 該: '该', 讓: '让',
  變: '变', 給: '给', 結: '结', 線: '线', 終: '终', 實: '实', 寫: '写', 總: '总',
  會: '会', 將: '将', 從: '从', 應: '应', 願: '愿', 歡: '欢', 傷: '伤', 單: '单',
  獨: '独', 別: '别', 髮: '发', 發: '发', 詩: '诗', 畫: '画', 簡: '简', 龍: '龙',
  捲: '卷', 嵐: '岚', 雙: '双', 課: '课', 偉: '伟', 鄉: '乡', 魔: '魔', 術: '术',
  擱: '搁', 淺: '浅', 軌: '轨', 跡: '迹', 斷: '断', 台: '台', 楓: '枫', 珊: '珊',
  鐵: '铁', 號: '号', 園: '园', 遊: '游', 晴: '晴', 陰: '阴', 陽: '阳', 戀: '恋',
  愛人: '爱人', 節: '节', 奏: '奏', 歌: '歌', 詞: '词', 曲: '曲', 韻: '韵',
  專: '专', 輯: '辑', 演: '演', 唱: '唱', 響: '响', 鈴: '铃', 鐘: '钟',
  歲: '岁', 舊: '旧', 新: '新', 輕: '轻', 重: '重', 靜: '静', 默: '默',
};

function toSimplifiedVariant(raw: string): string {
  let out = '';
  for (const ch of raw.normalize('NFKC')) {
    out += TRAD_TO_SIMP_MAP[ch] ?? ch;
  }
  return out;
}

async function resolveBilibiliAudioStream(
  title: string,
  artist: string,
  expectedDur: number,
): Promise<StreamResolution | null> {
  try {
    const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
    const cookieHeader = await getBilibiliCookieHeader();
    const biliHeaders: Record<string, string> = {
      Referer: 'https://www.bilibili.com/',
      'User-Agent': USER_AGENT,
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    };

    const searchKeyword = toSimplifiedVariant(`${cleanArtist} ${title}`);
    const search = await fetchJson<{
      code?: number;
      data?: {
        result?: Array<{
          bvid?: string;
          title?: string;
          duration?: string;
          author?: string;
          play?: number;
        }>;
      };
    }>(
      `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(searchKeyword)}`,
      { headers: biliHeaders },
      4500,
    );

    const results = search.data?.result ?? [];
    if (results.length === 0) return null;

    const targetTitleNorm = normalizeText(toSimplifiedVariant(title));
    const targetTitleTokens = targetTitleNorm.split(' ').filter((w) => w.length >= 2);
    const effectiveTitleTokens =
      targetTitleTokens.length > 0 ? targetTitleTokens : targetTitleNorm.split(' ').filter(Boolean);
    const targetArtistNorm = normalizeText(toSimplifiedVariant(cleanArtist));
    const targetArtistTokens = targetArtistNorm.split(' ').filter((w) => w.length >= 2);

    const scored = results
      .map((item) => {
        const cleanCandTitle = decodeBasicHtmlEntities(
          (item.title || '').replace(/<[^>]+>/g, ''),
        ).trim();
        const durSec = parseClockDuration(item.duration);
        if (!item.bvid || !cleanCandTitle || durSec < 60 || durSec > 540) {
          return { item, durSec, score: -1000 };
        }
        if (expectedDur > 45) {
          const maxDiff = Math.min(20, Math.max(12, Math.round(expectedDur * 0.08)));
          if (Math.abs(durSec - expectedDur) > maxDiff) {
            return { item, durSec, score: -1000 };
          }
        }
        if (
          hasUnwantedVersionMarker(cleanCandTitle, item.author || '', '', title, artist) ||
          (BILIBILI_NON_ORIGINAL_REGEX.test(cleanCandTitle) &&
            !BILIBILI_NON_ORIGINAL_REGEX.test(`${title} ${artist}`))
        ) {
          return { item, durSec, score: -1000 };
        }

        const candNorm = normalizeText(toSimplifiedVariant(cleanCandTitle));
        const candWords = new Set(candNorm.split(' ').filter(Boolean));
        const titleMatched =
          effectiveTitleTokens.length > 0 &&
          effectiveTitleTokens.every((w) => candWords.has(w) || candNorm.includes(w));
        const artistMatched =
          Boolean(targetArtistNorm) &&
          (candNorm.includes(targetArtistNorm) ||
            (targetArtistTokens.length > 0 &&
              targetArtistTokens.every((w) => candWords.has(w) || candNorm.includes(w))));
        if (!titleMatched || !artistMatched) {
          return { item, durSec, score: -1000 };
        }

        let score = 60;
        const lower = cleanCandTitle.toLowerCase();
        if (lower.includes('hi-res') || cleanCandTitle.includes('无损') || lower.includes('flac')) {
          score += 65;
        }
        if (lower.includes('official') || lower.includes('lyrics') || cleanCandTitle.includes('歌词')) {
          score += 30;
        }
        if (expectedDur > 45) {
          const diff = Math.abs(durSec - expectedDur);
          if (diff <= 4) score += 50;
          else if (diff <= 10) score += 25;
        }
        return { item, durSec, score };
      })
      .filter((x) => x.score >= 60)
      .sort((a, b) => b.score - a.score);

    for (const { item, durSec } of scored.slice(0, 2)) {
      try {
        const view = await fetchJson<{ data?: { cid?: number } }>(
          `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(item.bvid!)}`,
          { headers: biliHeaders },
          4000,
        );
        const cid = view.data?.cid;
        if (!cid) continue;

        const playUrl = await fetchJson<{
          data?: {
            timelength?: number;
            dash?: {
              audio?: Array<{
                baseUrl?: string;
                base_url?: string;
                backupUrl?: string[];
                backup_url?: string[];
                bandwidth?: number;
              }>;
            };
          };
        }>(
          `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(item.bvid!)}&cid=${cid}&fnval=16`,
          { headers: biliHeaders },
          4000,
        );

        const audioTracks = (playUrl.data?.dash?.audio ?? [])
          .slice()
          .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
        const candidateUrls = audioTracks.flatMap((tr) => [
          tr.baseUrl,
          tr.base_url,
          ...(tr.backupUrl ?? []),
          ...(tr.backup_url ?? []),
        ]);
        const audioUrl = candidateUrls.find((u): u is string => Boolean(u && isValidExternalMediaUrl(u)));
        if (!audioUrl) continue;

        return {
          streamUrl: `/api/audio-proxy?url=${encodeURIComponent(audioUrl)}`,
          mode: 'audio',
          source: 'bilibili',
          fullLength: true,
          durationSec: playUrl.data?.timelength
            ? Math.round(playUrl.data.timelength / 1000)
            : durSec || expectedDur,
        };
      } catch {
        // Try next Bilibili candidate
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function searchYouTubeMusicCandidates(
  query: string,
  params?: string,
): Promise<Array<{ videoId: string; title: string; artist: string; durationSec: number }>> {
  const res = await fetchJson<unknown>(
    'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://music.youtube.com',
        Referer: 'https://music.youtube.com/',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20250219.01.00',
            hl: 'en',
            gl: 'ID',
          },
        },
        query,
        ...(params ? { params } : {}),
      }),
    },
    5000,
  );

  const renderers: Record<string, unknown>[] = [];
  collectYtmRenderers(res, renderers);

  const out: Array<{ videoId: string; title: string; artist: string; durationSec: number }> = [];
  const seen = new Set<string>();
  for (const r of renderers) {
    const navWatch = (
      r.overlay as {
        musicItemThumbnailOverlayRenderer?: {
          content?: {
            musicPlayButtonRenderer?: {
              playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
            };
          };
        };
      }
    )?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint
      ?.watchEndpoint?.videoId;
    const videoId =
      (r.playlistItemData as { videoId?: string } | undefined)?.videoId || navWatch;
    if (!videoId || seen.has(videoId)) continue;

    const flexCols =
      (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) ??
      [];
    const itemTitle = extractTextRuns(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
    const metaText = extractTextRuns(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
    if (!itemTitle) continue;

    const parts = metaText.split('•').map((p) => p.trim()).filter(Boolean);
    let durationSec = 0;
    for (const p of parts) {
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(p)) {
        durationSec = parseDurationLabel(p);
      }
    }
    const cleanParts = parts.filter(
      (p) =>
        !/^\d{1,2}:\d{2}(:\d{2})?$/.test(p) &&
        !/^(Song|Video|Lagu|Single|EP|Album|Playlist)$/i.test(p) &&
        !/\b(plays?|views?|ditonton)\b/i.test(p),
    );
    const artistPart = cleanParts[0] || '';

    seen.add(videoId);
    out.push({ videoId, title: itemTitle, artist: artistPart, durationSec });
  }
  return out;
}

interface InnerTubePlayerFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  approxDurationMs?: string;
}

interface InnerTubePlayerResponse {
  playabilityStatus?: { status?: string };
  videoDetails?: { lengthSeconds?: string };
  streamingData?: { adaptiveFormats?: InnerTubePlayerFormat[] };
}

async function extractYouTubeDirectAudio(
  videoId: string,
): Promise<{ url: string; durationSec: number } | null> {
  const clients: Array<{
    ua: string;
    client: Record<string, string | number>;
  }> = [
    {
      ua: 'com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; Quest 3 Build/SQ3A.220605.009.A1)',
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.61.48',
        androidSdkVersion: 32,
        hl: 'en',
        gl: 'US',
      },
    },
    {
      ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1 like Mac OS X)',
      client: {
        clientName: 'IOS',
        clientVersion: '20.10.4',
        deviceModel: 'iPhone16,2',
        hl: 'en',
        gl: 'US',
      },
    },
  ];

  for (const cfg of clients) {
    try {
      const data = await fetchJson<InnerTubePlayerResponse>(
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': cfg.ua,
          },
          body: JSON.stringify({
            context: { client: cfg.client },
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
          }),
        },
        4500,
      );

      if (data.playabilityStatus?.status !== 'OK') continue;
      const adaptive = data.streamingData?.adaptiveFormats ?? [];
      const audioCandidates = adaptive
        .filter(
          (f): f is InnerTubePlayerFormat & { url: string; mimeType: string } =>
            Boolean(f.url && f.mimeType?.startsWith('audio/mp4') && isValidExternalMediaUrl(f.url)),
        )
        .sort((a, b) => {
          // Prefer itag 140 (~128kbps AAC) or highest bitrate mp4 audio
          if (a.itag === 140 && b.itag !== 140) return -1;
          if (b.itag === 140 && a.itag !== 140) return 1;
          return (b.bitrate || 0) - (a.bitrate || 0);
        });

      const chosen = audioCandidates[0];
      if (!chosen?.url) continue;

      // Verify proxy UA can range-read this URL directly before returning it
      const probe = await fetch(chosen.url, {
        headers: {
          'User-Agent': USER_AGENT,
          Range: 'bytes=0-511',
        },
        signal: AbortSignal.timeout(3000),
      });
      void probe.body?.cancel().catch(() => {});
      if (!probe.ok && probe.status !== 206) continue;

      const durFromFormat = chosen.approxDurationMs
        ? Math.round(Number(chosen.approxDurationMs) / 1000)
        : 0;
      const durFromDetails = Number(data.videoDetails?.lengthSeconds || 0) || 0;
      return {
        url: chosen.url,
        durationSec: durFromDetails || durFromFormat,
      };
    } catch {
      // Try next InnerTube client
    }
  }

  return null;
}

async function resolveYouTubeMusicStream(
  title: string,
  artist: string,
  expectedDur: number,
  forceIframe = false,
): Promise<StreamResolution | null> {
  try {
    const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
    const query = `${cleanArtist} ${title}`.trim();

    // Search Songs filter first (official album/studio audio tracks), then fallback unfiltered if empty
    let rawCandidates = await searchYouTubeMusicCandidates(
      query,
      'EgWKAQIIAWoMEAMQBBAJEAoQBRAV',
    ).catch(() => []);
    if (rawCandidates.length === 0) {
      rawCandidates = await searchYouTubeMusicCandidates(`${query} official audio`).catch(() => []);
    }
    if (rawCandidates.length === 0) return null;

    const targetTitleNorm = normalizeText(toSimplifiedVariant(title));
    const targetTitleTokens = targetTitleNorm.split(' ').filter((w) => w.length >= 2);
    const effectiveTitleTokens =
      targetTitleTokens.length > 0 ? targetTitleTokens : targetTitleNorm.split(' ').filter(Boolean);
    const targetArtistNorm = normalizeText(toSimplifiedVariant(cleanArtist));
    const targetArtistTokens = targetArtistNorm.split(' ').filter((w) => w.length >= 2);
    const compactArtist = targetArtistNorm.replace(/\s+/g, '');

    const scored = rawCandidates
      .map((cand, idx) => {
        if (cand.durationSec > 0 && (cand.durationSec < 45 || cand.durationSec > 660)) {
          return { cand, score: -1000 };
        }
        if (expectedDur > 45 && cand.durationSec > 45) {
          const maxDiff = Math.min(25, Math.max(15, Math.round(expectedDur * 0.12)));
          if (Math.abs(cand.durationSec - expectedDur) > maxDiff) {
            return { cand, score: -1000 };
          }
        }
        if (hasUnwantedVersionMarker(cand.title, cand.artist, '', title, artist)) {
          return { cand, score: -1000 };
        }

        const candTitleNorm = normalizeText(toSimplifiedVariant(cand.title));
        const candArtistNorm = normalizeText(toSimplifiedVariant(cand.artist));
        const candTitleWords = new Set(candTitleNorm.split(' ').filter(Boolean));
        const candMetaWords = new Set(`${candTitleNorm} ${candArtistNorm}`.split(' ').filter(Boolean));
        const candMetaCompact = `${candTitleNorm}${candArtistNorm}`.replace(/\s+/g, '');

        const titleMatchedCount = effectiveTitleTokens.filter(
          (w) => candTitleWords.has(w) || candTitleNorm.includes(w),
        ).length;
        const titleCov =
          effectiveTitleTokens.length > 0 ? titleMatchedCount / effectiveTitleTokens.length : 0;
        if (effectiveTitleTokens.length <= 2 ? titleCov < 1 : titleCov < 0.75) {
          return { cand, score: -1000 };
        }

        const artistMatched =
          Boolean(targetArtistNorm) &&
          (candArtistNorm.includes(targetArtistNorm) ||
            candTitleNorm.includes(targetArtistNorm) ||
            (compactArtist.length >= 3 && candMetaCompact.includes(compactArtist)) ||
            (targetArtistTokens.length > 0 &&
              targetArtistTokens.every((w) => candMetaWords.has(w) || candArtistNorm.includes(w))));

        if (!artistMatched && idx > 0) {
          return { cand, score: -1000 };
        }

        let score = artistMatched ? 90 : 50;
        if (candTitleNorm === targetTitleNorm) score += 45;
        if (idx === 0) score += 25;
        if (expectedDur > 45 && cand.durationSec > 45) {
          const diff = Math.abs(cand.durationSec - expectedDur);
          if (diff <= 4) score += 50;
          else if (diff <= 12) score += 25;
        }
        return { cand, score };
      })
      .filter((x) => x.score >= 70)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    if (scored.length === 0) return null;

    // Verify embeddability via lightweight oEmbed check in parallel
    const oembedChecks = await Promise.allSettled(
      scored.map(async ({ cand }) => {
        const res = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${cand.videoId}`)}&format=json`,
          { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(3000) },
        );
        return res.ok ? cand : null;
      }),
    );

    const verified = oembedChecks
      .filter((r): r is PromiseFulfilledResult<{ videoId: string; title: string; artist: string; durationSec: number } | null> => r.status === 'fulfilled')
      .map((r) => r.value)
      .filter((v): v is { videoId: string; title: string; artist: string; durationSec: number } => Boolean(v));

    const ordered = verified.length > 0 ? verified : scored.map((s) => s.cand);
    const best = ordered[0];
    if (!best?.videoId) return null;

    // Prefer native direct audio/mp4 stream so background/Chrome-exit playback runs natively via HTMLMediaElement
    if (!forceIframe) {
      for (const cand of ordered.slice(0, 2)) {
        const direct = await extractYouTubeDirectAudio(cand.videoId);
        if (direct?.url) {
          return {
            streamUrl: `/api/audio-proxy?url=${encodeURIComponent(direct.url)}`,
            mode: 'audio',
            source: 'ytmusic',
            fullLength: true,
            durationSec: direct.durationSec || cand.durationSec || expectedDur || 0,
            videoId: cand.videoId,
            fallbackVideoIds: ordered
              .filter((c) => c.videoId !== cand.videoId)
              .map((c) => c.videoId),
          };
        }
      }
    }

    return {
      streamUrl: `https://www.youtube.com/watch?v=${best.videoId}`,
      mode: 'ytmusic',
      source: 'ytmusic',
      fullLength: true,
      durationSec: best.durationSec || expectedDur || 0,
      videoId: best.videoId,
      fallbackVideoIds: ordered.slice(1).map((c) => c.videoId),
    };
  } catch {
    return null;
  }
}

export async function resolveAudioStream(params: {
  title: string;
  artist: string;
  durationSec?: number;
  scTrackId?: number;
  previewUrl?: string;
  preferYtMusic?: boolean;
}): Promise<StreamResolution> {
  const { title, artist, durationSec = 0, scTrackId, previewUrl, preferYtMusic = false } = params;
  const cacheKey = `stream:v7:${preferYtMusic ? 'ytm:' : ''}${scTrackId || ''}:${normalizeText(title)}:${normalizeText(artist)}:${durationSec}`;

  return withCache(cacheKey, 5 * 60 * 1000, async () => {
    const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
    const cleanTitle =
      title
        .replace(/\([^)]*\)/g, ' ')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || title;

    if (preferYtMusic) {
      const ytmOnly = await resolveYouTubeMusicStream(cleanTitle, cleanArtist, durationSec, true);
      if (ytmOnly) return ytmOnly;
    }

    // 1. Direct SoundCloud track ID only if caller explicitly provided a SoundCloud catalog item
    if (scTrackId) {
      try {
        const cid = await getSoundCloudClientId(false);
        const scTrack = await fetchJson<SoundCloudTrack>(
          `https://api-v2.soundcloud.com/tracks/${scTrackId}?client_id=${cid}`,
          undefined,
          4000,
        );
        const res = await resolveScTranscoding(scTrack);
        if (res && res.fullLength) return res;
      } catch {
        // Continue to search
      }
    }

    // 2. When catalog duration is unknown (e.g. Apple RSS / YTMusic artist list), fetch canonical
    // duration & verified studio preview in parallel with SoundCloud search so loops/mashups are rejected
    let canonicalDur = durationSec > 40 ? durationSec : 0;
    let verifiedCatalogPreview =
      previewUrl && isValidExternalMediaUrl(previewUrl) ? previewUrl : undefined;

    const catalogPromise =
      canonicalDur === 0 || !verifiedCatalogPreview
        ? Promise.allSettled([
            scrapeItunesSearch(`${cleanArtist} ${cleanTitle}`, 'id', 'GLOBAL', 4),
            scrapeItunesSearch(`${cleanArtist} ${cleanTitle}`, 'us', 'GLOBAL', 4),
            scrapeDeezerSearch(`${cleanArtist} ${cleanTitle}`, 'GLOBAL', 4),
            canonicalDur === 0
              ? fetchJson<LrclibItem>(
                  `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(cleanArtist)}`,
                  undefined,
                  3000,
                )
              : Promise.resolve(null),
          ]).then(([itunesId, itunesUs, dz, lrclibRes]) => {
            const pool = [
              ...(itunesId.status === 'fulfilled' ? itunesId.value : []),
              ...(itunesUs.status === 'fulfilled' ? itunesUs.value : []),
              ...(dz.status === 'fulfilled' ? dz.value : []),
            ];
            const bestMatch = findMatchingCatalogTrack(pool, title, artist);
            if (bestMatch) {
              if (canonicalDur === 0 && bestMatch.durationSec > 40) {
                canonicalDur = bestMatch.durationSec;
              }
              if (!verifiedCatalogPreview && bestMatch.previewUrl && isValidExternalMediaUrl(bestMatch.previewUrl)) {
                verifiedCatalogPreview = bestMatch.previewUrl;
              }
            }
            if (
              canonicalDur === 0 &&
              lrclibRes.status === 'fulfilled' &&
              lrclibRes.value?.duration &&
              lrclibRes.value.duration > 40
            ) {
              canonicalDur = Math.round(lrclibRes.value.duration);
            }
          })
        : Promise.resolve();

    const fetchScBatch = async (queries: string[], limit: number, offset: number) => {
      const uniqueQueries = Array.from(new Set(queries.map((q) => q.trim()))).filter(Boolean);
      const batchResults = await Promise.allSettled(
        uniqueQueries.map((q) => searchSoundCloudRaw(q, limit, offset)),
      );
      const merged: SoundCloudTrack[] = [];
      const seenScIds = new Set<number>();
      for (const r of batchResults) {
        if (r.status !== 'fulfilled') continue;
        for (const item of r.value) {
          if (item?.id && !seenScIds.has(item.id)) {
            seenScIds.add(item.id);
            merged.push(item);
          }
        }
      }
      return merged;
    };

    const scQueryPromise = fetchScBatch(
      [`${cleanArtist} - ${title}`, `${cleanArtist} ${cleanTitle}`],
      40,
      0,
    ).catch(() => [] as SoundCloudTrack[]);

    const [, scCandidates] = await Promise.all([catalogPromise, scQueryPromise]);

    const rankSoundCloud = (list: SoundCloudTrack[]) =>
      list
        .map((cand) => ({
          cand,
          score: scoreSoundCloudCandidate(cand, title, artist, canonicalDur),
        }))
        .filter((x) => x.score >= 70)
        .sort((a, b) => b.score - a.score);

    // 3. Score SoundCloud page 1 candidates first for lowest-latency direct MP3/HLS audio
    const rankedPass1 = rankSoundCloud(scCandidates);
    for (const item of rankedPass1.slice(0, 3)) {
      const res = await resolveScTranscoding(item.cand);
      if (res && res.fullLength) {
        return res;
      }
    }

    // 4. Concurrent multi-source fallback (SC page 2 + JioSaavn + Dailymotion + Bilibili + YouTube Music)
    // Running concurrently keeps worst-case latency under ~5s even on Vercel serverless functions
    const [scDeepRes, saavnRes, dmRes, biliRes, ytmRes] = await Promise.allSettled([
      (async () => {
        const deepCandidates = await fetchScBatch(
          [`${cleanArtist} ${cleanTitle}`, `${cleanTitle} ${cleanArtist}`],
          50,
          30,
        );
        const rankedDeep = rankSoundCloud(deepCandidates);
        for (const item of rankedDeep.slice(0, 3)) {
          const res = await resolveScTranscoding(item.cand);
          if (res && res.fullLength) return res;
        }
        return null;
      })(),
      resolveJioSaavnStream(cleanTitle, cleanArtist, canonicalDur),
      resolveDailymotionAudioStream(cleanTitle, cleanArtist, canonicalDur),
      resolveBilibiliAudioStream(cleanTitle, cleanArtist, canonicalDur),
      resolveYouTubeMusicStream(cleanTitle, cleanArtist, canonicalDur),
    ]);

    const pick = (r: PromiseSettledResult<StreamResolution | null>) =>
      r.status === 'fulfilled' && r.value && r.value.fullLength ? r.value : null;

    const fullWinner =
      pick(scDeepRes) || pick(saavnRes) || pick(dmRes) || pick(biliRes) || pick(ytmRes);
    if (fullWinner) {
      return fullWinner;
    }

    // 5. Verified official studio preview fallback (iTunes / Deezer) ONLY if all 5 full sources failed
    if (verifiedCatalogPreview && isValidExternalMediaUrl(verifiedCatalogPreview)) {
      return {
        streamUrl: `/api/audio-proxy?url=${encodeURIComponent(verifiedCatalogPreview)}`,
        mode: 'audio',
        source: 'preview',
        fullLength: false,
        durationSec: 30,
      };
    }

    throw new Error('No playable audio stream found for this track');
  });
}

// ============================================================================
// High-Level Discovery, Charts, Genres, Search, Artist, Album, Lyrics
// ============================================================================

function interleaveLists(lists: Track[][]): Track[] {
  const out: Track[] = [];
  const maxLen = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < maxLen; i++) {
    for (const list of lists) {
      if (i < list.length) out.push(list[i]);
    }
  }
  return out;
}

export async function getDiscoverCatalog(scope: RegionScope = 'all'): Promise<DiscoverPayload> {
  return withCache(`discover_v2:${scope}`, 12 * 60 * 1000, async () => {
    const [
      appleIdRes,
      appleJpRes,
      appleUsRes,
      deezerGlobalRes,
      ytmChartsIdRes,
      spotifyIdTopRes,
      spotifyGlobalTopRes,
      ytmIdRes,
      ytmAsiaRes,
      tulusRes,
      dewa19Res,
      slankRes,
      sheilaRes,
      noahRes,
      bernadyaRes,
      hindiaRes,
      justinBieberRes,
      brunoMarsRes,
      newjeansRes,
      yoasobiRes,
      jayChouRes,
    ] = await Promise.allSettled([
      scrapeAppleChart('id', 'ID', 25),
      scrapeAppleChart('jp', 'ASIA', 20),
      scrapeAppleChart('us', 'GLOBAL', 15),
      scrapeDeezerChart(25),
      scrapeYTMusicCharts('ID', 'ID'),
      scrapeSpotifyChartPlaylist('37i9dQZEVXbObFQZ3JLcXt', 'ID', 20),
      scrapeSpotifyChartPlaylist('37i9dQZEVXbMDoHDwVN2tF', 'GLOBAL', 20),
      scrapeYTMusicSearch('Lagu Hits Indonesia Terbaru', 'ID', 'ID'),
      scrapeYTMusicSearch('K-Pop J-Pop Hits', 'KR', 'ASIA'),
      scrapeItunesSearch('Tulus', 'id', 'ID', 8),
      scrapeItunesSearch('Dewa 19', 'id', 'ID', 8),
      scrapeItunesSearch('Slank', 'id', 'ID', 8),
      scrapeItunesSearch('Sheila On 7', 'id', 'ID', 8),
      scrapeItunesSearch('NOAH', 'id', 'ID', 6),
      scrapeItunesSearch('Bernadya', 'id', 'ID', 6),
      scrapeItunesSearch('Hindia', 'id', 'ID', 8),
      scrapeItunesSearch('Justin Bieber', 'us', 'GLOBAL', 8),
      scrapeItunesSearch('Bruno Mars', 'us', 'GLOBAL', 6),
      scrapeItunesSearch('NewJeans', 'us', 'ASIA', 6),
      scrapeItunesSearch('YOASOBI', 'jp', 'ASIA', 6),
      scrapeItunesSearch('Jay Chou', 'tw', 'ASIA', 6),
    ]);

    const val = <T,>(r: PromiseSettledResult<T[]>) => (r.status === 'fulfilled' ? r.value : []);

    const tulus = val(tulusRes);
    const dewa19 = val(dewa19Res);
    const slank = val(slankRes);
    const sheila = val(sheilaRes);
    const noah = val(noahRes);
    const bernadya = val(bernadyaRes);
    const hindia = val(hindiaRes);
    const justin = val(justinBieberRes);
    const bruno = val(brunoMarsRes);
    const newjeans = val(newjeansRes);
    const yoasobi = val(yoasobiRes);
    const jayChou = val(jayChouRes);
    const spotifyIdTop = val(spotifyIdTopRes);
    const spotifyGlobalTop = val(spotifyGlobalTopRes);
    const ytmChartsId = val(ytmChartsIdRes);

    const indonesiaTop = deduplicateTracks([
      ...interleaveLists([tulus, dewa19, sheila, bernadya, slank]),
      ...spotifyIdTop,
      ...val(appleIdRes),
      ...ytmChartsId,
      ...val(ytmIdRes),
    ]).slice(0, 30);

    const indonesiaLegends = deduplicateTracks(
      interleaveLists([dewa19, sheila, slank, noah, tulus]),
    ).slice(0, 24);

    const indonesiaIndie = deduplicateTracks([
      ...hindia,
      ...(await scrapeItunesSearch('Reality Club', 'id', 'ID', 6).catch(() => [])),
      ...(await scrapeItunesSearch('Sal Priadi', 'id', 'ID', 6).catch(() => [])),
    ]).slice(0, 18);

    const asiaSpotlight = deduplicateTracks([
      ...interleaveLists([newjeans, yoasobi, jayChou]),
      ...val(appleJpRes),
      ...val(ytmAsiaRes),
    ]).slice(0, 25);

    const globalTop = deduplicateTracks([
      ...interleaveLists([justin, bruno]),
      ...spotifyGlobalTop,
      ...val(deezerGlobalRes),
      ...val(appleUsRes),
    ]).slice(0, 30);

    // Spotify & YT Music Quick Mixes right at the top of Home
    const quickMixCandidates: Array<{ id: string; title: string; subtitle: string; tracks: Track[] }> = [
      { id: 'mix-spotify-id', title: 'Spotify Top 50 Indonesia', subtitle: 'Viral & Tangga Lagu ID', tracks: spotifyIdTop },
      { id: 'mix-tulus', title: 'Tulus Essentials', subtitle: 'Pop Indonesia', tracks: tulus },
      { id: 'mix-dewa19', title: 'Dewa 19 Classics', subtitle: 'Rock Legenda', tracks: dewa19 },
      { id: 'mix-sheila', title: 'Sheila On 7 Hits', subtitle: 'Nostalgia Band', tracks: sheila },
      { id: 'mix-spotify-global', title: 'Spotify Global Top 50', subtitle: 'Trending Dunia', tracks: spotifyGlobalTop },
      { id: 'mix-justin', title: 'Justin Bieber Radio', subtitle: 'Global Pop', tracks: justin },
      { id: 'mix-newjeans', title: 'NewJeans & K-Pop', subtitle: 'Asian Spotlight', tracks: newjeans },
      { id: 'mix-hindia', title: 'Hindia & Indo Indie', subtitle: 'Indie Pilihan', tracks: hindia },
    ];

    const quickMixes: QuickMix[] = quickMixCandidates
      .filter((m) => m.tracks.length > 0)
      .map((m) => ({
        id: m.id,
        title: m.title,
        subtitle: m.subtitle,
        artwork: m.tracks[0]?.artwork || '',
        tracks: m.tracks,
      }));

    // Prominent famous artists + chartmakers
    const artistMap = new Map<string, ArtistSummary>();
    const addArtistFromList = (list: Track[], forcedName?: string) => {
      const t = list[0];
      if (!t || !t.artwork) return;
      const primary = forcedName || t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
      const key = normalizeText(primary);
      if (!key || artistMap.has(key)) return;
      artistMap.set(key, {
        id: `artist-${encodeURIComponent(primary)}`,
        name: primary,
        artwork: t.artwork,
        genre: t.genre,
        region: t.region,
      });
    };

    if (scope !== 'asia' && scope !== 'global') {
      addArtistFromList(dewa19, 'Dewa 19');
      addArtistFromList(tulus, 'Tulus');
      addArtistFromList(sheila, 'Sheila On 7');
      addArtistFromList(slank, 'Slank');
      addArtistFromList(bernadya, 'Bernadya');
      addArtistFromList(hindia, 'Hindia');
      addArtistFromList(noah, 'NOAH');
    }
    if (scope !== 'id') {
      addArtistFromList(justin, 'Justin Bieber');
      addArtistFromList(bruno, 'Bruno Mars');
      addArtistFromList(newjeans, 'NewJeans');
      addArtistFromList(yoasobi, 'YOASOBI');
      addArtistFromList(jayChou, 'Jay Chou');
    }

    const pool =
      scope === 'id'
        ? [...indonesiaTop, ...indonesiaIndie]
        : scope === 'asia'
          ? asiaSpotlight
          : scope === 'global'
            ? globalTop
            : [...indonesiaTop, ...asiaSpotlight, ...globalTop];

    for (const t of pool) {
      const primary = t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
      const key = normalizeText(primary);
      if (!key || artistMap.has(key) || !t.artwork) continue;
      artistMap.set(key, {
        id: `artist-${encodeURIComponent(primary)}`,
        name: primary,
        artwork: t.artwork,
        genre: t.genre,
        region: t.region,
      });
    }

    // Extract Featured Albums from real scraped tracks
    const albumMap = new Map<string, AlbumSummary>();
    for (const t of [...indonesiaLegends, ...indonesiaTop, ...globalTop, ...asiaSpotlight]) {
      if (!t.album || t.album === 'Single' || t.album === 'Top Charts' || t.album === 'SoundCloud') continue;
      const primaryArtist = t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
      const key = `${normalizeText(t.album)}::${normalizeText(primaryArtist)}`;
      if (albumMap.has(key) || !t.artwork) continue;
      albumMap.set(key, {
        id: `album-${encodeURIComponent(t.album)}-${encodeURIComponent(primaryArtist)}`,
        title: t.album,
        artist: primaryArtist,
        artwork: t.artwork,
        releaseYear: t.releaseYear,
      });
    }

    const featured =
      scope === 'id'
        ? tulus[0] || dewa19[0] || indonesiaTop[0] || null
        : scope === 'asia'
          ? newjeans[0] || yoasobi[0] || asiaSpotlight[0] || null
          : scope === 'global'
            ? justin[0] || bruno[0] || globalTop[0] || null
            : tulus[0] || justin[0] || dewa19[0] || indonesiaTop[0] || null;

    return {
      featured,
      quickMixes,
      indonesiaTop,
      indonesiaLegends,
      indonesiaIndie,
      asiaSpotlight,
      globalTop,
      trendingArtists: Array.from(artistMap.values()).slice(0, 16),
      featuredAlbums: Array.from(albumMap.values()).slice(0, 14),
      fetchedAt: new Date().toISOString(),
    };
  });
}

const GENRE_QUERIES: Record<
  string,
  {
    queries: Array<{ q: string; country: 'id' | 'jp' | 'kr' | 'us' | 'tw'; region: 'ID' | 'ASIA' | 'GLOBAL' }>;
    ytmQuery: string;
    ytmGl: 'ID' | 'KR' | 'JP' | 'US';
  }
> = {
  'indo-legends': {
    queries: [
      { q: 'Dewa 19', country: 'id', region: 'ID' },
      { q: 'Slank', country: 'id', region: 'ID' },
      { q: 'Sheila On 7', country: 'id', region: 'ID' },
      { q: 'NOAH', country: 'id', region: 'ID' },
      { q: 'Padi', country: 'id', region: 'ID' },
    ],
    ytmQuery: 'Lagu Band Legendaris Indonesia',
    ytmGl: 'ID',
  },
  'pop-indonesia': {
    queries: [
      { q: 'Tulus', country: 'id', region: 'ID' },
      { q: 'Bernadya', country: 'id', region: 'ID' },
      { q: 'Mahalini', country: 'id', region: 'ID' },
      { q: 'Juicy Luicy', country: 'id', region: 'ID' },
      { q: 'Raisa', country: 'id', region: 'ID' },
    ],
    ytmQuery: 'Pop Indonesia Terpopuler',
    ytmGl: 'ID',
  },
  'indo-indie': {
    queries: [
      { q: 'Hindia', country: 'id', region: 'ID' },
      { q: 'Sal Priadi', country: 'id', region: 'ID' },
      { q: 'Reality Club', country: 'id', region: 'ID' },
      { q: 'Sheila On 7', country: 'id', region: 'ID' },
      { q: 'Fourtwnty', country: 'id', region: 'ID' },
    ],
    ytmQuery: 'Indie Indonesia Terbaik',
    ytmGl: 'ID',
  },
  'dangdut-koplo': {
    queries: [
      { q: 'Denny Caknan', country: 'id', region: 'ID' },
      { q: 'Happy Asmara', country: 'id', region: 'ID' },
      { q: 'Guyon Waton', country: 'id', region: 'ID' },
      { q: 'Ndarboy Genk', country: 'id', region: 'ID' },
    ],
    ytmQuery: 'Dangdut Koplo Viral',
    ytmGl: 'ID',
  },
  kpop: {
    queries: [
      { q: 'NewJeans', country: 'us', region: 'ASIA' },
      { q: 'aespa', country: 'us', region: 'ASIA' },
      { q: 'IVE', country: 'us', region: 'ASIA' },
      { q: 'SEVENTEEN', country: 'us', region: 'ASIA' },
      { q: 'BLACKPINK', country: 'us', region: 'ASIA' },
    ],
    ytmQuery: 'K-Pop Top Hits',
    ytmGl: 'KR',
  },
  'jpop-anime': {
    queries: [
      { q: 'YOASOBI', country: 'jp', region: 'ASIA' },
      { q: 'Kenshi Yonezu', country: 'jp', region: 'ASIA' },
      { q: 'Fujii Kaze', country: 'jp', region: 'ASIA' },
      { q: 'Ado', country: 'jp', region: 'ASIA' },
      { q: 'Official HIGE DANdism', country: 'jp', region: 'ASIA' },
    ],
    ytmQuery: 'J-Pop Anime Hits',
    ytmGl: 'JP',
  },
  mandopop: {
    queries: [
      { q: 'Jay Chou', country: 'tw', region: 'ASIA' },
      { q: 'Eric Chou', country: 'tw', region: 'ASIA' },
      { q: 'JJ Lin', country: 'tw', region: 'ASIA' },
      { q: 'Mayday', country: 'tw', region: 'ASIA' },
    ],
    ytmQuery: 'Mandopop Hits',
    ytmGl: 'US',
  },
  'global-pop': {
    queries: [
      { q: 'Taylor Swift', country: 'us', region: 'GLOBAL' },
      { q: 'Sabrina Carpenter', country: 'us', region: 'GLOBAL' },
      { q: 'Billie Eilish', country: 'us', region: 'GLOBAL' },
      { q: 'Bruno Mars', country: 'us', region: 'GLOBAL' },
      { q: 'The Weeknd', country: 'us', region: 'GLOBAL' },
    ],
    ytmQuery: 'Global Pop Hits',
    ytmGl: 'US',
  },
  'rnb-soul': {
    queries: [
      { q: 'NIKI', country: 'us', region: 'GLOBAL' },
      { q: 'SZA', country: 'us', region: 'GLOBAL' },
      { q: 'Daniel Caesar', country: 'us', region: 'GLOBAL' },
      { q: 'Frank Ocean', country: 'us', region: 'GLOBAL' },
    ],
    ytmQuery: 'R&B Soul Essentials',
    ytmGl: 'US',
  },
  hiphop: {
    queries: [
      { q: 'Kendrick Lamar', country: 'us', region: 'GLOBAL' },
      { q: 'Drake', country: 'us', region: 'GLOBAL' },
      { q: 'Rich Brian', country: 'us', region: 'GLOBAL' },
      { q: 'Travis Scott', country: 'us', region: 'GLOBAL' },
    ],
    ytmQuery: 'Hip-Hop Essentials',
    ytmGl: 'US',
  },
  'lofi-chill': {
    queries: [
      { q: 'keshi', country: 'us', region: 'ASIA' },
      { q: 'joji', country: 'us', region: 'ASIA' },
      { q: 'wave to earth', country: 'us', region: 'ASIA' },
      { q: 'Nujabes', country: 'us', region: 'ASIA' },
    ],
    ytmQuery: 'Lofi Chill Beats',
    ytmGl: 'US',
  },
};

export async function getGenreTracks(genreId: string): Promise<Track[]> {
  const cfg = GENRE_QUERIES[genreId];
  if (!cfg) {
    return (await getDiscoverCatalog('all')).indonesiaTop;
  }

  return withCache(`genre:${genreId}`, 15 * 60 * 1000, async () => {
    const settled = await Promise.allSettled([
      ...cfg.queries.map((q) => scrapeItunesSearch(q.q, q.country, q.region, 7)),
      scrapeYTMusicSearch(cfg.ytmQuery, cfg.ytmGl, cfg.queries[0].region),
    ]);

    const lists: Track[][] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value.length > 0) {
        lists.push(r.value);
      }
    }
    return deduplicateTracks(interleaveLists(lists)).slice(0, 30);
  });
}

export async function searchCatalog(query: string): Promise<SearchPayload> {
  const clean = query.trim();
  if (!clean) {
    return { query: '', tracks: [], artists: [], albums: [] };
  }

  return withCache(`search_v2:${clean.toLowerCase()}`, 8 * 60 * 1000, async () => {
    // Support direct Spotify Track / Album / Playlist links & URIs
    const spTarget = parseSpotifyUrlOrUri(clean);
    if (spTarget) {
      try {
        const sp = await scrapeSpotifyEmbed(spTarget.kind, spTarget.id, 'GLOBAL', true);
        if (sp.tracks.length > 0) {
          const artistMap = new Map<string, ArtistSummary>();
          const albumMap = new Map<string, AlbumSummary>();
          for (const t of sp.tracks) {
            const artistName = t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
            const aKey = normalizeText(artistName);
            if (aKey && !artistMap.has(aKey) && t.artwork) {
              artistMap.set(aKey, {
                id: `artist-${encodeURIComponent(artistName)}`,
                name: artistName,
                artwork: t.artwork,
                genre: t.genre,
                region: t.region,
              });
            }
          }
          if (spTarget.kind === 'album' && sp.artwork) {
            albumMap.set(`sp-${spTarget.id}`, {
              id: `album-${encodeURIComponent(sp.entityTitle)}-${encodeURIComponent(sp.entitySubtitle)}`,
              title: sp.entityTitle,
              artist: sp.entitySubtitle || sp.tracks[0]?.artist || 'Various Artists',
              artwork: sp.artwork,
            });
          }
          return {
            query: clean,
            tracks: sp.tracks,
            artists: Array.from(artistMap.values()).slice(0, 8),
            albums: Array.from(albumMap.values()).slice(0, 8),
          };
        }
      } catch {
        // Fall through to standard catalog search if embed fails
      }
    }

    const [ytmId, itunesId, itunesUs, deezer, sc] = await Promise.allSettled([
      scrapeYTMusicSearch(clean, 'ID', 'GLOBAL'),
      scrapeItunesSearch(clean, 'id', 'ID', 15),
      scrapeItunesSearch(clean, 'us', 'GLOBAL', 12),
      scrapeDeezerSearch(clean, 'GLOBAL', 12),
      scrapeSoundCloudTracks(clean, 'GLOBAL', 8),
    ]);

    const grab = (r: PromiseSettledResult<Track[]>) => (r.status === 'fulfilled' ? r.value : []);

    // Prioritize crisp catalog metadata (iTunes + Deezer + YTMusic) and include SoundCloud indie/remixes
    const merged = deduplicateTracks([
      ...grab(itunesId),
      ...grab(deezer),
      ...grab(ytmId),
      ...grab(itunesUs),
      ...grab(sc),
    ]).slice(0, 40);

    const artistMap = new Map<string, ArtistSummary>();
    const albumMap = new Map<string, AlbumSummary>();

    for (const t of merged) {
      if (t.source !== 'soundcloud') {
        const artistName = t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
        const aKey = normalizeText(artistName);
        if (aKey && !artistMap.has(aKey) && t.artwork) {
          artistMap.set(aKey, {
            id: `artist-${encodeURIComponent(artistName)}`,
            name: artistName,
            artwork: t.artwork,
            genre: t.genre,
            region: t.region,
          });
        }
      }

      const artistName = t.artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || t.artist;
      const aKey = normalizeText(artistName);
      if (t.album && t.album !== 'Single' && t.album !== 'SoundCloud' && t.album !== 'Top Charts') {
        const albKey = `${normalizeText(t.album)}::${aKey}`;
        if (!albumMap.has(albKey) && t.artwork) {
          albumMap.set(albKey, {
            id: `album-${encodeURIComponent(t.album)}-${encodeURIComponent(artistName)}`,
            title: t.album,
            artist: artistName,
            artwork: t.artwork,
            releaseYear: t.releaseYear,
          });
        }
      }
    }

    return {
      query: clean,
      tracks: merged,
      artists: Array.from(artistMap.values()).slice(0, 8),
      albums: Array.from(albumMap.values()).slice(0, 8),
    };
  });
}

export async function resolveBestTrackForQuery(
  query: string,
  expectedTitle?: string,
  expectedArtist?: string,
): Promise<{ best: Track | null; candidates: Track[] }> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return { best: null, candidates: [] };

  const res = await searchCatalog(cleanQuery);
  const candidates = res.tracks ?? [];
  if (candidates.length === 0) return { best: null, candidates: [] };

  const refTitle = normalizeText(expectedTitle || cleanQuery);
  const refArtist = normalizeText(expectedArtist || '');
  const queryNorm = normalizeText(cleanQuery);
  const queryTokens = queryNorm.split(' ').filter((w) => w.length >= 2);

  const scored = candidates
    .map((track, idx) => {
      let score = Math.max(0, 30 - idx * 2);
      const tTitle = normalizeText(track.title);
      const tArtist = normalizeText(track.artist);
      const combined = `${tTitle} ${tArtist}`;

      if (expectedTitle && tTitle === refTitle) score += 80;
      else if (expectedTitle && (tTitle.includes(refTitle) || refTitle.includes(tTitle))) score += 40;

      if (expectedArtist && (tArtist === refArtist || tArtist.includes(refArtist) || refArtist.includes(tArtist))) {
        score += 65;
      }

      let matchedQueryTokens = 0;
      for (const tok of queryTokens) {
        if (combined.includes(tok)) matchedQueryTokens += 1;
      }
      if (queryTokens.length > 0) {
        score += Math.round((matchedQueryTokens / queryTokens.length) * 60);
      }

      if (track.source === 'itunes' || track.source === 'deezer' || track.source === 'ytmusic') {
        score += 20;
      }
      if (track.artwork) score += 10;
      if (track.durationSec > 45) score += 10;
      if (
        hasUnwantedVersionMarker(
          track.title,
          track.artist,
          '',
          expectedTitle || cleanQuery,
          expectedArtist || cleanQuery,
        )
      ) {
        score -= 90;
      }

      return { track, score };
    })
    .sort((a, b) => b.score - a.score);

  return {
    best: scored[0]?.track || candidates[0] || null,
    candidates: scored.map((s) => s.track).slice(0, 6),
  };
}

interface YtmArtistProfileData {
  name?: string;
  avatarArtwork?: string;
  bannerArtwork?: string;
  bio?: string;
  monthlyListenersText?: string;
  subscribersText?: string;
  playCountByTitle: Map<string, string>;
  topTracks: Track[];
  albums: AlbumSummary[];
  singles: AlbumSummary[];
  videos: ArtistVideoItem[];
  relatedArtists: ArtistRelatedItem[];
}

function parseAudienceMetric(text: string): number {
  const m = text.match(/([\d.]+)\s*([KMB])?/i);
  if (!m) return 0;
  const base = Number(m[1]) || 0;
  const suffix = (m[2] || '').toUpperCase();
  if (suffix === 'B') return base * 1_000_000_000;
  if (suffix === 'M') return base * 1_000_000;
  if (suffix === 'K') return base * 1_000;
  return base;
}

async function scrapeYTMusicArtistProfile(artistName: string): Promise<YtmArtistProfileData | null> {
  return withCache(`ytm_artist_profile_v2:${artistName.toLowerCase()}`, 20 * 60 * 1000, async () => {
    const searchRes = await fetchJson<unknown>(
      'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20250219.01.00',
              hl: 'en',
              gl: 'ID',
            },
          },
          query: artistName,
          params: 'EgWKAQIgAWoMEAMQBBAJEAoQBRAV',
        }),
      },
      7000,
    );

    const renderers: Record<string, unknown>[] = [];
    collectYtmRenderers(searchRes, renderers);

    const targetNorm = normalizeText(artistName);
    const targetWords = targetNorm.split(' ').filter(Boolean);

    interface YtmArtistCandidate {
      browseId: string;
      name: string;
      avatarArtwork: string;
      score: number;
    }

    const candidates: YtmArtistCandidate[] = [];
    const targetRawLower = artistName.trim().toLowerCase();
    for (let idx = 0; idx < renderers.length; idx++) {
      const r = renderers[idx];
      const flexCols =
        (r.flexColumns as Array<{ musicResponsiveListItemFlexColumnRenderer?: { text?: unknown } }>) ??
        [];
      const candidateName = extractTextRuns(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const subtitle = extractTextRuns(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
      const navId = (
        r.navigationEndpoint as { browseEndpoint?: { browseId?: string } } | undefined
      )?.browseEndpoint?.browseId;

      if (!navId || !navId.startsWith('UC') || !candidateName) continue;
      if (/\b(song|video|album|playlist|podcast)\b/i.test(subtitle) && !/\bartist\b/i.test(subtitle)) {
        continue;
      }

      const candNorm = normalizeText(candidateName);
      if (!candNorm) continue;

      const candWords = candNorm.split(' ').filter(Boolean);
      const isExactRaw = candidateName.trim().toLowerCase() === targetRawLower;
      const isExact = candNorm === targetNorm;
      const isWholeWordSuperset =
        targetWords.length > 0 &&
        targetWords.every((w) => candWords.includes(w)) &&
        candWords.length <= targetWords.length + 2;
      const isTargetSuperset =
        candWords.length > 0 &&
        candWords.every((w) => targetWords.includes(w)) &&
        targetWords.length <= candWords.length + 2;

      if (!isExact && !isWholeWordSuperset && !isTargetSuperset) continue;

      let score = isExactRaw ? 12500 : isExact ? 10000 : isWholeWordSuperset ? 2600 : 2200;
      const audience = parseAudienceMetric(subtitle);
      if (audience > 0) {
        score += Math.round(Math.log10(audience + 1) * 350);
      }
      if (/monthly audience/i.test(subtitle)) {
        score += 120;
      }
      score += Math.max(0, 160 - idx * 25);

      const thumbs = (
        r.thumbnail as {
          musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
        }
      )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      const rawAvatar = thumbs?.[thumbs.length - 1]?.url || '';
      const avatarArtwork = rawAvatar
        ? rawAvatar.replace(/=w\d+-h\d+[^=]*/, '=w544-h544-p-l90-rj')
        : '';

      candidates.push({ browseId: navId, name: candidateName, avatarArtwork, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best?.browseId) return null;

    const browseId = best.browseId;
    const browseRes = await fetchJson<Record<string, unknown>>(
      'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://music.youtube.com',
          Referer: 'https://music.youtube.com/',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20250219.01.00',
              hl: 'en',
              gl: 'ID',
            },
          },
          browseId,
        }),
      },
      7500,
    );

    const headerWrapper = browseRes.header as
      | {
          musicImmersiveHeaderRenderer?: Record<string, unknown>;
          musicVisualHeaderRenderer?: Record<string, unknown>;
        }
      | undefined;
    const header =
      headerWrapper?.musicImmersiveHeaderRenderer || headerWrapper?.musicVisualHeaderRenderer;

    const resolvedName = extractTextRuns(header?.title) || best.name || artistName;
    const rawMonthly = extractTextRuns(header?.monthlyListenerCount);
    const monthlyListenersText = rawMonthly
      ? rawMonthly.replace(/\s*monthly audience/i, '').trim()
      : undefined;
    const subscribersText =
      extractTextRuns(
        (
          header?.subscriptionButton as
            | { subscribeButtonRenderer?: { subscriberCountText?: unknown } }
            | undefined
        )?.subscribeButtonRenderer?.subscriberCountText,
      ) || undefined;
    const bio = extractTextRuns(header?.description) || undefined;

    const headerThumbs = (
      header?.thumbnail as {
        musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
      }
    )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
    const bannerArtwork = headerThumbs?.[headerThumbs.length - 1]?.url || '';

    const sections =
      (
        browseRes.contents as {
          singleColumnBrowseResultsRenderer?: {
            tabs?: Array<{
              tabRenderer?: {
                content?: {
                  sectionListRenderer?: { contents?: Array<Record<string, unknown>> };
                };
              };
            }>;
          };
        }
      )?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer
        ?.contents ?? [];

    const playCountByTitle = new Map<string, string>();
    const topTracks: Track[] = [];
    const albums: AlbumSummary[] = [];
    const singles: AlbumSummary[] = [];
    const videos: ArtistVideoItem[] = [];
    const relatedArtists: ArtistRelatedItem[] = [];

    for (const sec of sections) {
      if (sec.musicShelfRenderer) {
        const shelf = sec.musicShelfRenderer as { contents?: Array<Record<string, unknown>> };
        for (const entry of shelf.contents ?? []) {
          const r = entry.musicResponsiveListItemRenderer as Record<string, unknown> | undefined;
          if (!r) continue;
          const videoId = (r.playlistItemData as { videoId?: string } | undefined)?.videoId;
          const flexCols =
            (r.flexColumns as Array<{
              musicResponsiveListItemFlexColumnRenderer?: { text?: unknown };
            }>) ?? [];
          const title = extractTextRuns(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text);
          const col1 = extractTextRuns(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text);
          const col2 = extractTextRuns(flexCols[2]?.musicResponsiveListItemFlexColumnRenderer?.text);
          const col3 = extractTextRuns(flexCols[3]?.musicResponsiveListItemFlexColumnRenderer?.text);

          const playsCandidate = [col1, col2, col3].find((c) => /\bplays?\b/i.test(c));
          const playCountText = playsCandidate?.trim();
          const albumCandidate =
            col3 && !/\bplays?\b/i.test(col3)
              ? col3
              : col2 && !/\bplays?\b/i.test(col2)
                ? col2
                : 'Single';

          if (title && playCountText) {
            playCountByTitle.set(normalizeText(title), playCountText);
          }

          const thumbs = (
            r.thumbnail as {
              musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
            }
          )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
          const art = (thumbs?.[thumbs.length - 1]?.url || '').replace(
            /=w\d+-h\d+[^=]*/,
            '=w544-h544-l90-rj',
          );

          if (title && videoId) {
            topTracks.push({
              id: `ytm-${videoId}`,
              title,
              artist: col1 && !/\bplays?\b/i.test(col1) ? col1 : resolvedName,
              album: albumCandidate,
              durationSec: 0,
              artwork: art,
              region: inferRegion(resolvedName, '', 'GLOBAL'),
              genre: 'Music',
              source: 'ytmusic',
              playCountText,
            });
          }
        }
      }

      if (sec.musicCarouselShelfRenderer) {
        const carousel = sec.musicCarouselShelfRenderer as {
          header?: { musicCarouselShelfBasicHeaderRenderer?: { title?: unknown } };
          contents?: Array<{ musicTwoRowItemRenderer?: Record<string, unknown> }>;
        };
        const shelfTitle = extractTextRuns(
          carousel.header?.musicCarouselShelfBasicHeaderRenderer?.title,
        ).toLowerCase();

        for (const item of carousel.contents ?? []) {
          const card = item.musicTwoRowItemRenderer;
          if (!card) continue;
          const cardTitle = extractTextRuns(card.title);
          const cardSub = extractTextRuns(card.subtitle);
          const thumbs = (
            card.thumbnailRenderer as {
              musicThumbnailRenderer?: { thumbnail?: { thumbnails?: Array<{ url?: string }> } };
            }
          )?.musicThumbnailRenderer?.thumbnail?.thumbnails;
          const cardArt = (thumbs?.[thumbs.length - 1]?.url || '').replace(
            /=w\d+-h\d+[^=]*/,
            '=w544-h544-l90-rj',
          );
          const navBrowseId = (
            card.navigationEndpoint as { browseEndpoint?: { browseId?: string } } | undefined
          )?.browseEndpoint?.browseId;

          if (!cardTitle) continue;

          if (shelfTitle === 'albums') {
            albums.push({
              id: `ytm-alb-${encodeURIComponent(navBrowseId || cardTitle)}`,
              title: cardTitle,
              artist: resolvedName,
              artwork: cardArt,
              releaseYear: cardSub.match(/\b(19|20)\d{2}\b/)?.[0],
              releaseType: 'Album',
            });
          } else if (shelfTitle.includes('single')) {
            singles.push({
              id: `ytm-sgl-${encodeURIComponent(navBrowseId || cardTitle)}`,
              title: cardTitle,
              artist: resolvedName,
              artwork: cardArt,
              releaseYear: cardSub.match(/\b(19|20)\d{2}\b/)?.[0],
              releaseType: cardSub.toLowerCase().includes('ep') ? 'EP' : 'Single',
            });
          } else if (shelfTitle.includes('video') || shelfTitle.includes('live')) {
            const vidId = (
              card.navigationEndpoint as { watchEndpoint?: { videoId?: string } } | undefined
            )?.watchEndpoint?.videoId;
            videos.push({
              id: `ytm-vid-${vidId || encodeURIComponent(cardTitle)}`,
              title: cardTitle,
              subtitle: cardSub,
              thumbnail: thumbs?.[thumbs.length - 1]?.url || cardArt,
            });
          } else if (shelfTitle.includes('fans might also like') || shelfTitle.includes('similar')) {
            relatedArtists.push({
              id: `rel-${encodeURIComponent(navBrowseId || cardTitle)}`,
              name: cardTitle,
              artwork: cardArt,
              monthlyListenersText: cardSub
                ? cardSub.replace(/\s*monthly audience/i, '').trim()
                : undefined,
            });
          }
        }
      }
    }

    return {
      name: resolvedName,
      avatarArtwork: best.avatarArtwork || undefined,
      bannerArtwork,
      bio,
      monthlyListenersText,
      subscribersText,
      playCountByTitle,
      topTracks,
      albums,
      singles,
      videos,
      relatedArtists,
    };
  });
}

function trackMatchesArtist(
  trackArtist: string,
  targetArtist: string,
  resolvedAlias?: string,
): boolean {
  const targetNorm = normalizeText(targetArtist);
  const aliasNorm = resolvedAlias ? normalizeText(resolvedAlias) : '';
  const collaborators = splitArtistNames(trackArtist);
  if (collaborators.some((c) => c === targetNorm || (aliasNorm && c === aliasNorm))) {
    return true;
  }
  // Allow classic group name suffix variants like "Dewa" <-> "Dewa 19"
  const fullTrackArtistNorm = normalizeText(trackArtist);
  if (targetNorm.length >= 4 && fullTrackArtistNorm === targetNorm) return true;
  if (aliasNorm.length >= 4 && fullTrackArtistNorm === aliasNorm) return true;
  return false;
}

async function scrapeDeezerArtistStats(
  artistName: string,
  expectedTrackTitles: string[] = [],
): Promise<{ nbFan?: number; nbAlbum?: number; picture?: string } | null> {
  const titleKey = expectedTrackTitles
    .slice(0, 4)
    .map((t) => normalizeText(t))
    .filter(Boolean)
    .join('|');
  return withCache(`deezer_artist_v2:${artistName.toLowerCase()}:${titleKey}`, 20 * 60 * 1000, async () => {
    const data = await fetchJson<{
      data?: Array<{
        id?: number;
        name?: string;
        nb_fan?: number;
        nb_album?: number;
        picture_xl?: string;
        picture_big?: string;
      }>;
    }>(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=10`, undefined, 6000);

    const targetNorm = normalizeText(artistName);
    const list = data.data ?? [];
    const exactMatches = list
      .filter((a) => normalizeText(a.name || '') === targetNorm && Boolean(a.id))
      .sort((a, b) => {
        const albumDelta = (b.nb_album ? 1 : 0) - (a.nb_album ? 1 : 0);
        if (albumDelta !== 0) return albumDelta;
        return (b.nb_fan || 0) - (a.nb_fan || 0);
      });

    if (exactMatches.length === 0) return null;

    const expectedList = expectedTrackTitles.map((t) => normalizeText(t)).filter(Boolean);
    const expectedWordsList = expectedList.map((t) => ({
      full: t,
      words: t.split(' ').filter((w) => w.length >= 3),
    }));

    for (const cand of exactMatches.slice(0, 3)) {
      if (!cand.id) continue;
      try {
        const top = await fetchJson<{ data?: Array<{ title?: string }> }>(
          `https://api.deezer.com/artist/${cand.id}/top?limit=10`,
          undefined,
          4500,
        );
        const topTitles = (top.data ?? []).map((t) => normalizeText(t.title || '')).filter(Boolean);
        if (expectedList.length > 0) {
          const overlaps = topTitles.some((dzTitle) => {
            if (expectedList.includes(dzTitle)) return true;
            const dzWords = dzTitle.split(' ').filter((w) => w.length >= 3);
            return expectedWordsList.some(
              ({ full, words }) =>
                (words.length > 0 && words.every((w) => dzTitle.includes(w))) ||
                (dzWords.length > 0 && dzWords.every((w) => full.includes(w))),
            );
          });
          if (!overlaps) continue;
        } else if ((cand.nb_album || 0) === 0 || topTitles.length === 0) {
          continue;
        }

        return {
          nbFan: cand.nb_fan,
          nbAlbum: cand.nb_album,
          picture: cand.picture_xl || cand.picture_big,
        };
      } catch {
        // Try next homonym candidate
      }
    }

    return null;
  });
}

export async function getArtistDetail(artistName: string): Promise<ArtistDetailPayload> {
  const clean = artistName.trim();
  return withCache(`artist_v4:${clean.toLowerCase()}`, 15 * 60 * 1000, async () => {
    const [itunesId, itunesUs, deezer, ytm, ytmProfileRes] = await Promise.allSettled([
      scrapeItunesSearch(clean, 'id', 'ID', 20),
      scrapeItunesSearch(clean, 'us', 'GLOBAL', 15),
      scrapeDeezerSearch(clean, 'GLOBAL', 15),
      scrapeYTMusicSearch(clean, 'ID', 'GLOBAL'),
      scrapeYTMusicArtistProfile(clean),
    ]);

    const grab = (r: PromiseSettledResult<Track[]>) => (r.status === 'fulfilled' ? r.value : []);
    const ytmProfile = ytmProfileRes.status === 'fulfilled' ? ytmProfileRes.value : null;

    const allRaw = deduplicateTracks([
      ...(ytmProfile?.topTracks ?? []),
      ...grab(itunesId),
      ...grab(deezer),
      ...grab(itunesUs),
      ...grab(ytm),
    ]);

    const targetNorm = normalizeText(clean);
    const aliasNorm = ytmProfile?.name ? normalizeText(ytmProfile.name) : '';
    const matching = allRaw.filter((t) =>
      trackMatchesArtist(t.artist, clean, ytmProfile?.name),
    );
    const nonSpamMatching = matching.filter((t) => {
      const collabs = splitArtistNames(t.artist);
      const isPrimary = collabs[0] === targetNorm || (aliasNorm && collabs[0] === aliasNorm);
      return isPrimary || collabs.length <= 3;
    });
    const cleanMatching = nonSpamMatching.length >= 3 ? nonSpamMatching : matching;
    cleanMatching.sort((a, b) => {
      const aCollabs = splitArtistNames(a.artist);
      const bCollabs = splitArtistNames(b.artist);
      const aScore =
        (a.source === 'ytmusic' && a.playCountText ? 4 : 0) +
        (aCollabs[0] === targetNorm || (aliasNorm && aCollabs[0] === aliasNorm) ? 2 : 0) +
        (aCollabs.length <= 2 ? 1 : 0);
      const bScore =
        (b.source === 'ytmusic' && b.playCountText ? 4 : 0) +
        (bCollabs[0] === targetNorm || (aliasNorm && bCollabs[0] === aliasNorm) ? 2 : 0) +
        (bCollabs.length <= 2 ? 1 : 0);
      return bScore - aScore;
    });

    const baseTracks = (
      cleanMatching.length >= 1
        ? cleanMatching
        : (ytmProfile?.topTracks?.length ?? 0) > 0
          ? ytmProfile!.topTracks
          : allRaw
    ).slice(0, 25);

    // Cross-verify Deezer artist profile against confirmed track titles so homonym artists
    // (e.g. Danish "Noah" vs Indonesian "NOAH", or fake "Peterpan"/"Mayday") never hijack the photo
    const expectedTrackTitles = baseTracks.slice(0, 12).map((t) => t.title);
    const dzStats = await scrapeDeezerArtistStats(
      ytmProfile?.name || clean,
      expectedTrackTitles,
    ).catch(() => null);

    // Attach scraped real play counts
    const topTracks = baseTracks.map((t) => {
      if (!t.playCountText && ytmProfile?.playCountByTitle) {
        const matchedPlays = ytmProfile.playCountByTitle.get(normalizeText(t.title));
        if (matchedPlays) {
          return { ...t, playCountText: matchedPlays };
        }
      }
      return t;
    });

    const albumMap = new Map<string, AlbumSummary>();
    for (const alb of ytmProfile?.albums ?? []) {
      const key = normalizeText(alb.title);
      if (key && !albumMap.has(key)) {
        albumMap.set(key, alb);
      }
    }
    for (const t of topTracks) {
      if (!t.album || t.album === 'Single' || t.album === 'SoundCloud') continue;
      const key = normalizeText(t.album);
      if (!albumMap.has(key) && t.artwork) {
        albumMap.set(key, {
          id: `album-${encodeURIComponent(t.album)}-${encodeURIComponent(clean)}`,
          title: t.album,
          artist: clean,
          artwork: t.artwork,
          releaseYear: t.releaseYear,
          releaseType: 'Album',
          collectionId: t.collectionId,
        });
      }
    }

    const albumsList = Array.from(albumMap.values()).slice(0, 14);
    const singlesList = (ytmProfile?.singles ?? []).slice(0, 12);

    return {
      name: ytmProfile?.name || clean,
      artwork:
        dzStats?.picture ||
        ytmProfile?.avatarArtwork ||
        ytmProfile?.bannerArtwork ||
        topTracks[0]?.artwork ||
        '',
      bannerArtwork:
        ytmProfile?.bannerArtwork ||
        dzStats?.picture ||
        ytmProfile?.avatarArtwork ||
        topTracks[0]?.artwork ||
        '',
      genre: topTracks[0]?.genre || 'Music',
      region: inferRegion(clean, topTracks[0]?.genre || '', 'GLOBAL'),
      verified: Boolean(ytmProfile?.monthlyListenersText || (dzStats?.nbFan && dzStats.nbFan > 100)),
      bio: ytmProfile?.bio,
      monthlyListenersText: ytmProfile?.monthlyListenersText,
      subscribersText: ytmProfile?.subscribersText,
      fansCount: dzStats?.nbFan,
      totalAlbumsCount:
        dzStats?.nbAlbum || albumsList.length + singlesList.length || undefined,
      topTracks,
      albums: albumsList,
      singles: singlesList,
      videos: (ytmProfile?.videos ?? []).slice(0, 10),
      relatedArtists: (ytmProfile?.relatedArtists ?? []).slice(0, 10),
    };
  });
}

export async function getAlbumDetail(title: string, artist: string): Promise<AlbumDetailPayload> {
  const query = `${artist} ${title}`.trim();
  return withCache(`album_v2:${query.toLowerCase()}`, 15 * 60 * 1000, async () => {
    // 1. Try finding the exact iTunes collection for ordered tracklist + record label
    let collectionMeta: {
      collectionId?: number;
      copyright?: string;
      releaseDate?: string;
      primaryGenreName?: string;
      artworkUrl100?: string;
      trackCount?: number;
    } | null = null;
    let lookupTracks: Track[] = [];

    try {
      const albSearch = await fetchJson<ItunesSearchResult>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=5`,
        undefined,
        6000,
      );
      const titleNorm = normalizeText(title);
      const albHit =
        (albSearch.results ?? []).find((a) => normalizeText(a.collectionName || '') === titleNorm) ||
        (albSearch.results ?? [])[0];
      if (albHit?.collectionId) {
        collectionMeta = albHit;
        const lookup = await fetchJson<ItunesSearchResult>(
          `https://itunes.apple.com/lookup?id=${albHit.collectionId}&entity=song`,
          undefined,
          6500,
        );
        const rows = lookup.results ?? [];
        const colRow = rows.find((r) => r.wrapperType === 'collection');
        if (colRow) {
          collectionMeta = { ...collectionMeta, ...colRow };
        }
        lookupTracks = rows
          .filter((r) => r.wrapperType === 'track' && r.trackId && r.trackName)
          .sort((a, b) => (a.trackNumber || 0) - (b.trackNumber || 0))
          .map((r) => ({
            id: `itunes-${r.trackId}`,
            title: r.trackName!,
            artist: r.artistName || artist,
            album: r.collectionName || title,
            durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
            artwork: upscaleItunesArt(r.artworkUrl100 || collectionMeta?.artworkUrl100),
            region: inferRegion(r.artistName || artist, r.primaryGenreName || '', 'GLOBAL'),
            genre: r.primaryGenreName || collectionMeta?.primaryGenreName || 'Music',
            source: 'itunes' as const,
            previewUrl: r.previewUrl,
            releaseYear: r.releaseDate?.slice(0, 4),
            explicit: r.trackExplicitness === 'explicit',
            trackNumber: r.trackNumber,
            collectionId: r.collectionId,
          }));
      }
    } catch {
      // Fallback to multi-source track search
    }

    let tracks = lookupTracks;
    if (tracks.length === 0) {
      const [itunesId, itunesUs, deezer] = await Promise.allSettled([
        scrapeItunesSearch(query, 'id', 'ID', 20),
        scrapeItunesSearch(query, 'us', 'GLOBAL', 20),
        scrapeDeezerSearch(query, 'GLOBAL', 15),
      ]);
      const grab = (r: PromiseSettledResult<Track[]>) => (r.status === 'fulfilled' ? r.value : []);
      const all = deduplicateTracks([...grab(itunesId), ...grab(itunesUs), ...grab(deezer)]);
      const titleNorm = normalizeText(title);
      const filtered = all.filter(
        (t) =>
          normalizeText(t.album).includes(titleNorm) || titleNorm.includes(normalizeText(t.album)),
      );
      tracks = (filtered.length >= 2 ? filtered : all).slice(0, 20);
    }

    const totalDurationSec = tracks.reduce((acc, t) => acc + (t.durationSec || 0), 0);
    const releaseDate = collectionMeta?.releaseDate?.slice(0, 10);

    return {
      title,
      artist,
      artwork: upscaleItunesArt(collectionMeta?.artworkUrl100) || tracks[0]?.artwork || '',
      releaseYear: releaseDate?.slice(0, 4) || tracks[0]?.releaseYear,
      releaseDate,
      genre: collectionMeta?.primaryGenreName || tracks[0]?.genre,
      recordLabel: collectionMeta?.copyright,
      trackCount: collectionMeta?.trackCount || tracks.length,
      totalDurationSec,
      tracks,
    };
  });
}

function parseLrcLines(lrc: string): SyncedLyricLine[] {
  const lines: SyncedLyricLine[] = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;
  for (const rawLine of lrc.split('\n')) {
    const m = rawLine.match(regex);
    if (!m) continue;
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
    const text = m[4].trim();
    if (text) {
      lines.push({ timeSec: min * 60 + sec + frac, text });
    }
  }
  return lines;
}

interface LrclibItem {
  trackName?: string;
  artistName?: string;
  duration?: number;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export async function getTrackLyrics(params: {
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
}): Promise<LyricsPayload> {
  const { title, artist, album, durationSec } = params;
  const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
  const cleanTitle = title
    .replace(/\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+-\s+(remastered|live|acoustic|single|radio edit|version).*$/i, '')
    .trim();

  return withCache(`lyrics:${normalizeText(cleanTitle)}:${normalizeText(cleanArtist)}`, 60 * 60 * 1000, async () => {
    try {
      const qs = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      if (album && album !== 'Single' && album !== 'Top Charts') qs.set('album_name', album);
      if (durationSec && durationSec > 0) qs.set('duration', String(durationSec));

      const data = await fetchJson<LrclibItem>(`https://lrclib.net/api/get?${qs.toString()}`, undefined, 6000);

      if (data.syncedLyrics) {
        const lines = parseLrcLines(data.syncedLyrics);
        if (lines.length > 0) {
          return {
            found: true,
            synced: true,
            lines,
            plainText: data.plainLyrics || lines.map((l) => l.text).join('\n'),
            sourceName: 'Audixify Lyrics',
          };
        }
      }
      if (data.plainLyrics) {
        return {
          found: true,
          synced: false,
          lines: [],
          plainText: data.plainLyrics,
          sourceName: 'Audixify Lyrics',
        };
      }
    } catch {
      // Fallback to LRCLIB search with smart scoring
    }

    try {
      const results = await fetchJson<LrclibItem[]>(
        `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`)}`,
        undefined,
        6000,
      );

      const targetTitleNorm = normalizeText(cleanTitle);
      const targetArtistNorm = normalizeText(cleanArtist);

      const scored = results
        .filter((r) => r.syncedLyrics || r.plainLyrics)
        .map((r) => {
          let score = 0;
          const rTitle = normalizeText(r.trackName || '');
          const rArtist = normalizeText(r.artistName || '');
          if (rTitle === targetTitleNorm) score += 45;
          else if (rTitle.includes(targetTitleNorm) || targetTitleNorm.includes(rTitle)) score += 20;
          if (rArtist.includes(targetArtistNorm) || targetArtistNorm.includes(rArtist)) score += 35;
          if (r.syncedLyrics) score += 25;
          if (durationSec && r.duration) {
            const diff = Math.abs(r.duration - durationSec);
            if (diff <= 4) score += 30;
            else if (diff <= 12) score += 15;
            else if (diff > 45) score -= 25;
          }
          if (/\blive\b|\bkaraoke\b|\bcover\b/i.test(r.trackName || '')) score -= 40;
          return { r, score };
        })
        .sort((a, b) => b.score - a.score);

      const best = scored[0]?.score > 20 ? scored[0].r : undefined;
      if (best?.syncedLyrics) {
        const lines = parseLrcLines(best.syncedLyrics);
        if (lines.length > 0) {
          return {
            found: true,
            synced: true,
            lines,
            plainText: best.plainLyrics || lines.map((l) => l.text).join('\n'),
            sourceName: 'Audixify Lyrics',
          };
        }
      }
      if (best?.plainLyrics) {
        return {
          found: true,
          synced: false,
          lines: [],
          plainText: best.plainLyrics,
          sourceName: 'Audixify Lyrics',
        };
      }
    } catch {
      // Not found
    }

    return {
      found: false,
      synced: false,
      lines: [],
      plainText: '',
    };
  });
}

// ============================================================================
// Direct Native Music Video Stream Scraper (HLS & MP4, zero 3P iframe UI)
// ============================================================================

interface DailymotionListItem {
  id: string;
  title?: string;
  duration?: number;
  thumbnail_720_url?: string;
  'owner.username'?: string;
}

interface DailymotionMetadata {
  duration?: number;
  qualities?: Record<string, Array<{ type?: string; url?: string }>>;
  thumbnails?: Record<string, string>;
}

const MV_PENALTY_KEYWORDS = [
  'cover',
  'karaoke',
  'guitar chord',
  'chords',
  'tutorial',
  'reaction',
  'remix',
  'berita',
  'news',
  'pemerintah',
  'wawancara',
  'interview',
  'teaser',
  'trailer',
  'shorts',
  'tiktok',
];

function scoreMvTitleMatch(
  candidateTitle: string,
  candidateOwner: string,
  targetTitle: string,
  targetArtist: string,
  durationSec = 0,
): number {
  const candNorm = normalizeText(candidateTitle);
  const ownerNorm = normalizeText(candidateOwner);
  const titleNorm = normalizeText(targetTitle);
  const artistNorm = normalizeText(targetArtist);

  if (!candNorm || !titleNorm || !artistNorm) return -1000;

  const artistTokens = artistNorm.split(' ').filter((w) => w.length >= 2);
  const titleTokens = titleNorm.split(' ').filter((w) => w.length >= 2);

  const artistMatched =
    artistTokens.length > 0 &&
    artistTokens.every((tok) => candNorm.includes(tok) || ownerNorm.includes(tok));
  const titleMatched =
    titleTokens.length > 0 && titleTokens.every((tok) => candNorm.includes(tok));

  // Require strong overlap on BOTH artist and title
  if (!artistMatched || !titleMatched) return -500;

  let score = 60;
  const rawLower = candidateTitle.toLowerCase();
  if (rawLower.includes('official') || rawLower.includes('music video')) score += 35;
  if (rawLower.includes('mv') || rawLower.includes('video klip')) score += 20;

  if (durationSec >= 90 && durationSec <= 540) score += 25;
  else if (durationSec > 0 && durationSec < 50) score -= 90;
  else if (durationSec > 720) score -= 70;

  for (const bad of MV_PENALTY_KEYWORDS) {
    if (rawLower.includes(bad) && !targetTitle.toLowerCase().includes(bad)) {
      score -= 45;
    }
  }
  if (rawLower.includes('lirik') || rawLower.includes('lyrics')) score -= 18;

  return score;
}

export async function getMusicVideo(title: string, artist: string): Promise<MusicVideoResult> {
  const cleanArtist = artist.split(/,|&|feat\.|ft\./i)[0]?.trim() || artist;
  const cleanTitle = title
    .replace(/\([^)]*\)/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+-\s+(remastered|live|acoustic|single|radio edit|version).*$/i, '')
    .trim();

  return withCache(`mv_native:${normalizeText(cleanTitle)}:${normalizeText(cleanArtist)}`, 20 * 60 * 1000, async () => {
    // 1. Direct HLS Music Video via Dailymotion metadata stream
    try {
      const dmData = await fetchJson<{ list?: DailymotionListItem[] }>(
        `https://api.dailymotion.com/videos?search=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`)}&fields=id,title,duration,thumbnail_720_url,owner.username&limit=12`,
        undefined,
        6500,
      );

      const candidates = (dmData.list ?? [])
        .map((item) => ({
          item,
          score: scoreMvTitleMatch(
            item.title || '',
            item['owner.username'] || '',
            cleanTitle,
            cleanArtist,
            item.duration || 0,
          ),
        }))
        .filter((x) => x.score >= 30)
        .sort((a, b) => b.score - a.score);

      for (const { item } of candidates.slice(0, 3)) {
        try {
          const meta = await fetchJson<DailymotionMetadata>(
            `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(item.id)}`,
            undefined,
            6500,
          );
          const autoStream = meta.qualities?.auto?.find(
            (q) => q.url && isValidExternalMediaUrl(q.url),
          )?.url;
          if (autoStream) {
            const rawMvTitle = (item.title || '').trim();
            const cleanMvTitle =
              rawMvTitle && !rawMvTitle.includes(' ') && rawMvTitle.includes('+')
                ? rawMvTitle.replace(/\+/g, ' ').trim()
                : rawMvTitle || `${cleanTitle} — ${cleanArtist}`;
            return {
              found: true,
              streamUrl: `/api/hls-proxy?url=${encodeURIComponent(autoStream)}`,
              streamType: 'hls',
              title: cleanMvTitle,
              thumbnail: item.thumbnail_720_url || meta.thumbnails?.['720'] || '',
              durationSec: meta.duration || item.duration || 0,
            };
          }
        } catch {
          // Try next candidate
        }
      }
    } catch {
      // Fall through to Apple Music Video MP4 catalog
    }

    // 2. Direct 1080p MP4/M4V Music Video via iTunes MusicVideo catalog
    try {
      const itData = await fetchJson<{
        results?: Array<{
          trackName?: string;
          artistName?: string;
          previewUrl?: string;
          artworkUrl100?: string;
          trackTimeMillis?: number;
        }>;
      }>(
        `https://itunes.apple.com/search?term=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`)}&entity=musicVideo&limit=6`,
        undefined,
        6500,
      );

      const match = (itData.results ?? []).find((r) => {
        if (!r.previewUrl || !isValidExternalMediaUrl(r.previewUrl)) return false;
        const rTitle = normalizeText(r.trackName || '');
        const rArtist = normalizeText(r.artistName || '');
        const tNorm = normalizeText(cleanTitle);
        const aNorm = normalizeText(cleanArtist);
        return (
          (rTitle === tNorm || rTitle.includes(tNorm) || tNorm.includes(rTitle)) &&
          (rArtist.includes(aNorm) || aNorm.includes(rArtist))
        );
      });

      if (match?.previewUrl) {
        return {
          found: true,
          streamUrl: `/api/audio-proxy?url=${encodeURIComponent(match.previewUrl)}`,
          streamType: 'mp4',
          title: match.trackName || cleanTitle,
          thumbnail: upscaleItunesArt(match.artworkUrl100),
          durationSec: match.trackTimeMillis ? Math.round(match.trackTimeMillis / 1000) : 0,
        };
      }
    } catch {
      // Not found
    }

    return {
      found: false,
      streamUrl: null,
      streamType: null,
      title: '',
      thumbnail: '',
    };
  });
}

export async function getReleaseRadar(artistNames: string[]): Promise<ReleaseRadarPayload> {
  const cleanArtists = Array.from(
    new Set(
      artistNames
        .map((a) => a.trim())
        .filter((a) => a.length >= 2 && a.length <= 80),
    ),
  ).slice(0, 10);

  if (cleanArtists.length === 0) {
    return {
      tracks: [],
      releases: [],
      artistsChecked: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  const cacheKey = `release_radar:${cleanArtists.map((a) => a.toLowerCase()).sort().join('|')}`;
  return withCache(cacheKey, 10 * 60 * 1000, async () => {
    const songResults = await Promise.allSettled(
      cleanArtists.map(async (artist) => {
        const [idTracks, usTracks] = await Promise.allSettled([
          fetchJson<ItunesSearchResult>(
            `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=song&country=id&limit=10`,
            undefined,
            5500,
          ),
          fetchJson<ItunesSearchResult>(
            `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=song&country=us&limit=8`,
            undefined,
            5500,
          ),
        ]);

        const artistNorm = normalizeText(artist);
        const rawItems = [
          ...(idTracks.status === 'fulfilled' ? idTracks.value.results ?? [] : []),
          ...(usTracks.status === 'fulfilled' ? usTracks.value.results ?? [] : []),
        ];

        return rawItems
          .filter((r) => r.trackId && r.trackName && r.artistName)
          .filter((r) => {
            const candArtist = normalizeText(r.artistName || '');
            return (
              candArtist === artistNorm ||
              candArtist.includes(artistNorm) ||
              artistNorm.includes(candArtist)
            );
          })
          .map((r) => ({
            releaseTs: r.releaseDate ? Date.parse(r.releaseDate) || 0 : 0,
            track: {
              id: `itunes-${r.trackId}`,
              title: r.trackName!,
              artist: r.artistName!,
              album: r.collectionName || 'Single',
              durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
              artwork: upscaleItunesArt(r.artworkUrl100),
              region: inferRegion(r.artistName || artist, r.primaryGenreName || '', 'GLOBAL'),
              genre: r.primaryGenreName || 'Music',
              source: 'itunes' as const,
              previewUrl: r.previewUrl,
              releaseYear: r.releaseDate?.slice(0, 4),
              explicit: r.trackExplicitness === 'explicit',
              collectionId: r.collectionId,
            } satisfies Track,
          }));
      }),
    );

    const datedEntries: Array<{ releaseTs: number; track: Track }> = [];
    for (const res of songResults) {
      if (res.status === 'fulfilled') {
        datedEntries.push(...res.value);
      }
    }

    datedEntries.sort((a, b) => b.releaseTs - a.releaseTs);

    const uniqueTracks = deduplicateTracks(datedEntries.map((x) => x.track)).slice(0, 24);
    const albumSeen = new Set<string>();
    const releases: AlbumSummary[] = [];
    for (const t of uniqueTracks) {
      const key = `${normalizeText(t.album)}::${normalizeText(t.artist)}`;
      if (!t.album || albumSeen.has(key) || !t.artwork) continue;
      albumSeen.add(key);
      releases.push({
        id: `radar-alb-${encodeURIComponent(t.album)}-${encodeURIComponent(t.artist)}`,
        title: t.album,
        artist: t.artist,
        artwork: t.artwork,
        releaseYear: t.releaseYear,
        releaseType: t.album.toLowerCase().includes('single') ? 'Single' : 'Album',
        collectionId: t.collectionId,
      });
      if (releases.length >= 10) break;
    }

    return {
      tracks: uniqueTracks,
      releases,
      artistsChecked: cleanArtists,
      fetchedAt: new Date().toISOString(),
    };
  });
}

function extractBestLyricSnippet(rawLyrics: string, queryNorm: string, queryTokens: string[]): {
  score: number;
  snippet: string;
} {
  const cleanLines = rawLyrics
    .replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 3);

  if (cleanLines.length === 0) return { score: 0, snippet: '' };

  const fullNorm = normalizeText(cleanLines.join(' '));
  let globalScore = 0;

  if (queryNorm.length >= 4 && fullNorm.includes(queryNorm)) {
    globalScore += 140;
  }

  let matchedTokensTotal = 0;
  for (const tok of queryTokens) {
    if (fullNorm.includes(tok)) matchedTokensTotal++;
  }
  const tokenCoverage = queryTokens.length > 0 ? matchedTokensTotal / queryTokens.length : 0;
  globalScore += Math.round(tokenCoverage * 80);

  let bestWindowScore = -1;
  let bestSnippet = '';

  for (let i = 0; i < cleanLines.length; i++) {
    const line1 = cleanLines[i];
    const twoLines = i + 1 < cleanLines.length ? `${line1}\n${cleanLines[i + 1]}` : line1;
    const norm1 = normalizeText(line1);
    const norm2 = normalizeText(twoLines);

    let lineScore = 0;
    if (queryNorm.length >= 4 && norm1.includes(queryNorm)) {
      lineScore += 200;
    } else if (queryNorm.length >= 4 && norm2.includes(queryNorm)) {
      lineScore += 165;
    }

    let lineTokenHits = 0;
    for (const tok of queryTokens) {
      if (norm1.includes(tok)) lineTokenHits += 2;
      else if (norm2.includes(tok)) lineTokenHits += 1;
    }
    lineScore += lineTokenHits * 25;

    if (lineScore > bestWindowScore) {
      bestWindowScore = lineScore;
      bestSnippet = lineScore >= 165 || norm1.length >= 38 ? line1 : twoLines;
    }
  }

  // Require genuine lyric match, not accidental 1-word coincidence on long queries
  if (queryTokens.length >= 3 && tokenCoverage < 0.5 && globalScore < 130) {
    return { score: 0, snippet: '' };
  }
  if (queryTokens.length >= 1 && tokenCoverage === 0) {
    return { score: 0, snippet: '' };
  }

  return {
    score: globalScore + Math.max(0, bestWindowScore),
    snippet: bestSnippet || cleanLines[0],
  };
}

export async function searchTracksByLyrics(query: string): Promise<LyricSearchPayload> {
  const clean = query.trim();
  if (clean.length < 2) {
    return { query: clean, hits: [] };
  }

  const queryNorm = normalizeText(clean);
  const queryTokens = queryNorm.split(' ').filter((w) => w.length >= 2);

  return withCache(`lyricsearch:v2:${queryNorm}`, 10 * 60 * 1000, async () => {
    const [lrclibDirectRes, itunesIdRes, itunesUsRes, ytmRes] = await Promise.allSettled([
      fetchJson<Array<LrclibItem & { albumName?: string }>>(
        `https://lrclib.net/api/search?q=${encodeURIComponent(clean)}`,
        undefined,
        6500,
      ),
      scrapeItunesSearch(clean, 'id', 'ID', 8),
      scrapeItunesSearch(clean, 'us', 'GLOBAL', 6),
      scrapeYTMusicSearch(clean, 'ID', 'ID'),
    ]);

    const seenPairs = new Set<string>();
    const candidates: Array<{
      trackName: string;
      artistName: string;
      albumName: string;
      durationSec: number;
      synced: boolean;
      snippet: string;
      score: number;
      prefetchedTrack?: Track;
    }> = [];

    const makePairKey = (title: string, artist: string) =>
      `${normalizeText(title)}::${normalizeText(artist.split(/,|&|feat\.|ft\./i)[0] || artist)}`;

    // 1. Direct LRCLIB hits (already have full lyrics text)
    const rawItems = lrclibDirectRes.status === 'fulfilled' ? lrclibDirectRes.value : [];
    for (const item of rawItems) {
      const trackName = (item.trackName || '').trim();
      const artistName = (item.artistName || '').trim();
      const lyricText = item.plainLyrics || item.syncedLyrics || '';
      if (!trackName || !artistName || !lyricText) continue;

      if (/\b(karaoke|instrumental|8d audio|nightcore|sped up|slowed)\b/i.test(trackName)) {
        continue;
      }

      const { score, snippet } = extractBestLyricSnippet(lyricText, queryNorm, queryTokens);
      if (score <= 35 || !snippet) continue;

      const pairKey = makePairKey(trackName, artistName);
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      candidates.push({
        trackName,
        artistName,
        albumName: (item.albumName || '').trim(),
        durationSec: Math.round(Number(item.duration) || 0),
        synced: Boolean(item.syncedLyrics),
        snippet,
        score: score + (item.syncedLyrics ? 15 : 0),
      });
    }

    // 2. Candidate songs from iTunes & YT Music (which index full lyric bodies!)
    const catalogPool = [
      ...(itunesIdRes.status === 'fulfilled' ? itunesIdRes.value : []),
      ...(itunesUsRes.status === 'fulfilled' ? itunesUsRes.value : []),
      ...(ytmRes.status === 'fulfilled' ? ytmRes.value : []),
    ];

    const unverifiedTracks: Track[] = [];
    const seenCandidateKeys = new Set<string>(seenPairs);
    for (const tr of catalogPool) {
      if (!tr?.title || !tr?.artist) continue;
      if (/\b(karaoke|instrumental|8d audio|nightcore|sped up|slowed|cover)\b/i.test(tr.title)) {
        continue;
      }
      const key = makePairKey(tr.title, tr.artist);
      if (seenCandidateKeys.has(key)) continue;
      seenCandidateKeys.add(key);
      unverifiedTracks.push(tr);
      if (unverifiedTracks.length >= 10) break;
    }

    // Verify each candidate's actual lyrics via getTrackLyrics + extractBestLyricSnippet
    if (unverifiedTracks.length > 0) {
      const verifiedResults = await Promise.allSettled(
        unverifiedTracks.map(async (tr) => {
          const lyrics = await getTrackLyrics({
            title: tr.title,
            artist: tr.artist,
            album: tr.album,
            durationSec: tr.durationSec || undefined,
          });
          if (!lyrics.found) return null;
          const fullText =
            lyrics.plainText || lyrics.lines.map((l) => l.text).join('\n');
          if (!fullText) return null;
          const { score, snippet } = extractBestLyricSnippet(
            fullText,
            queryNorm,
            queryTokens,
          );
          if (score <= 35 || !snippet) return null;
          return {
            trackName: tr.title,
            artistName: tr.artist,
            albumName: tr.album,
            durationSec: tr.durationSec,
            synced: lyrics.synced,
            snippet,
            score: score + (lyrics.synced ? 15 : 0) + 10,
            prefetchedTrack: tr,
          };
        }),
      );

      for (const res of verifiedResults) {
        if (res.status === 'fulfilled' && res.value) {
          const pairKey = makePairKey(res.value.trackName, res.value.artistName);
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            candidates.push(res.value);
          }
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    const topCandidates = candidates.slice(0, 10);

    const enrichedHits = await Promise.all(
      topCandidates.map(async (cand): Promise<LyricSearchHit> => {
        if (cand.prefetchedTrack && cand.prefetchedTrack.artwork) {
          return {
            track: cand.prefetchedTrack,
            matchedSnippet: cand.snippet,
            synced: cand.synced,
          };
        }

        const searchTerm = `${cand.artistName.split(/,|&|feat\./i)[0]?.trim() || cand.artistName} ${cand.trackName}`;
        const [idHits, usHits] = await Promise.allSettled([
          scrapeItunesSearch(searchTerm, 'id', 'GLOBAL', 4),
          scrapeItunesSearch(searchTerm, 'us', 'GLOBAL', 4),
        ]);
        const pool = [
          ...(idHits.status === 'fulfilled' ? idHits.value : []),
          ...(usHits.status === 'fulfilled' ? usHits.value : []),
        ];

        const targetTitle = normalizeText(cand.trackName);
        const targetArtist = normalizeText(cand.artistName.split(/,|&/)[0] || cand.artistName);
        const matchedTrack =
          pool.find((t) => {
            const tTitle = normalizeText(t.title);
            const tArtist = normalizeText(t.artist);
            return (
              (tTitle.includes(targetTitle) || targetTitle.includes(tTitle)) &&
              (tArtist.includes(targetArtist) || targetArtist.includes(tArtist))
            );
          }) || pool[0] || cand.prefetchedTrack;

        const finalTrack: Track = matchedTrack
          ? {
              ...matchedTrack,
              durationSec: matchedTrack.durationSec || cand.durationSec,
            }
          : {
              id: `lyric-${crypto.createHash('sha1').update(`${cand.artistName}:${cand.trackName}`).digest('hex').slice(0, 12)}`,
              title: cand.trackName,
              artist: cand.artistName,
              album: cand.albumName || 'Single',
              durationSec: cand.durationSec || 210,
              artwork: '',
              region: inferRegion(cand.artistName, '', 'GLOBAL'),
              genre: 'Music',
              source: 'itunes',
            };

        return {
          track: finalTrack,
          matchedSnippet: cand.snippet,
          synced: cand.synced,
        };
      }),
    );

    return {
      query: clean,
      hits: enrichedHits,
    };
  });
}

