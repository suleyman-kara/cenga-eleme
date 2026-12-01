// Yük ve eşzamanlılık denetimi: gerçek etkinlik boyutunda (≈30 telefon, 16–30 eser) turnuva.
//
// Çalıştırma (emülatör kilidiyle; başka ajanlar aynı portları kullanır):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only auth,firestore,hosting \
//     "node --test --test-concurrency=1 tests/e2e/yuk.test.js"
//
// Ayarlar (ortam değişkeni):
//   YUK_ESER=16           ana testteki eser sayısı (24 için ~4,5 dk; kilit süresine dikkat)
//   YUK_KATILIMCI=30      Node SDK'lı katılımcı sayısı (ayrıca 2 gerçek tarayıcı katılımcı)
//   YUK_SURE=hizli        "gercek" verilirse uygulamanın gerçek süreleri (3/10/4 sn) kullanılır
//   YUK_GORSEL_KB=470     tohumlanan tam boy görsel veri adresi boyu (uygulama sınırı 480 KB)
//   YUK_KUCUK_KB=88       küçük resim veri adresi boyu (uygulama sınırı 90 KB)
//   YUK_KISITLI_KBPS=125  kısıtlı tarayıcı katılımcının indirme hızı (KB/sn; 30 Mbps salon Wi-Fi'sinin 1/30'u)
//   YUK_TOHUM             oy zamanlaması için tohum (tekrarlanabilirlik)
//
// Kurulum:
//   - Yönetici: başsız tarayıcıda gerçek yönetim arayüzü; turnuvayı gerçek host döngüsü (public/js/host.js) ilerletir.
//   - Katılımcılar: Node'da gerçek Firebase SDK'sıyla ~30 istemci. Uygulamanın erişim kalıbını taklit ederler
//     (app.js: durum ve kendi belgesi dinleyicisi; participant.js: lobi dinleyicisi, görsel ön yükleme, kendi oyunu okuma;
//     store.js: en fazla 3 paralel indirme). Oylar aynı saniyeler içinde patlama halinde, son saniyede ve kuralların
//     +1 sn toleransı içinde gönderilir; tolerans dışındaki (geç) ve ikinci oy denemeleri reddedilmelidir.
//   - 2 gerçek tarayıcı katılımcı (biri salon Wi-Fi'si payı kadar kısıtlı bant genişliğiyle) arayüzden oy verir.
//   - Firestore emülatörünün WebSocket istek akışından (Emulator UI "Requests") kural değerlendirmeleri sayılır.
// Ölçümler test-results/yuk-olcum.json dosyasına yazılır; scripts/yuk-butce.mjs bunları kota tablosuna çevirir.
//
// Başarısız olan bir test bir hatayı gösterir: test DOĞRU davranışı bekler.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInAnonymously } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, doc, collection, getDoc, setDoc, onSnapshot, serverTimestamp, terminate, setLogLevel } from 'firebase/firestore';
import { playwrightYukle, KOK, AUTH, FIRESTORE, PROJE, ADMIN_UID, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, telefon, sayfaUid, bekle } from './helpers.js';
import { VARSAYILAN_SURELER } from '../../public/js/bracket.js';

setLogLevel('silent');

// ───────── Uygulamadan okunan sabitler (kodla senkron kalsın diye kaynaktan çıkarılır) ─────────

const kaynak = (yol) => readFileSync(new URL(`../../${yol}`, import.meta.url), 'utf8');
const KAPANIS_PAYI = Number(/export const KAPANIS_PAYI = (\d+)/.exec(kaynak('public/js/host.js'))[1]);
const hizliEslesme = /\{ introMs: (\d+), voteMs: (\d+), resultMs: (\d+) \}/.exec(kaynak('public/js/app.js'));
const HIZLI_SURELER = { introMs: Number(hizliEslesme[1]), voteMs: Number(hizliEslesme[2]), resultMs: Number(hizliEslesme[3]) };
const KURAL_TOLERANSI = Number(/duration\.value\(g\.voteMs \+ (\d+), 'ms'\)/.exec(kaynak('firestore.rules'))[1]);

const ESER = Number(process.env.YUK_ESER || 16);
const KISI = Number(process.env.YUK_KATILIMCI || 30);
const GERCEK = process.env.YUK_SURE === 'gercek';
const SURELER = GERCEK ? VARSAYILAN_SURELER : HIZLI_SURELER;
const SORGU = GERCEK ? '' : '?hizli';
const GORSEL_KB = Number(process.env.YUK_GORSEL_KB || 470);
const KUCUK_KB = Number(process.env.YUK_KUCUK_KB || 88);
const KISITLI_BPS = Number(process.env.YUK_KISITLI_KBPS || 125) * 1000;
const TOHUM = Number(process.env.YUK_TOHUM || 20261201);
/** Bir faz nominal süresini bundan fazla aşarsa "takıldı" sayılır. */
const TAKILMA_SINIRI = 3000;

const pw = playwrightYukle();
let tarayici;
const uygulamalar = [];

before(async () => {
  if (pw) tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
  await Promise.all(uygulamalar.map((a) => deleteApp(a).catch(() => {})));
});

// ───────── Genel yardımcılar ─────────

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

async function kosulBekle(kosul, sure, aciklama) {
  const son = Date.now() + sure;
  for (;;) {
    const v = await kosul();
    if (v) return v;
    if (Date.now() > son) throw new Error(`zaman aşımı: ${aciklama}`);
    await bekle(100);
  }
}

const ortalama = (d) => (d.length ? d.reduce((a, b) => a + b, 0) / d.length : 0);
const yuzdelik = (d, p) => {
  if (!d.length) return 0;
  const s = [...d].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const yuvarla = (x, b = 0) => Number(x.toFixed(b));

// ───────── Emülatöre kuralları atlayarak erişim ("owner" jetonu) ─────────

const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;
const SAHIP = { authorization: 'Bearer owner', 'content-type': 'application/json' };

function deger(v) {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (Number.isInteger(v)) return { integerValue: String(v) };
  if (typeof v === 'number') return { doubleValue: v };
  return { mapValue: { fields: alanlar(v) } };
}
const alanlar = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, deger(v)]));

function coz(v) {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('nullValue' in v) return null;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, coz(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(coz);
  return undefined;
}

async function sahipYaz(yol, veri) {
  const r = await fetch(`${BELGELER}/${yol}`, { method: 'PATCH', headers: SAHIP, body: JSON.stringify({ fields: alanlar(veri) }) });
  if (!r.ok) throw new Error(`kurulum yazılamadı: ${yol} ${await r.text()}`);
}

/** Koleksiyondaki tüm belgeler: [{ id, ...alanlar }]. */
async function sahipListele(yol) {
  const out = [];
  let sayfa = '';
  for (;;) {
    const r = await fetch(`${BELGELER}/${yol}?pageSize=300${sayfa ? `&pageToken=${encodeURIComponent(sayfa)}` : ''}`, { headers: SAHIP });
    const j = await r.json();
    for (const d of j.documents || []) out.push({ id: d.name.split('/').pop(), ...coz({ mapValue: { fields: d.fields || {} } }) });
    if (!j.nextPageToken) return out;
    sayfa = j.nextPageToken;
  }
}

async function sahipOku(yol) {
  const r = await fetch(`${BELGELER}/${yol}`, { headers: SAHIP });
  if (!r.ok) return null;
  const d = await r.json();
  return coz({ mapValue: { fields: d.fields || {} } });
}

// ───────── Görsel tohumlama ─────────

// 1x1 geçerli JPEG. Boyut, SOI'den hemen sonra eklenen yorum (COM) bölümleriyle büyütülür; tarayıcı yine çözer.
// Yorum içeriği rastgele baytlardır: gerçek JPEG gibi sıkıştırılamaz (ağ ölçümü gerçekçi kalsın).
const MINIK_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
);
const ONEK = 'data:image/jpeg;base64,';

/** Veri adresi uzunluğu yaklaşık `hedefKarakter` olan geçerli bir JPEG. */
function jpegVeri(hedefKarakter) {
  const hedefBayt = Math.max(MINIK_JPEG.length, Math.floor(((hedefKarakter - ONEK.length) * 3) / 4));
  const parcalar = [MINIK_JPEG.subarray(0, 2)];
  let kalan = hedefBayt - MINIK_JPEG.length;
  while (kalan > 4) {
    const n = Math.min(65533, kalan - 4);
    const b = Buffer.alloc(n + 4);
    b[0] = 0xff;
    b[1] = 0xfe;
    b.writeUInt16BE(n + 2, 2);
    randomFillSync(b, 4, n);
    parcalar.push(b);
    kalan -= n + 4;
  }
  parcalar.push(MINIK_JPEG.subarray(2));
  return ONEK + Buffer.concat(parcalar).toString('base64');
}

