// Mantık denetimi: eleme ağacı (saf) + yönetici telefonundaki "host" döngüsü.
//
// host.js ve clock.js, Firebase SDK'sını CDN'den yükleyen ./firebase.js'i içe aktarır; Node'da çalışmaz.
// Bu yüzden ./firebase.js'i bellek içi sahte bir Firestore ile değiştiren bir modül kancası kullanıyoruz.
// Sahte sunucu; işlemleri (transaction) iyimser eşzamanlılıkla, sayımları ve gecikmeleri zamanlayıcılarla
// taklit eder. Oy yazımı firestore.rules'taki voteOk koşullarının aynısıyla kabul/ret edilir.
// Zaman node:test sahte zamanlayıcılarıyla ilerletilir; böylece senaryolar belirlenimci (deterministic) olur.
//
// Başarısız olan testler bir hatayı gösterir: test DOĞRU davranışı bekler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  agacKur,
  siradaki,
  turIciSira,
  kazananBelirle,
  kazananEser,
  baslangicDurumu,
  kapanisDurumu,
  ilerlemeDurumu,
  turAdi,
  eslesmeAnahtari,
  guvenliRastgele,
} from '../../public/js/bracket.js';

// ───────── Yardımcılar ─────────

/** Tohumlu rastgele sayı üreteci (mulberry32). */
function tohumlu(tohum) {
  let a = tohum >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const idler = (n) => Array.from({ length: n }, (_, i) => `e${i + 1}`);
const ikininKuvveti = (n) => {
  let P = 2;
  while (P < n) P *= 2;
  return P;
};

// ═════════════════════════ 1. Eleme ağacı (saf) ═════════════════════════

test('ağaç yapısı 2–64 eserin her boyutunda geçerli (baylar, bağlantılar, tur sayıları)', () => {
  for (let n = 2; n <= 64; n++) {
    for (const tohum of [1, 7, 42]) {
      const a = agacKur(idler(n), tohumlu(tohum * 1000 + n));
      const P = ikininKuvveti(n);
      const R = Math.log2(P);
      assert.equal(a.P, P);
      assert.equal(a.R, R);
      assert.equal(a.bay, P - n);
      assert.equal(a.eslesmeler.length, P - 1, `${n}: toplam düğüm P-1`);
      const ilk = a.eslesmeler.filter((m) => m.r === 1);
      assert.equal(ilk.length, P / 2);
      const goruldu = ilk.flatMap((m) => [m.a, m.b]).filter(Boolean);
      assert.deepEqual([...goruldu].sort(), idler(n).sort(), `${n}: ilk turda her eser tam bir kez`);
      for (const m of ilk) {
        assert.ok(m.a, `${n}: ilk turda boş "a" yuvası olmamalı`);
        if (m.b === null) {
          assert.equal(m.bye, true);
          assert.equal(m.w, 'a');
          assert.equal(a.eslesmeler[m.n][m.s], m.a, `${n}: bay kazananı üst tura taşınmalı`);
        } else {
          assert.equal(m.bye, false);
          assert.equal(m.w, null);
        }
      }
      // Baylar yalnızca ilk turda.
      assert.ok(a.eslesmeler.every((m) => !m.bye || m.r === 1));
      // Bağlantılar: r. turun i. eşleşmesi → (r+1). turun ⌊i/2⌋. eşleşmesi, çift i → 'a'.
      for (const [idx, m] of a.eslesmeler.entries()) {
        if (m.r === R) {
          assert.equal(m.n, null);
          assert.equal(idx, a.eslesmeler.length - 1, 'final en sonda');
          continue;
        }
        const ust = a.eslesmeler[m.n];
        assert.equal(ust.r, m.r + 1);
        assert.equal(ust.i, Math.floor(m.i / 2));
        assert.equal(m.s, m.i % 2 === 0 ? 'a' : 'b');
      }
      // Gerçek eşleşme sayısı N-1; turlar özeti tutarlı.
      assert.equal(a.eslesmeler.filter((m) => !m.bye).length, n - 1);
      assert.equal(a.turlar.length, R);
      assert.equal(a.turlar.reduce((t, x) => t + x.gercek, 0), n - 1);
      for (const [i, t] of a.turlar.entries()) {
        assert.equal(t.gercek, a.eslesmeler.filter((m) => m.r === i + 1 && !m.bye).length);
        assert.equal(t.eser, t.gercek * 2);
      }
      // İlk turda en az bir gerçek eşleşme olmalı (yoksa ilk turun tanıtımı boşa gösterilirdi).
      assert.ok(a.turlar[0].gercek >= 1, `${n}: ilk turda gerçek eşleşme yok`);
    }
  }
});

test('bay yerleri: bay sayısı ilk turun yarısını geçmedikçe iki bay kazananı 2. turda karşılaşmaz', () => {
  for (let n = 3; n <= 64; n++) {
    const a = agacKur(idler(n), tohumlu(n));
    const ilkTur = a.P / 2;
    if (a.bay === 0 || a.bay > ilkTur / 2) continue;
    const ikinci = a.eslesmeler.filter((m) => m.r === 2);
    for (const m of ikinci) assert.ok(!(m.a && m.b), `${n} eser: 2. turdaki bir eşleşme baştan iki bay kazananıyla dolu`);
  }
});

/** Turnuvayı saf fonksiyonlarla baştan sona oynatır. */
function oynat(n, rand) {
  let s = baslangicDurumu(idler(n), 'run', undefined, rand);
  const kayit = [];
  let adim = 0;
  while (s.status === 'running') {
    assert.ok(adim++ < 500, 'sonsuz döngü');
    const m = s.bracket.eslesmeler[s.cur];
    const { sira, toplam } = turIciSira(s.bracket.eslesmeler, s.cur);
    kayit.push({ cur: s.cur, r: m.r, faz: s.phase, sira, toplam, a: m.a, b: m.b, key: s.matchKey });
    assert.equal(s.matchKey, eslesmeAnahtari('run', s.cur));
    assert.ok(m.a && m.b && !m.w, 'oynanan eşleşmenin iki tarafı belli ve sonucu yok olmalı');
    const va = Math.floor(rand() * 6);
    const vb = Math.floor(rand() * 6);
    s = { ...s, phase: 'voting' };
    s = { ...s, ...kapanisDurumu(s, va, vb, rand) };
    s = { ...s, ...ilerlemeDurumu(s) };
  }
  return { s, kayit };
}

test('tam oynatma (2–64): tur sırası, tanıtımlar, "eşleşme k / m" numaraları ve şampiyon doğru', () => {
  for (let n = 2; n <= 64; n++) {
    const rand = tohumlu(9000 + n);
    const { s, kayit } = oynat(n, rand);
    const es = s.bracket.eslesmeler;
    const R = s.bracket.R;
    assert.equal(s.status, 'finished');
    assert.equal(kayit.length, n - 1, `${n}: N-1 eşleşme oynanmalı`);
    assert.equal(new Set(kayit.map((k) => k.cur)).size, n - 1, `${n}: her eşleşme bir kez`);
    // Tur sırası bozulmaz; her turun ilk eşleşmesi tanıtımla (intro), diğerleri doğrudan oylamayla başlar.
    for (let i = 0; i < kayit.length; i++) {
      const k = kayit[i];
      const yeniTur = i === 0 || kayit[i - 1].r !== k.r;
      if (i > 0) assert.ok(k.r >= kayit[i - 1].r, `${n}: tur geri gitmemeli`);
      assert.equal(k.faz, yeniTur ? 'intro' : 'voting', `${n}: ${i}. eşleşmenin başlangıç fazı`);
      assert.equal(k.sira, yeniTur ? 1 : kayit[i - 1].sira + 1, `${n}: eşleşme numarası sırayla artmalı`);
      assert.equal(k.toplam, s.bracket.turlar[k.r - 1].gercek);
    }
    assert.equal(kayit.filter((k) => k.faz === 'intro').length, R, `${n}: her tur için tek tanıtım`);
    for (const r of new Set(kayit.map((k) => k.r))) {
      const turdaki = kayit.filter((k) => k.r === r);
      assert.equal(turdaki[turdaki.length - 1].sira, turdaki[0].toplam, `${n}: ${r}. turun son eşleşmesi m / m`);
    }
    // Şampiyon finalin kazananı; kaybeden her eser tam bir kez kaybetmiş; elenen eser bir daha oynamamış.
    const sampiyon = kazananEser(es[es.length - 1]);
    assert.equal(s.winnerPid, sampiyon);
    const kaybedenler = es.filter((m) => !m.bye).map((m) => m[m.w === 'a' ? 'b' : 'a']);
    assert.equal(new Set(kaybedenler).size, n - 1);
    assert.ok(!kaybedenler.includes(sampiyon));
    const elendi = new Set();
    for (const k of kayit) {
      assert.ok(!elendi.has(k.a) && !elendi.has(k.b), `${n}: elenen eser tekrar oynadı`);
      const m = es[k.cur];
      elendi.add(m[m.w === 'a' ? 'b' : 'a']);
    }
    // Kazanan ekranı istatistiği: şampiyonun kazandığı gerçek eşleşme sayısı R ya da (bay geçtiyse) R-1.
    const kazandigi = es.filter((m) => !m.bye && kazananEser(m) === sampiyon).length;
    const bayGecti = es.some((m) => m.bye && m.a === sampiyon);
    assert.equal(kazandigi, bayGecti ? R - 1 : R);
  }
});

test('tur adları tüm boyutlarda', () => {
  const beklenen = (n) => {
    if (n === 2) return ['Final'];
    if (n <= 4) return ['Yarı Final', 'Final'];
    if (n <= 7) return ['1. Tur', 'Yarı Final', 'Final'];
    if (n === 8) return ['Çeyrek Final', 'Yarı Final', 'Final'];
    if (n <= 15) return ['1. Tur', 'Çeyrek Final', 'Yarı Final', 'Final'];
    if (n === 16) return ['Son 16', 'Çeyrek Final', 'Yarı Final', 'Final'];
    if (n <= 31) return ['1. Tur', 'Son 16', 'Çeyrek Final', 'Yarı Final', 'Final'];
    if (n === 32) return ['Son 32', 'Son 16', 'Çeyrek Final', 'Yarı Final', 'Final'];
    if (n <= 63) return ['1. Tur', 'Son 32', 'Son 16', 'Çeyrek Final', 'Yarı Final', 'Final'];
    return ['Son 64', 'Son 32', 'Son 16', 'Çeyrek Final', 'Yarı Final', 'Final'];
  };
  for (let n = 2; n <= 64; n++) {
    assert.deepEqual(agacKur(idler(n), tohumlu(n)).turlar.map((t) => t.ad), beklenen(n), `${n} eser`);
  }
  assert.equal(turAdi(2, 3, true), 'Yarı Final');
});

test('eşitlik: 0–0 dahil kura ile; kura iki tarafa da adil', () => {
  assert.deepEqual(kazananBelirle(0, 0, () => 0.49), { w: 'a', tie: true });
  assert.deepEqual(kazananBelirle(0, 0, () => 0.5), { w: 'b', tie: true });
  assert.deepEqual(kazananBelirle(1, 0, () => 0.99), { w: 'a', tie: false });
  let a = 0;
  for (let i = 0; i < 20000; i++) if (kazananBelirle(3, 3, guvenliRastgele).w === 'a') a++;
  assert.ok(a > 9400 && a < 10600, `kura dengesiz: ${a}/20000`);
});

test('siradaki: tamamlanan ağaçta -1, yarım ağaçta ilk oynanabilir eşleşme', () => {
  const a = agacKur(idler(5), tohumlu(3));
  const i = siradaki(a.eslesmeler);
  assert.ok(i >= 0 && a.eslesmeler[i].r === 1);
  const { s } = oynat(5, tohumlu(4));
  assert.equal(siradaki(s.bracket.eslesmeler), -1);
});

// ═════════════════════════ 2. Host döngüsü (sahte Firestore ile) ═════════════════════════

const JS = new URL('../../public/js/', import.meta.url).href;

const SAHTE_FIREBASE = `
const S = () => globalThis.__sahteFirebase;
export const db = { sahte: true };
export const auth = { currentUser: null };
export const doc = (_db, ...p) => ({ tur: 'belge', yol: p.join('/'), id: p[p.length - 1] });
export const collection = (_db, ...p) => ({ tur: 'koleksiyon', yol: p.join('/') });
export const where = (alan, op, deger) => ({ alan, op, deger });
export const query = (k, ...kosullar) => ({ ...k, kosullar });
export const serverTimestamp = () => S().DAMGA;
export const getDoc = (r) => S().getDoc(r);
export const getDocFromServer = (r) => S().getDoc(r);
export const setDoc = (r, v, o) => S().setDoc(r, v, o);
export const runTransaction = (_db, fn) => S().runTransaction(fn);
export const getCountFromServer = (q) => S().getCountFromServer(q);
export const getDocs = (q) => S().getDocs(q);
export const getDocsFromServer = (q) => S().getDocs(q);
`;
const SAHTE_URL = `data:text/javascript,${encodeURIComponent(SAHTE_FIREBASE)}`;

registerHooks({
  resolve(belirtec, baglam, sonraki) {
    if (belirtec === './firebase.js' && baglam.parentURL?.startsWith(JS)) return { url: SAHTE_URL, shortCircuit: true };
    const sonuc = sonraki(belirtec, baglam);
    // Her "cihaz" için ayrı host.js + clock.js kopyası (ayrı saat farkı, ayrı döngü durumu).
    const cihaz = /\?cihaz=\d+$/.exec(baglam.parentURL || '')?.[0];
    if (cihaz && sonuc.url === `${JS}clock.js`) return { ...sonuc, url: sonuc.url + cihaz };
    return sonuc;
  },
});

class Zaman {
  constructor(ms) {
    this.ms_ = ms;
  }
  toMillis() {
    return this.ms_;
  }
}

function kopya(v) {
  if (v === null || typeof v !== 'object' || v instanceof Zaman) return v;
  if (Array.isArray(v)) return v.map(kopya);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, kopya(x)]));
}

