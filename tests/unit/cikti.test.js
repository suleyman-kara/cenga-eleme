import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipOlustur, crc32 } from '../../public/js/zip.js';
import { ciktiVerisi, raporHtml, sonuclarCsv, guvenliAd, ciktiZipHazirla } from '../../public/js/cikti.js';
import { agacKur, sonucuIsle } from '../../public/js/bracket.js';

async function zipYaz(dosyalar) {
  const blob = zipOlustur(dosyalar);
  const yol = join(mkdtempSync(join(tmpdir(), 'zip-')), 'a.zip');
  writeFileSync(yol, Buffer.from(await blob.arrayBuffer()));
  return yol;
}

test('crc32 bilinen değer', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('zip: python zipfile ile doğrulanır, Türkçe ad ve içerik gidiş-dönüş', async () => {
  const ikili = new Uint8Array(70000).map((_, i) => (i * 31) & 255);
  const yol = await zipYaz([
    { ad: 'fotograflar/01-Şükrü Çağlayan ğüıİ.jpg', veri: ikili },
    { ad: 'rapor.html', veri: 'Merhaba öğrenci' },
    { ad: 'bos.txt', veri: '' },
  ]);
  const cikti = execFileSync(
    'python3',
    [
      '-c',
      `import zipfile,sys,hashlib,json
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps({'ad':z.namelist(),'html':z.read('rapor.html').decode(),'md5':hashlib.md5(z.read(z.namelist()[0])).hexdigest(),'bayrak':[i.flag_bits for i in z.infolist()],'yontem':[i.compress_type for i in z.infolist()]}))`,
      yol,
    ],
    { encoding: 'utf8' },
  );
  const j = JSON.parse(cikti);
  assert.deepEqual(j.ad, ['fotograflar/01-Şükrü Çağlayan ğüıİ.jpg', 'rapor.html', 'bos.txt']);
  assert.equal(j.html, 'Merhaba öğrenci');
  assert.ok(j.bayrak.every((b) => b & 0x800));
  assert.ok(j.yontem.every((y) => y === 0));
  const md5 = (await import('node:crypto')).createHash('md5').update(ikili).digest('hex');
  assert.equal(j.md5, md5);
});

// 3 eser → 1 bay, yarı final + final
function ornekDurum() {
  let b = agacKur(['a', 'b', 'c'], () => 0.5);
  // Eşleşme dizisi: r1 (2 eşleşme, biri bay), final
  const idx = b.eslesmeler.findIndex((m) => m.r === 1 && !m.bye);
  let es = sonucuIsle(b.eslesmeler, idx, 2, 2, 'b', true); // eşit oy → kura
  const fi = b.eslesmeler.length - 1;
  es = sonucuIsle(es, fi, 5, 1, 'a', false);
  const bracket = { ...b, eslesmeler: es };
  const kazPid = es[fi].a;
  return { status: 'finished', runId: 'r1', bracket, winner: { pid: kazPid, name: '' }, finishedAt: Date.UTC(2026, 5, 1) };
}
const SAN = [
  { id: 'a', ad: '<b>"Ali"</b>' },
  { id: 'b', ad: 'Şule, Çelik' },
  { id: 'c', ad: 'Ömer' },
  { id: '__x', ad: 'gizli' },
];

test('ciktiVerisi: turlar, bay, kura, sıralama, eserler', () => {
  const d = ornekDurum();
  const v = ciktiVerisi(d, SAN);
  assert.equal(v.eserler.length, 3);
  assert.deepEqual(v.eserler.map((e) => e.sira), [1, 2, 3]);
  assert.equal(v.turlar.length, 2);
  const r1 = v.turlar[0].maclar;
  assert.equal(r1.filter((m) => m.bay).length, 1);
  assert.equal(r1.filter((m) => m.kura).length, 1);
  assert.equal(v.turlar[1].maclar[0].oyA, 5);
  const s = v.siralama;
  assert.ok(s.kazanan.ad && s.finalist.ad && s.kazanan.id !== s.finalist.id);
  assert.equal(s.yariFinalistler.length, 1);
  assert.notEqual(s.yariFinalistler[0].id, s.kazanan.id);
  assert.notEqual(s.yariFinalistler[0].id, s.finalist.id);
  assert.equal(v.ozet.kazanan, s.kazanan.ad);
  assert.equal(v.ozet.toplamOy, 4 + 6);
});

test('guvenliAd ve yinelenen adlar', () => {
  assert.equal(guvenliAd('Şükrü/Çağ:*?"<>|'), 'ŞükrüÇağ');
  assert.equal(guvenliAd('../..'), 'adsiz');
  const v = ciktiVerisi({ bracket: { R: 1, turlar: [], eslesmeler: [] } }, [{ id: '1', ad: 'Ali' }, { id: '2', ad: 'Ali' }]);
  assert.equal(new Set(v.eserler.map((e) => e.dosya)).size, 2);
  assert.equal(v.eserler[0].dosya, 'fotograflar/01-Ali.jpg');
});

test('raporHtml: ad kaçışı, bay/kura, betik yok, göreli görsel', () => {
  const v = ciktiVerisi(ornekDurum(), SAN);
  const h = raporHtml(v);
  assert.ok(!h.includes('<b>"Ali"</b>'));
  assert.ok(h.includes('&lt;b&gt;&quot;Ali&quot;&lt;/b&gt;'));
  assert.ok(!/<script/i.test(h));
  assert.ok(h.includes('Bay'));
  assert.ok(h.includes('kura'));
  assert.ok(h.includes('src="fotograflar/01-'));
  assert.ok(!h.includes('src="http'));
  assert.ok(h.includes('@page'));
});

test('sonuclarCsv: BOM, başlık, tırnaklama', () => {
  const v = ciktiVerisi(ornekDurum(), SAN);
  const c = sonuclarCsv(v);
  assert.equal(c.charCodeAt(0), 0xfeff);
  assert.ok(c.startsWith('﻿tur,eşleşme,A,B,A oy,B oy,kazanan,not (bay/kura)\r\n'));
  assert.ok(c.includes('"Şule, Çelik"'));
  assert.ok(c.includes('"<b>""Ali""</b>"'));
  assert.ok(c.includes(',bay'));
  assert.ok(c.includes(',kura'));
});

test('ciktiZipHazirla: eksik tam boy görsel için küçük resme düşer, ilerleme bildirir', async () => {
  const jpg = (s) => `data:image/jpeg;base64,${Buffer.from(s).toString('base64')}`;
  const kaynak = {
    eserGorseli: async (id) => {
      if (id === 'b') throw new Error('gorsel-yok');
      return jpg('tam-' + id);
    },
    kucukResimler: async (idler) => new Map(idler.map((i) => [i, jpg('kucuk-' + i)])),
  };
  const adimlar = [];
  const blob = await ciktiZipHazirla(ornekDurum(), SAN, (n, t) => adimlar.push(`${n}/${t}`), kaynak);
  assert.deepEqual(adimlar, ['0/3', '1/3', '2/3', '3/3']);
  const yol = join(mkdtempSync(join(tmpdir(), 'zip-')), 'b.zip');
  writeFileSync(yol, Buffer.from(await blob.arrayBuffer()));
  const ad = JSON.parse(execFileSync('python3', ['-c', 'import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps([z.namelist(), z.read(z.namelist()[1]).decode()]))', yol], { encoding: 'utf8' }));
  assert.equal(ad[0].length, 6);
  assert.deepEqual(ad[0].slice(3), ['rapor.html', 'sonuclar.csv', 'sonuclar.json']);
  assert.equal(ad[1], 'kucuk-b');
});
