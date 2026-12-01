// Mantık denetimi (tur 2): host döngüsü (kapanış/sayım, yenileme, duraklat-devam, iptal) ve saat eşitleme.
//
// host.js ve clock.js gerçek halleriyle Node'da çalışır; ./firebase.js, bellek içi sahte bir Firestore ile değiştirilir.
// Bu sahte sunucu, ilk turdaki taklitten farklı olarak Firestore web SDK'sının bağlantı davranışını da modeller:
//   - agKopuk: ağ tamamen yok. İşlemler (transaction) ve sayım RPC'leri 'unavailable' ile başarısız olur.
//   - izlemeKopuk: dinleme (Listen/watch) akışı kopuk; SDK kendini "Offline" sayar. Bu durumda
//       getDocs/getDoc (varsayılan kaynak) hata vermez, ÖNBELLEKTEN döner (metadata.fromCache = true);
//       getDocsFromServer/getDocFromServer ise 'unavailable' ile başarısız olur.
//     İşlemler ve sayım ayrı RPC'lerle gittiği için dinleme akışı kopukken de çalışır. Ağ geri gelince
//     dinleme akışı üstel geri çekilmeyle (backoff) birkaç saniye geç bağlanır; bu aralık gerçek telefonlarda olağandır.
//   Yönetici telefonu oyları dinlemez; bu yüzden önbellekte oy belgesi yoktur.
// Oy yazımı ve kapanış, firestore.rules'taki voteOk / closesOnlyAfterWindow koşullarıyla kabul/ret edilir.
//
// [BULGU] ile başlayan testler bir hatayı gösterir: DOĞRU davranışı bekler, hata varken başarısız olur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { baslangicDurumu } from '../../public/js/bracket.js';

const JS = new URL('../../public/js/', import.meta.url).href;

// firebase.js'in dışa aktardıklarının tamamı (+ birkaç yardımcı): düzeltilmiş bir host.js başka bir okuma
// fonksiyonu içe aktarırsa bu dosya yine yüklenebilsin.
const SAHTE_FIREBASE = `
const S = () => globalThis.__sahteFirebase2;
export const emulator = false;
export const app = {};
export const auth = { currentUser: null };
export const db = { sahte: true };
export const firebaseBaslat = async () => {};
export const onAuthStateChanged = () => () => {};
export const signInAnonymously = async () => {};
export const signInWithEmailAndPassword = async () => {};
export const signOut = async () => {};
export const doc = (_db, ...p) => ({ tur: 'belge', yol: p.join('/'), id: p[p.length - 1] });
export const collection = (_db, ...p) => ({ tur: 'koleksiyon', yol: p.join('/') });
export const where = (alan, op, deger) => ({ alan, op, deger });
export const query = (k, ...kosullar) => ({ ...k, kosullar });
export const serverTimestamp = () => S().DAMGA;
export const increment = (n) => ({ __artis: n });
export const deleteField = () => ({ __sil: true });
export const getDoc = (r) => S().getDoc(r, 'varsayilan');
export const getDocFromServer = (r) => S().getDoc(r, 'sunucu');
export const getDocFromCache = (r) => S().getDoc(r, 'onbellek');
export const getDocs = (q) => S().getDocs(q, 'varsayilan');
export const getDocsFromServer = (q) => S().getDocs(q, 'sunucu');
export const getDocsFromCache = (q) => S().getDocs(q, 'onbellek');
export const setDoc = (r, v, o) => S().setDoc(r, v, o);
export const updateDoc = (r, v) => S().setDoc(r, v, { guncelle: true });
export const runTransaction = (_db, fn) => S().runTransaction(fn);
export const getCountFromServer = (q) => S().getCountFromServer(q);
export const onSnapshot = () => () => {};
export const writeBatch = () => { throw new Error('bu testte kullanılmaz'); };
`;
const SAHTE_URL = `data:text/javascript,${encodeURIComponent(SAHTE_FIREBASE)}`;