function damgala(v, damga, t) {
  if (v === damga) return new Zaman(t);
  if (v === null || typeof v !== 'object' || v instanceof Zaman) return v;
  if (Array.isArray(v)) return v.map((x) => damgala(x, damga, t));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, damgala(x, damga, t)]));
}

const SURE = { introMs: 3000, voteMs: 10000, resultMs: 4000 };

/** Bellek içi Firestore + kurallardaki oy koşulları. Sunucu saati = (sahte) Date.now(). */
class Sunucu {
  DAMGA = Symbol('serverTimestamp');
  belgeler = new Map();
  surumler = new Map();
  cihazlar = [];
  olaylar = [];
  oyKaydi = [];
  sayimlar = [];
  sayimdanSonra = null;
  durumDegisti = null;
  gecikme = () => ({ yukari: 20, asagi: 20 });

  simdi() {
    return Date.now();
  }
  bekle(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  }
  anlik(yol) {
    const v = this.belgeler.get(yol);
    return {
      id: yol.split('/').pop(),
      exists: () => v !== undefined,
      data: () => (v === undefined ? undefined : kopya(v)),
      get: (f) => (v === undefined ? undefined : kopya(v[f])),
    };
  }
  durum() {
    return kopya(this.belgeler.get('state/current'));
  }
  yazHemen(yol, veri, tur = 'set') {
    const t = this.simdi();
    const yeni = damgala(veri, this.DAMGA, t);
    const eski = this.belgeler.get(yol);
    let son;
    if (tur === 'update') {
      if (!eski) throw Object.assign(new Error('belge yok'), { code: 'not-found' });
      son = { ...eski, ...yeni };
    } else if (tur === 'merge') son = { ...(eski || {}), ...yeni };
    else son = yeni;
    this.belgeler.set(yol, son);
    this.surumler.set(yol, (this.surumler.get(yol) || 0) + 1);
    if (yol === 'state/current') {
      this.olaylar.push({ t, ...kopya(son) });
      this.durumDegisti?.(kopya(son));
      // Her cihazın canlı dinleyicisi (onSnapshot) biraz gecikmeyle yeni durumu alır.
      for (const c of this.cihazlar) {
        const v = kopya(son);
        setTimeout(() => c.host.hostDurum(v, false), c.izlemeGecikmesi);
      }
    }
  }
  async getDoc(ref) {
    const g = this.gecikme('getDoc', ref.yol);
    await this.bekle(g.yukari);
    const a = this.anlik(ref.yol);
    await this.bekle(g.asagi);
    return a;
  }
  async setDoc(ref, veri, sec) {
    const g = this.gecikme('setDoc', ref.yol);
    await this.bekle(g.yukari);
    this.yazHemen(ref.yol, veri, sec?.merge ? 'merge' : 'set');
    await this.bekle(g.asagi);
  }
  say(q) {
    const onek = `${q.yol}/`;
    let n = 0;
    for (const [yol, v] of this.belgeler) {
      if (!yol.startsWith(onek) || yol.slice(onek.length).includes('/')) continue;
      if ((q.kosullar || []).every((k) => k.op === '==' && v[k.alan] === k.deger)) n++;
    }
    return n;
  }
  async getDocs(q) {
    const g = this.gecikme('list', q.yol);
    await this.bekle(g.yukari);
    const onek = `${q.yol}/`;
    const belgeler = [];
    for (const [yol, v] of this.belgeler) {
      if (!yol.startsWith(onek) || yol.slice(onek.length).includes('/')) continue;
      belgeler.push({ id: yol.slice(onek.length), get: (f) => kopya(v[f]), data: () => kopya(v) });
    }
    this.sayimlar.push({ t: this.simdi(), yol: q.yol, kosul: 'liste', n: belgeler.length });
    this.sayimdanSonra?.(q, belgeler.length);
    await this.bekle(g.asagi);
    return { size: belgeler.length, forEach: (fn) => belgeler.forEach(fn), docs: belgeler };
  }
  /** firestore.rules → closesOnlyAfterWindow: oylama süresi (+1 sn) dolmadan voting fazından çıkılamaz. */
  kapanisKurali(eski, yeni) {
    if (!eski || eski.status !== 'running' || eski.phase !== 'voting') return true;
    if ((yeni.runId ?? '') !== (eski.runId ?? '') || yeni.phase === 'voting') return true;
    return this.simdi() >= eski.phaseAt.toMillis() + eski.voteMs + 1000;
  }
  async getCountFromServer(q) {
    const g = this.gecikme('count', q.yol);
    await this.bekle(g.yukari);
    const n = this.say(q);
    this.sayimlar.push({ t: this.simdi(), yol: q.yol, kosul: q.kosullar?.[0]?.deger ?? '*', n });
    this.sayimdanSonra?.(q, n);
    await this.bekle(g.asagi);
    return { data: () => ({ count: n }) };
  }
  async runTransaction(fn) {
    for (let deneme = 0; deneme < 5; deneme++) {
      const okunan = new Map();
      const yazilar = [];
      const tx = {
        get: async (ref) => {
          const g = this.gecikme('txGet', ref.yol);
          await this.bekle(g.yukari);
          okunan.set(ref.yol, this.surumler.get(ref.yol) || 0);
          const a = this.anlik(ref.yol);
          await this.bekle(g.asagi);
          return a;
        },
        update: (ref, veri) => {
          yazilar.push([ref.yol, veri, 'update']);
          return tx;
        },
        set: (ref, veri, sec) => {
          yazilar.push([ref.yol, veri, sec?.merge ? 'merge' : 'set']);
          return tx;
        },
      };
      const sonuc = await fn(tx);
      const g = this.gecikme('commit', '');
      await this.bekle(g.yukari);
      const cakisma = [...okunan].some(([y, s]) => (this.surumler.get(y) || 0) !== s);
      if (!cakisma) {
        for (const [y, v, t] of yazilar) {
          if (y !== 'state/current') continue;
          const eski = this.belgeler.get(y);
          const yeni = t === 'set' ? v : { ...(eski || {}), ...v };
          if (!this.kapanisKurali(eski, yeni)) {
            await this.bekle(g.asagi);
            throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
          }
        }
        for (const [y, v, t] of yazilar) this.yazHemen(y, v, t);
      }
      await this.bekle(g.asagi);
      if (!cakisma) return sonuc;
    }
    throw Object.assign(new Error('transaction aborted'), { code: 'aborted' });
  }
  /** firestore.rules → voteOk ile aynı koşullar (sunucu saatinde değerlendirilir). */
  oyVer(uid, key, secim) {
    const g = this.belgeler.get('state/current');
    const p = this.belgeler.get(`participants/${uid}`);
    const yol = `matches/${key}/votes/${uid}`;
    const t = this.simdi();
    const kabul =
      !!g &&
      g.status === 'running' &&
      g.phase === 'voting' &&
      g.matchKey === key &&
      t < g.phaseAt.toMillis() + g.voteMs + 1000 &&
      !!p &&
      p.approved === true &&
      !this.belgeler.has(yol) &&
      (secim === 'a' || secim === 'b');
    if (kabul) this.yazHemen(yol, { choice: secim, at: this.DAMGA });
    this.oyKaydi.push({ t, uid, key, secim, kabul });
    return kabul;
  }
  kabulEdilen(key) {
    return this.oyKaydi.filter((o) => o.key === key && o.kabul);
  }
}