/** Eserleri (görsel, küçük resim, boyayan adı) ve lobi durumunu kuralları atlayarak yazar. */
async function eserleriTohumla(n, gorselKarakter, kucukKarakter) {
  const ids = Array.from({ length: n }, (_, i) => `eser${String(i + 1).padStart(2, '0')}`);
  const simdi = Date.now();
  for (let i = 0; i < n; i += 4) {
    await Promise.all(
      ids.slice(i, i + 4).map(async (id, j) => {
        await sahipYaz(`paintings/${id}`, { image: jpegVeri(gorselKarakter) });
        await sahipYaz(`thumbs/${id}`, { thumb: jpegVeri(kucukKarakter) });
        await sahipYaz(`artists/${id}`, { name: `Boyayan ${i + j + 1}`, createdAt: new Date(simdi - (n - i - j) * 1000) });
      }),
    );
  }
  await sahipYaz('state/current', { status: 'lobby', joinOpen: true, paintingCount: n, paused: false });
  return ids;
}

// ───────── Emülatör istek akışı (Emulator UI "Requests" WebSocket'i) ─────────
// Her kural değerlendirmesi bir ileti olarak gelir. Emülatör bir yazımı birden çok kez (create/update) değerlendirdiği
// için yazımlar (istek zamanı, yol, kullanıcı) ile tekilleştirilir. Okumalarda request.time akışın açılış anıdır
// (aynı akıştaki tüm okumalar aynı zamanı taşır); bu yüzden okumalar tekilleştirilmez ve zaman olarak iletinin
// değerlendirme zamanı kullanılır. Dinleyicilere giden sonraki anlık görüntüler bu akışta görünmez (yalnızca
// dinlemenin başlangıcı görünür).

async function istekAkisiAc() {
  let port = 9150;
  try {
    const em = await (await fetch(`http://${process.env.FIREBASE_EMULATOR_HUB || '127.0.0.1:4400'}/emulators`)).json();
    port = em.firestore?.webSocketPort || port;
  } catch {
    /* varsayılan port */
  }
  const istekler = new Map();
  let sira = 0;
  const isle = (m) => {
    const rc = m?.rulesContext;
    if (!rc) return;
    const yontem = rc.method;
    const rw = yontem === 'get' || yontem === 'list' ? 'oku' : 'yaz';
    const uid = rc.request?.mapValue?.fields?.auth?.mapValue?.fields?.uid?.stringValue || '';
    const yol = String(rc.path || '').replace('/databases/(default)/documents/', '');
    const anahtar = rw === 'yaz' ? `${rc.time}|${yol}|${uid}` : `oku-${++sira}`;
    const izin = m.outcome === 'allow';
    const onceki = istekler.get(anahtar);
    if (onceki) {
      if (izin && !onceki.izin) Object.assign(onceki, { izin, yontem, sinif: sinifla(yol, yontem) });
      return;
    }
    istekler.set(anahtar, { zaman: Date.parse(m.time || rc.time), rw, yontem, yol, sinif: sinifla(yol, yontem), uid, izin });
  };
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}/requests`);
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (Array.isArray(m)) m.forEach(isle);
      else isle(m);
    };
    await new Promise((coz) => {
      ws.onopen = coz;
      ws.onerror = coz;
      setTimeout(coz, 2000);
    });
  } catch {
    ws = null;
  }
  return {
    acik: () => ws?.readyState === 1,
    kapat: () => ws?.close(),
    /** [bas, son) aralığındaki istekler, grup → "yöntem sınıf" → sayı. */
    ozet(bas, son, grupla) {
      const out = {};
      for (const r of istekler.values()) {
        if (r.zaman < bas || r.zaman >= son) continue;
        const g = grupla(r.uid);
        const k = `${r.yontem} ${r.sinif}${r.izin ? '' : ' (ret)'}`;
        out[g] ??= {};
        out[g][k] = (out[g][k] || 0) + 1;
      }
      return out;
    },
  };
}

function sinifla(yol, yontem) {
  if (yol === 'state/current') return 'state';
  const p = yol.split('/');
  if (p[0] === 'matches') return yontem === 'list' ? 'votes(sorgu)' : 'votes';
  if (yontem === 'list') return `${p[0]}(sorgu)`;
  return p[0];
}

// ───────── Tarayıcı: ağ bayt ölçümü (CDP) ─────────

// Firestore'un WebChannel bağlantısı dakikalarca açık kalan tek bir istek olabildiği için baytlar isteğin
// başladığı ana göre değil, parçanın geldiği ana göre sayılır.
async function baytOlcer(t) {
  const cdp = await t.ctx.newCDPSession(t.sayfa);
  await cdp.send('Network.enable');
  const istekler = new Map();
  const parcalar = []; // [zaman, sınıf, bayt]
  const sinif = (url) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return null;
    }
    if (u.protocol === 'data:' || u.protocol === 'blob:') return null;
    if (u.port === '8080') return 'firestore';
    if (u.port === '9099') return 'auth';
    if (u.pathname === '/saat.txt') return 'saat';
    return 'hosting';
  };
  // Parçalar çözülmüş boyutla (dataLength) zamana yayılır; CDP'nin parça başına encodedDataLength değeri bazen
  // birikimli geldiği için kullanılmaz. İstek bitince toplam tel boyutuna (başlıklar, sıkıştırma) göre düzeltilir.
  cdp.on('Network.requestWillBeSent', (e) => {
    if (istekler.has(e.requestId)) return;
    const s = sinif(e.request.url);
    istekler.set(e.requestId, { sinif: s, bayt: 0 });
    if (s) parcalar.push([Date.now(), `${s}Istek`, 1]);
  });
  cdp.on('Network.dataReceived', (e) => {
    const r = istekler.get(e.requestId);
    if (!r?.sinif) return;
    r.bayt += e.dataLength || 0;
    parcalar.push([Date.now(), r.sinif, e.dataLength || 0]);
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = istekler.get(e.requestId);
    if (!r?.sinif || r.bitti) return;
    r.bitti = true;
    parcalar.push([Date.now(), r.sinif, (e.encodedDataLength || 0) - r.bayt]);
  });
  return {
    cdp,
    kisitla: (bps) => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: bps, uploadThroughput: 60_000 }),
    /** [bas, son) aralığında gelen baytlar ve başlayan istekler: hosting / saat / firestore / auth. */
    ozet(bas = 0, son = Infinity) {
      const o = { hosting: 0, hostingIstek: 0, saat: 0, saatIstek: 0, firestore: 0, firestoreIstek: 0, auth: 0, authIstek: 0 };
      for (const [z, s, b] of parcalar) if (z >= bas && z < son) o[s] += b;
      return o;
    },
  };
}

// ───────── Tarayıcı: yönetici ve katılımcı adımları ─────────

async function yoneticiGir(t) {
  await t.sayfa.goto(`${KOK}/${SORGU}#/yonetim`);
  await t.sayfa.getByLabel('E-posta').waitFor({ timeout: 20_000 });
  await t.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await t.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await t.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
  await t.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
}

async function tarayiciKatil(t, ad) {
  await t.sayfa.goto(`${KOK}/${SORGU}`);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await t.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 20_000 });
  t.uid = await sayfaUid(t.sayfa);
  t.ad = ad;
}

async function turnuvayiBaslat(y, eserSayisi) {
  await y.sayfa.goto(`${KOK}/${SORGU}#/yonetim/baslat`);
  await y.sayfa.locator('.kart-gece .rakam', { hasText: new RegExp(`^${eserSayisi}$`) }).first().waitFor({ timeout: 15_000 });
  const t0 = Date.now();
  await y.sayfa.getByRole('button', { name: 'Turnuvayı başlat' }).click();
  await y.sayfa.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
  return t0;
}

/**
 * Gerçek katılımcı arayüzünde oy döngüsü: her oylamada iki görsel yüklenince (ya da süre bitince) bir esere dokunur.
 * Görsellerin hazır olma süresi (oylama başlangıcından itibaren) kaydedilir.
 */