registerHooks({
  resolve(belirtec, baglam, sonraki) {
    if (belirtec === './firebase.js' && baglam.parentURL?.startsWith(JS)) return { url: SAHTE_URL, shortCircuit: true };
    const sonuc = sonraki(belirtec, baglam);
    // Her "cihaz" (telefon) kendi host.js + clock.js kopyasını kullanır (ayrı saat farkı, ayrı döngü durumu).
    const cihaz = /\?cihaz=\d+$/.exec(baglam.parentURL || '')?.[0];
    if (cihaz && sonuc.url.startsWith(JS) && !sonuc.url.includes('?')) return { ...sonuc, url: sonuc.url + cihaz };
    return sonuc;
  },
});

// ───────── Bellek içi Firestore ─────────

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
// app.js'teki SIFIRLANMIS (iptal / yeni turnuva için sıfırla).
const SIFIRLANMIS = { status: 'lobby', runId: null, bracket: null, cur: null, matchKey: null, phase: null, phaseAt: null, paused: false, winner: null, startedAt: null, finishedAt: null };

const hata = (kod) => Object.assign(new Error(kod), { code: kod });

class Sunucu {
  DAMGA = Symbol('serverTimestamp');
  belgeler = new Map();
  surumler = new Map();
  cihazlar = [];
  olaylar = []; // state/current'a yapılan her yazım (zamanıyla)
  oyKaydi = [];
  listelemeler = []; // oy koleksiyonu okumaları: { t, yol, onbellek, n }
  agKopuk = false;
  izlemeKopuk = false;
  teslimde = null; // (cihaz, durum) => void : bir cihazın canlı dinleyicisi yeni durumu aldıktan hemen sonra
  gecikme = () => ({ yukari: 20, asagi: 20 });