let cihazNo = 0;
async function cihazAc(sunucu, { izlemeGecikmesi = 30 } = {}) {
  const no = ++cihazNo;
  const host = await import(`${JS}host.js?cihaz=${no}`);
  const saat = await import(`${JS}clock.js?cihaz=${no}`);
  const c = { no, host, saat, izlemeGecikmesi };
  // Yönetici telefonu katılımcı listesini canlı dinler; yalnızca onaylıların oyu sayılır.
  host.hostOnaylilar(
    () => new Set([...sunucu.belgeler].filter(([y, v]) => y.startsWith('participants/') && v.approved === true).map(([y]) => y.split('/')[1])),
  );
  sunucu.cihazlar.push(c);
  host.hostDurum(sunucu.durum() ?? null, false);
  return c;
}

async function bosalt() {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
}

/** Sahte zamanı küçük adımlarla ilerletir; her adımda bekleyen söz (promise) zincirlerini boşaltır. */
let aktifSaat = null;
async function ilerlet(ms, adim = 10) {
  for (let t = 0; t < ms; t += adim) {
    aktifSaat.tick(adim);
    await bosalt();
  }
}

async function kosulaKadar(kosul, enFazla = 600_000, adim = 10) {
  for (let t = 0; t < enFazla; t += adim) {
    if (kosul()) return true;
    aktifSaat.tick(adim);
    await bosalt();
  }
  return kosul();
}

