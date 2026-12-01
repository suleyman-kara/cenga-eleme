// Mobil uyum ve dayanıklılık denetimi — TUR 2 (uçtan uca).
// Her test DOĞRU davranışı ister: hata varken test kırmızı olur. "[BULGU]" ile başlayan testler bir hatayı gösterir;
// "[DOĞRULAMA]" ile başlayanlar önemli bir davranışın çalıştığını kanıtlar.
// Çalıştırma: firebase emulators:exec --project demo-cenga --only auth,firestore,hosting "node --test --test-concurrency=1 tests/e2e/mobil2.test.js"
// İsteğe bağlı: MOBIL2_EKRAN=/bir/klasor ile ekran görüntüleri kaydedilir.
//
// Notlar
// - Testler sırayla çalışır ve tek bir yönetici sekmesini paylaşır (turnuvayı o ilerletir).
// - Eserler, katılımcılar ve durum belgesi gerektiğinde doğrudan emülatöre yazılır (Authorization: Bearer owner).
// - Yavaş telefon, kopan ağ, dondurulan sekme gibi koşullar tarayıcı tarafında taklit edilir; uygulama kodu değiştirilmez.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { playwrightYukle, KOK, AUTH, FIRESTORE, PROJE, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, sayfaUid, bekle } from './helpers.js';

const pw = playwrightYukle();
const ATLA = !pw && 'Playwright kurulu değil';
const SDK = new URL('../../node_modules/firebase/', import.meta.url);
const ISCI = readFileSync(new URL('../../public/js/foto-isci.js', import.meta.url), 'utf8');
const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;
const HIZLI = { introMs: 1500, voteMs: 5000, resultMs: 2000 };
const KAPANIS_PAYI = 1300; // host.js
const HOST_GECIKME = 6000; // participant.js
const EKRAN = process.env.MOBIL2_EKRAN || null;
if (EKRAN) mkdirSync(EKRAN, { recursive: true });

let tarayici;
let yonetici; // { ctx, sayfa, hatalar }

// ───────── Yardımcılar ─────────

async function baglam({ genislik = 390, yukseklik = 844, ...secenek } = {}) {
  const ctx = await tarayici.newContext({
    viewport: { width: genislik, height: yukseklik },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'tr-TR',
    ...secenek,
  });
  await ctx.route(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/(firebase-[a-z]+\.js)$/, async (route) => {
    const dosya = /\/(firebase-[a-z]+\.js)$/.exec(route.request().url())[1];
    await route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(new URL(dosya, SDK)) });
  });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await ctx.route(/www\.google\.com\/images\//, (route) => route.fulfill({ status: 204, body: '' }));
  const sayfa = await ctx.newPage();
  const hatalar = [];
  sayfa.on('pageerror', (e) => hatalar.push(`pageerror: ${e.message}`));
  return { ctx, sayfa, hatalar };
}

async function ekranGoruntusu(sayfa, ad) {
  if (!EKRAN) return;
  await sayfa.screenshot({ path: `${EKRAN}/${ad}.png` }).catch(() => {});
}

function cevir(v) {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, cevir(x)]));
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(cevir);
  return undefined;
}

function alanlar(nesne) {
  const f = {};
  for (const [k, v] of Object.entries(nesne)) {
    if (typeof v === 'string') f[k] = { stringValue: v };
    else if (typeof v === 'number') f[k] = { integerValue: String(v) };
    else if (typeof v === 'boolean') f[k] = { booleanValue: v };
    else if (v === null) f[k] = { nullValue: null };
    else if (v instanceof Date) f[k] = { timestampValue: v.toISOString() };
  }
  return f;
}

const SAHIP = { Authorization: 'Bearer owner', 'content-type': 'application/json' };

/** Kuralları atlayarak belgeyi baştan yazar. */
async function fsYaz(yol, nesne) {
  const r = await fetch(`${BELGELER}/${yol}`, { method: 'PATCH', headers: SAHIP, body: JSON.stringify({ fields: alanlar(nesne) }) });
  if (!r.ok) throw new Error(`${yol}: ${await r.text()}`);
}

/** Kuralları atlayarak yalnızca verilen alanları günceller. */
async function fsGuncelle(yol, nesne) {
  const maske = Object.keys(nesne).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
  const r = await fetch(`${BELGELER}/${yol}?${maske}`, { method: 'PATCH', headers: SAHIP, body: JSON.stringify({ fields: alanlar(nesne) }) });
  if (!r.ok) throw new Error(`${yol}: ${await r.text()}`);
}

async function fsOku(yol) {
  const r = await fetch(`${BELGELER}/${yol}`, { headers: SAHIP });
  if (!r.ok) return null;
  return cevir({ mapValue: { fields: (await r.json()).fields } });
}

async function oylariOku(matchKey) {
  const r = await fetch(`${BELGELER}/matches/${matchKey}/votes`, { headers: SAHIP });
  const j = await r.json();
  return (j.documents || []).map((d) => ({ uid: d.name.split('/').pop(), choice: d.fields.choice.stringValue }));
}

async function durumBekle(kosul, sure = 30_000) {
  const son = Date.now() + sure;
  for (;;) {
    const d = await fsOku('state/current');
    if (d && kosul(d)) return d;
    if (Date.now() > son) throw new Error(`durum beklenen hale gelmedi: ${JSON.stringify({ status: d?.status, phase: d?.phase, cur: d?.cur })}`);
    await bekle(150);
  }
}

async function firestoreTemizle() {
  await fetch(`${FIRESTORE}/emulator/v1/projects/${PROJE}/databases/(default)/documents`, { method: 'DELETE' });
}

/** Uygulamanın kendi hazirla() fonksiyonuyla eser görselleri üretip emülatöre yazar ve lobiyi açar. */
async function turnuvaHazirla(adet) {
  await firestoreTemizle();
  const gorseller = await yonetici.sayfa.evaluate(async (adet) => {
    const { hazirla } = await import('/js/images.js');
    const renkler = ['#2f4be0', '#d2432a', '#1fa597', '#f5b931'];
    const out = [];
    for (let i = 0; i < adet; i++) {
      const c = document.createElement('canvas');
      c.width = 600;
      c.height = 800;
      const x = c.getContext('2d');
      x.fillStyle = '#e6e1d8';
      x.fillRect(0, 0, 600, 800);
      x.fillStyle = renkler[i % renkler.length];
      x.beginPath();
      x.arc(300, 400, 220, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#ffffff';
      x.font = 'bold 120px sans-serif';
      x.textAlign = 'center';
      x.fillText(String(i), 300, 440);
      out.push(await hazirla(c, 0));
    }
    return out;
  }, adet);
  for (const [i, g] of gorseller.entries()) {
    await fsYaz(`paintings/p${i}`, { image: g.image });
    await fsYaz(`thumbs/p${i}`, { thumb: g.thumb });
    await fsYaz(`artists/p${i}`, { name: `Boyayan ${i}`, createdAt: new Date(Date.now() + i) });
  }
  await fsYaz('state/current', { status: 'lobby', joinOpen: true, paintingCount: adet, paused: false });
}

async function yoneticiGirisi(b, eposta = ADMIN_EPOSTA, sifre = ADMIN_SIFRE) {
  const s = b.sayfa;
  await s.goto(`${KOK}/?hizli#/yonetim`);
  await s.getByLabel('E-posta').fill(eposta);
  await s.getByLabel('Şifre', { exact: true }).fill(sifre);
  await s.getByRole('button', { name: 'Giriş yap' }).click();
}

/** Yönetici telefonundan turnuvayı başlatır. hizli=false: gerçek süreler (tanıtım 3, oy 10, sonuç 4 sn). */
async function baslat(adet, { hizli = true } = {}) {
  const y = yonetici.sayfa;
  await y.goto(`${KOK}/${hizli ? '?hizli' : ''}#/yonetim/baslat`);
  await y.locator('.kart-gece .rakam', { hasText: new RegExp(`^${adet}$`) }).first().waitFor({ timeout: 15_000 });
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).click();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
}