  simdi() {
    return Date.now();
  }
  bekle(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  }
  durum() {
    return kopya(this.belgeler.get('state/current'));
  }
  liste(yol) {
    const onek = `${yol}/`;
    const out = [];
    for (const [y, v] of this.belgeler) {
      if (!y.startsWith(onek) || y.slice(onek.length).includes('/')) continue;
      out.push({ id: y.slice(onek.length), v });
    }
    return out;
  }
  yazHemen(yol, veri, tur = 'set') {
    const t = this.simdi();
    const yeni = damgala(veri, this.DAMGA, t);
    const eski = this.belgeler.get(yol);
    let son;
    if (tur === 'update') {
      if (!eski) throw hata('not-found');
      son = { ...eski, ...yeni };
    } else if (tur === 'merge') son = { ...(eski || {}), ...yeni };
    else son = yeni;
    this.belgeler.set(yol, son);
    this.surumler.set(yol, (this.surumler.get(yol) || 0) + 1);
    if (yol === 'state/current') {
      this.olaylar.push({ t, ...kopya(son) });
      for (const c of this.cihazlar) {
        const v = kopya(son);
        setTimeout(() => this.teslimEt(c, v), c.izlemeGecikmesi);
      }
    }
  }
  /** Canlı dinleyici (onSnapshot) yeni durumu cihaza iletir; dinleme akışı kopuksa bağlantı dönünce en güncelini iletir. */
  teslimEt(c, v) {
    if (this.izlemeKopuk) {
      c.teslimBekliyor = true;
      return;
    }
    c.host.hostDurum(v ?? null, false);
    this.teslimde?.(c, v);
  }
  izlemeyiAc() {
    this.izlemeKopuk = false;
    for (const c of this.cihazlar) {
      if (!c.teslimBekliyor) continue;
      c.teslimBekliyor = false;
      this.teslimEt(c, this.durum());
    }
  }
  cevrimdisi() {
    return this.agKopuk || this.izlemeKopuk;
  }
  /** Bu cihazın dinlediği (dolayısıyla önbellekte bulunan) belgeler. */
  onbellekteMi(yol) {
    return /^(state|artists|participants)\//.test(yol);
  }
  okumalar = []; // getDoc çağrıları: { t, yol }
  basarisizOkuma = new Set(); // bir kez 'unavailable' ile başarısız olacak belge yolları
  anlik(yol, fromCache) {
    const v = this.belgeler.get(yol);
    return {
      id: yol.split('/').pop(),
      exists: () => v !== undefined,
      data: () => (v === undefined ? undefined : kopya(v)),
      get: (f) => (v === undefined ? undefined : kopya(v[f])),
      metadata: { fromCache, hasPendingWrites: false },
    };
  }
  async getDoc(ref, kaynak) {
    const g = this.gecikme('getDoc', ref.yol);
    this.okumalar.push({ t: this.simdi(), yol: ref.yol });
    await this.bekle(g.yukari);
    if (this.basarisizOkuma.delete(ref.yol)) throw hata('unavailable');
    if (this.cevrimdisi() || kaynak === 'onbellek') {
      if (kaynak === 'sunucu' || !this.onbellekteMi(ref.yol)) throw hata('unavailable');
      return this.anlik(ref.yol, true);
    }
    const a = this.anlik(ref.yol, false);
    await this.bekle(g.asagi);
    return a;
  }
  async getDocs(q, kaynak) {
    const g = this.gecikme('list', q.yol);
    await this.bekle(g.yukari);
    const onbellek = this.cevrimdisi() || kaynak === 'onbellek';
    if (onbellek && kaynak === 'sunucu') throw hata('unavailable');
    // Yönetici telefonu oyları dinlemez: önbellekte oy belgesi yoktur.
    const ham = onbellek && q.yol.startsWith('matches/') ? [] : this.liste(q.yol);
    const belgeler = ham.map(({ id, v }) => ({
      id,
      exists: () => true,
      get: (f) => kopya(v[f]),
      data: () => kopya(v),
      metadata: { fromCache: onbellek, hasPendingWrites: false },
    }));
    if (q.yol.startsWith('matches/')) this.listelemeler.push({ t: this.simdi(), yol: q.yol, onbellek, n: belgeler.length });
    await this.bekle(g.asagi);
    return {
      size: belgeler.length,
      empty: belgeler.length === 0,
      docs: belgeler,
      forEach: (fn) => belgeler.forEach(fn),
      metadata: { fromCache: onbellek, hasPendingWrites: false },
    };
  }
  async setDoc(ref, veri, sec) {
    const g = this.gecikme('setDoc', ref.yol);
    await this.bekle(g.yukari);
    if (this.agKopuk) throw hata('unavailable');
    this.yazHemen(ref.yol, veri, sec?.guncelle ? 'update' : sec?.merge ? 'merge' : 'set');
    await this.bekle(g.asagi);
  }
  async getCountFromServer(q) {
    const g = this.gecikme('count', q.yol);
    await this.bekle(g.yukari);
    if (this.agKopuk) throw hata('unavailable');
    const n = this.liste(q.yol).length;
    await this.bekle(g.asagi);
    return { data: () => ({ count: n }) };
  }
  /** firestore.rules → closesOnlyAfterWindow. */
  kapanisKurali(eski, yeni) {
    if (!eski || eski.status !== 'running' || eski.phase !== 'voting') return true;
    if ((yeni.runId ?? '') !== (eski.runId ?? '') || yeni.phase === 'voting') return true;
    return this.simdi() >= eski.phaseAt.toMillis() + eski.voteMs + 1000;
  }
  async runTransaction(fn) {
    for (let deneme = 0; deneme < 5; deneme++) {
      const okunan = new Map();
      const yazilar = [];
      const tx = {
        get: async (ref) => {
          const g = this.gecikme('txGet', ref.yol);
          await this.bekle(g.yukari);
          if (this.agKopuk) throw hata('unavailable');
          okunan.set(ref.yol, this.surumler.get(ref.yol) || 0);
          const a = this.anlik(ref.yol, false);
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
      if (this.agKopuk) throw hata('unavailable');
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
    throw hata('aborted');
  }
  /** firestore.rules → voteOk (sunucu saatinde). */
  oyVer(uid, key, secim) {
    const g = this.belgeler.get('state/current');
    const p = this.belgeler.get(`participants/${uid}`);
    const yol = `matches/${key}/votes/${uid}`;
    const t = this.simdi();
    const kabul =
      !this.agKopuk &&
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

const onayliKume = (s) =>
  new Set([...s.belgeler].filter(([y, v]) => y.startsWith('participants/') && v.approved === true).map(([y]) => y.split('/')[1]));

// ───────── Sahne yardımcıları ─────────

let cihazNo = 0;
/** Yönetici telefonu: kendi host.js + clock.js kopyası. onaylilar: katılımcı listesi (null = henüz yüklenmedi). */
async function cihazAc(s, { izlemeGecikmesi = 30, onaylilar } = {}) {
  const no = ++cihazNo;
  const host = await import(`${JS}host.js?cihaz=${no}`);
  const saat = await import(`${JS}clock.js?cihaz=${no}`);
  const c = { no, host, saat, izlemeGecikmesi, hatalar: [] };
  host.hostOnaylilar(onaylilar ?? (() => onayliKume(s)));
  host.hostDinle((h) => {
    if (h) c.hatalar.push(h.mesaj);
  });
  s.cihazlar.push(c);
  host.hostDurum(s.durum() ?? null, false);
  return c;
}

async function bosalt() {
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
}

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

const idler = (n) => Array.from({ length: n }, (_, i) => `e${i + 1}`);

/** Sabit kura: kazananBelirle'de eşitlikte hep 'a' (rand < 0.5), ağaç karıştırması belirlenimci. */
const sabit = () => 0.3;

function sahneKur(t, { n = 2, katilimci = [], simdi = 1_800_000_000_000 } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: simdi });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  aktifSaat = t.mock.timers;
  const s = new Sunucu();
  globalThis.__sahteFirebase2 = s;
  const ids = idler(n);
  for (const id of ids) s.yazHemen(`artists/${id}`, { name: `Boyayan ${id}`, createdAt: s.DAMGA });
  for (const u of katilimci) s.yazHemen(`participants/${u}`, { name: u, joinedAt: s.DAMGA, approved: true });
  return { s, ids };
}

function baslat(s, ids, ekstra = {}, runId = 'run1') {
  s.yazHemen('state/current', {
    ...baslangicDurumu(ids, runId, SURE, sabit),
    paintingCount: ids.length,
    joinOpen: true,
    phaseAt: s.DAMGA,
    ...ekstra,
  });
}

function kapat(...cihazlar) {
  for (const c of cihazlar) c.host.hostDurdur();
}

const fazlar = (s, runId) => s.olaylar.filter((o) => o.status === 'running' && (!runId || o.runId === runId)).map((o) => `${o.cur}:${o.phase}`);

// ═════════════════════ 1. Kapanış ve sayım ═════════════════════

test('[BULGU] kapanışta Wi-Fi kısa süre giderse oylar önbellekten (boş) sayılıp sonuç 0–0 kura ile yazılmamalı', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1', 'u2', 'u3'] });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  setTimeout(() => s.oyVer('u1', key, 'a'), 1000);
  setTimeout(() => s.oyVer('u2', key, 'a'), 2000);
  setTimeout(() => s.oyVer('u3', key, 'b'), 3000);
  // "closing" bu telefona ulaştığı anda Wi-Fi 5 sn gider. Ağ dönünce işlemler (RPC) hemen çalışır;
  // dinleme akışı ise geri çekilme yüzünden 6 sn daha kopuk kalır (SDK "Offline").
  let koptu = false;
  s.teslimde = (_c, v) => {
    if (v?.phase !== 'closing' || koptu) return;
    koptu = true;
    s.agKopuk = true;
    s.izlemeKopuk = true;
    setTimeout(() => {
      s.agKopuk = false;
    }, 5000);
    setTimeout(() => s.izlemeyiAc(), 11_000);
  };
  c.host.hostBaslat();
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 120_000), 'sonuç yazılmadı');
  await ilerlet(12_000);
  kapat(c);
  assert.equal(s.kabulEdilen(key).length, 3, 'üç oy da süresinde kabul edilmiş olmalı');
  const m = s.durum().bracket.eslesmeler[0];
  const okumalar = s.listelemeler.map((l) => `${l.onbellek ? 'önbellek' : 'sunucu'}:${l.n}`).join(', ');
  assert.deepEqual(
    { va: m.va, vb: m.vb, tie: m.tie },
    { va: 2, vb: 1, tie: false },
    `kurallar 3 oyu (A 2 – B 1) kabul etti, sonuç A ${m.va} – B ${m.vb}${m.tie ? ' (kura)' : ''} yazıldı; oy okumaları: ${okumalar}`,
  );
});