function sahneKur(t, { n = 2, katilimci = [] } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_800_000_000_000 });
  aktifSaat = t.mock.timers;
  const s = new Sunucu();
  globalThis.__sahteFirebase = s;
  const ids = idler(n);
  for (const id of ids) s.yazHemen(`artists/${id}`, { name: `Boyayan ${id}`, createdAt: s.DAMGA });
  for (const u of katilimci) s.yazHemen(`participants/${u}`, { name: u, joinedAt: s.DAMGA, approved: true });
  return { s, ids };
}

function baslat(s, ids, ekstra = {}, rand = tohumlu(5)) {
  s.yazHemen('state/current', {
    ...baslangicDurumu(ids, 'run1', SURE, rand),
    paintingCount: ids.length,
    joinOpen: true,
    phaseAt: s.DAMGA,
    ...ekstra,
  });
}

function kapat(...cihazlar) {
  for (const c of cihazlar) c.host.hostDurdur();
}

test('yapilacakAdim: faz / duraklatma / eksik phaseAt tablosu', async (t) => {
  const { s } = sahneKur(t);
  const c = await cihazAc(s);
  const { yapilacakAdim, KAPANIS_PAYI } = c.host;
  const T = 1_000_000;
  const d = (ek) => ({ status: 'running', bracket: {}, phaseAt: T, ...SURE, paused: false, ...ek });
  assert.equal(yapilacakAdim(null, T), null);
  assert.equal(yapilacakAdim(d({ status: 'finished' }), T + 1e9), null);
  assert.equal(yapilacakAdim(d({ phase: 'intro', phaseAt: null }), T + 1e9), null);
  assert.equal(yapilacakAdim(d({ phase: 'intro' }), T + SURE.introMs - 1), null);
  assert.equal(yapilacakAdim(d({ phase: 'intro' }), T + SURE.introMs), 'oylamaBaslat');
  assert.equal(yapilacakAdim(d({ phase: 'intro', paused: true }), T + 1e9), null);
  assert.equal(yapilacakAdim(d({ phase: 'voting' }), T + SURE.voteMs + KAPANIS_PAYI - 1), null);
  assert.equal(yapilacakAdim(d({ phase: 'voting', paused: true }), T + SURE.voteMs + KAPANIS_PAYI), 'oylamaKapat');
  assert.equal(yapilacakAdim(d({ phase: 'closing' }), T), 'sonucYaz');
  assert.equal(yapilacakAdim(d({ phase: 'result' }), T + SURE.resultMs), 'ilerle');
  assert.equal(yapilacakAdim(d({ phase: 'result', paused: true }), T + 1e9), null);
  // Kapanış payı, kurallardaki 1 sn toleransın üstünde olmalı.
  assert.ok(KAPANIS_PAYI > 1000);
});