async function katil(ad, secenek = {}, { onayla = true, initScript } = {}) {
  const t = await baglam(secenek);
  if (initScript) await t.ctx.addInitScript(initScript);
  await t.sayfa.goto(`${KOK}/?hizli`);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await t.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
  t.uid = await sayfaUid(t.sayfa);
  if (onayla) {
    await katilimciOnayla(t.uid);
    await t.sayfa.getByText('Onaylandın').waitFor({ timeout: 15_000 });
  }
  return t;
}

const oyButonu = (s, taraf = 'A') => s.locator(`button[aria-label="${taraf} eserine oy ver"]:not([disabled])`);
const gorsellerHazir = (s, timeout = 10_000) =>
  s.waitForFunction(() => document.querySelectorAll('.karo .cerceve:not(.yukleniyor):not(.hatali):not(.tekrar)').length === 2, null, { timeout });
const kapat = async (...liste) => {
  for (const b of liste) await b?.ctx.close().catch(() => {});
};
const hostDurdur = () => yonetici.sayfa.evaluate(async () => (await import('/js/host.js')).hostDurdur());
const hostBaslat = () => yonetici.sayfa.evaluate(async () => (await import('/js/host.js')).hostBaslat());

/** Bir öğenin görünür alandaki dikdörtgeni (sayfa içinde). */
function dikdortgen(secici) {
  const el = document.querySelector(secici);
  if (!el) return null;
  const b = el.getBoundingClientRect();
  return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), alt: Math.round(b.bottom), sag: Math.round(b.right), vw: innerWidth, vh: innerHeight };
}

/** WCAG kontrast denetimi (sayfa içinde çalışır; tur 1'deki ölçümün aynısı). */
function kontrast() {
  const coz = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const isik = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const karistir = (u, a) => ({ r: u.r * u.a + a.r * (1 - u.a), g: u.g * u.a + a.g * (1 - u.a), b: u.b * u.a + a.b * (1 - u.a), a: 1 });
  const zemin = (el) => {
    const katman = [];
    for (let e = el; e; e = e.parentElement) {
      const z = coz(getComputedStyle(e).backgroundColor);
      if (z && z.a > 0) {
        katman.push(z);
        if (z.a >= 1) break;
      }
    }
    let renk = { r: 255, g: 255, b: 255, a: 1 };
    for (const k of katman.reverse()) renk = karistir(k, renk);
    return renk;
  };
  const sorunlar = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const gorulen = new Set();
  while (w.nextNode()) {
    const t = w.currentNode;
    if (!t.textContent.trim()) continue;
    const el = t.parentElement;
    if (gorulen.has(el)) continue;
    gorulen.add(el);
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || b.bottom < 0 || b.top > innerHeight * 3) continue;
    if (el.closest('[hidden], [aria-hidden="true"], :disabled, [aria-disabled="true"], .yildiz, noscript')) continue;
    let opaklik = 1;
    for (let e = el; e; e = e.parentElement) opaklik *= Number(getComputedStyle(e).opacity);
    if (opaklik < 0.99) continue;
    const cs = getComputedStyle(el);
    const arka = zemin(el);
    const on = karistir(coz(cs.color), arka);
    const L1 = isik(on);
    const L2 = isik(arka);
    const oran = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(cs.fontSize);
    const buyuk = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
    if (oran < (buyuk ? 3 : 4.5)) sorunlar.push(`"${t.textContent.trim().slice(0, 30)}" ${oran.toFixed(2)}`);
  }
  return sorunlar;
}

/** Sayfada düz renkli bir fotoğraf üretir. */
async function renkliFoto(sayfa, renk, w = 800, h = 1000) {
  const veri = await sayfa.evaluate(
    ([renk, w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d');
      x.fillStyle = renk;
      x.fillRect(0, 0, w, h);
      return c.toDataURL('image/jpeg', 0.9);
    },
    [renk, w, h],
  );
  return Buffer.from(veri.split(',')[1], 'base64');
}

/** Test fotoğrafı: üstte kırmızı şerit, ortada mavi daire (yön testleri için). */
async function seritliFoto(sayfa, w, h) {
  const veri = await sayfa.evaluate(
    ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d');
      x.fillStyle = '#e6e1d8';
      x.fillRect(0, 0, w, h);
      x.fillStyle = '#d2432a';
      x.fillRect(0, 0, w, Math.round(h * 0.15));
      x.fillStyle = '#2f4be0';
      x.beginPath();
      x.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, Math.PI * 2);
      x.fill();
      return c.toDataURL('image/jpeg', 0.9);
    },
    [w, h],
  );
  return Buffer.from(veri.split(',')[1], 'base64');
}

/** JPEG'e EXIF Orientation etiketi ekler (APP1, büyük endian). */
function exifYonu(jpeg, yon) {
  const tiff = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, yon, 0, 0, 0, 0, 0, 0]);
  const govde = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const bas = Buffer.from([0xff, 0xe1, (govde.length + 2) >> 8, (govde.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), bas, govde, jpeg.subarray(2)]);
}

/** Yöneticinin kaydettiği eserler: ad, boyut, ortadaki renk ve üst/sağ kenarda kırmızı var mı. */
function kayitliEserler(y) {
  return y.evaluate(async () => {
    const { db, collection, getDocs } = await import('/js/firebase.js');
    const adlar = new Map();
    (await getDocs(collection(db, 'artists'))).forEach((d) => adlar.set(d.id, d.get('name')));
    const out = [];
    for (const d of (await getDocs(collection(db, 'paintings'))).docs) {
      const img = new Image();
      img.src = d.get('image');
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      const px = (a, b) => Array.from(x.getImageData(Math.floor(a), Math.floor(b), 1, 1).data);
      const kirmizi = ([r, g, b]) => r > 170 && g < 110 && b < 90;
      const [r, g, b] = px(c.width / 2, c.height / 2);
      const renk = r > g + 80 && r > b + 80 ? 'kirmizi' : b > r + 80 && b > g + 40 ? 'mavi' : `${r},${g},${b}`;
      out.push({ ad: adlar.get(d.id), w: c.width, h: c.height, renk, sagKirmizi: kirmizi(px(c.width - 4, c.height / 2)), ustKirmizi: kirmizi(px(c.width / 2, 4)) });
    }
    return out;
  });
}

