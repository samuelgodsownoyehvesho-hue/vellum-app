import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeQualityScore,
  detectRtlAndLang,
  groupRecordsByTitle,
  loosenQuery,
  normalizeQuery,
  sanitizeFilename,
} from './quality';
import type { BookRecord } from './types';

test('normalizeQuery strips ISBN hyphens and stray punctuation', () => {
  assert.equal(normalizeQuery('978-0-14-132490-6'), '9780141324906');
  assert.equal(normalizeQuery('“Diary of a Wimpy Kid”!!'), '"Diary of a Wimpy Kid"');
});

test('loosenQuery extracts meaningful core terms', () => {
  assert.equal(loosenQuery('The Great History of the Roman Empire in Antiquity'), 'Great History Roman Empire');
});

test('computeQualityScore penalises tiny files, spam tags, and missing pages', () => {
  const good = computeQualityScore({
    title: 'Diary of a Wimpy Kid',
    author: 'Jeff Kinney',
    sizeBytes: 2_500_000,
    pages: 224,
    ext: 'epub',
    coverExists: true,
    year: '2008',
  });
  const spam = computeQualityScore({
    title: 'DIARY OF A WIMPY KID LITMIR Z-LIB (1)',
    author: '',
    sizeBytes: 12_000,
    pages: 0,
    ext: 'other',
    coverExists: false,
  });
  assert.ok(good > 70);
  assert.ok(spam < 20);
  assert.ok(good > spam);
});

test('sanitizeFilename strips traversal, quotes, control chars and encodes RFC 5987', () => {
  const res = sanitizeFilename('../../etc/passwd "Bad\x00Title"', 'Jeff/Kinney', 'epub');
  assert.ok(!res.filename.includes('..'));
  assert.ok(!res.filename.includes('/'));
  assert.ok(!res.filename.includes('"'));
  assert.ok(res.filename.endsWith('.epub'));
  assert.ok(res.contentDispositionAttachment.startsWith('attachment; filename="'));
  assert.ok(res.contentDispositionAttachment.includes("filename*=UTF-8''"));
});

test('detectRtlAndLang identifies RTL languages properly', () => {
  assert.deepEqual(detectRtlAndLang('Arabic'), { langCode: 'ar', dir: 'rtl' });
  assert.deepEqual(detectRtlAndLang('Hebrew'), { langCode: 'he', dir: 'rtl' });
  assert.deepEqual(detectRtlAndLang('English'), { langCode: 'en', dir: 'ltr' });
});

test('groupRecordsByTitle groups multi-format copies into one card', () => {
  const base: Omit<BookRecord, 'id' | 'md5' | 'primaryExt' | 'formats' | 'sizeBytes'> = {
    editionId: '4142365',
    title: 'Diary of a Wimpy Kid',
    author: 'Jeff Kinney',
    year: '2008',
    publisher: 'Penguin UK',
    language: 'English',
    langCode: 'en',
    dir: 'ltr',
    pages: 220,
    coverUrl: '/api/cover/aaa',
    source: 'libgen',
    sourceBadge: 'LibGen',
    availability: 'available',
    quality: 82,
    annasUrl: 'https://en.annas-archive.gl/md5/aaa',
    mirrors: ['libgen.li'],
    broken: false,
    oversized: false,
    cached: false,
  };
  const records: BookRecord[] = [
    {
      ...base,
      id: '1',
      md5: 'aaa',
      primaryExt: 'mobi',
      sizeBytes: 150_000,
      quality: 75,
      formats: [{ md5: 'aaa', ext: 'mobi', sizeBytes: 150_000, pages: 220, availability: 'available', quality: 75 }],
    },
    {
      ...base,
      id: '2',
      md5: 'bbb',
      primaryExt: 'epub',
      sizeBytes: 160_524,
      quality: 88,
      formats: [{ md5: 'bbb', ext: 'epub', sizeBytes: 160_524, pages: 220, availability: 'available', quality: 88 }],
    },
  ];
  const grouped = groupRecordsByTitle(records);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].md5, 'bbb');
  assert.equal(grouped[0].formats.length, 2);
  assert.equal(grouped[0].formats[0].ext, 'epub');
});