test('iki yönetici cihazı aynı anda açıkken turnuva bir kez ve doğru ilerler; oylar eksiksiz sayılır', async (t) => {
  const uidler = ['u1', 'u2', 'u3', 'u4', 'u5'];
  const { s, ids } = sahneKur(t, { n: 6, katilimci: uidler });
  const rand = tohumlu(77);
  // Katılımcılar her eşleşmede oylama süresi içinde rastgele bir anda oy verir.
  const planlanan = new Set();
  s.durumDegisti = (g) => {
    if (g.status !== 'running' || g.phase !== 'voting' || planlanan.has(g.matchKey)) return;
    planlanan.add(g.matchKey);
    for (const u of uidler) {
      const ne = rand() < 0.6 ? 'a' : 'b';
      setTimeout(() => s.oyVer(u, g.matchKey, ne), 200 + Math.floor(rand() * (g.voteMs - 400)));
    }
  };
  const c1 = await cihazAc(s, { izlemeGecikmesi: 30 });
  const c2 = await cihazAc(s, { izlemeGecikmesi: 140 });
  baslat(s, ids);
  c1.host.hostBaslat();
  c2.host.hostBaslat();
  assert.ok(await kosulaKadar(() => s.durum().status === 'finished', 400_000), 'turnuva bitmedi');
  kapat(c1, c2);

  const g = s.durum();
  const es = g.bracket.eslesmeler;
  const final = es[es.length - 1];
  assert.equal(g.winner.pid, kazananEser(final));
  assert.equal(g.winner.name, `Boyayan ${g.winner.pid}`);
  assert.equal(g.paused, false);
  for (const [idx, m] of es.entries()) {
    if (m.bye) continue;
    const oylar = s.kabulEdilen(eslesmeAnahtari('run1', idx));
    assert.equal(m.va, oylar.filter((o) => o.secim === 'a').length, `eşleşme ${idx}: A oyu`);
    assert.equal(m.vb, oylar.filter((o) => o.secim === 'b').length, `eşleşme ${idx}: B oyu`);
    assert.equal(oylar.length, uidler.length, `eşleşme ${idx}: herkesin oyu süresinde kabul edilmeli`);
  }
  // Durum belgesine yazılan faz dizisi: her eşleşme için tam bir oylama ve bir sonuç, tekrar yok.
  const dizi = s.olaylar.filter((o) => o.status === 'running').map((o) => `${o.cur}:${o.phase}`);
  assert.equal(new Set(dizi).size, dizi.length, `tekrarlanan geçiş var: ${dizi.join(' ')}`);
  assert.equal(dizi.filter((x) => x.endsWith(':voting')).length, ids.length - 1);
  assert.equal(dizi.filter((x) => x.endsWith(':result')).length, ids.length - 1);
  assert.equal(dizi.filter((x) => x.endsWith(':intro')).length, g.bracket.R);
});

