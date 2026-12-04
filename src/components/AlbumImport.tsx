import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, FolderOpen, Loader2, Music, Play, Upload, X } from 'lucide-react';
import {
  albumItemAsFile,
  listAlbumItems,
  listAlbums,
  thumbnailUrl,
  uploadToAlbum,
  type AlbumItem,
  type AlbumSummary,
} from '../lib/albums';

type Props = {
  onFiles: (files: File[]) => void | Promise<void>;
  className?: string;
};

const LAST_ALBUM = 'vidocut:lastAlbum';

/** "Load from album": pick photos, videos and audio from the user's Vegvisr photo albums. */
export const AlbumImport: React.FC<Props> = ({ onFiles, className }) => {
  const [open, setOpen] = useState(false);

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full min-h-11 py-3 px-4 bg-white/5 hover:bg-white/10 border border-white/20 rounded-xl font-bold flex items-center justify-center gap-2 transition-all text-sm"
      >
        <FolderOpen className="w-4 h-4 text-accent" />
        <span>Load from album</span>
      </button>
      {open && createPortal(<AlbumDialog onClose={() => setOpen(false)} onFiles={onFiles} />, document.body)}
    </div>
  );
};

const AlbumDialog: React.FC<{ onClose: () => void; onFiles: Props['onFiles'] }> = ({ onClose, onFiles }) => {
  const [albums, setAlbums] = useState<AlbumSummary[] | null>(null);
  const [album, setAlbum] = useState(() => {
    try { return localStorage.getItem(LAST_ALBUM) || ''; } catch { return ''; }
  });
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<AlbumItem[] | null>(null);
  const [picked, setPicked] = useState<AlbumItem[]>([]);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ done: number; total: number; name: string; mb: number } | null>(null);
  const [uploading, setUploading] = useState<{ done: number; total: number; name: string; pct: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const cancelled = useRef(false);
  const uploadRef = useRef<HTMLInputElement | null>(null);

  const busy = progress !== null || uploading !== null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  useEffect(() => {
    listAlbums()
      .then(list => {
        setAlbums(list);
        setAlbum(cur => (cur && list.some(a => a.name === cur) ? cur : list[0]?.name || ''));
      })
      .catch(e => setError(`Your albums could not be loaded: ${e?.message || e}`));
  }, []);

  useEffect(() => {
    if (!album) return;
    try { localStorage.setItem(LAST_ALBUM, album); } catch { /* first album opens next time */ }
    setError('');
    if (reloadKey === 0) setItems(null);
    setPicked([]);
    let stale = false;
    listAlbumItems(album)
      .then(list => { if (!stale) setItems(list); })
      .catch(e => {
        if (stale) return;
        setItems([]);
        setError(`The album "${album}" could not be opened: ${e?.message || e}`);
      });
    return () => { stale = true; };
  }, [album, reloadKey]);

  const shown = useMemo(
    () => (albums || []).filter(a => a.name.toLowerCase().includes(search.trim().toLowerCase())),
    [albums, search],
  );

  const toggle = (item: AlbumItem) =>
    setPicked(cur => (cur.some(p => p.key === item.key) ? cur.filter(p => p.key !== item.key) : [...cur, item]));

  const allPicked = !!items?.length && picked.length === items.length;

  const load = async () => {
    if (!picked.length) return;
    cancelled.current = false;
    setError('');
    const files: File[] = [];
    let current = '';
    try {
      for (let i = 0; i < picked.length; i++) {
        if (cancelled.current) break;
        const item = picked[i];
        current = item.name;
        setProgress({ done: i, total: picked.length, name: item.name, mb: 0 });
        files.push(await albumItemAsFile(item, bytes => setProgress(p => (p ? { ...p, mb: bytes / 1048576 } : p))));
      }
      if (cancelled.current) { setProgress(null); return; }
      await onFiles(files);
      onClose();
    } catch (e: any) {
      setError(`Loading stopped at ${current || 'a file'}: ${e?.message || e}`);
      setProgress(null);
    }
  };

  const upload = async (fileList: FileList | null) => {
    const files = [...(fileList || [])].filter(f => /^(image|video|audio)\//.test(f.type) || /\.(wav|wave|mp3|m4a|aac|ogg|flac)$/i.test(f.name));
    if (!files.length || !album) return;
    setError('');
    let sent = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setUploading({ done: i, total: files.length, name: f.name, pct: 0 });
        await uploadToAlbum(f, album, (loaded, total) => setUploading(u => (u ? { ...u, pct: Math.round((loaded / total) * 100) } : u)));
        sent++;
      }
    } catch (e: any) {
      setError(`The upload stopped${sent ? ` after ${sent} of ${files.length}` : ''}: ${e?.message || e}`);
    } finally {
      setUploading(null);
      // Show the new files (and the new count in the album list).
      setReloadKey(k => k + 1);
      listAlbums().then(setAlbums).catch(() => { /* the count stays as it was */ });
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-3 sm:p-6 bg-black/80 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-labelledby="album-import-title" className="bg-[#141414] border border-white/15 rounded-2xl max-w-5xl w-full shadow-2xl flex flex-col max-h-[92vh] text-slate-100">
        <div className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-4">
          <div>
            <h3 id="album-import-title" className="font-semibold text-lg">Load from album</h3>
            <p className="text-sm text-slate-400 mt-0.5">Your Vegvisr photo albums. Pick photos, videos or audio; they are added to the timeline in the order you pick them.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="min-w-11 min-h-11 rounded-lg border border-white/15 text-slate-300 hover:text-white flex items-center justify-center disabled:opacity-50">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex flex-wrap flex-1 min-h-0 overflow-y-auto">
          <nav aria-label="Albums" className="flex-[0_0_230px] max-sm:flex-[1_1_100%] border-r border-white/10 p-4 flex flex-col gap-1.5">
            <label htmlFor="album-import-search" className="text-sm text-slate-400">Find an album</label>
            <input
              id="album-import-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search albums"
              className="min-h-10 bg-black border border-white/15 rounded-lg px-3 text-sm placeholder-slate-500 focus:outline-none focus:border-accent mb-2"
            />
            {!albums && !error && <p className="text-sm text-slate-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading albums...</p>}
            {albums && !albums.length && <p className="text-sm text-slate-400">No albums yet. Make one at photos.vegvisr.org.</p>}
            <div className="flex flex-col gap-1 max-h-[50vh] overflow-y-auto">
              {shown.map(a => (
                <button
                  key={a.name}
                  type="button"
                  aria-current={a.name === album}
                  disabled={busy}
                  onClick={() => setAlbum(a.name)}
                  className={`text-left min-h-10 px-3 rounded-lg border text-sm flex items-center gap-2 ${a.name === album ? 'bg-accent/15 border-accent text-white' : 'border-transparent text-slate-300 hover:bg-white/5'}`}
                >
                  <span className="truncate">{a.name}</span>
                  {typeof a.imageCount === 'number' && <span className="ml-auto text-xs text-slate-400">{a.imageCount}</span>}
                </button>
              ))}
            </div>
            {album && (
              <div className="mt-auto pt-3 border-t border-white/10 flex flex-col gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => uploadRef.current?.click()}
                  className="min-h-10 px-3 rounded-lg border border-white/15 text-sm text-slate-200 hover:border-white/40 flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {uploading ? `Uploading ${uploading.done + 1} of ${uploading.total} (${uploading.pct}%)` : 'Upload files to this album'}
                </button>
                <input
                  ref={uploadRef}
                  type="file"
                  accept="video/*,image/*,audio/*,.wav,.wave,.mp3,.m4a,.aac,.ogg,.flac"
                  multiple
                  className="hidden"
                  onChange={e => { void upload(e.target.files); e.target.value = ''; }}
                />
                <p className="text-xs text-slate-500">Photos, videos or audio, up to 95 MB each.</p>
              </div>
            )}
          </nav>

          <div className="flex-[1_1_420px] min-w-0 p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex justify-between items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {album ? `${album}${items ? ` · ${items.length} ${items.length === 1 ? 'item' : 'items'}` : ''}` : 'Pick an album'}
              </span>
              {!!items?.length && (
                <button type="button" disabled={busy} onClick={() => setPicked(allPicked ? [] : items)} className="text-sm text-accent hover:underline disabled:opacity-50">
                  {allPicked ? 'Clear selection' : 'Select all'}
                </button>
              )}
            </div>
            {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
            {album && !items && !error && <p className="text-sm text-slate-400 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading the album...</p>}
            {items && !items.length && !error && <p className="text-sm text-slate-400">This album has no photos, videos or audio yet.</p>}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2.5">
              {(items || []).map(item => {
                const order = picked.findIndex(p => p.key === item.key);
                const on = order >= 0;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-pressed={on}
                    aria-label={item.label}
                    title={item.name}
                    disabled={busy}
                    onClick={() => toggle(item)}
                    className={`relative aspect-square rounded-lg overflow-hidden bg-black border-2 ${on ? 'border-accent' : 'border-transparent hover:border-white/30'}`}
                  >
                    {item.kind === 'video' ? (
                      <>
                        <video src={`${item.url}#t=0.5`} crossOrigin="anonymous" muted playsInline preload="metadata" className="w-full h-full object-cover pointer-events-none" />
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[11px] flex items-center gap-1"><Play className="w-3 h-3" /> Video</span>
                      </>
                    ) : item.kind === 'audio' ? (
                      <span className="w-full h-full flex flex-col items-center justify-center gap-2 p-2 text-slate-300">
                        <Music className="w-7 h-7 text-purple-300" />
                      </span>
                    ) : (
                      <img src={thumbnailUrl(item.url)} crossOrigin="anonymous" alt="" loading="lazy" className="w-full h-full object-cover" />
                    )}
                    <span className="absolute inset-x-0 bottom-0 px-1.5 pt-4 pb-1 bg-gradient-to-t from-black/90 to-transparent text-[11px] leading-tight text-left text-white line-clamp-2 break-all">
                      {item.label}
                    </span>
                    {on && (
                      <span className="absolute top-1.5 right-1.5 min-w-6 h-6 px-1 rounded-full bg-accent text-white text-xs font-bold flex items-center justify-center">
                        {picked.length > 1 ? order + 1 : <Check className="w-4 h-4" />}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-5 py-4 border-t border-white/10 flex flex-wrap items-center justify-end gap-3">
          <span className="text-sm text-slate-400 mr-auto">
            {uploading
              ? `Uploading ${uploading.name} to ${album}: ${uploading.pct}%`
              : progress
              ? `Downloading ${progress.done + 1} of ${progress.total}: ${progress.name}${progress.mb >= 1 ? ` (${progress.mb.toFixed(0)} MB)` : ''}`
              : 'The files stay in your album. VidoCut works on its own copy.'}
          </span>
          {progress ? (
            <button type="button" onClick={() => { cancelled.current = true; }} className="min-h-11 px-4 rounded-lg border border-white/15 text-sm hover:border-white/40">
              Stop
            </button>
          ) : (
            <button type="button" onClick={onClose} disabled={busy} className="min-h-11 px-4 rounded-lg border border-white/15 text-sm hover:border-white/40 disabled:opacity-50">
              Cancel
            </button>
          )}
          <button
            type="button"
            disabled={!picked.length || busy}
            onClick={load}
            className="min-h-11 px-5 rounded-xl bg-accent hover:bg-accent-hover text-white font-bold text-sm disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {progress && <Loader2 className="w-4 h-4 animate-spin" />}
            {progress ? 'Loading...' : picked.length ? `Add ${picked.length} to the timeline` : 'Add to the timeline'}
          </button>
        </div>
      </div>
    </div>
  );
};