function tarayiciOyDongusu(t, rand, ortak) {
  return (async () => {
    let durum = null;
    while (!ortak.dur) {
      const o = ortak.gozlem.oylama;
      let ekran = null;
      try {
        ekran = await t.sayfa.evaluate(() => {
          const a = document.querySelector('button[aria-label="A eserine oy ver"]');
          const b = document.querySelector('button[aria-label="B eserine oy ver"]');
          if (!a || !b) return null;
          const cerceveler = [...document.querySelectorAll('.karo .cerceve')];
          return {
            acik: !a.disabled && !b.disabled,
            hazir: cerceveler.length === 2 && cerceveler.every((c) => !c.classList.contains('yukleniyor') && !c.classList.contains('hatali')),
            alindi: (document.querySelector('.oylama-alt')?.textContent || '').includes('Oyun alındı'),
            sayilmadi: (document.querySelector('.bildirim, [role=status]')?.textContent || '').includes('sayılmadı'),
          };
        });
      } catch {
        ekran = null;
      }
      if (ekran && o && (!durum || durum.key !== o.matchKey)) {
        durum = { key: o.matchKey, uid: t.uid, ad: t.ad, tur: t.kisitli ? 'tarayici-kisitli' : 'tarayici', ekranda: Date.now() - o.T, hazir: null, secim: null, sonuc: null };
        ortak.oylar.push(durum);
      }
      if (ekran && durum && durum.key === o?.matchKey) {
        if (ekran.hazir && durum.hazir === null) durum.hazir = Date.now() - o.T;
        if (ekran.hazir && ekran.acik && !durum.secim) {
          const taraf = rand() < 0.5 ? 'A' : 'B';
          durum.secim = taraf.toLowerCase();
          durum.gonderim = Date.now() - o.T;
          await t.sayfa.locator(`button[aria-label="${taraf} eserine oy ver"]`).click({ timeout: 1500 }).catch(() => {
            durum.secim = null;
          });
        }
        if (ekran.alindi && durum.secim && !durum.sonuc) durum.sonuc = 'kabul';
        if (!ekran.acik && !ekran.alindi && durum.hazir === null && !durum.sonuc && Date.now() - o.T > o.voteMs) durum.sonuc = 'gorsel-yetismedi';
      }
      await bekle(100);
    }
  })();
}

// ───────── Node katılımcısı: uygulamanın erişim kalıbını taklit eden gerçek SDK istemcisi ─────────

const UYGULAMA_AYARI = { apiKey: 'demo-anahtar', projectId: PROJE, authDomain: `${PROJE}.firebaseapp.com`, appId: '1:000000000000:web:0000000000000000' };
let uygulamaNo = 0;

function yeniOrtak() {
  return {
    dur: false,
    oylar: [],
    gorselSure: [],
    gozlem: { faz: new Map(), sonuc: new Map(), geriGidis: [], duraklatma: 0, runlar: new Set(), oylama: null, bitti: null, son: null },
  };
}

async function nodeKatilimci(ad, rand, ortak) {
  const app = initializeApp(UYGULAMA_AYARI, `yuk-${++uygulamaNo}`);
  uygulamalar.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH, { disableWarnings: true });
  const db = initializeFirestore(app, {});
  const [host, port] = FIRESTORE.replace('http://', '').split(':');
  connectFirestoreEmulator(db, host, Number(port));
  await signInAnonymously(auth);
  const k = {
    ad,
    uid: auth.currentUser.uid,
    app,
    db,
    rand,
    ortak,
    aktif: true,
    ben: undefined,
    durum: undefined,
    ekran: null,
    lobi: null,
    gorsel: new Map(),
    kuyruk: [],
    calisan: 0,
    oylarim: new Map(),
    plan: null,
    sayac: { durumOkuma: 0, durumBayt: 0, benOkuma: 0, lobiOkuma: 0, gorselOkuma: 0, gorselBayt: 0, oyOkuma: 0, yazma: 0, kuralOkuma: 0 },
    dinleyiciler: [],
  };
  // app.js beniDinle(): kendi katılımcı belgesi
  k.dinleyiciler.push(
    onSnapshot(
      doc(db, 'participants', k.uid),
      (s) => {
        if (!s.metadata.fromCache && !s.metadata.hasPendingWrites) k.sayac.benOkuma++;
        k.ben = s.exists() ? s.data() : null;
        ekranGuncelle(k);
      },
      () => {},
    ),
  );
  // app.js durumuDinle(): tek durum belgesi (tüm ağaç)
  k.dinleyiciler.push(onSnapshot(doc(db, 'state', 'current'), (s) => durumGeldi(k, s), () => {}));
  return k;
}

async function nodeKapat(k) {
  k.aktif = false;
  k.lobi?.();
  k.dinleyiciler.forEach((d) => d());
  await terminate(k.db).catch(() => {});
  await deleteApp(k.app).catch(() => {});
}

async function nodeKatil(k) {
  const t0 = Date.now();
  await setDoc(doc(k.db, 'participants', k.uid), { name: k.ad, joinedAt: serverTimestamp() });
  k.sayac.yazma++;
  k.sayac.kuralOkuma += 1; // joinOpen(): exists+get aynı belge
  k.katilmaSuresi = Date.now() - t0;
}

function durumGeldi(k, s) {
  if (!k.aktif) return;
  if (!s.metadata.fromCache) {
    k.sayac.durumOkuma++;
    if (s.exists()) k.sayac.durumBayt += JSON.stringify(s.data()).length;
  }
  const g = s.exists() ? s.data() : null;
  k.durum = g;
  gozle(k, g, Date.now());
  ekranGuncelle(k);
}

/** app.js gorunumSec() (katılımcı tarafı). */
function ekranSec(k) {
  const s = k.durum;
  if (s === undefined || k.ben === undefined) return 'yukleniyor';
  if (s?.status === 'finished' && s.winner) return `kazanan:${s.runId}`;
  if (!k.ben) return 'katil';
  if (k.ben.approved === false) return 'cikarildi';
  if (!s || s.status !== 'running' || !s.bracket || s.cur === null || s.cur === undefined) return 'lobi';
  if (s.phase === 'intro') return `tur:${s.matchKey}`;
  if (s.phase === 'voting' || s.phase === 'closing') return `oy:${s.matchKey}`;
  if (s.phase === 'result') return `sonuc:${s.matchKey}`;
  return 'lobi';
}

function ekranGuncelle(k) {
  if (!k.aktif) return;
  const yeni = ekranSec(k);
  if (yeni === k.ekran) return;
  if (k.ekran === 'lobi' && k.lobi) {
    k.lobi();
    k.lobi = null;
  }
  k.ekran = yeni;
  const s = k.durum;
  if (yeni === 'lobi') lobiAc(k);
  else if (yeni.startsWith('tur:')) onumuzdekileriYukle(k, s);
  else if (yeni.startsWith('oy:')) oylamaEkrani(k, s);
  else if (yeni.startsWith('sonuc:')) sonucEkrani(k, s);
  else if (yeni.startsWith('kazanan:')) eserGorseli(k, s.winner.pid).catch(() => {});
}

/** participant.js lobiEkrani(): tüm katılımcılar koleksiyonu canlı dinlenir. */
function lobiAc(k) {
  k.lobi = onSnapshot(
    collection(k.db, 'participants'),
    (q) => {
      if (q.metadata.fromCache) return;
      for (const c of q.docChanges()) if (c.type !== 'removed' && !c.doc.metadata.hasPendingWrites) k.sayac.lobiOkuma++;
    },
    () => {},
  );
}

// store.js: en fazla 3 paralel indirme; ekrandaki eser sıranın önüne geçer; başarılı indirme bellekte tutulur.
function siradakiniCalistir(k) {
  while (k.calisan < 3 && k.kuyruk.length) {
    const is = k.kuyruk.shift();
    k.calisan++;
    is().finally(() => {
      k.calisan--;
      siradakiniCalistir(k);
    });
  }
}

function kuyrugaEkle(k, fn, oncelikli) {
  return new Promise((coz, reddet) => {
    const is = () => fn().then(coz, reddet);
    if (oncelikli) k.kuyruk.unshift(is);
    else k.kuyruk.push(is);
    siradakiniCalistir(k);
  });
}