test('bekleyen yazma (hasPendingWrites) varken döngü adım atmaz, yazma onaylanınca devam eder', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2 });
  const c = await cihazAc(s);
  baslat(s, ids);
  c.host.hostBaslat();
  await ilerlet(100);
  c.host.hostDurum(s.durum(), true);
  await ilerlet(SURE.introMs + 2000);
  assert.equal(s.durum().phase, 'intro', 'bekleyen yazma varken faz değişmemeli');
  c.host.hostDurum(s.durum(), false);
  await ilerlet(1000);
  assert.equal(s.durum().phase, 'voting');
  kapat(c);
});

test('duraklatma: tanıtımda bekler, oylamayı yine kapatır, sonuçta bekler; devam edince ilerler', async (t) => {
  const { s, ids } = sahneKur(t, { n: 4, katilimci: ['u1'] });
  const c = await cihazAc(s);
  baslat(s, ids, { paused: true });
  c.host.hostBaslat();
  await ilerlet(SURE.introMs + 5000);
  assert.equal(s.durum().phase, 'intro', 'duraklatılmış tanıtım beklemeli');
  s.yazHemen('state/current', { paused: false }, 'update');
  await ilerlet(1000);
  assert.equal(s.durum().phase, 'voting');
  s.yazHemen('state/current', { paused: true }, 'update');
  await ilerlet(SURE.voteMs + 2500);
  assert.equal(s.durum().phase, 'result', 'duraklatma o anki oylamayı yine de bitirmeli');
  const cur = s.durum().cur;
  await ilerlet(SURE.resultMs + 5000);
  assert.equal(s.durum().phase, 'result', 'duraklatılmışken sonuçtan sonra beklemeli');
  assert.equal(s.durum().cur, cur);
  s.yazHemen('state/current', { paused: false }, 'update');
  await ilerlet(1000);
  assert.notEqual(s.durum().cur, cur, 'devam edince sıradaki eşleşmeye geçmeli');
  kapat(c);
});

