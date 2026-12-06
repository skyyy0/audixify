import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApiApp } from '../server/app.ts';

const app = createApiApp();

type VercelCompatReq = IncomingMessage & {
  url?: string;
  body?: unknown;
  _body?: boolean;
  query?: Record<string, string | string[] | undefined>;
  readableEnded?: boolean;
};

function stripVpathFromRawQuery(rawQuery: string): string {
  if (!rawQuery) return '';
  const kept = rawQuery
    .split('&')
    .filter((part) => part && !part.startsWith('__vpath='));
  return kept.join('&');
}

function normalizeVercelRequestUrl(req: VercelCompatReq): void {
  const rawUrl = req.url || '/';
  const qIndex = rawUrl.indexOf('?');
  const rawPath = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? '' : rawUrl.slice(qIndex + 1);

  const params = new URLSearchParams(rawQuery);
  const vpathParam = params.get('__vpath');

  if (vpathParam !== null) {
    const cleanVpath = vpathParam.replace(/^\/+/, '');
    const remainingQuery = stripVpathFromRawQuery(rawQuery);
    if (cleanVpath === 'robots.txt' || cleanVpath === 'sitemap.xml') {
      req.url = `/${cleanVpath}${remainingQuery ? `?${remainingQuery}` : ''}`;
      return;
    }
    req.url = `/api/${cleanVpath}${remainingQuery ? `?${remainingQuery}` : ''}`;
    return;
  }

  // Fallback for direct invocations where Vercel strips /api or passes original URI headers
  const originalUriHeader =
    req.headers['x-vercel-original-uri'] ||
    req.headers['x-invoke-path'] ||
    req.headers['x-matched-path'];
  if (rawPath === '/api/index' && typeof originalUriHeader === 'string' && originalUriHeader.startsWith('/')) {
    const hdrQIdx = originalUriHeader.indexOf('?');
    const hdrPath = hdrQIdx === -1 ? originalUriHeader : originalUriHeader.slice(0, hdrQIdx);
    if (hdrPath !== '/api/index') {
      req.url = `${hdrPath}${rawQuery ? `?${rawQuery}` : ''}`;
      return;
    }
  }

  if (
    !rawPath.startsWith('/api/') &&
    rawPath !== '/api' &&
    rawPath !== '/robots.txt' &&
    rawPath !== '/sitemap.xml'
  ) {
    req.url = `/api${rawPath.startsWith('/') ? rawPath : `/${rawPath}`}${rawQuery ? `?${rawQuery}` : ''}`;
  }
}

export default function handler(req: VercelCompatReq, res: ServerResponse) {
  normalizeVercelRequestUrl(req);

  // If Vercel runtime pre-parsed req.body and ended the stream, mark _body so express.json() doesn't re-read
  if (req.body !== undefined && req.readableEnded && !req._body) {
    req._body = true;
  }

  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
