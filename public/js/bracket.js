// Turnuva ağacı: saf fonksiyonlar. Tarayıcıda ve Node testlerinde aynen çalışır.
// Hiçbir Firebase bağımlılığı yoktur; zaman damgalarını çağıran taraf ekler.

import { ayarlar } from './ayarlar.js';

export const EN_AZ_ESER = 2;

/** crypto destekli [0, 1) rastgele sayı. */
export function guvenliRastgele() {
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] / 2 ** 32;
  }
  return Math.random();
}

/** Fisher–Yates karıştırma (yerinde). */
export function karistir(dizi, rand = guvenliRastgele) {
  for (let i = dizi.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [dizi[i], dizi[j]] = [dizi[j], dizi[i]];
  }
  return dizi;
}

/** Turdaki eşleşme sayısına göre Türkçe tur adı. */
export function turAdi(r, R, bayVar) {
  const sayi = 2 ** (R - r);
  if (sayi === 1) return 'Final';
  if (sayi === 2) return 'Yarı Final';
  if (r === 1 && bayVar) return '1. Tur';
  if (sayi === 4) return 'Çeyrek Final';
  return `Son ${sayi * 2}`;
}

/**
 * Eser kimliklerinden eleme ağacı kurar.
 * - Eser sayısı 2'nin kuvveti değilse bazı eserler ilk turu "bay" geçer.
 * - Baylar ilk tura eşit aralıklarla dağıtılır; iki bay asla karşılaşmaz.
 * Eşleşmeler tur sırasına göre düz bir dizide tutulur (r: tur, i: turdaki sıra).
 * n/s: kazananın gideceği eşleşme ve yuva ('a' | 'b').
 */
export function agacKur(kimlikler, rand = guvenliRastgele) {
  if (!Array.isArray(kimlikler) || kimlikler.length < EN_AZ_ESER) {
    throw new Error('Turnuva için en az 2 eser gerekli.');
  }
  if (new Set(kimlikler).size !== kimlikler.length) {
    throw new Error('Aynı eser listede iki kez var.');
  }
  const N = kimlikler.length;
  let P = 2;
  while (P < N) P *= 2;
  const R = Math.round(Math.log2(P));
  const bay = P - N;
  const ilkTurSayi = P / 2;
  const katilanlar = karistir(kimlikler.slice(), rand);

  const bayYeri = new Set();
  for (let k = 0; k < bay; k++) bayYeri.add(Math.floor((k * ilkTurSayi) / bay));

  const eslesmeler = [];
  const turBasi = [];
  let e = 0;
  for (let r = 1; r <= R; r++) {
    turBasi[r] = eslesmeler.length;
    const sayi = P / 2 ** r;
    for (let i = 0; i < sayi; i++) {
      const m = { r, i, a: null, b: null, w: null, va: 0, vb: 0, tie: false, bye: false, n: null, s: null };
      if (r === 1) {
        m.a = katilanlar[e++];
        if (!bayYeri.has(i)) m.b = katilanlar[e++];
      }
      eslesmeler.push(m);
    }
  }
  for (const m of eslesmeler) {
    if (m.r < R) {
      m.n = turBasi[m.r + 1] + Math.floor(m.i / 2);
      m.s = m.i % 2 === 0 ? 'a' : 'b';
    }
  }
  for (const m of eslesmeler) {
    if (m.r === 1 && m.b === null) {
      m.bye = true;
      m.w = 'a';
      eslesmeler[m.n][m.s] = m.a;
    }
  }
  const turlar = [];
  for (let r = 1; r <= R; r++) {
    const gercek = eslesmeler.filter((m) => m.r === r && !m.bye).length;
    turlar.push({ ad: turAdi(r, R, bay > 0), gercek, eser: gercek * 2 });
  }
  return { P, R, bay, turlar, eslesmeler };
}

/** Oynanacak sıradaki eşleşme: iki tarafı belli, sonucu olmayan ilk eşleşme. Yoksa -1. */
export function siradaki(eslesmeler) {
  return eslesmeler.findIndex((m) => !m.w && m.a && m.b);
}