async function ekleEkraniAc() {
  await firestoreTemizle();
  const y = yonetici.sayfa;
  // Aynı adrese goto yalnızca hash gezintisi olur ve önceki testin ekranı kalır: önce başka bir yönetim ekranına geç.
  await y.goto(`${KOK}/?hizli#/yonetim/eserler`);
  await y.getByRole('heading', { name: 'Eserler' }).or(y.locator('.yon-ust .baslik-metin', { hasText: 'Eserler' })).first().waitFor({ timeout: 15_000 });
  await y.goto(`${KOK}/?hizli#/yonetim/ekle`);
  await y.getByText('Eseri iyi ışıkta').waitFor({ timeout: 15_000 });
  await y.evaluate(() => {
    for (const n of document.querySelectorAll('.bildirim')) n.remove();
    window.__bildirimler = [];
    window.__bildirimGozcu?.disconnect();
    window.__bildirimGozcu = new MutationObserver(() => {
      for (const n of document.querySelectorAll('.bildirim')) if (!window.__bildirimler.includes(n.textContent)) window.__bildirimler.push(n.textContent);
    });
    window.__bildirimGozcu.observe(document.body, { childList: true, subtree: true });
  });
  return y;
}

const galeriGirdisi = (y) => y.locator('input[type=file]:not([capture])');
const kameraGirdisi = (y) => y.locator('input[type=file][capture]');
const ISCI_YOLU = /\/js\/foto-isci\.js(\?.*)?$/;

// ───────── Kurulum ─────────

before(async () => {
  if (!pw) return;
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  tarayici = await pw.chromium.launch();
  yonetici = await baglam();
  await yoneticiGirisi(yonetici);
  await yonetici.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
});

after(async () => {
  await tarayici?.close();
});

// ───────── Kapanış fazı: yönetici telefonu takılırsa / bağlantısı kısa süre koparsa ─────────

describe('Kapanış fazı (closing) ve yönetici telefonunun ağı', { skip: ATLA }, () => {
  const g = { kapanisMetni: null, kapanisUyari: null, sonuc: null, oylar: null, hata: null };

  before(async () => {
    await turnuvaHazirla(2);
    const ali = await katil('Ali');
    const veli = await katil('Veli');
    try {
      await baslat(2); // hızlı: oy 5 sn
      await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
      await hostDurdur(); // yönetici telefonu kapanışı yazdıktan sonra kilitlenmiş/takılmış gibi
      await gorsellerHazir(ali.sayfa);
      await gorsellerHazir(veli.sayfa);
      await oyButonu(ali.sayfa).click();
      await oyButonu(veli.sayfa).click();
      await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
      await veli.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
      const s = await fsOku('state/current');
      const t0 = Date.parse(s.phaseAt);
      // Kurallar süre (+1 sn) dolunca kapanışa izin verir; host'un yaptığı "closing" yazımını aynen yap.
      while (Date.now() < t0 + HIZLI.voteMs + KAPANIS_PAYI + 200) await bekle(100);
      await fsGuncelle('state/current', { phase: 'closing' });
      // Katılımcı ekranında "yönetici bekleniyor" mesajının çıkması gereken süreyi bol geç.
      while (Date.now() < t0 + HIZLI.voteMs + KAPANIS_PAYI + HOST_GECIKME + 2500) await bekle(200);
      g.kapanisMetni = await ali.sayfa.locator('.oylama-alt').innerText();
      g.kapanisUyari = await ali.sayfa.locator('main').innerText();
      await ekranGoruntusu(ali.sayfa, 'kapanis-takili-390');

      // Yönetici telefonunun Wi-Fi'si sayım anında birkaç saniye kopar (salon Wi-Fi'si / mobil veriye geçiş).
      await yonetici.ctx.setOffline(true);
      await bekle(3_000);
      await hostBaslat(); // telefon uyanır: sayım + sonuç yazımı denenir
      await bekle(2_500);
      await yonetici.ctx.setOffline(false);
      const son = await durumBekle((d) => d.phase === 'result' || d.status === 'finished', 30_000);
      const m = son.bracket.eslesmeler[son.cur ?? 0];
      g.sonuc = { va: m.va, vb: m.vb, tie: !!m.tie, w: m.w };
      g.oylar = await oylariOku(s.matchKey);
    } catch (e) {
      g.hata = e;
    } finally {
      await yonetici.ctx.setOffline(false).catch(() => {});
      await hostBaslat().catch(() => {});
      await kapat(ali, veli);
    }
  });

  // BULGU: Host "closing" fazında takılırsa (telefon kilitlendi, sayım sırasında ağ koptu, katılımcı listesi gelmedi)
  // katılımcılar süresiz "Süre doldu. Sonuç hesaplanıyor…" görür. participant.js oylamaEkrani.tik()
  // "yönetici bekleniyor" gecikmesini yalnızca s.phase === 'voting' iken hesaplıyor.
  test('[BULGU] kapanış fazında yönetici telefonu takılırsa katılımcıya "yönetici bekleniyor" denir', () => {
    if (g.hata) throw g.hata;
    assert.match(g.kapanisMetni, /yönetici/i, `oylama ekranının altı: ${JSON.stringify(g.kapanisMetni)}`);
  });

  // BULGU (yüksek): host.js sonucYaz() oyları getDocs ile, işlemin (transaction) DIŞINDA sayıyor. Yönetici telefonu
  // çevrimdışıyken getDocs hata vermez; önbellekten BOŞ bir liste döner (va=0, vb=0). Ardından runTransaction ağ
  // dönene kadar yeniden dener ve 0–0'ı yazar: eşleşme "beraberlik, kura" ile rastgele biter, hiçbir uyarı çıkmaz.
  test('[BULGU] yöneticinin bağlantısı sayım anında birkaç saniye kopsa da oylar doğru sayılır (önbellekten 0–0 yazılmaz)', () => {
    if (g.hata) throw g.hata;
    const gercekA = g.oylar.filter((o) => o.choice === 'a').length;
    const gercekB = g.oylar.filter((o) => o.choice === 'b').length;
    assert.equal(gercekA, 2, `kurulum: iki A oyu bekleniyordu: ${JSON.stringify(g.oylar)}`);
    assert.deepEqual({ va: g.sonuc.va, vb: g.sonuc.vb, tie: g.sonuc.tie }, { va: gercekA, vb: gercekB, tie: false }, `yazılan sonuç: ${JSON.stringify(g.sonuc)}`);
  });
});

// ───────── Devam et: tanıtım geri sayımı yenilenmeli ─────────