test('kapanış fazında yönetici sayfası yenilenirse (katılımcı listesi geç yüklenir) yeni host sonucu bir kez ve doğru yazar', async (t) => {
  const { s, ids } = sahneKur(t, { n: 4, katilimci: ['u1', 'u2', 'u3'] });
  const c1 = await cihazAc(s);
  let listeHazir = false;
  const c2 = await cihazAc(s, { onaylilar: () => (listeHazir ? onayliKume(s) : null) });
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  setTimeout(() => s.oyVer('u1', key, 'b'), 1000);
  setTimeout(() => s.oyVer('u2', key, 'b'), 2000);
  setTimeout(() => s.oyVer('u3', key, 'a'), 3000);
  let yenilendi = false;
  s.teslimde = (c, v) => {
    if (c !== c1 || v?.phase !== 'closing' || yenilendi) return;
    yenilendi = true;
    c1.host.hostDurdur(); // sayfa yenileniyor: eski döngü durdu
    c2.host.hostBaslat(); // yeni sayfa: durum "closing", katılımcı listesi 2,5 sn sonra gelir
    setTimeout(() => {
      listeHazir = true;
    }, 2500);
  };
  c1.host.hostBaslat();
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result' || s.durum().cur !== 0, 60_000));
  assert.ok(yenilendi, 'senaryo: kapanışta yenileme olmalıydı');
  await ilerlet(2000);
  kapat(c1, c2);
  const m = s.durum().bracket.eslesmeler[0];
  assert.deepEqual({ va: m.va, vb: m.vb, w: m.w }, { va: 1, vb: 2, w: 'b' });
  const dizi = fazlar(s);
  assert.equal(dizi.filter((x) => x === '0:result').length, 1, `sonuç bir kez yazılmalı: ${dizi.join(' ')}`);
  assert.equal(dizi.filter((x) => x === '0:closing').length, 1);
});

