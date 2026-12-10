import coverBotanicalImg from '../assets/images/cover_botanical_essay_1796752785596.jpg';
import coverClassicImg from '../assets/images/cover_classic_edition_1796752785570.jpg';
import coverScifiImg from '../assets/images/cover_scifi_monolith_1796752785575.jpg';
import type { BookFormat } from '../lib/types';

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function isTextReaderFormat(ext: BookFormat | string): boolean {
  const e = String(ext).toLowerCase();
  return e === 'fb2' || e === 'txt' || e === 'rtf' || e === 'mobi' || e === 'azw3';
}

export function isBrowserReadable(ext: BookFormat | string): boolean {
  const e = String(ext).toLowerCase();
  return (
    e === 'epub' ||
    e === 'pdf' ||
    e === 'cbz' ||
    e === 'cbr' ||
    isTextReaderFormat(e)
  );
}

export function isComicFormat(ext: BookFormat | string): boolean {
  const e = String(ext).toLowerCase();
  return e === 'cbz' || e === 'cbr';
}

const FALLBACK_COVERS = [coverClassicImg, coverScifiImg, coverBotanicalImg];

export function getFallbackCoverImage(md5: string): string {
  let hash = 0;
  for (let i = 0; i < md5.length; i++) {
    hash = (hash * 31 + md5.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COVERS[hash % FALLBACK_COVERS.length];
}