// BULGU: Yönetici tanıtım (intro) sırasında duraklatıp "Devam et" deyince admin.js phaseAt'i yeniler ("herkes için baştan
// gösterilir"), ama katılımcının turEkrani (ve sonucEkrani) ilk anlık görüntüdeki `s`yi kullanmaya devam ediyor.
// Sonuç: yıldız "1"de donuk kalır ve 3 sn boyunca yanlışlıkla "Yönetici telefonu bekleniyor" yazar.
test('[BULGU] duraklatılan tanıtım "Devam et" ile sürünce katılımcıda geri sayım baştan başlar, "yönetici bekleniyor" yazmaz', { skip: ATLA, timeout: 90_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const y = yonetici.sayfa;
  try {
    await baslat(2, { hizli: false }); // tanıtım 3 sn
    await hostDurdur(); // duraklatma isteği tanıtım bitmeden yerleşsin diye
    await y.getByRole('button', { name: 'Duraklat' }).click();
    await durumBekle((d) => d.paused === true && d.phase === 'intro', 10_000);
    await ali.sayfa.getByText('Kısa bir ara verildi').waitFor({ timeout: 15_000 });
    await bekle(5_000); // ara 6 sn'yi geçsin
    await hostBaslat();
    await y.getByRole('button', { name: 'Devam et' }).click();
    await durumBekle((d) => d.paused === false, 10_000);
    const gozlem = [];
    const bitis = Date.now() + 1_800;
    while (Date.now() < bitis) {
      gozlem.push(
        await ali.sayfa.evaluate(() => ({
          yildiz: document.querySelector('.tur-yildiz .yildiz > b')?.textContent ?? null,
          uyari: Array.from(document.querySelectorAll('.uyari:not([hidden])')).map((e) => e.textContent.trim()),
        })),
      );
      await bekle(250);
    }
    await ekranGoruntusu(ali.sayfa, 'devam-sonrasi-tanitim');
    const yanlis = gozlem.filter((o) => o.yildiz === null || o.uyari.some((u) => /Yönetici telefonu bekleniyor/.test(u)));
    const sayilar = [...new Set(gozlem.map((o) => o.yildiz))];
    assert.deepEqual(yanlis, [], `devam ettikten sonraki 1,8 sn: ${JSON.stringify(gozlem)}`);
    assert.ok(sayilar.includes('3') || sayilar.includes('2'), `geri sayım baştan başlamadı, görülen: ${sayilar.join(',')}`);
  } finally {
    await hostBaslat().catch(() => {});
    await kapat(ali);
  }
});

// ───────── Bağlantı nabzı ─────────

// BULGU: app.js nabiz() 3 sn içinde yanıt gelmezse şeridi HEMEN gösterir (tek başarısızlık yeter, gecikme yok).
// Kalabalık salon Wi-Fi'sinde ya da zayıf mobil veride gidiş-dönüş 3 sn'yi aşınca Firestore çalışmaya devam ettiği hâlde
// herkesin ekranında "Bağlantı yok" yazar; insanlar sayfayı yenilemeye başlar.
test('[BULGU] yavaş ama çalışan ağda (gidiş-dönüş ~3,3 sn) "Bağlantı yok" şeridi çıkmaz', { skip: ATLA, timeout: 90_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const cdp = await ali.ctx.newCDPSession(ali.sayfa);
  let gozlem;
  try {
    await ali.sayfa.evaluate(async () => {
      window.__serit = [];
      window.__onbellek = [];
      const serit = document.querySelector('.baglanti-serit');
      new MutationObserver(() => window.__serit.push([Math.round(performance.now()), serit.hidden])).observe(serit, { attributes: true, attributeFilter: ['hidden'] });
      const { db, doc, onSnapshot } = await import('/js/firebase.js');
      onSnapshot(doc(db, 'state', 'current'), { includeMetadataChanges: true }, (s) => window.__onbellek.push(s.metadata.fromCache));
    });
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 3300, downloadThroughput: -1, uploadThroughput: -1 });
    await bekle(1_000);
    await fsGuncelle('state/current', { joinOpen: false });
    // Firestore canlı: lobi yeni durumu ("Yeni katılım kapalı") gösterir
    await ali.sayfa.getByText('Yeni katılım kapalı. Sen zaten içeridesin.').waitFor({ timeout: 25_000 });
    await bekle(8_000);
    gozlem = await ali.sayfa.evaluate(() => ({ serit: window.__serit, onbellek: window.__onbellek, gorunur: !document.querySelector('.baglanti-serit').hidden }));
    await ekranGoruntusu(ali.sayfa, 'yavas-ag-serit');
  } finally {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    await kapat(ali);
  }
  assert.ok(!gozlem.onbellek.includes(true), `kurulum: Firestore çevrimdışına düşmemeliydi: ${JSON.stringify(gozlem)}`);
  const gosterildi = gozlem.serit.filter(([, gizli]) => gizli === false);
  assert.deepEqual(gosterildi, [], `Firestore canlıyken şerit gösterildi (zaman ms, gizli): ${JSON.stringify(gozlem.serit)}`);
});

// ───────── Fotoğraf hattı ─────────

// BULGU (orta): "Yeniden çek" ile yeni fotoğraf işlenirken (yavaş telefonda 12 MP fotoğraf birkaç saniye) Kaydet
// butonları açık kalıyor ve `hazir` hâlâ ESKİ fotoğrafı tutuyor. Yönetici o arada "Kaydet"e basarsa eski fotoğraf
// yazılan isimle kaydedilir; yeni fotoğraf ardından boş isimle ekrana gelir ve bir sonraki boyayanın adıyla kaydedilir:
// eser–boyayan eşleşmesi kayar (kazananın adı yanlış açıklanır).
test('[BULGU] yeni fotoğraf işlenirken eski fotoğraf kaydedilemez (eser–isim kayması olmaz)', { skip: ATLA, timeout: 60_000 }, async () => {
  const y = await ekleEkraniAc();
  // Yavaş telefon taklidi: işçi dosya adında "yavas" geçen fotoğrafı 4 sn geç işler (işçinin kendi kodu aynen çalışır).
  const yavasIsci = `${ISCI}\n;(() => { const asil = self.onmessage; self.onmessage = async (e) => { if (/yavas/.test((e.data && e.data.dosya && e.data.dosya.name) || '')) await new Promise((r) => setTimeout(r, 4000)); return asil(e); }; })();`;
  let isciIstegi = 0;
  await yonetici.ctx.route(ISCI_YOLU, (r) => {
    isciIstegi++;
    return r.fulfill({ status: 200, contentType: 'text/javascript', body: yavasIsci });
  });
  const sorunlar = [];
  try {
    await galeriGirdisi(y).setInputFiles({ name: 'ilk.jpg', mimeType: 'image/jpeg', buffer: await renkliFoto(y, '#d2302a') });
    await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 15_000 });
    await y.getByLabel('Boyayanın adı').fill('Elif');
    // Yönetici fotoğrafı beğenmedi: "Yeniden çek"
    await kameraGirdisi(y).setInputFiles({ name: 'yavas.jpg', mimeType: 'image/jpeg', buffer: await renkliFoto(y, '#2340d8') });
    await y.locator('.foto-alan .yukleniyor-gosterge').waitFor({ timeout: 3_000 });
    await ekranGoruntusu(y, 'yeniden-cek-isleniyor');
    const kaydet = y.getByRole('button', { name: /Kaydet, sıradakini çek/ });
    if (!(await kaydet.isDisabled())) {
      sorunlar.push('yeni fotoğraf işlenirken "Kaydet, sıradakini çek" açık');
      await kaydet.click();
      await y.getByText('Kaydedildi: Elif').waitFor({ timeout: 10_000 });
      await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 15_000 }); // yeni fotoğraf sonradan gelir
      const ad = await y.getByLabel('Boyayanın adı').inputValue();
      const kayit = (await kayitliEserler(y)).find((k) => k.ad === 'Elif');
      if (kayit?.renk !== 'mavi') sorunlar.push(`"Elif" adıyla kaydedilen fotoğraf: ${kayit?.renk} (yeniden çekilen mavi fotoğraf değil)`);
      sorunlar.push(`kayıttan sonra ekrana yeni (mavi) fotoğraf boş isimle geldi: ad=${JSON.stringify(ad)}`);
    }
    assert.ok(isciIstegi > 0, 'kurulum: işçi isteği yakalanamadı');
  } finally {
    await yonetici.ctx.unroute(ISCI_YOLU);
  }
  assert.deepEqual(sorunlar, []);
});