test('erken kapanış denemesi kurallarca reddedilince (permission-denied) hata gösterilmez ve izin verilen ilk anda kapanır', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1'] });
  const c = await cihazAc(s);
  // Telefon kendini sunucudan 1,5 sn ileride sanıyor (saat farkı yanlış ölçülmüş).
  await saatiEsitle(c, 1500);
  baslat(s, ids, { phase: 'voting' });
  const g0 = s.durum();
  const T = g0.phaseAt.toMillis();
  c.host.hostBaslat();
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 60_000));
  kapat(c);
  const kapanis = s.olaylar.find((o) => o.phase === 'closing');
  const izinli = T + g0.voteMs + 1000;
  assert.ok(kapanis.t >= izinli, 'kurallardan önce kapanamaz');
  assert.ok(kapanis.t - izinli <= 700, `izin verildikten ${kapanis.t - izinli} ms sonra kapandı`);
  assert.deepEqual(c.hatalar, [], 'erken kapanış reddi yöneticiye hata olarak gösterilmemeli');
});

test('oylama sürerken onaylanan geç katılımcının oyu sayılır; onay bekleyenin oyu kurallarca reddedilir', async (t) => {
  const { s, ids } = sahneKur(t, { n: 2, katilimci: ['u1'] });
  s.yazHemen('participants/gec', { name: 'Geç', joinedAt: s.DAMGA });
  s.yazHemen('participants/bekleyen', { name: 'Bekleyen', joinedAt: s.DAMGA });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  setTimeout(() => s.oyVer('u1', key, 'a'), 1000);
  setTimeout(() => s.oyVer('gec', key, 'b'), 2000); // henüz onaylı değil: reddedilir
  setTimeout(() => s.yazHemen('participants/gec', { approved: true }, 'update'), 3000);
  setTimeout(() => s.oyVer('gec', key, 'b'), 4000); // onaylandıktan sonra tekrar dener: kabul
  setTimeout(() => s.oyVer('bekleyen', key, 'b'), 5000);
  c.host.hostBaslat();
  assert.ok(await kosulaKadar(() => s.durum().phase === 'result', 60_000));
  kapat(c);
  assert.deepEqual(
    s.oyKaydi.map((o) => `${o.uid}:${o.kabul}`),
    ['u1:true', 'gec:false', 'gec:true', 'bekleyen:false'],
  );
  const m = s.durum().bracket.eslesmeler[0];
  assert.deepEqual({ va: m.va, vb: m.vb }, { va: 1, vb: 1 });
});