test('telefon oylama sırasında uyuyup çok geç uyanırsa: süresinde verilen oylar sayılır, geç oylar reddedilir, sonuç tam süre gösterilir', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1', 'u2', 'u3'] });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const T = s.durum().phaseAt.toMillis();
  const key = s.durum().matchKey;
  c.host.hostBaslat();
  setTimeout(() => s.oyVer('u1', key, 'a'), 1000);
  setTimeout(() => s.oyVer('u2', key, 'b'), 2000);
  setTimeout(() => c.host.hostDurdur(), 3000); // ekran kilitlendi
  setTimeout(() => s.oyVer('u3', key, 'a'), 30_000); // süre çoktan doldu
  await ilerlet(5 * 60_000, 50);
  assert.equal(s.durum().phase, 'voting', 'host uyurken faz değişmemeli');
  c.host.hostBaslat(); // ekran açıldı
  await ilerlet(1000);
  const g = s.durum();
  assert.equal(g.phase, 'result');
  assert.deepEqual([g.bracket.eslesmeler[g.cur].va, g.bracket.eslesmeler[g.cur].vb], [1, 1]);
  assert.equal(s.kabulEdilen(key).length, 2);
  assert.ok(g.phaseAt.toMillis() > T + 5 * 60_000, 'sonuç zamanı uyanma anından başlamalı');
  await ilerlet(SURE.resultMs - 1500);
  assert.equal(s.durum().phase, 'result', 'sonuç ekranı tam süre kalmalı');
  kapat(c);
});

/**
 * Saat eşitlemesini, /saat.txt HEAD yanıtlarının `Date` başlığını taklit eden sahte bir fetch ile yaptırır.
 * gercekFark: sunucu saati − telefon saati. gecikmeler: her örnek için [gidiş, dönüş] ms (yoksa 40/40).
 */