// BULGU (düşük): "Boyayanın adı" alanı bir <form> içinde değil ve enterkeyhint yok. Klavyedeki "Git/Enter" hiçbir şey
// yapmıyor; 320x568'de klavye açıkken Kaydet butonları klavyenin altında kalıyor. 25 eser için her seferinde klavyeyi
// kapatıp butona uzanmak gerekiyor.
test('[BULGU] eser eklerken klavyedeki "Git/Enter" eseri kaydeder', { skip: ATLA, timeout: 30_000 }, async () => {
  const y = await ekleEkraniAc();
  await galeriGirdisi(y).setInputFiles({ name: 'foto.jpg', mimeType: 'image/jpeg', buffer: await renkliFoto(y, '#1fa597') });
  await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 15_000 });
  const girdi = y.getByLabel('Boyayanın adı');
  await girdi.fill('Enter Testi');
  const ipucu = await girdi.getAttribute('enterkeyhint');
  await girdi.press('Enter');
  let kaydedildi = true;
  try {
    await y.getByText('Kaydedildi: Enter Testi').waitFor({ timeout: 4_000 });
  } catch {
    kaydedildi = false;
  }
  assert.ok(kaydedildi, `Enter ile kaydedilmedi (enterkeyhint=${ipucu})`);
});

test('[DOĞRULAMA] arka plan işçisi yüklenemezse (404) fotoğraf ana iş parçacığında açılır, EXIF yönü korunur', { skip: ATLA, timeout: 40_000 }, async () => {
  const y = await ekleEkraniAc();
  await yonetici.ctx.route(ISCI_YOLU, (r) => r.fulfill({ status: 404, contentType: 'text/plain', body: 'yok' }));
  try {
    await galeriGirdisi(y).setInputFiles({ name: 'IMG_0002.jpg', mimeType: 'image/jpeg', buffer: exifYonu(await seritliFoto(y, 1200, 900), 6) });
    await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 15_000 });
    await y.getByLabel('Boyayanın adı').fill('İşçisiz');
    await y.getByRole('button', { name: /Kaydet ve listeye dön/ }).click();
    await y.getByText('Kaydedildi: İşçisiz').waitFor({ timeout: 15_000 });
  } finally {
    await yonetici.ctx.unroute(ISCI_YOLU);
  }
  const [k] = await kayitliEserler(y);
  assert.ok(k.w < k.h && k.sagKirmizi && !k.ustKirmizi, `EXIF 6 dikey ve şerit sağda olmalı: ${JSON.stringify(k)}`);
});

test('[DOĞRULAMA] çevrimdışı kayıt: kuyruğa alınır, yöneticiye söylenir, bağlantı dönünce tamamlanır', { skip: ATLA, timeout: 60_000 }, async () => {
  const y = await ekleEkraniAc();
  await galeriGirdisi(y).setInputFiles({ name: 'foto.jpg', mimeType: 'image/jpeg', buffer: await renkliFoto(y, '#7a3fd0') });
  await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 15_000 });
  await y.getByLabel('Boyayanın adı').fill('Çevrimdışı Ayşe');
  try {
    await yonetici.ctx.setOffline(true);
    await y.getByRole('button', { name: /Kaydet, sıradakini çek/ }).click();
    await y.getByText(/Bağlantı bekleniyor/).waitFor({ timeout: 8_000 });
    assert.ok(await y.getByRole('button', { name: /Kaydet, sıradakini çek/ }).isDisabled(), 'kayıt sürerken buton kapalı olmalı');
  } finally {
    await yonetici.ctx.setOffline(false);
  }
  await y.getByText('Kaydedildi: Çevrimdışı Ayşe').waitFor({ timeout: 20_000 });
  const adlar = (await kayitliEserler(y)).map((k) => k.ad);
  assert.deepEqual(adlar, ['Çevrimdışı Ayşe']);
});

// ───────── Yönetici: onay listesi ve iki adımlı butonlar ─────────

/** Doğrudan emülatöre katılımcı yazar (onay bekleyen ya da onaylı). */
async function katilimciYaz(uid, ad, { approved, sira = 0 } = {}) {
  const v = { name: ad, joinedAt: new Date(Date.now() - 60_000 + sira * 1000) };
  if (typeof approved === 'boolean') v.approved = approved;
  await fsYaz(`participants/${uid}`, v);
}