// ═════════════════════ 2. Duraklat / devam, iptal ═════════════════════

test('duraklat/devam: devamda tanıtım ve sonuç süreleri devam anından itibaren tam işler; oylama duraklatılsa da kapanır', async (t) => {
  const { s, ids } = sahneKur(t, { n: 4, katilimci: ['u1'] });
  const c = await cihazAc(s);
  baslat(s, ids, { paused: true });
  c.host.hostBaslat();
  await ilerlet(SURE.introMs + 4000);
  assert.equal(s.durum().phase, 'intro', 'duraklatılmış tanıtım beklemeli');
  // admin.js "Devam et": tanıtım/sonuç fazında phaseAt da yenilenir.
  s.yazHemen('state/current', { paused: false, phaseAt: s.DAMGA }, 'update');
  await ilerlet(SURE.introMs - 400);
  assert.equal(s.durum().phase, 'intro', 'devamdan sonra tanıtım tam süre gösterilmeli');
  await ilerlet(1000);
  assert.equal(s.durum().phase, 'voting');
  s.yazHemen('state/current', { paused: true }, 'update');
  await ilerlet(SURE.voteMs + 2500);
  assert.equal(s.durum().phase, 'result', 'duraklatma o anki oylamayı yine de bitirmeli');
  await ilerlet(SURE.resultMs + 4000);
  assert.equal(s.durum().phase, 'result', 'duraklatılmışken sonuçta beklemeli');
  const cur = s.durum().cur;
  s.yazHemen('state/current', { paused: false, phaseAt: s.DAMGA }, 'update');
  await ilerlet(SURE.resultMs - 400);
  assert.equal(s.durum().cur, cur, 'devamdan sonra sonuç tam süre gösterilmeli');
  await ilerlet(1000);
  assert.notEqual(s.durum().cur, cur, 'sonuç süresi bitince sıradaki eşleşmeye geçmeli');
  kapat(c);
});

test('kapanış sırasında turnuva iptal edilirse host sonuç yazmaz; ardından başlatılan yeni turnuva temiz ilerler', async (t) => {
  const { s, ids } = sahneKur(t, { n: 3, katilimci: ['u1', 'u2'] });
  // Oy listesi yavaş geliyor: iptal, sayım sürerken yapılır.
  s.gecikme = (tur) => (tur === 'list' ? { yukari: 400, asagi: 400 } : { yukari: 20, asagi: 20 });
  const c = await cihazAc(s);
  baslat(s, ids, { phase: 'voting' });
  const key = s.durum().matchKey;
  setTimeout(() => s.oyVer('u1', key, 'a'), 1000);
  let iptalT = null;
  s.teslimde = (_c, v) => {
    if (v?.phase === 'closing' && v.runId === 'run1' && iptalT === null) {
      setTimeout(() => {
        iptalT = s.simdi();
        s.yazHemen('state/current', SIFIRLANMIS, 'merge');
      }, 200);
    }
  };
  c.host.hostBaslat();
  assert.ok(await kosulaKadar(() => iptalT !== null, 60_000));
  await ilerlet(5000);
  const iptalSonrasi = s.olaylar.filter((o) => o.t >= iptalT);
  assert.equal(s.durum().status, 'lobby');
  assert.deepEqual(
    iptalSonrasi.map((o) => o.status),
    ['lobby'],
    `iptalden sonra host durum belgesine yazmamalı: ${iptalSonrasi.map((o) => `${o.status}/${o.phase}`).join(' ')}`,
  );
  // Yeni turnuva (yeni runId) baştan sona ilerler; eski turnuvaya ait yazım olmaz.
  baslat(s, ids, {}, 'run2');
  assert.ok(await kosulaKadar(() => s.durum().status === 'finished', 120_000), 'yeni turnuva bitmedi');
  kapat(c);
  const sonraki = s.olaylar.filter((o) => o.t > iptalT && o.status === 'running');
  assert.ok(sonraki.every((o) => o.runId === 'run2'));
  const g = s.durum();
  assert.equal(g.runId, 'run2');
  assert.equal(g.winner.name, `Boyayan ${g.winner.pid}`);
});