function eserGorseli(k, id, oncelikli = true) {
  if (!id) return Promise.resolve(null);
  if (!k.gorsel.has(id)) {
    const soz = kuyrugaEkle(
      k,
      async () => {
        const t0 = Date.now();
        const s = await getDoc(doc(k.db, 'paintings', id));
        k.sayac.gorselOkuma++;
        const v = s.get('image');
        if (typeof v !== 'string') throw new Error('gorsel-yok');
        k.sayac.gorselBayt += v.length;
        k.ortak.gorselSure.push(Date.now() - t0);
        return true; // bellek için içerik tutulmaz; yalnızca önbellek davranışı taklit edilir
      },
      oncelikli,
    ).catch((e) => {
      k.gorsel.delete(id);
      throw e;
    });
    k.gorsel.set(id, soz);
  }
  return k.gorsel.get(id);
}

function onYukle(k, ...ids) {
  for (const id of ids) if (id && !k.gorsel.has(id)) eserGorseli(k, id, false).catch(() => {});
}

/** participant.js onumuzdekileriYukle(): şu anki ve sıradaki 3 eşleşmenin görselleri. */
function onumuzdekileriYukle(k, s, adet = 3) {
  const es = s?.bracket?.eslesmeler;
  if (!es) return;
  const bas = typeof s.cur === 'number' ? s.cur : 0;
  let say = 0;
  for (let i = bas; i < es.length && say <= adet; i++) {
    const m = es[i];
    if (m.w && i !== bas) continue;
    if (m.a || m.b) {
      onYukle(k, m.a, m.b);
      say++;
    }
  }
}

/** store.js sunucudakiOyum(): yerel kayıt yoksa kendi oy belgesini okur (yoksa da 1 okuma). */
function kendiOyumuOku(k, key) {
  getDoc(doc(k.db, 'matches', key, 'votes', k.uid)).then(
    () => k.sayac.oyOkuma++,
    () => k.sayac.oyOkuma++,
  );
}

function oylamaEkrani(k, s) {
  const key = s.matchKey;
  const m = s.bracket.eslesmeler[s.cur];
  const hazir = Promise.all([eserGorseli(k, m.a), eserGorseli(k, m.b)]);
  hazir.catch(() => {});
  onumuzdekileriYukle(k, s);
  if (!k.oylarim.has(key)) kendiOyumuOku(k, key);
  if (s.phase === 'voting') oyVer(k, s, hazir).catch((e) => k.ortak.oylar.push({ key, uid: k.uid, tur: 'hata', sonuc: String(e) }));
}

function sonucEkrani(k, s) {
  const m = s.bracket.eslesmeler[s.cur];
  onumuzdekileriYukle(k, s);
  const w = m.w || 'a';
  eserGorseli(k, m[w]).catch(() => {});
  eserGorseli(k, m[w === 'a' ? 'b' : 'a']).catch(() => {});
  if (!k.oylarim.has(s.matchKey) && k.ben) kendiOyumuOku(k, s.matchKey);
}

/**
 * Oy zamanlaması (oylama başlangıcına göre, ms):
 *   ilk-saniye  %30  150–900      herkes aynı saniyede (patlama)
 *   orta        %28  1000–(V-1000)
 *   son-saniye  %22  (V-800)–(V-60)
 *   tolerans    %10  (V+100)–(V+850)   ekranda süre bitmiş ama ağ gecikmesiyle sunucuya geç varan oy: kurallar kabul etmeli
 *   gec         %4   (V+1080)–(V+1250) kuralların +1 sn toleransı dışında: reddedilmeli
 *   çekimser    %6
 * İlk saniyede oy verenlerin %5'i hemen ardından oyunu değiştirmeyi dener (reddedilmeli).
 */
function oyPlani(rand, V) {
  const r = rand();
  const ara = (a, b) => Math.round(a + rand() * (b - a));
  if (r < 0.3) return { tur: 'ilk-saniye', ofset: ara(150, 900), cift: rand() < 0.05 };
  if (r < 0.58) return { tur: 'orta', ofset: ara(1000, V - 1000) };
  if (r < 0.8) return { tur: 'son-saniye', ofset: ara(V - 800, V - 60) };
  if (r < 0.9) return { tur: 'tolerans', ofset: ara(V + 100, V + 850), kuralDenemesi: true };
  if (r < 0.94) return { tur: 'gec', ofset: ara(V + 1080, V + 1250), kuralDenemesi: true };
  return { tur: 'cekimser' };
}

async function oyVer(k, s, hazir) {
  const key = s.matchKey;
  const T = s.phaseAt.toMillis();
  const V = s.voteMs;
  const plan = k.plan ? k.plan(k, s) : oyPlani(k.rand, V);
  const kayit = { key, uid: k.uid, ad: k.ad, tur: plan.tur, plan: plan.ofset ?? null, gonderim: null, secim: null, sonuc: null, sure: null };
  k.ortak.oylar.push(kayit);
  if (plan.tur === 'cekimser') {
    kayit.sonuc = 'cekimser';
    return;
  }
  await bekle(Math.max(0, T + plan.ofset - Date.now()));
  if (!plan.kuralDenemesi) {
    // Arayüz yolu: görseller yüklenmeden ve onay gelmeden dokunulamaz; ekrandaki süre bitince de dokunulamaz.
    const sinir = T + V;
    const hazirMi = await Promise.race([hazir.then(() => true, () => false), bekle(Math.max(0, sinir - Date.now())).then(() => false)]);
    while (hazirMi && k.ben?.approved !== true && Date.now() < sinir && k.aktif) await bekle(50);
    if (!hazirMi || Date.now() >= sinir) {
      kayit.sonuc = hazirMi ? 'onay-yetismedi' : 'gorsel-yetismedi';
      return;
    }
    if (k.ben?.approved !== true) {
      kayit.sonuc = 'onaysiz';
      return;
    }
  }
  if (!k.aktif) return;
  kayit.secim = k.rand() < 0.55 ? 'a' : 'b';
  kayit.gonderim = Date.now() - T;
  const t0 = Date.now();
  try {
    await setDoc(doc(k.db, 'matches', key, 'votes', k.uid), { choice: kayit.secim, at: serverTimestamp() });
    kayit.sonuc = 'kabul';
    k.oylarim.set(key, kayit.secim);
    k.sayac.yazma++;
  } catch (e) {
    kayit.sonuc = e.code || String(e);
  }
  kayit.sure = Date.now() - t0;
  k.sayac.kuralOkuma += 2; // voteOk(): get(state) + get(participant)
  if (kayit.sonuc === 'kabul' && plan.cift) {
    const ikinci = { key, uid: k.uid, ad: k.ad, tur: 'ikinci', secim: kayit.secim === 'a' ? 'b' : 'a', gonderim: Date.now() - T, sonuc: null };
    k.ortak.oylar.push(ikinci);
    try {
      await setDoc(doc(k.db, 'matches', key, 'votes', k.uid), { choice: ikinci.secim, at: serverTimestamp() });
      ikinci.sonuc = 'kabul';
    } catch (e) {
      ikinci.sonuc = e.code || String(e);
    }
  }
}

// ───────── Gözlem: tüm dinleyicilerin gördüğü durum sürümleri ─────────

const FAZ_SIRASI = { intro: 0, voting: 1, closing: 2, result: 3 };

function gozle(k, g, simdi) {
  const o = k.ortak.gozlem;
  if (!g) return;
  if (g.status === 'running' && g.bracket) {
    o.runlar.add(g.runId);
    const sira = g.cur * 4 + (FAZ_SIRASI[g.phase] ?? 0);
    if (k.sonRun === g.runId && k.sonSira !== undefined && sira < k.sonSira) o.geriGidis.push({ uid: k.uid, onceki: k.sonSira, simdi: sira });
    k.sonRun = g.runId;
    k.sonSira = sira;
    const at = g.phaseAt?.toMillis?.() ?? null;
    const anahtar = `${g.runId}|${g.cur}|${g.phase}`;
    if (!o.faz.has(anahtar)) o.faz.set(anahtar, { cur: g.cur, phase: g.phase, matchKey: g.matchKey, phaseAt: new Set(), ilk: simdi });
    if (at !== null) o.faz.get(anahtar).phaseAt.add(at);
    if (g.phase === 'voting' && (!o.oylama || o.oylama.matchKey !== g.matchKey)) o.oylama = { matchKey: g.matchKey, T: at, voteMs: g.voteMs, cur: g.cur, gorulme: simdi };
    if (g.paused) o.duraklatma++;
    g.bracket.eslesmeler.forEach((m, i) => {
      if (!m.w || m.bye) return;
      const a = `${g.runId}|${i}`;
      if (!o.sonuc.has(a)) o.sonuc.set(a, new Set());
      o.sonuc.get(a).add(`${m.va}-${m.vb}-${m.w}-${m.tie}`);
    });
  } else if (g.status === 'finished' && !o.bitti) {
    o.bitti = { gorulme: simdi, g };
  }
  o.son = g;
}

