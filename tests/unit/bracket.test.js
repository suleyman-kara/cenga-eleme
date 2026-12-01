import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agacKur,
  siradaki,
  turIciSira,
  kazananBelirle,
  sonucuIsle,
  kazananEser,
  baslangicDurumu,
  kapanisDurumu,
  ilerlemeDurumu,
  turAdi,
  tahminiSure,
} from '../../public/js/bracket.js';

const idler = (n) => Array.from({ length: n }, (_, i) => `e${i + 1}`);

/** Turnuvayı baştan sona oynatır; her eşleşmede `secici` kazananı belirler. */
function oynat(n, secici = () => [3, 1]) {
  let s = baslangicDurumu(idler(n), 'run1');
  let adim = 0;
  const oynanan = [];
  while (s.status === 'running') {
    assert.ok(adim++ < 1000, 'sonsuz döngü');
    if (s.phase === 'intro') s = { ...s, phase: 'voting' };
    const [va, vb] = secici(s.bracket.eslesmeler[s.cur]);
    oynanan.push(s.cur);
    s = { ...s, ...kapanisDurumu(s, va, vb, () => 0.1) };
    const p = ilerlemeDurumu(s);
    if (p.status === 'finished') s = { ...s, ...p };
    else s = { ...s, ...p };
  }
  return { s, oynanan };
}

test('2–40 eser için ağaç geçerli: her eser bir kez, baylar eşleşmiyor', () => {
  for (let n = 2; n <= 40; n++) {
    const a = agacKur(idler(n), () => 0.3);
    let P = 2;
    while (P < n) P *= 2;
    assert.equal(a.P, P);
    assert.equal(a.bay, P - n);
    const ilk = a.eslesmeler.filter((m) => m.r === 1);
    assert.equal(ilk.length, P / 2);
    const gorulen = ilk.flatMap((m) => [m.a, m.b]).filter(Boolean);
    assert.equal(gorulen.length, n);
    assert.equal(new Set(gorulen).size, n);
    for (const m of ilk) assert.ok(m.a, 'her ilk tur eşleşmesinde en az bir eser olmalı');
    assert.equal(ilk.filter((m) => m.bye).length, P - n);
    // Gerçek eşleşme sayısı N-1
    assert.equal(a.eslesmeler.filter((m) => !m.bye).length, n - 1);
  }
});

test('baylar bir üst tura taşınır', () => {
  const a = agacKur(idler(5), () => 0.42);
  for (const m of a.eslesmeler.filter((x) => x.bye)) {
    assert.equal(a.eslesmeler[m.n][m.s], m.a);
    assert.equal(m.w, 'a');
  }
});

test('tur adları', () => {
  assert.equal(turAdi(1, 1, false), 'Final');
  assert.equal(turAdi(1, 2, false), 'Yarı Final');
  assert.equal(turAdi(1, 3, false), 'Çeyrek Final');
  assert.equal(turAdi(1, 3, true), '1. Tur');
  assert.equal(turAdi(1, 4, false), 'Son 16');
  assert.equal(turAdi(1, 5, true), '1. Tur');
  assert.equal(turAdi(2, 5, true), 'Son 16');
  assert.deepEqual(
    agacKur(idler(24)).turlar.map((t) => [t.ad, t.gercek]),
    [
      ['1. Tur', 8],
      ['Son 16', 8],
      ['Çeyrek Final', 4],
      ['Yarı Final', 2],
      ['Final', 1],
    ],
  );
});

test('kazanan belirleme ve eşitlik kurası', () => {
  assert.deepEqual(kazananBelirle(5, 3), { w: 'a', tie: false });
  assert.deepEqual(kazananBelirle(2, 9), { w: 'b', tie: false });
  assert.deepEqual(kazananBelirle(4, 4, () => 0.2), { w: 'a', tie: true });
  assert.deepEqual(kazananBelirle(0, 0, () => 0.8), { w: 'b', tie: true });
});

test('sonucuIsle girdiyi değiştirmez ve iki kez sonuç yazılamaz', () => {
  const a = agacKur(idler(4), () => 0.5);
  const i = siradaki(a.eslesmeler);
  const kopya = JSON.stringify(a.eslesmeler);
  const yeni = sonucuIsle(a.eslesmeler, i, 3, 2, 'a', false);
  assert.equal(JSON.stringify(a.eslesmeler), kopya);
  assert.equal(yeni[yeni[i].n][yeni[i].s], yeni[i].a);
  assert.throws(() => sonucuIsle(yeni, i, 1, 1, 'b', false));
});

test('turnuva baştan sona oynanır; şampiyon finalin kazananı', () => {
  for (const n of [2, 3, 5, 8, 13, 24, 30, 33]) {
    const { s, oynanan } = oynat(n);
    assert.equal(s.status, 'finished');
    assert.equal(oynanan.length, n - 1, `${n} eserde ${n - 1} eşleşme oynanmalı`);
    const es = s.bracket.eslesmeler;
    assert.equal(s.winnerPid, kazananEser(es[es.length - 1]));
    assert.ok(es.every((m) => m.w), 'tüm eşleşmelerin sonucu olmalı');
  }
});

test('eşleşmeler tur sırasıyla oynanır ve yeni tura geçerken intro gelir', () => {
  let s = baslangicDurumu(idler(6), 'r');
  assert.equal(s.phase, 'intro');
  const fazlar = [];
  while (s.status === 'running') {
    fazlar.push([s.bracket.eslesmeler[s.cur].r, s.phase]);
    s = { ...s, phase: 'voting' };
    s = { ...s, ...kapanisDurumu(s, 1, 0) };
    s = { ...s, ...ilerlemeDurumu(s) };
  }
  // 6 eser: 1. tur 2 eşleşme, yarı final 2, final 1
  assert.deepEqual(fazlar, [
    [1, 'intro'],
    [1, 'voting'],
    [2, 'intro'],
    [2, 'voting'],
    [3, 'intro'],
  ]);
});

test('matchKey runId ile benzersiz', () => {
  const s = baslangicDurumu(idler(4), 'abc');
  assert.equal(s.matchKey, `abc-${s.cur}`);
  const s2 = { ...s, ...kapanisDurumu({ ...s, phase: 'voting' }, 1, 0) };
  const p = ilerlemeDurumu(s2);
  assert.equal(p.matchKey, `abc-${p.cur}`);
  assert.notEqual(p.cur, s.cur);
});

test('turIciSira bayları saymaz', () => {
  const a = agacKur(idler(5), () => 0.5);
  const ilk = siradaki(a.eslesmeler);
  assert.deepEqual(turIciSira(a.eslesmeler, ilk), { sira: 1, toplam: 1 });
});

test('geçersiz girdiler', () => {
  assert.throws(() => agacKur([]));
  assert.throws(() => agacKur(['tek']));
  assert.throws(() => agacKur(['a', 'a']));
});

test('tahmini süre makul', () => {
  const dk = tahminiSure(24) / 60000;
  assert.ok(dk > 5 && dk < 8, `24 eser için ${dk} dk`);
  assert.equal(tahminiSure(1), 0);
});