async function sahteSaatleEsitle(c, gercekFark, gecikmeler = []) {
  let n = 0;
  const eski = globalThis.fetch;
  globalThis.fetch = async () => {
    const [gidis, donus] = gecikmeler[n++] || [40, 40];
    await new Promise((r) => setTimeout(r, gidis));
    const sunucu = Date.now() + gercekFark;
    await new Promise((r) => setTimeout(r, donus));
    return { headers: { get: (h) => (h.toLowerCase() === 'date' ? new Date(Math.floor(sunucu / 1000) * 1000).toUTCString() : null) } };
  };
  try {
    const p = c.saat.saatEsitle(true);
    await ilerlet(9000);
    await p;
  } finally {
    globalThis.fetch = eski;
  }
  return c.saat.saatFarki();
}

test('saat eşitleme (Date başlığı): gerçek farkı ~0,3 sn içinde bulur; 3 sn geciken örnek ölçümü bozmaz', async (t) => {
  const { s } = sahneKur(t);
  for (const gercek of [0, 2700, -4200]) {
    const c = await cihazAc(s);
    const fark = await sahteSaatleEsitle(c, gercek, [[40, 40], [3000, 50], [40, 40]]);
    assert.ok(Math.abs(fark - gercek) < 300, `gerçek fark ${gercek} ms, ölçülen ${fark} ms`);
  }
});

test('yönetici saati ileri ölçülse bile oylama süresinden önce kapanmaz; kabul edilen her oy sayılır', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1', 'u2'] });
  const c = await cihazAc(s);
  // Telefon kendini sunucudan 1,5 sn geride sanıyor → kapanmayı 1,5 sn erken dener.
  await sahteSaatleEsitle(c, 1500);
  baslat(s, ids, { phase: 'voting' });
  const g0 = s.durum();
  const key = g0.matchKey;
  const T = g0.phaseAt.toMillis();
  c.host.hostBaslat();
  setTimeout(() => s.oyVer('u1', key, 'b'), 2000);
  // Son saniyede dokunulup yolda kalan oy: kurallara göre süre + 1 sn dolmadan ulaşırsa kabul edilir.
  setTimeout(() => s.oyVer('u2', key, 'a'), g0.voteMs + 700);
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 60_000));
  kapat(c);
  const kapanis = s.olaylar.find((o) => o.phase === 'closing');
  assert.ok(kapanis && kapanis.t >= T + g0.voteMs + 1000, `oylama erken kapandı: ${kapanis?.t - T} ms`);
  const m = s.durum().bracket.eslesmeler[s.durum().cur];
  assert.equal(s.kabulEdilen(key).length, 2, 'süresinde gelen iki oy da kabul edilmeli');
  assert.equal(m.va + m.vb, 2, 'kabul edilen her oy sayılmalı');
});

test('kapanıştan sonra gelen oy kurallarca reddedilir; sayılmayan kabul edilmiş oy kalmaz', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1', 'u2'] });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  c.host.hostBaslat();
  setTimeout(() => s.oyVer('u1', key, 'b'), 2000);
  // Kapanış yazılır yazılmaz (sayımdan önce) geç bir oy denenir.
  let gecOy = null;
  assert.ok(await kosulaKadar(() => s.durum().phase !== 'voting', 60_000));
  if (s.durum().phase === 'closing') gecOy = s.oyVer('u2', key, 'a');
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 60_000));
  kapat(c);
  const m = s.durum().bracket.eslesmeler[s.durum().cur];
  assert.equal(gecOy, false);
  assert.equal(m.va + m.vb, s.kabulEdilen(key).length);
});

test('oylama sürerken çıkarılan katılımcının o eşleşmedeki oyu sonuca sayılmaz', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1', 'u2', 'kopya'] });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  c.host.hostBaslat();
  setTimeout(() => s.oyVer('u1', key, 'a'), 1000);
  setTimeout(() => s.oyVer('kopya', key, 'b'), 1500);
  setTimeout(() => s.oyVer('u2', key, 'b'), 2000);
  // Yönetici, aynı kişinin ikinci cihazı olduğunu fark edip "kopya"yı oylama sürerken çıkarır.
  setTimeout(() => s.yazHemen('participants/kopya', { approved: false }, 'update'), 4000);
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 60_000));
  kapat(c);
  const m = s.durum().bracket.eslesmeler[s.durum().cur];
  assert.deepEqual({ va: m.va, vb: m.vb }, { va: 1, vb: 1 }, 'çıkarılan katılımcının oyu sayıldı');
});