// ───────── Denetimler ─────────

/** Turnuva bitince: geçişler tek ve sıralı mı, takılan faz var mı; faz süreleri. */
function gecisleriDenetle(o, son) {
  const sorunlar = [];
  const runId = son.runId;
  const es = son.bracket.eslesmeler;
  const oynanan = es.map((m, i) => ({ m, i })).filter(({ m }) => !m.bye).map(({ i }) => i);
  const fazAt = (cur, faz) => {
    const f = o.faz.get(`${runId}|${cur}|${faz}`);
    if (!f) return null;
    if (f.phaseAt.size > 1) sorunlar.push(`çift geçiş: eşleşme ${cur} "${faz}" fazı ${f.phaseAt.size} farklı zamanla yazıldı`);
    return f.phaseAt.size ? Math.min(...f.phaseAt) : null;
  };
  for (const [a, s] of o.sonuc) if (a.startsWith(`${runId}|`) && s.size > 1) sorunlar.push(`sonuç iki kez yazıldı: ${a} → ${[...s].join(' / ')}`);
  if (o.geriGidis.length) sorunlar.push(`dinleyici geri giden durum gördü: ${JSON.stringify(o.geriGidis.slice(0, 3))}`);
  if (o.duraklatma) sorunlar.push('turnuva beklenmedik şekilde duraklatıldı');
  if (o.runlar.size !== 1) sorunlar.push(`birden çok turnuva kimliği görüldü: ${[...o.runlar].join(', ')}`);

  const oylamaSirasi = [...o.faz.values()].filter((f) => f.phase === 'voting').sort((a, b) => a.ilk - b.ilk).map((f) => f.cur);
  if (JSON.stringify(oylamaSirasi) !== JSON.stringify(oynanan)) sorunlar.push(`oylama sırası beklenenden farklı: ${oylamaSirasi.join(',')} ≠ ${oynanan.join(',')}`);
  const turBaslari = new Set(son.bracket.turlar.map((_, r) => oynanan.find((i) => es[i].r === r + 1)));
  const tanitimlar = [...o.faz.values()].filter((f) => f.phase === 'intro').map((f) => f.cur);
  for (const c of tanitimlar) if (!turBaslari.has(c)) sorunlar.push(`tur başı olmayan eşleşmede tanıtım: ${c}`);

  const S = { introMs: son.introMs, voteMs: son.voteMs, resultMs: son.resultMs };
  const fazlar = [];
  oynanan.forEach((cur, j) => {
    const I = fazAt(cur, 'intro');
    const V = fazAt(cur, 'voting');
    const R = fazAt(cur, 'result');
    const sonraki = oynanan[j + 1];
    const N = sonraki !== undefined ? (fazAt(sonraki, 'intro') ?? fazAt(sonraki, 'voting')) : son.finishedAt?.toMillis?.() ?? null;
    const f = { cur, tanitim: I !== null && V !== null ? V - I : null, oylama: V !== null && R !== null ? R - V : null, sonuc: R !== null && N !== null ? N - R : null };
    f.tanitimAsim = f.tanitim === null ? null : f.tanitim - S.introMs;
    f.oylamaAsim = f.oylama === null ? null : f.oylama - S.voteMs - KAPANIS_PAYI;
    f.sonucAsim = f.sonuc === null ? null : f.sonuc - S.resultMs;
    f.toplam = V !== null && N !== null ? N - V : null;
    if (V === null) sorunlar.push(`eşleşme ${cur}: oylama fazı hiç görülmedi`);
    for (const [ad, asim] of [['tanıtım', f.tanitimAsim], ['oylama', f.oylamaAsim], ['sonuç', f.sonucAsim]]) {
      if (asim !== null && asim > TAKILMA_SINIRI) sorunlar.push(`eşleşme ${cur}: ${ad} fazı nominal süreyi ${asim} ms aştı (takılma)`);
      // Tanıtım ve sonuç fazının sonunu yönetici telefonunun ölçtüğü saat belirler (±birkaç yüz ms); oylamayı kurallar korur.
      if (asim !== null && asim < (ad === 'oylama' ? -KAPANIS_PAYI + KURAL_TOLERANSI : -400)) sorunlar.push(`eşleşme ${cur}: ${ad} fazı nominal süreden ${-asim} ms erken bitti`);
    }
    fazlar.push(f);
  });
  return { sorunlar, fazlar, oynanan };
}

/**
 * Her oynanan eşleşmede: sayılan oylar = kuralların kabul ettiği oy belgeleri (yalnızca sayım anında onaylı olanlar),
 * hiçbiri iki kez sayılmamış, istemcinin "kabul" bildiği her oy belgede, kural penceresi dışında kabul yok,
 * kazanan ve üst tura taşıma doğru.
 */
async function oylariDenetle(son, ortak, haric = () => false) {
  const sorunlar = [];
  const es = son.bracket.eslesmeler;
  const gozlem = ortak.gozlem;
  let toplamBelge = 0;
  let sayilan = 0;
  for (const [i, m] of es.entries()) {
    if (m.bye) continue;
    const key = `${son.runId}-${i}`;
    const belgeler = await sahipListele(`matches/${key}/votes`);
    toplamBelge += belgeler.length;
    const T = Math.min(...(gozlem.faz.get(`${son.runId}|${i}|voting`)?.phaseAt || [NaN]));
    const gecerli = belgeler.filter((b) => !haric(key, b.id));
    const a = gecerli.filter((b) => b.choice === 'a').length;
    const b = gecerli.filter((b2) => b2.choice === 'b').length;
    sayilan += m.va + m.vb;
    if (m.va !== a || m.vb !== b) sorunlar.push(`eşleşme ${i}: sonuç A ${m.va} – B ${m.vb}, ama kabul edilen (onaylı) oy belgeleri A ${a} – B ${b}`);
    for (const d of belgeler) {
      if (!(d.at < T + son.voteMs + KURAL_TOLERANSI)) sorunlar.push(`eşleşme ${i}: kural penceresi dışında kabul edilmiş oy (${d.at - T} ms)`);
    }
    const kayitlar = ortak.oylar.filter((o) => o.key === key && o.tur !== 'ikinci' && o.tur !== 'hata');
    for (const o of kayitlar) {
      const d = belgeler.find((x) => x.id === o.uid);
      if (o.sonuc === 'kabul' && (!d || d.choice !== o.secim)) sorunlar.push(`eşleşme ${i}: istemcinin kabul edildi bildiği oy belgede yok/farklı (${o.ad}, ${o.tur})`);
      if (o.sonuc !== 'kabul' && d && o.tur !== 'tarayici' && o.tur !== 'tarayici-kisitli') sorunlar.push(`eşleşme ${i}: istemci reddedildi (${o.sonuc}) sandı ama oy belgesi var (${o.ad})`);
    }
    const beklenen = m.va > m.vb ? 'a' : m.vb > m.va ? 'b' : null;
    if (beklenen && (m.w !== beklenen || m.tie)) sorunlar.push(`eşleşme ${i}: ${m.va}-${m.vb} için kazanan ${m.w} yazılmış`);
    if (!beklenen && !m.tie) sorunlar.push(`eşleşme ${i}: eşitlik kura olarak işaretlenmemiş`);
    if (m.n !== null && es[m.n][m.s] !== m[m.w]) sorunlar.push(`eşleşme ${i}: kazanan üst tura taşınmamış`);
  }
  for (const o of ortak.oylar) {
    if (o.tur === 'gec' && o.sonuc === 'kabul') sorunlar.push(`+${o.gonderim} ms'de gönderilen geç oy kabul edildi (${o.ad})`);
    if (o.tur === 'ikinci' && o.sonuc === 'kabul') sorunlar.push(`ikinci oy (değiştirme) kabul edildi (${o.ad})`);
    if (o.tur === 'hata') sorunlar.push(`oy istemcisinde hata: ${o.sonuc}`);
  }
  const fin = es[es.length - 1];
  if (son.status !== 'finished') sorunlar.push(`turnuva bitmedi: ${son.status}`);
  if (son.winner?.pid !== fin[fin.w]) sorunlar.push('durumdaki kazanan finalin kazananı değil');
  if (!/^Boyayan \d+$/.test(son.winner?.name || '')) sorunlar.push(`kazanan adı yazılmamış: ${JSON.stringify(son.winner)}`);
  return { sorunlar, toplamBelge, sayilan };
}