// BULGU (orta): Katılımcılar ekranında onay bekleyen satırında "Onayla" (~108 px) ve "Çıkar" (44 px) butonları
// yer kaplıyor; 320 px'te isme ~46 px kalıyor ("Ayşe…"). "Aynı isim" rozeti (flex: none) daralan alana sığmıyor,
// ismi tamamen yok ediyor ve "Onayla" butonunun altına taşıyor. Sahte/çift kayıtları ayıklamak için tasarlanan ekran
// küçük telefonda isimleri okutmuyor.
test('[BULGU] onay bekleyenler listesi 320/360 px telefonda isimleri okunur gösterir, "Aynı isim" rozeti butona taşmaz', { skip: ATLA, timeout: 60_000 }, async () => {
  await firestoreTemizle();
  await fsYaz('state/current', { status: 'lobby', joinOpen: true, paintingCount: 0, paused: false });
  await katilimciYaz('u-ayse-1', 'Ayşe Yılmaz', { sira: 1 });
  await katilimciYaz('u-ayse-2', 'Ayşe Yılmaz', { sira: 2 });
  await katilimciYaz('u-mehmet', 'Mehmet Karaosmanoğlu', { sira: 3 });
  await katilimciYaz('u-zeynep', 'Zeynep Su', { sira: 4, approved: true });
  const y = yonetici.sayfa;
  const sorunlar = [];
  try {
    for (const [w, h] of [
      [320, 568],
      [360, 640],
    ]) {
      await y.setViewportSize({ width: w, height: h });
      await y.goto(`${KOK}/?hizli#/yonetim/katilimcilar`);
      await y.getByText('Onay bekleyenler (3)').waitFor({ timeout: 15_000 });
      await bekle(300);
      await ekranGoruntusu(y, `onay-listesi-${w}`);
      const olcum = await y.evaluate(() => {
        const r = (el) => el && el.getBoundingClientRect();
        return {
          sw: document.documentElement.scrollWidth,
          vw: document.documentElement.clientWidth, // innerWidth mobil öykünmede taşmayla büyür
          satirlar: Array.from(document.querySelectorAll('.liste-satir')).map((s) => {
            const ad = s.querySelector('.ad span:first-child');
            const rozet = r(s.querySelector('.rozet-uyari'));
            const butonlar = Array.from(s.querySelectorAll('button')).map(r);
            const ust = rozet ? butonlar.filter((b) => rozet.right > b.left + 1 && rozet.left < b.right && rozet.bottom > b.top && rozet.top < b.bottom).length : 0;
            return { ad: ad.textContent, gorunenAd: Math.round(ad.getBoundingClientRect().width), tamAd: Math.round(ad.scrollWidth), rozetButonaTasiyor: ust > 0, butonlar: butonlar.map((b) => `${Math.round(b.width)}x${Math.round(b.height)}`) };
          }),
        };
      });
      if (olcum.sw > olcum.vw) sorunlar.push(`${w}px: yatay taşma ${olcum.sw}>${olcum.vw}`);
      for (const s of olcum.satirlar) {
        // En az ~10 harf (yaklaşık 90 px) ya da adın tamamı görünmeli.
        if (s.gorunenAd < Math.min(90, s.tamAd)) sorunlar.push(`${w}px: "${s.ad}" için ${s.gorunenAd}px görünüyor (tam ad ${s.tamAd}px)`);
        if (s.rozetButonaTasiyor) sorunlar.push(`${w}px: "${s.ad}" satırında "Aynı isim" rozeti butonun üstüne/altına taşıyor`);
      }
    }
  } finally {
    await y.setViewportSize({ width: 390, height: 844 });
  }
  assert.deepEqual(sorunlar, []);
});

// BULGU (orta-düşük): Katılımcılar ve Eserler ekranı HER anlık görüntüde (her yeni katılımda, her faz değişiminde)
// tüm satırları yeniden kuruyor. İki adımlı "Çıkar?"/"Sil?" onayı ikinci dokunuştan önce sıfırlanıyor: katılım
// dalgası sürerken yönetici kimseyi çıkaramıyor (iki kez dokunur, buton yine "×" olur). Odak da kayboluyor.
test('[BULGU] biri katılırken yöneticinin "Çıkar?" / "Sil?" onayı sıfırlanmaz; ikinci dokunuş işlemi yapar', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  await katilimciYaz('u-veli', 'Veli', { sira: 1, approved: true });
  const y = yonetici.sayfa;
  const sorunlar = [];
  // Katılımcılar
  await y.goto(`${KOK}/?hizli#/yonetim/katilimcilar`);
  const cikar = y.locator('button[aria-label^="Veli adlı katılımcıyı çıkar"]');
  await cikar.waitFor({ timeout: 15_000 });
  await cikar.click();
  await y.locator('button[aria-label="Veli adlı katılımcıyı çıkar: onaylamak için tekrar dokun"]').waitFor({ timeout: 2_000 });
  await katilimciYaz('u-yeni-1', 'Yeni Gelen', { sira: 5 }); // tam o sırada biri linke girdi
  await y.getByText('Yeni Gelen').waitFor({ timeout: 5_000 });
  await cikar.click();
  await bekle(1_500);
  const veli = await fsOku('participants/u-veli');
  if (veli.approved !== false) sorunlar.push(`ikinci dokunuştan sonra Veli çıkarılmadı (approved=${veli.approved}); buton: ${JSON.stringify(await cikar.getAttribute('aria-label'))}`);
  // Eserler
  await y.goto(`${KOK}/?hizli#/yonetim/eserler`);
  const sil = y.locator('button[aria-label^="Boyayan 0 adlı kişinin eserini sil"]');
  await sil.waitFor({ timeout: 15_000 });
  await sil.click();
  await y.locator('button[aria-label="Boyayan 0 adlı kişinin eserini sil: onaylamak için tekrar dokun"]').waitFor({ timeout: 2_000 });
  await katilimciYaz('u-yeni-2', 'Bir Kişi Daha', { sira: 6 });
  await bekle(800);
  await sil.click();
  await bekle(1_500);
  if (await fsOku('artists/p0')) sorunlar.push('ikinci dokunuştan sonra eser silinmedi');
  assert.deepEqual(sorunlar, []);
});

// BULGU (düşük-orta): Onay bekleyenler en yeni üstte sıralanıyor. Yönetici bir satırdaki "Onayla"ya uzanırken biri
// daha katılırsa liste ~60 px aşağı kayıyor ve dokunuş başka birine gidiyor (katılım dalgasında olağan durum).
test('[BULGU] yeni biri katılınca onay bekleyen satırlar parmağın altından kaymaz', { skip: ATLA, timeout: 40_000 }, async () => {
  await firestoreTemizle();
  await fsYaz('state/current', { status: 'lobby', joinOpen: true, paintingCount: 0, paused: false });
  await katilimciYaz('u-a', 'Aslı', { sira: 1 });
  await katilimciYaz('u-b', 'Burak', { sira: 2 });
  const y = yonetici.sayfa;
  await y.goto(`${KOK}/?hizli#/yonetim/katilimcilar`);
  const hedef = y.getByRole('button', { name: 'Aslı adlı katılımcıyı onayla' });
  await hedef.waitFor({ timeout: 15_000 });
  const once = await hedef.boundingBox();
  await katilimciYaz('u-c', 'Cem', { sira: 3 });
  await y.getByText('Cem').waitFor({ timeout: 5_000 });
  const sonra = await hedef.boundingBox();
  assert.ok(Math.abs(sonra.y - once.y) < 8, `"Aslı" satırının Onayla butonu ${Math.round(sonra.y - once.y)} px kaydı`);
});