// ═════════════════════ 3. Saat eşitleme (clock.js) ═════════════════════

/**
 * Sahte /saat.txt HEAD yanıtları: `Date` başlığı = (sahte) Date.now() + gercekFark, saniyeye yuvarlanmış (aşağı).
 * gecikmeler: her örnek için [gidiş, dönüş] ms; 'asili' = yanıt hiç gelmez (yalnızca iptal sinyaliyle biter).
 */
async function saatiEsitle(c, gercekFark, gecikmeler = [], { varsayilan = [40, 40], sure = 9000 } = {}) {
  let n = 0;
  const eski = globalThis.fetch;
  globalThis.fetch = async (_url, sec = {}) => {
    const g = typeof gecikmeler === 'function' ? gecikmeler(n++) : gecikmeler[n++] || varsayilan;
    if (g === 'asili') {
      return new Promise((_r, red) => sec.signal?.addEventListener('abort', () => red(Object.assign(new Error('iptal'), { name: 'AbortError' }))));
    }
    const [gidis, donus] = g;
    await new Promise((r) => setTimeout(r, gidis));
    const sunucu = Date.now() + gercekFark;
    await new Promise((r) => setTimeout(r, donus));
    return { ok: true, headers: { get: (h) => (h.toLowerCase() === 'date' ? new Date(Math.floor(sunucu / 1000) * 1000).toUTCString() : null) } };
  };
  try {
    const p = c.saat.saatEsitle(true);
    await ilerlet(sure);
    await p;
  } finally {
    globalThis.fetch = eski;
  }
  return c.saat.saatFarki();
}

test('saat: yanıt vermeyen (asılı) ilk HEAD istekleri iptal edilir, ölçüm sonraki örneklerle doğru yapılır', async (t) => {
  const { s } = sahneKur(t);
  const c = await cihazAc(s);
  const fark = await saatiEsitle(c, 2300, ['asili', 'asili']);
  assert.ok(c.saat.saatOlculduMu());
  assert.ok(Math.abs(fark - 2300) < 300, `gerçek fark 2300 ms, ölçülen ${Math.round(fark)} ms`);
});

test('[BULGU] saat: önceki iyi ölçümle çelişen yeni ölçüm (telefon saati 5 sn kaydı) yavaş ağda yok sayılmamalı', async (t) => {
  const { s } = sahneKur(t);
  const c = await cihazAc(s);
  // 1) Hızlı ağda doğru ölçüm: fark ~0.
  const ilk = await saatiEsitle(c, 0);
  assert.ok(Math.abs(ilk) < 300);
  // 2) Telefonun saati 5 sn ileri alındı (ör. operatör/NTP düzeltmesi). Salondaki Wi-Fi kalabalık: gidiş-dönüş ~400 ms.
  //    Gerçek fark artık −5000 ms. Yeni ölçümün hata payı (~±450 ms) bile eski tahminin 5 sn yanlış olduğunu gösterir.
  const ikinci = await saatiEsitle(c, -5000, [], { varsayilan: [200, 200] });
  assert.ok(
    Math.abs(ikinci - -5000) < 1000,
    `gerçek fark −5000 ms; ölçülen ${Math.round(ikinci)} ms (yeni ölçüm, hata payı daha geniş diye atıldı)`,
  );
});