function oyIstatistigi(oylar) {
  const out = {};
  for (const o of oylar) {
    const t = (out[o.tur] ??= { deneme: 0 });
    t.deneme++;
    t[o.sonuc] = (t[o.sonuc] || 0) + 1;
  }
  return out;
}

/** Ölçülen faz aşımlarından gerçek sürelerle (3/10/4 sn) eşleşme ve turnuva süresi tahmini. */
function sureTahmini(fazlar, N) {
  const ort = (alan) => ortalama(fazlar.map((f) => f[alan]).filter((x) => x !== null));
  const asim = { tanitim: ort('tanitimAsim'), oylama: ort('oylamaAsim'), sonuc: ort('sonucAsim') };
  const S = VARSAYILAN_SURELER;
  let P = 2;
  while (P < N) P *= 2;
  const R = Math.round(Math.log2(P));
  const eslesme = S.voteMs + KAPANIS_PAYI + S.resultMs + asim.oylama + asim.sonuc;
  const toplam = (N - 1) * eslesme + R * (S.introMs + asim.tanitim);
  return { asim, eslesmeMs: Math.round(eslesme), toplamMs: Math.round(toplam) };
}

function olcumYaz(ad, veri) {
  try {
    const dizin = new URL('../../test-results/', import.meta.url);
    mkdirSync(dizin, { recursive: true });
    writeFileSync(new URL(`yuk-${ad}.json`, dizin), JSON.stringify(veri, null, 2));
  } catch (e) {
    console.warn('ölçüm yazılamadı', e);
  }
}

const BILINEN = [/Failed to load resource/i];
const temizHatalar = (liste) => liste.filter((h) => !BILINEN.some((r) => r.test(h)));

// ═════════════════════════ 1. Ana yük testi ═════════════════════════