// BULGU (düşük-orta): Canlı yönetim ekranındaki "Ağaç" ve bitti ekranındaki "Turnuva ağacı" katılımcı ağacını açıyor;
// oradaki "Geri" (href "#/") yöneticiyi katılımcı "Adın / Turnuvaya katıl" ekranına (bitince katılımcı kazanan ekranına)
// götürüyor. Telefonda adres çubuğunu düzenlemeden yönetim ekranına dönülemiyor; yönetici kendi adıyla katılabiliyor.
test('[BULGU] yönetici ağaçtan "Geri" ile yönetim ekranına döner (canlı ve bitti)', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const y = yonetici.sayfa;
  const sorunlar = [];
  try {
    await baslat(2);
    await y.getByRole('link', { name: 'Ağaç' }).click();
    await y.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 10_000 });
    await y.getByRole('link', { name: 'Geri' }).click();
    await bekle(1_500);
    if (!(await y.getByText('Bu ekran açık kalsın').count())) {
      sorunlar.push(`canlı: Geri sonrası ekran ${JSON.stringify((await y.locator('main').innerText()).slice(0, 80))} (${await y.evaluate(() => location.hash)})`);
      await ekranGoruntusu(y, 'yonetici-agactan-geri');
    }
    await durumBekle((d) => d.status === 'finished', 30_000);
    await y.goto(`${KOK}/?hizli#/yonetim`);
    await y.getByRole('link', { name: 'Turnuva ağacı' }).click();
    await y.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 10_000 });
    await y.getByRole('link', { name: 'Geri' }).click();
    await bekle(1_500);
    if (!(await y.getByRole('button', { name: /Yeni turnuva için sıfırla/ }).count())) {
      sorunlar.push(`bitti: Geri sonrası ekran ${JSON.stringify((await y.locator('main').innerText()).slice(0, 80))} (${await y.evaluate(() => location.hash)})`);
    }
  } finally {
    await y.goto(`${KOK}/?hizli#/yonetim`).catch(() => {});
  }
  assert.deepEqual(sorunlar, []);
});

// BULGU (düşük): "Bu hesap yönetici değil" (UID) ekranında e-posta p.govde içinde kırılmadan basılıyor
// (overflow-wrap yok); uzun bir e-posta 320 px telefonda sağdan kesiliyor / sayfa yana kayıyor.
test('[BULGU] UID ekranı uzun e-postayla 320 px telefonda yana taşmaz', { skip: ATLA, timeout: 40_000 }, async () => {
  const eposta = 'seramik.atolyesi.yonetim@ornekdernegi.org.tr';
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJE}/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: 'uzun-eposta-uid-0001', email: eposta, password: 'sifre-123456' }),
  });
  assert.ok(r.ok || /EXISTS/.test(await r.text()), 'hesap açılamadı');
  const t = await baglam({ genislik: 320, yukseklik: 568 });
  try {
    await yoneticiGirisi(t, eposta, 'sifre-123456');
    try {
      await t.sayfa.getByRole('heading', { name: 'Bu hesap yönetici değil' }).waitFor({ timeout: 20_000 });
    } catch (e) {
      throw new Error(`UID ekranı açılmadı: ${JSON.stringify(await t.sayfa.locator('#app').innerText())} ${t.hatalar.join(' | ')}`);
    }
    await bekle(300);
    await ekranGoruntusu(t.sayfa, 'uid-ekrani-320');
    // Not: mobil öykünmede taşan içerik innerWidth'i büyütebilir; bu yüzden metnin kendi kapsamı clientWidth ile ölçülür.
    const o = await t.sayfa.evaluate(() => {
      const sag = (el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return Math.round(r.getBoundingClientRect().right);
      };
      const p = Array.from(document.querySelectorAll('p.govde')).find((x) => x.textContent.includes('@'));
      return { ekran: document.documentElement.clientWidth, innerWidth, scrollWidth: document.documentElement.scrollWidth, epostaSag: sag(p), uidSag: sag(document.getElementById('uid')) };
    });
    assert.ok(o.epostaSag <= o.ekran && o.uidSag <= o.ekran, `metin ekranın sağından taşıyor: ${JSON.stringify(o)}`);
  } finally {
    await kapat(t);
  }
});

// BULGU (düşük): Bağlantı şeridi (position: fixed, z-index 60) yönetici üst çubuğunun ortasını kapatıyor; "Geri"
// butonunun ortasına dokunmak şeride gidiyor. Çevrimdışıyken yönetici gezinemiyor gibi hissediyor.
test('[BULGU] bağlantı şeridi açıkken yöneticinin "Geri" butonu dokunulabilir kalır', { skip: ATLA, timeout: 30_000 }, async () => {
  const y = yonetici.sayfa;
  await y.goto(`${KOK}/?hizli#/yonetim/eserler`);
  const geri = y.getByRole('link', { name: 'Geri' });
  await geri.waitFor({ timeout: 15_000 });
  let sonuc;
  try {
    await yonetici.ctx.setOffline(true);
    await y.locator('.baglanti-serit').waitFor({ state: 'visible', timeout: 5_000 });
    await ekranGoruntusu(y, 'serit-yonetici-ust');
    sonuc = await y.evaluate(() => {
      const g = document.querySelector('.yon-ust a[aria-label="Geri"]').getBoundingClientRect();
      const ust = document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2);
      return { geri: ust?.closest('a[aria-label="Geri"]') !== null, ust: ust?.className || ust?.tagName };
    });
  } finally {
    await yonetici.ctx.setOffline(false);
    await y.locator('.baglanti-serit').waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => {});
  }
  assert.ok(sonuc.geri, `Geri butonunun ortasında: ${sonuc.ust}`);
});

// ───────── Yatay telefon ve onay bekleyen katılımcı (tek turnuva) ─────────

