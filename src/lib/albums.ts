// The signed-in user's Vegvisr photo albums (albums.vegvisr.org + photos-api.vegvisr.org),
// the same albums Khalle's "From my albums" reads. Auth is the X-API-Token header holding the
// emailVerificationToken VidoCut's magic-link login stores. Both services allow any origin;
// the files themselves are served by imgix, which allows CORS reads.

import { readStoredToken } from './auth';

const ALBUMS_BASE = 'https://albums.vegvisr.org';
const PHOTOS_BASE = 'https://photos-api.vegvisr.org';

export type AlbumSummary = { name: string; imageCount?: number; updatedAt?: string | null };
export type AlbumKind = 'image' | 'video' | 'audio';
export type AlbumItem = { key: string; url: string; name: string; kind: AlbumKind };

const VIDEO_RE = /\.(mp4|mov|m4v|webm)(\?|$)/i;
const AUDIO_RE = /\.(wav|wave|mp3|m4a|aac|ogg|flac)(\?|$)/i;
const SKIP_RE = /\.(avi|mkv|pdf|txt|json|zip)(\?|$)/i;

const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  wav: 'audio/wav', wave: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', avif: 'image/avif',
};

async function call(url: string): Promise<Response> {
  const token = readStoredToken();
  if (!token) throw new Error('Log out and log in again to see your albums.');
  const res = await fetch(url, { headers: { 'X-API-Token': token }, cache: 'no-store' });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.error) message = typeof body.error === 'string' ? body.error : JSON.stringify(body.error);
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  return res;
}

export async function listAlbums(): Promise<AlbumSummary[]> {
  const body = await (await call(`${ALBUMS_BASE}/photo-albums?includeMeta=1`)).json();
  const raw: unknown[] = Array.isArray(body?.albums) ? body.albums : [];
  return raw
    .map((a: any) => (typeof a === 'string' ? { name: a } : { name: String(a?.name || ''), imageCount: a?.imageCount, updatedAt: a?.updatedAt }))
    .filter(a => a.name)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.name.localeCompare(b.name));
}

export async function listAlbumItems(album: string): Promise<AlbumItem[]> {
  const body = await (await call(`${PHOTOS_BASE}/list-r2-images?album=${encodeURIComponent(album)}`)).json();
  return ((body?.images as any[]) || [])
    .filter(i => i?.url && !SKIP_RE.test(String(i.key || i.url)))
    .map(i => {
      const key = String(i.key);
      const ref = String(i.key || i.url);
      const kind: AlbumKind = VIDEO_RE.test(ref) ? 'video' : AUDIO_RE.test(ref) ? 'audio' : 'image';
      return { key, url: String(i.url), name: key.split('/').pop() || key, kind };
    });
}

/** A small square version for the grid when the host can resize (imgix), else the file itself. */
export function thumbnailUrl(url: string, size = 320): string {
  try {
    const u = new URL(url);
    if (!u.hostname.includes('imgix')) return url;
    u.searchParams.set('w', String(size));
    u.searchParams.set('h', String(size));
    u.searchParams.set('fit', 'crop');
    u.searchParams.set('auto', 'format');
    return u.toString();
  } catch {
    return url;
  }
}

const PIECE = 4 * 1024 * 1024;
const PIECE_TRIES = 4;

/**
 * An album file in 4 MB Range pieces, each retried on its own (same approach as Khalle: one
 * long download of a large video can be cut off mid-body in some Chromium builds). A host that
 * ignores Range answers 200 with the whole file.
 */
async function downloadAlbumFile(url: string, onBytes?: (bytes: number) => void): Promise<Blob> {
  const parts: Blob[] = [];
  let type = '';
  let start = 0;
  for (;;) {
    let piece: Blob | null = null;
    let whole = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < PIECE_TRIES && !piece; attempt++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${start}-${start + PIECE - 1}` } });
        if (res.status === 416) return new Blob(parts, { type });
        if (res.status !== 206 && res.status !== 200) throw new Error(`HTTP ${res.status}`);
        whole = res.status === 200;
        type = type || (res.headers.get('content-type') || '').split(';')[0].trim();
        piece = await res.blob();
      } catch (e) {
        lastError = e;
      }
    }
    if (!piece) throw lastError instanceof Error ? lastError : new Error(String(lastError));
    if (whole) return new Blob([piece], { type: type || piece.type });
    parts.push(piece);
    start += piece.size;
    onBytes?.(start);
    if (piece.size < PIECE) return new Blob(parts, { type });
  }
}

/** Downloads an album item as a File the editor can take (name + a MIME type it recognises). */
export async function albumItemAsFile(item: AlbumItem, onBytes?: (bytes: number) => void): Promise<File> {
  const blob = await downloadAlbumFile(item.url, onBytes);
  const ext = (item.name.split('.').pop() || '').toLowerCase();
  // imgix may answer with a converted image type or a generic octet-stream; trust the file name for video/audio.
  const type = item.kind === 'image'
    ? (blob.type.startsWith('image/') ? blob.type : MIME_BY_EXT[ext] || 'image/jpeg')
    : MIME_BY_EXT[ext] || blob.type || (item.kind === 'video' ? 'video/mp4' : 'audio/wav');
  return new File([blob], item.name, { type });
}