test(
  `yük: ${KISI} Node + 2 tarayıcı katılımcı, ${ESER} eser, ${GERCEK ? 'gerçek' : 'hızlı'} süreler; patlama halinde ve son saniye oyları kayıpsız ve tek sayılır, turnuva takılmadan biter`,
  { skip: !pw && 'Playwright kurulu değil', timeout: 900_000 },
  async () => {
    await emulatorleriTemizle();
    await yoneticiHesabiAc();
    const tohumBasla = Date.now();
    await eserleriTohumla(ESER, GORSEL_KB * 1000, KUCUK_KB * 1000);
    const tohumSure = Date.now() - tohumBasla;
    const akis = await istekAkisiAc();
    const ortak = yeniOrtak();
    const rand = tohumlu(TOHUM);
    const nodeKisiler = [];
    const y = await telefon(tarayici);
    const t1 = await telefon(tarayici);
    const t2 = await telefon(tarayici);
    const olcY = await baytOlcer(y);
    const olc1 = await baytOlcer(t1);
    const olc2 = await baytOlcer(t2);
    const donguler = [];
    try {
      // ── Kurulum: yönetici girişi, iki tarayıcı katılımcı ──
      await yoneticiGir(y);
      await tarayiciKatil(t1, 'Tarayıcı Ayşe');
      await tarayiciKatil(t2, 'Tarayıcı Burak');
      t2.kisitli = true;
      const tarayiciUid = new Set([t1.uid, t2.uid]);

      // ── Eşzamanlı katılım: Node katılımcıları ~1,5 sn içinde katılırken yönetici "Hepsini onayla"ya basar ──
      for (let i = 0; i < KISI; i++) nodeKisiler.push(await nodeKatilimci(`Katılımcı ${String(i + 1).padStart(2, '0')}`, tohumlu(TOHUM + i + 1), ortak));
      await y.sayfa.goto(`${KOK}/${SORGU}#/yonetim/katilimcilar`);
      await y.sayfa.getByText('Onay bekleyenler (2)').waitFor({ timeout: 15_000 });
      const katilimBasla = Date.now();
      const katilimlar = Promise.all(nodeKisiler.map(async (k) => {
        await bekle(Math.floor(k.rand() * 1500));
        await nodeKatil(k);
      }));
      const beklenenOnayli = KISI + 2;
      let tiklama = 0;
      let onaylanan = 0;
      await bekle(400);
      for (;;) {
        const buton = y.sayfa.getByRole('button', { name: 'Hepsini onayla' }).first();
        if (await buton.isVisible().catch(() => false)) {
          await buton.click({ timeout: 2000 }).then(() => tiklama++, () => {});
        }
        onaylanan = (await sahipListele('participants')).filter((p) => p.approved === true).length;
        if (onaylanan >= beklenenOnayli) break;
        if (Date.now() - katilimBasla > 30_000) break;
        await bekle(300);
      }
      await katilimlar;
      const katilimSure = Date.now() - katilimBasla;
      const katilimcilar = await sahipListele('participants');
      assert.equal(katilimcilar.length, beklenenOnayli, 'herkes katılabilmeli');
      assert.equal(katilimcilar.filter((p) => p.approved === true).length, beklenenOnayli, `eşzamanlı katılım + "Hepsini onayla": ${onaylanan}/${beklenenOnayli} onaylandı`);
      await y.sayfa.getByText(`Onaylananlar (${beklenenOnayli})`).waitFor({ timeout: 10_000 });
      await t1.sayfa.getByText('Onaylandın').waitFor({ timeout: 10_000 });
      await t2.sayfa.getByText('Onaylandın').waitFor({ timeout: 10_000 });
      await kosulBekle(() => nodeKisiler.every((k) => k.ben?.approved === true && k.ekran === 'lobi'), 15_000, 'Node katılımcıları onaylı lobide');
      const lobiBitti = Date.now();

      // Kısıtlı tarayıcı: salon Wi-Fi'sinin adil payı (turnuva başında herkes aynı anda indirir). Açık kalan
      // Firestore kanalı kısıtlamadan etkilenmediği için sayfa kısıtlama altında yeniden yüklenir.
      await olc2.kisitla(KISITLI_BPS);
      await t2.sayfa.reload();
      await t2.sayfa.getByText('Onaylandın').waitFor({ timeout: 60_000 });

      // ── Turnuva ──
      donguler.push(tarayiciOyDongusu(t1, tohumlu(TOHUM + 1001), ortak), tarayiciOyDongusu(t2, tohumlu(TOHUM + 1002), ortak));
      const baslangic = await turnuvayiBaslat(y, ESER);
      const M = ESER - 1;
      const tahmin = M * (SURELER.voteMs + KAPANIS_PAYI + SURELER.resultMs) + 6 * SURELER.introMs;
      await kosulBekle(() => ortak.gozlem.bitti, tahmin * 2 + 60_000, 'turnuva bitişi');
      const bitis = Date.now();
      ortak.dur = true;
      await Promise.all(donguler);
      await bekle(1500); // geç kalan sonuç okumaları
      const son = (await getDoc(doc(nodeKisiler[0].db, 'state', 'current'))).data();

      // ── Denetim ──
      const gecis = gecisleriDenetle(ortak.gozlem, son);
      const oy = await oylariDenetle(son, ortak);
      const ist = oyIstatistigi(ortak.oylar);

      // ── Sıfırla (ikinci turnuva hazırlığı): lobi yeniden açılınca okunanlar ──
      const lobiOncesi = nodeKisiler.reduce((t, k) => t + k.sayac.lobiOkuma, 0);
      const sifirlaBasla = Date.now();
      await y.sayfa.getByRole('button', { name: 'Yeni turnuva için sıfırla' }).click();
      await y.sayfa.getByRole('button', { name: /Emin misin/ }).click();
      await kosulBekle(() => nodeKisiler.every((k) => k.ekran === 'lobi'), 15_000, 'sıfırlamadan sonra lobi');
      await bekle(2000);
      const sifirlaBitis = Date.now();
      const lobiSonrasi = nodeKisiler.reduce((t, k) => t + k.sayac.lobiOkuma, 0);
      assert.equal((await sahipOku('state/current')).status, 'lobby');

      // ── Ölçümler ──
      const toplamSayac = {};
      for (const k of nodeKisiler) for (const [a, v] of Object.entries(k.sayac)) toplamSayac[a] = (toplamSayac[a] || 0) + v;
      const kisiBasi = Object.fromEntries(Object.entries(toplamSayac).map(([a, v]) => [a, yuvarla(v / KISI, 1)]));
      const grupla = (uid) => (uid === ADMIN_UID ? 'yonetici' : tarayiciUid.has(uid) ? 'tarayici' : uid ? 'node' : 'anonim');
      const sure = sureTahmini(gecis.fazlar, ESER);
      const tarayiciOylari = ortak.oylar.filter((o) => o.tur.startsWith('tarayici'));
      const olcum = {
        ayar: { ESER, KISI, GERCEK, SURELER, KAPANIS_PAYI, GORSEL_KB, KUCUK_KB, KISITLI_KBPS: KISITLI_BPS / 1000, TOHUM },
        sure: {
          tohumMs: tohumSure,
          katilimVeOnayMs: katilimSure,
          onayTiklama: tiklama,
          turnuvaMs: (son.finishedAt?.toMillis?.() ?? bitis) - (son.startedAt?.toMillis?.() ?? baslangic),
          nominalMs: M * (son.voteMs + KAPANIS_PAYI + son.resultMs) + son.bracket.R * son.introMs,
          eslesmeOrtMs: Math.round(ortalama(gecis.fazlar.map((f) => f.toplam).filter((x) => x !== null))),
          asimOrt: Object.fromEntries(Object.entries(sure.asim).map(([a, v]) => [a, Math.round(v)])),
          asimMaks: {
            tanitim: Math.max(...gecis.fazlar.map((f) => f.tanitimAsim ?? -Infinity)),
            oylama: Math.max(...gecis.fazlar.map((f) => f.oylamaAsim ?? -Infinity)),
            sonuc: Math.max(...gecis.fazlar.map((f) => f.sonucAsim ?? -Infinity)),
          },
          asimMin: {
            tanitim: Math.min(...gecis.fazlar.map((f) => f.tanitimAsim ?? Infinity)),
            oylama: Math.min(...gecis.fazlar.map((f) => f.oylamaAsim ?? Infinity)),
            sonuc: Math.min(...gecis.fazlar.map((f) => f.sonucAsim ?? Infinity)),
          },
          gercekSurelerleEslesmeMs: sure.eslesmeMs,
          gercekSurelerle24: sureTahmini(gecis.fazlar, 24).toplamMs,
          gercekSurelerle30: sureTahmini(gecis.fazlar, 30).toplamMs,
          fazlar: gecis.fazlar,
        },
        oylar: {
          istatistik: ist,
          toplamBelge: oy.toplamBelge,
          sayilan: oy.sayilan,
          gonderimSuresiMs: { p50: yuzdelik(ortak.oylar.filter((o) => o.sure !== null && o.sure !== undefined).map((o) => o.sure), 50), p95: yuzdelik(ortak.oylar.filter((o) => o.sure !== null && o.sure !== undefined).map((o) => o.sure), 95) },
          toleransKabulGonderim: ortak.oylar.filter((o) => o.tur === 'tolerans' && o.sonuc === 'kabul').map((o) => o.gonderim - son.voteMs),
          toleransRetGonderim: ortak.oylar.filter((o) => o.tur === 'tolerans' && o.sonuc !== 'kabul').map((o) => o.gonderim - son.voteMs),
          tarayici: tarayiciOylari.map((o) => ({ ad: o.ad, key: o.key, tur: o.tur, ekranda: o.ekranda, hazir: o.hazir, gonderim: o.gonderim, sonuc: o.sonuc })),
          tarayiciOzet: Object.fromEntries(
            [t1, t2].map((t) => {
              const k = tarayiciOylari.filter((o) => o.ad === t.ad);
              return [t.ad, { eslesme: M, kabul: k.filter((o) => o.sonuc === 'kabul').length, gorselYetismedi: k.filter((o) => o.sonuc === 'gorsel-yetismedi').length, oyEkraniGorulmedi: M - k.length, hazirMs: k.map((o) => o.hazir) }];
            }),
          ),
        },
        okuma: {
          nodeKisiBasi: kisiBasi,
          nodeToplam: toplamSayac,
          lobiSifirlamaKisiBasi: yuvarla((lobiSonrasi - lobiOncesi) / KISI, 1),
          durumBelgesiBayt: JSON.stringify(son).length,
          gorselIndirmeMs: { p50: yuzdelik(ortak.gorselSure, 50), p95: yuzdelik(ortak.gorselSure, 95), maks: Math.max(0, ...ortak.gorselSure) },
          istekAkisi: akis.acik()
            ? {
                lobi: akis.ozet(0, lobiBitti, grupla),
                turnuva: akis.ozet(baslangic, bitis + 1500, grupla),
                sifirlama: akis.ozet(sifirlaBasla, sifirlaBitis, grupla),
              }
            : null,
        },
        ag: {
          yonetici: { lobi: olcY.ozet(0, lobiBitti), turnuva: olcY.ozet(baslangic, bitis) },
          tarayici1: { lobi: olc1.ozet(0, lobiBitti), turnuva: olc1.ozet(baslangic, bitis) },
          tarayici2Kisitli: { lobi: olc2.ozet(0, lobiBitti), turnuva: olc2.ozet(baslangic, bitis) },
        },
      };
      olcumYaz(GERCEK ? 'gercek' : 'ana', olcum);
      console.log(`\n── YÜK ÖLÇÜMÜ ──\n${JSON.stringify({ ...olcum, sure: { ...olcum.sure, fazlar: undefined } }, null, 1)}`);

      const sorunlar = [...gecis.sorunlar, ...oy.sorunlar];
      if (oy.toplamBelge === 0) sorunlar.push('hiç oy belgesi yok');
      const nodeKabul = ortak.oylar.filter((o) => !o.tur.startsWith('tarayici') && o.tur !== 'ikinci' && o.sonuc === 'kabul').length;
      if (nodeKabul < M * KISI * 0.6) sorunlar.push(`beklenenden az oy kabul edildi: ${nodeKabul}`);
      const yetismeyen = ortak.oylar.filter((o) => !o.tur.startsWith('tarayici') && (o.sonuc === 'gorsel-yetismedi' || o.sonuc === 'onay-yetismedi'));
      if (yetismeyen.length > M * KISI * 0.02) sorunlar.push(`${yetismeyen.length} Node oyu görsel/onay yetişmediği için verilemedi`);
      const t1Kabul = tarayiciOylari.filter((o) => o.ad === t1.ad && o.sonuc === 'kabul').length;
      if (t1Kabul < M - 1) sorunlar.push(`kısıtsız tarayıcı katılımcı yalnızca ${t1Kabul}/${M} eşleşmede oy verebildi`);
      const yHatalar = temizHatalar(y.hatalar);
      if (yHatalar.length) sorunlar.push(`yönetici konsolunda hata: ${yHatalar.slice(0, 3).join(' | ')}`);
      assert.deepEqual(sorunlar, []);
    } finally {
      ortak.dur = true;
      await Promise.allSettled(donguler);
      akis.kapat();
      await Promise.all(nodeKisiler.map(nodeKapat));
      for (const t of [y, t1, t2]) await t.ctx.close().catch(() => {});
    }
  },
);

// ═════════════════════════ 2. Eşzamanlılık: iki yönetici cihazı, oylamada onay ve çıkarma ═════════════════════════