test('[BULGU] saat: ağ sürekli yavaşsa (her örnek ~800 ms) hiç ölçüm yapılmıyor; telefon 3 sn geride kalıyor', async (t) => {
  const { s } = sahneKur(t);
  const c = await cihazAc(s);
  // Her HEAD isteği ~800 ms sürer (kalabalık Wi-Fi / zayıf 3G); telefonun saati sunucudan 3 sn geride.
  const fark = await saatiEsitle(c, 3000, [], { varsayilan: [400, 400], sure: 30_000 });
  assert.ok(
    Math.abs(fark - 3000) < 1000,
    `gerçek fark 3000 ms; ölçülen ${Math.round(fark)} ms (ölçüldü mü: ${c.saat.saatOlculduMu()}). ` +
      '800 ms gidiş-dönüşlü bir örnek bile farkı ±0,9 sn içinde verir; hiç ölçmemek 3 sn hata bırakır.',
  );
});

test('saat: yaz saati geçişi (Avrupa/Berlin, 29 Mart 01:00 UTC) ve saniye sınırı ölçümü bozmaz', async (t) => {
  const eskiTZ = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  t.after(() => {
    if (eskiTZ === undefined) delete process.env.TZ;
    else process.env.TZ = eskiTZ;
  });
  // Ölçüm, yerel saatin 02:00'den 03:00'e atladığı anın hemen öncesinde başlar ve onu kapsar.
  const { s } = sahneKur(t, { simdi: Date.UTC(2026, 2, 29, 0, 59, 59, 300) });
  const c = await cihazAc(s);
  const fark = await saatiEsitle(c, -1700);
  assert.ok(Math.abs(fark - -1700) < 300, `gerçek fark −1700 ms, ölçülen ${Math.round(fark)} ms`);
});

// ═════════════════════ 4. Görsel kuyruğu (store.js) ═════════════════════

const JPEG = 'data:image/jpeg;base64,/9j/2Q==';

async function magazaAc(s, n) {
  for (let i = 1; i <= n; i++) s.yazHemen(`paintings/e${i}`, { image: JPEG });
  return import(`${JS}store.js?cihaz=${++cihazNo}`);
}

const boyaOkumalari = (s) => s.okumalar.filter((o) => o.yol.startsWith('paintings/')).map((o) => o.yol.split('/')[1]);

test('görsel kuyruğu: ekrandaki eser, sıradaki eşleşmelerin önden yüklemelerinin önüne geçer (en fazla 3 eşzamanlı)', async (t) => {
  const { s } = sahneKur(t);
  const magaza = await magazaAc(s, 8);
  s.gecikme = (tur, yol) => (tur === 'getDoc' && yol.startsWith('paintings/') ? { yukari: 400, asagi: 400 } : { yukari: 20, asagi: 20 });
  magaza.onYukle('e1', 'e2');
  magaza.onYukle('e3', 'e4');
  magaza.onYukle('e5', 'e6');
  await ilerlet(50);
  assert.deepEqual(boyaOkumalari(s), ['e1', 'e2', 'e3'], 'aynı anda en fazla 3 indirme');
  const ekrandaki = magaza.eserGorseli('e8');
  await ilerlet(5000);
  assert.equal(await ekrandaki, JPEG);
  const sira = boyaOkumalari(s);
  assert.equal(sira.indexOf('e8'), 3, `ekrandaki eser ilk boşalan yuvayı almalı: ${sira.join(' ')}`);
  assert.equal(new Set(sira).size, sira.length, 'her görsel bir kez indirilmeli');
});

test('görsel kuyruğu: başarısız indirme önbelleğe girmez; yeniden istenince tekrar indirilir', async (t) => {
  const { s } = sahneKur(t);
  const magaza = await magazaAc(s, 2);
  s.basarisizOkuma.add('paintings/e1');
  const ilk = magaza.eserGorseli('e1');
  const ilkSonuc = ilk.then(
    () => 'başarılı',
    (e) => e.code,
  );
  await ilerlet(200);
  assert.equal(await ilkSonuc, 'unavailable');
  // Arka planda önden yükleme de aynı eseri isteyebilir; ekrandaki çerçeve yeniden dener.
  magaza.onYukle('e1');
  const ikinci = magaza.eserGorseli('e1');
  await ilerlet(200);
  assert.equal(await ikinci, JPEG);
  assert.equal(boyaOkumalari(s).filter((x) => x === 'e1').length, 2);
});