describe('Yatay telefon, onay bekleyen katılımcı ve ekran başlıkları', { skip: ATLA }, () => {
  const o = {}; // { [cihaz]: { tur, oy, sonuc, kazanan } }
  const kontrastSorunlari = [];
  let hata = null;
  const CIHAZLAR = [
    ['844x390', { genislik: 844, yukseklik: 390 }, true],
    ['640x360', { genislik: 640, yukseklik: 360 }, true],
    ['320x568-bekleyen', { genislik: 320, yukseklik: 568 }, false],
  ];

  before(async () => {
    await turnuvaHazirla(2);
    const kisiler = [];
    try {
      for (const [ad, ayar, onayla] of CIHAZLAR) kisiler.push({ ad, onayla, ...(await katil(`K${ad.slice(0, 3)}`, ayar, { onayla })) });
      await baslat(2);
      await Promise.all(
        kisiler.map(async (k) => {
          const s = k.sayfa;
          o[k.ad] = {};
          await s.getByText('İlk eşleşme başlıyor').waitFor({ timeout: 20_000 });
          o[k.ad].tur = await s.evaluate(dikdortgen, '.tur-yildiz .yildiz');
          await ekranGoruntusu(s, `tur-${k.ad}`);
          await s.locator('.karo.a').waitFor({ timeout: 20_000 });
          await gorsellerHazir(s);
          o[k.ad].oy = await s.evaluate(() => ({
            h1: document.querySelectorAll('h1').length,
            odak: document.activeElement?.tagName,
            sw: document.documentElement.scrollWidth,
            sh: document.documentElement.scrollHeight,
            vw: innerWidth,
            vh: innerHeight,
          }));
          if (!k.onayla) {
            await s.getByText('Onay bekleniyor').waitFor({ timeout: 5_000 });
            kontrastSorunlari.push(...(await s.evaluate(kontrast)).map((x) => `oy-bekleyen: ${x}`));
            await ekranGoruntusu(s, `oy-${k.ad}`);
          } else {
            await oyButonu(s).click();
            await s.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
            await ekranGoruntusu(s, `oy-${k.ad}`);
          }
          await s.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
          await bekle(150);
          o[k.ad].sonuc = await s.evaluate(dikdortgen, '.elenen');
          await ekranGoruntusu(s, `sonuc-${k.ad}`);
          await s.locator('.isim-kutusu .manset').waitFor({ timeout: 30_000 });
          await bekle(700);
          o[k.ad].kazanan = await s.evaluate(dikdortgen, '.isim-kutusu .manset');
          await ekranGoruntusu(s, `kazanan-${k.ad}`);
        }),
      );
    } catch (e) {
      hata = e;
    } finally {
      await kapat(...kisiler);
    }
  });

  // BULGU (orta-düşük): Yatay telefonda (oylama yatayda destekleniyor, insanlar öyle kalıyor) kazanan ekranında
  // boyayanın adı — etkinliğin doruk anı — ekranın altında kalıyor; kaydırmadan görünmüyor.
  test('[BULGU] yatay telefonda kazananın adı kaydırmadan görünür', () => {
    if (hata) throw hata;
    const sorun = CIHAZLAR.filter(([, , onay]) => onay)
      .map(([ad]) => [ad, o[ad].kazanan])
      .filter(([, r]) => !r || r.alt > r.vh || r.y < 0)
      .map(([ad, r]) => `${ad}: ad ${r?.y}-${r?.alt} px, ekran ${r?.vh} px`);
    assert.deepEqual(sorun, []);
  });

  // BULGU (düşük): Sonuç ekranı yalnızca dikeyde tek ekrana sığdırılmış (sir.css @media portrait). Yatayda
  // "Senin oyun A’ya gitti / Bildin" kartı 4 sn'lik ekranda katın altında kalıyor.
  test('[BULGU] yatay telefonda sonuç ekranındaki "senin oyun" kartı kaydırmadan görünür', () => {
    if (hata) throw hata;
    const sorun = CIHAZLAR.filter(([, , onay]) => onay)
      .map(([ad]) => [ad, o[ad].sonuc])
      .filter(([, r]) => !r || r.alt > r.vh)
      .map(([ad, r]) => `${ad}: kart altı ${r?.alt} > ${r?.vh}`);
    assert.deepEqual(sorun, []);
  });

  // Yıldızın alt kenarı yatayda biraz kesilse de ortadaki rakam görünür kalıyor (ekran görüntüsüyle doğrulandı).
  test('[DOĞRULAMA] yatay telefonda tur tanıtımındaki geri sayım rakamı görünür', () => {
    if (hata) throw hata;
    const sorun = CIHAZLAR.filter(([, , onay]) => onay)
      .map(([ad]) => [ad, o[ad].tur])
      .filter(([, r]) => !r || r.y + r.h / 2 + 30 > r.vh)
      .map(([ad, r]) => `${ad}: yıldız ${r?.y}-${r?.alt} px, ekran ${r?.vh} px`);
    assert.deepEqual(sorun, []);
  });

  // BULGU (düşük, erişilebilirlik): Oylama ekranında hiç başlık (h1) yok; diğer ekranların hepsinde var. Ekran
  // değişince odak <body>'ye düşüyor ve yeni ekran duyurulmuyor; ekran okuyucu kullanıcısı "başlıklar" ile gezinince
  // oylama ekranında hiçbir şey bulamıyor.
  test('[BULGU] oylama ekranında bir başlık (h1) var', () => {
    if (hata) throw hata;
    const sorun = Object.entries(o)
      .filter(([, x]) => !x.oy || x.oy.h1 < 1)
      .map(([ad, x]) => `${ad}: h1=${x.oy?.h1}, odak=${x.oy?.odak}`);
    assert.deepEqual(sorun, []);
  });

  test('[DOĞRULAMA] onay bekleyen katılımcının oylama ekranı 320x568’e sığar, yana taşmaz, kontrastı yeterli', () => {
    if (hata) throw hata;
    const b = o['320x568-bekleyen'].oy;
    assert.ok(b.sh <= b.vh && b.sw <= b.vw, JSON.stringify(b));
    assert.deepEqual(kontrastSorunlari, []);
  });
});

// İstemci adı JS uzunluğuyla (UTF-16) sınırlar, kurallar size() ile: Türkçe harfler (ş, ğ, ü, Ö…) çok baytlı.
test('[DOĞRULAMA] Türkçe karakterli uzun adla (22 harf, 30 bayt) katılınır ve lobide kesilmeden/taşmadan görünür', { skip: ATLA, timeout: 40_000 }, async () => {
  await turnuvaHazirla(2);
  const t = await katil('Şükrü Öztürkoğlu Güleç', { genislik: 320, yukseklik: 568 });
  try {
    await t.sayfa.locator('.cip.ben').waitFor({ timeout: 10_000 });
    const o = await t.sayfa.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth }));
    assert.ok(o.sw <= o.vw, JSON.stringify(o));
    assert.equal((await fsOku(`participants/${t.uid}`)).name, 'Şükrü Öztürkoğlu Güleç');
  } finally {
    await kapat(t);
  }
});

// ───────── Uygulama içi tarayıcı taklitleri ─────────

// WhatsApp / Android WebView'da DOM depolama kapalı olabilir (localStorage null, IndexedDB yok), Wake Lock yoktur.
test('[DOĞRULAMA] depolamasız uygulama içi tarayıcıda (localStorage null, IndexedDB yok) katılım ve oy çalışır', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil(
    'Depolamasız',
    { userAgent: 'Mozilla/5.0 (Linux; Android 13; SM-A536B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.24' },
    {
      initScript: () => {
        Object.defineProperty(window, 'localStorage', { get: () => null, configurable: true });
        Object.defineProperty(window, 'sessionStorage', { get: () => null, configurable: true });
        Object.defineProperty(window, 'indexedDB', { get: () => undefined, configurable: true });
        delete Navigator.prototype.wakeLock; // Wake Lock API hiç yok
      },
    },
  );
  try {
    await baslat(2);
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await gorsellerHazir(ali.sayfa);
    await oyButonu(ali.sayfa).click();
    await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
    await ali.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
    assert.match(await ali.sayfa.locator('.elenen').innerText(), /Senin oyun A’ya gitti/);
    assert.deepEqual(ali.hatalar, []);
  } finally {
    await kapat(ali);
  }
});

// Katılımcı WhatsApp'a geçip döner: sekme dondurulur (Page Lifecycle "frozen"), turnuva bu arada biter.
test('[DOĞRULAMA] dondurulan sekme (WhatsApp’a geçip dönme) açılınca birkaç saniyede güncel ekrana gelir', { skip: ATLA, timeout: 90_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const cdp = await ali.ctx.newCDPSession(ali.sayfa);
  try {
    await baslat(2);
    await ali.sayfa.locator('.karo.a').waitFor({ timeout: 20_000 });
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await durumBekle((d) => d.status === 'finished', 40_000);
    await bekle(2_000);
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    const t = Date.now();
    await ali.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 8_000 });
    assert.ok(Date.now() - t < 8_000);
  } finally {
    await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
    await kapat(ali);
  }
});