test(
  'eşzamanlılık: iki yönetici cihazı açıkken (biri oylamada yenilenir), oylama sırasında katılıp onaylananların oyu sayılır, çıkarılanınki sayılmaz',
  { skip: !pw && 'Playwright kurulu değil', timeout: 300_000 },
  async () => {
    if (GERCEK) return; // yalnızca hızlı sürelerle (kilit süresi)
    await emulatorleriTemizle();
    await yoneticiHesabiAc();
    const N = 6;
    await eserleriTohumla(N, 40_000, 20_000);
    const ortak = yeniOrtak();
    const KISI2 = Math.min(KISI, 26);
    const nodeKisiler = [];
    const gecKalanlar = [];
    const y1 = await telefon(tarayici);
    const y2 = await telefon(tarayici);
    try {
      await yoneticiGir(y1);
      await yoneticiGir(y2);
      for (let i = 0; i < KISI2; i++) nodeKisiler.push(await nodeKatilimci(`Kişi ${String(i + 1).padStart(2, '0')}`, tohumlu(TOHUM + 500 + i), ortak));
      for (let i = 0; i < 4; i++) gecKalanlar.push(await nodeKatilimci(`Geç ${i + 1}`, tohumlu(TOHUM + 900 + i), ortak));
      await Promise.all(nodeKisiler.map(nodeKatil));
      // İkinci yönetici cihazı herkesi onaylar.
      await y2.sayfa.goto(`${KOK}/${SORGU}#/yonetim/katilimcilar`);
      await y2.sayfa.getByText(`Onay bekleyenler (${KISI2})`).waitFor({ timeout: 15_000 });
      await y2.sayfa.getByRole('button', { name: 'Hepsini onayla' }).first().click();
      await y2.sayfa.getByText(`Onaylananlar (${KISI2})`).waitFor({ timeout: 15_000 });
      await kosulBekle(() => nodeKisiler.every((k) => k.ben?.approved === true), 15_000, 'onaylar');
      await y2.sayfa.goto(`${KOK}/${SORGU}#/yonetim`);

      // Geç katılanlar: oylama başlar başlamaz katılır, onay gelir gelmez (görseller yüklenince) oy verir.
      for (const k of gecKalanlar) k.plan = () => ({ tur: 'onay-sonrasi', ofset: 0 });

      await turnuvayiBaslat(y1, N);
      const ilk = await kosulBekle(() => ortak.gozlem.son?.bracket && ortak.gozlem.son, 15_000, 'turnuva başladı');
      const oynanan = ilk.bracket.eslesmeler.map((m, i) => ({ m, i })).filter(({ m }) => !m.bye).map(({ i }) => i);
      const oylamaBekle = async (cur) => kosulBekle(() => (ortak.gozlem.oylama?.cur === cur ? ortak.gozlem.oylama : null), 60_000, `eşleşme ${cur} oylaması`);

      // 2. eşleşme: geç katılanlar katılır; ikinci yönetici cihazı canlı ekrandaki şeritten onaylar.
      const o2 = await oylamaBekle(oynanan[1]);
      await bekle(Math.max(0, o2.T + 300 - Date.now()));
      await Promise.all(gecKalanlar.map(nodeKatil));
      const serit = y2.sayfa.getByRole('button', { name: 'Hepsini onayla' }).first();
      await serit.waitFor({ timeout: 4000 });
      await serit.click();
      await kosulBekle(() => gecKalanlar.every((k) => k.ben?.approved === true), 5000, 'geç katılanların onayı');
      const onayAni = Date.now() - o2.T;

      // 3. eşleşme: birinci yönetici cihazı oylama ortasında yenilenir (iki host döngüsü yeniden yarışır).
      const o3 = await oylamaBekle(oynanan[2]);
      await bekle(Math.max(0, o3.T + 1500 - Date.now()));
      await y1.sayfa.reload();

      // 4. eşleşme: ilk saniyede oy vermiş bir katılımcı, oylama sürerken yönetici arayüzünden çıkarılır.
      const o4 = await oylamaBekle(oynanan[3]);
      await y2.sayfa.goto(`${KOK}/${SORGU}#/yonetim/katilimcilar`);
      const cikarilan = await kosulBekle(
        () => ortak.oylar.find((o) => o.key === o4.matchKey && o.sonuc === 'kabul' && nodeKisiler.some((k) => k.uid === o.uid)),
        4000,
        'çıkarılacak oy',
      );
      await y2.sayfa.getByRole('button', { name: `${cikarilan.ad} adlı katılımcıyı çıkar`, exact: true }).click();
      await y2.sayfa.getByRole('button', { name: `${cikarilan.ad} adlı katılımcıyı çıkar: onaylamak için tekrar dokun` }).click();
      await kosulBekle(async () => (await sahipOku(`participants/${cikarilan.uid}`))?.approved === false, 5000, 'çıkarma');
      const cikarmaAni = Date.now() - o4.T;

      // Gözlem (arayüz): katılımcılar ekranında iki adımlı "Çıkar?" onayı, durum belgesi değişince korunuyor mu?
      const deneme = nodeKisiler.find((k) => k.uid !== cikarilan.uid);
      await y2.sayfa.getByRole('button', { name: `${deneme.ad} adlı katılımcıyı çıkar`, exact: true }).click();
      const onayEtiketi = y2.sayfa.getByRole('button', { name: `${deneme.ad} adlı katılımcıyı çıkar: onaylamak için tekrar dokun` });
      const onayGorundu = await onayEtiketi.isVisible();
      const fazOnce = ortak.gozlem.son?.phase;
      await kosulBekle(() => ortak.gozlem.son?.phase !== fazOnce, 8000, 'sonraki faz').catch(() => {});
      await bekle(300);
      const onayKorundu = await onayEtiketi.isVisible();
      await y2.sayfa.goto(`${KOK}/${SORGU}#/yonetim`);

      // 5. eşleşme: çıkarılan katılımcı arayüzü atlayıp doğrudan oy yazmayı dener; kurallar reddetmeli.
      const o5 = await oylamaBekle(oynanan[4]);
      await bekle(Math.max(0, o5.T + 500 - Date.now()));
      const kisi = nodeKisiler.find((k) => k.uid === cikarilan.uid);
      const dogrudan = await setDoc(doc(kisi.db, 'matches', o5.matchKey, 'votes', kisi.uid), { choice: 'a', at: serverTimestamp() }).then(
        () => 'kabul',
        (e) => e.code,
      );

      await kosulBekle(() => ortak.gozlem.bitti, 120_000, 'turnuva bitişi');
      ortak.dur = true;
      await bekle(1000);
      const son = (await getDoc(doc(nodeKisiler[0].db, 'state', 'current'))).data();
      const gecis = gecisleriDenetle(ortak.gozlem, son);
      const haric = (key, uid) => key === o4.matchKey && uid === cikarilan.uid;
      const oy = await oylariDenetle(son, ortak, haric);
      const sorunlar = [...gecis.sorunlar, ...oy.sorunlar];

      // Geç katılanların oyları kabul edilmiş ve sayılmış olmalı (oylariDenetle sayımı belgelere karşı doğrular).
      const gecOylar = ortak.oylar.filter((o) => o.key === o2.matchKey && gecKalanlar.some((k) => k.uid === o.uid));
      const gecKabul = gecOylar.filter((o) => o.sonuc === 'kabul').length;
      if (gecKabul !== gecKalanlar.length) sorunlar.push(`oylama sırasında onaylanan ${gecKalanlar.length} geç katılandan ${gecKabul} kişinin oyu kabul edildi: ${JSON.stringify(gecOylar.map((o) => [o.sonuc, o.gonderim]))}`);
      // Çıkarılanın oyu belgede var ama sayılmamış olmalı.
      const m4 = son.bracket.eslesmeler[oynanan[3]];
      const b4 = await sahipListele(`matches/${o4.matchKey}/votes`);
      if (!b4.some((b) => b.id === cikarilan.uid)) sorunlar.push('çıkarılan katılımcının (kabul edilmiş) oy belgesi bulunamadı');
      if (m4.va + m4.vb !== b4.length - 1) sorunlar.push(`çıkarılan katılımcının oyu sayıma girdi: ${m4.va + m4.vb} sayıldı, ${b4.length} belge`);
      // Çıkarıldıktan sonra doğrudan yazılan oy reddedilmeli.
      if (dogrudan !== 'permission-denied') sorunlar.push(`çıkarılan katılımcının sonraki eşleşmedeki doğrudan oyu: ${dogrudan}`);
      for (const t of [y1, y2]) {
        const h = temizHatalar(t.hatalar);
        if (h.length) sorunlar.push(`yönetici konsolunda hata: ${h.slice(0, 3).join(' | ')}`);
      }
      const olcum = {
        onayAniMs: onayAni,
        cikarmaAniMs: cikarmaAni,
        cikarOnayi: { gorundu: onayGorundu, durumDegisincekorundu: onayKorundu },
        istatistik: oyIstatistigi(ortak.oylar),
        fazlar: gecis.fazlar,
      };
      olcumYaz('eszamanlilik', olcum);
      console.log(`\n── EŞZAMANLILIK ──\n${JSON.stringify({ ...olcum, fazlar: undefined }, null, 1)}`);
      assert.deepEqual(sorunlar, []);
    } finally {
      ortak.dur = true;
      await Promise.all([...nodeKisiler, ...gecKalanlar].map(nodeKapat));
      for (const t of [y1, y2]) await t.ctx.close().catch(() => {});
    }
  },
);