/** Eşleşmenin kendi turundaki sırası (baylar sayılmaz), 1'den başlar. */
export function turIciSira(eslesmeler, idx) {
  const m = eslesmeler[idx];
  const ayni = eslesmeler.filter((x) => x.r === m.r && !x.bye);
  return { sira: ayni.indexOf(m) + 1, toplam: ayni.length };
}

/** Oy sayısından kazanan. Eşitlikte kura. */
export function kazananBelirle(va, vb, rand = guvenliRastgele) {
  if (va > vb) return { w: 'a', tie: false };
  if (vb > va) return { w: 'b', tie: false };
  return { w: rand() < 0.5 ? 'a' : 'b', tie: true };
}

/** Sonucu işler ve kazananı bir üst tura taşır. Girdi değişmez; yeni dizi döner. */
export function sonucuIsle(eslesmeler, idx, va, vb, w, tie) {
  const yeni = eslesmeler.map((m) => ({ ...m }));
  const m = yeni[idx];
  if (!m || m.w) throw new Error('Bu eşleşmenin sonucu zaten var.');
  if (w !== 'a' && w !== 'b') throw new Error('Geçersiz kazanan.');
  m.va = va;
  m.vb = vb;
  m.w = w;
  m.tie = !!tie;
  if (m.n !== null) yeni[m.n][m.s] = m[w];
  return yeni;
}

export function kazananEser(m) {
  return m && m.w ? m[m.w] : null;
}

export function eslesmeAnahtari(runId, idx) {
  return `${runId}-${idx}`;
}

export const VARSAYILAN_SURELER = ayarlar.sureler;

/** Tahmini toplam süre (ms). Oylama sonrası sayım payı dahil. */
export function tahminiSure(N, sureler = VARSAYILAN_SURELER, kapanisPayi = 2000) {
  if (N < EN_AZ_ESER) return 0;
  let P = 2;
  while (P < N) P *= 2;
  const R = Math.round(Math.log2(P));
  return (N - 1) * (sureler.voteMs + kapanisPayi + sureler.resultMs) + R * sureler.introMs;
}

/** Turnuvayı başlatan durum alanları (phaseAt hariç). */
export function baslangicDurumu(kimlikler, runId, sureler = VARSAYILAN_SURELER, rand = guvenliRastgele) {
  const agac = agacKur(kimlikler, rand);
  const cur = siradaki(agac.eslesmeler);
  return {
    status: 'running',
    runId,
    bracket: agac,
    cur,
    matchKey: eslesmeAnahtari(runId, cur),
    phase: 'intro',
    paused: false,
    winner: null,
    introMs: sureler.introMs,
    voteMs: sureler.voteMs,
    resultMs: sureler.resultMs,
  };
}

/** Oylama kapanınca yazılacak alanlar (phaseAt hariç). */
export function kapanisDurumu(durum, va, vb, rand = guvenliRastgele) {
  const { w, tie } = kazananBelirle(va, vb, rand);
  const eslesmeler = sonucuIsle(durum.bracket.eslesmeler, durum.cur, va, vb, w, tie);
  return { bracket: { ...durum.bracket, eslesmeler }, phase: 'result' };
}

/**
 * Sonuç ekranından sonra: sıradaki eşleşmeye geç ya da turnuvayı bitir.
 * Yeni tura geçerken önce tur tanıtımı (intro) gösterilir.
 */
export function ilerlemeDurumu(durum) {
  const es = durum.bracket.eslesmeler;
  const sonraki = siradaki(es);
  if (sonraki === -1) {
    const final = es[es.length - 1];
    return {
      status: 'finished',
      phase: null,
      cur: null,
      matchKey: null,
      winnerPid: kazananEser(final),
    };
  }
  const yeniTur = es[sonraki].r !== es[durum.cur].r;
  return {
    cur: sonraki,
    matchKey: eslesmeAnahtari(durum.runId, sonraki),
    phase: yeniTur ? 'intro' : 'voting',
  };
}
