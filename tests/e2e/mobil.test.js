// Mobil uyum ve dayanıklılık testleri (uçtan uca).
// Her test DOĞRU davranışı ister: hata varken test kırmızı olur.
// Çalıştırma: firebase emulators:exec --project demo-cenga --only auth,firestore,hosting "node --test --test-concurrency=1 tests/e2e/mobil.test.js"
//
// Notlar
// - Testler sırayla çalışır ve tek bir yönetici sekmesini paylaşır (turnuvayı o ilerletir).
// - Eserler ve durum belgesi doğrudan emülatöre yazılır (Authorization: Bearer owner); böylece her test kısa sürer.
// - Düzen ölçümleri tek bir turnuvada, altı farklı ekran boyutunda toplanır ("Düzen" bölümü).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playwrightYukle, KOK, FIRESTORE, PROJE, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, sayfaUid, bekle } from './helpers.js';

const pw = playwrightYukle();
const ATLA = !pw && 'Playwright kurulu değil';
const SDK = new URL('../../node_modules/firebase/', import.meta.url);
const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;
const HIZLI = { introMs: 1500, voteMs: 5000, resultMs: 2000, kapanis: 2000 };

let tarayici;
let yonetici; // { ctx, sayfa, hatalar }

// ───────── Yardımcılar ─────────

/** Mobil tarayıcı bağlamı. Firebase SDK'sı yerelden verilir; yazı tipleri boş döner ya da hiç dönmez ('asili'). */
async function baglam({ genislik = 390, yukseklik = 844, fontlar = 'bos', ...secenek } = {}) {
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
  if (fontlar === 'bos') {
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  } else if (fontlar === 'asili') {
    // Yanıt hiç gelmez: takılan yazı tipi indirmesi (Google Fonts ya da sitenin kendi /fonts dosyaları).
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, () => {});
    await ctx.route(/\/fonts\/.*\.woff2/, () => {});
  }
  // WebChannel bağlantı yoklaması (internet yok): sessizce boş görsel ver.
  await ctx.route(/www\.google\.com\/images\//, (route) => route.fulfill({ status: 204, body: '' }));
  const sayfa = await ctx.newPage();
  const hatalar = [];
  sayfa.on('pageerror', (e) => hatalar.push(`pageerror: ${e.message}`));
  return { ctx, sayfa, hatalar };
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
    else if (v instanceof Date) f[k] = { timestampValue: v.toISOString() };
  }
  return f;
}

/** Kuralları atlayarak (emülatör sahibi olarak) belge yazar. */
async function fsYaz(yol, nesne) {
  const r = await fetch(`${BELGELER}/${yol}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' },
    body: JSON.stringify({ fields: alanlar(nesne) }),
  });
  if (!r.ok) throw new Error(`${yol}: ${await r.text()}`);
}

async function fsOku(yol) {
  const r = await fetch(`${BELGELER}/${yol}`, { headers: { Authorization: 'Bearer owner' } });
  if (!r.ok) return null;
  return cevir({ mapValue: { fields: (await r.json()).fields } });
}

async function oylariOku(matchKey) {
  const r = await fetch(`${BELGELER}/matches/${matchKey}/votes`, { headers: { Authorization: 'Bearer owner' } });
  const j = await r.json();
  return (j.documents || []).map((d) => ({ uid: d.name.split('/').pop(), choice: d.fields.choice.stringValue }));
}

async function firestoreTemizle() {
  await fetch(`${FIRESTORE}/emulator/v1/projects/${PROJE}/databases/(default)/documents`, { method: 'DELETE' });
}

/** Uygulamanın kendi hazirla() fonksiyonuyla eser görselleri üretip emülatöre yazar ve lobiyi açar. */
async function turnuvaHazirla(adet) {
  await firestoreTemizle();
  const gorseller = await yonetici.sayfa.evaluate(async (adet) => {
    const { hazirla } = await import('/js/images.js');
    const renkler = ['#2f4be0', '#d2432a', '#1fa597', '#f5b931', '#7a3fd0', '#222222', '#00aa88', '#ee6600'];
    const out = [];
    for (let i = 0; i < adet; i++) {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1200;
      const x = c.getContext('2d');
      x.fillStyle = '#e6e1d8';
      x.fillRect(0, 0, 900, 1200);
      x.fillStyle = renkler[i % renkler.length];
      x.beginPath();
      x.arc(450, 600, 320, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#ffffff';
      x.font = 'bold 160px sans-serif';
      x.textAlign = 'center';
      x.fillText(String(i), 450, 660);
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

async function yoneticiGirisi(b) {
  const s = b.sayfa;
  await s.goto(`${KOK}/?hizli#/yonetim`);
  await s.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await s.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await s.getByRole('button', { name: 'Giriş yap' }).click();
  await s.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
}

/** Yönetici telefonundan turnuvayı başlatır. hizli=false: gerçek süreler (tanıtım 3, oy 10, sonuç 4 sn). */
async function baslat(adet, { hizli = true } = {}) {
  const y = yonetici.sayfa;
  await y.goto(`${KOK}/${hizli ? '?hizli' : ''}#/yonetim/baslat`);
  await y.locator('.kart-gece .rakam', { hasText: new RegExp(`^${adet}$`) }).first().waitFor({ timeout: 15_000 });
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).click();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
}

async function katil(ad, secenek = {}, { initScript } = {}) {
  const t = await baglam(secenek);
  if (initScript) await t.ctx.addInitScript(initScript);
  await t.sayfa.goto(`${KOK}/?hizli`);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await t.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
  // Yönetici onayı (yalnızca onaylılar oy verebilir).
  await katilimciOnayla(await sayfaUid(t.sayfa));
  await t.sayfa.getByText('Onaylandın').waitFor({ timeout: 15_000 });
  return t;
}

const oyButonu = (s, taraf = 'A') => s.locator(`button[aria-label="${taraf} eserine oy ver"]:not([disabled])`);
const gorsellerHazir = (s, timeout = 10_000) =>
  s.waitForFunction(() => document.querySelectorAll('.karo .cerceve:not(.yukleniyor):not(.hatali):not(.tekrar)').length === 2, null, { timeout });
const kapat = async (...liste) => {
  for (const b of liste) await b?.ctx.close().catch(() => {});
};

/** Sayfadaki düzen ölçümleri (sayfa içinde çalışır). */
function olc() {
  const r = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), alt: Math.round(b.bottom) };
  };
  const hedefler = [];
  for (const el of document.querySelectorAll('a[href], button, input, [role=switch], [role=tab]')) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    hedefler.push({ ad: (el.getAttribute('aria-label') || el.textContent || el.id).trim().slice(0, 24), sinif: String(el.className), w: Math.round(b.width), h: Math.round(b.height) });
  }
  const girdiler = Array.from(document.querySelectorAll('input:not([type=file])')).map((i) => ({ id: i.id, px: parseFloat(getComputedStyle(i).fontSize) }));
  return {
    vw: document.documentElement.clientWidth, // innerWidth mobil öykünmede taşmayla büyür
    vh: innerHeight,
    sw: document.documentElement.scrollWidth,
    sh: document.documentElement.scrollHeight,
    cerA: r(document.querySelector('.karo.a .cerceve')),
    cerB: r(document.querySelector('.karo.b .cerceve')),
    yildiz: r(document.querySelector('.duello > .yildiz')),
    alt: r(document.querySelector('.oylama-alt')),
    elenen: r(document.querySelector('.elenen')),
    hedefler,
    girdiler,
  };
}

/** WCAG kontrast ölçümü (sayfa içinde çalışır). Yıldız sayaç gibi kardeş katmanlarla boyanan öğeler atlanır. */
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
  const gorulen = new Set();
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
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
    const esik = buyuk ? 3 : 4.5;
    if (oran < esik) sorunlar.push(`"${t.textContent.trim().slice(0, 30)}" (${el.tagName.toLowerCase()}.${el.className}) ${oran.toFixed(2)} < ${esik}`);
  }
  return sorunlar;
}

function kesisim(a, b) {
  if (!a || !b) return 0;
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return w * h;
}

// ───────── Kurulum ─────────

before(async () => {
  if (!pw) return;
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  tarayici = await pw.chromium.launch();
  yonetici = await baglam();
  await yoneticiGirisi(yonetici);
});

after(async () => {
  await tarayici?.close();
});

// ───────── Düzen (6 ekran boyutu, tek turnuva) ─────────

const CIHAZLAR = [
  ['320x568', { genislik: 320, yukseklik: 568 }],
  ['360x640', { genislik: 360, yukseklik: 640 }],
  ['375x667', { genislik: 375, yukseklik: 667 }],
  ['390x844', { genislik: 390, yukseklik: 844, reducedMotion: 'reduce' }],
  ['430x932', { genislik: 430, yukseklik: 932 }],
  ['844x390 yatay', { genislik: 844, yukseklik: 390 }],
  ['640x360 yatay', { genislik: 640, yukseklik: 360 }],
];

describe('Düzen: küçük/büyük telefonlar ve yatay ekran', { skip: ATLA }, () => {
  const olcumler = []; // { ekran, cihaz, ...olc() }
  const kontrastSorunlari = [];
  let hareketSuresi = null;
  let yonButonlari = [];

  before(async () => {
    const y = yonetici.sayfa;
    await turnuvaHazirla(4);
    await y.setViewportSize({ width: 320, height: 568 });
    const kisiler = [];
    try {
      for (const [ad, ayar] of CIHAZLAR) {
        const t = await baglam(ayar);
        await t.sayfa.goto(`${KOK}/?hizli`);
        await t.sayfa.getByLabel('Adın').waitFor();
        olcumler.push({ ekran: 'katil', cihaz: ad, ...(await t.sayfa.evaluate(olc)) });
        if (ad === '390x844') kontrastSorunlari.push(...(await t.sayfa.evaluate(kontrast)).map((s) => `katil: ${s}`));
        await t.sayfa.getByLabel('Adın').fill(`K${ad.slice(0, 3)}`);
        await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
        await t.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
        await katilimciOnayla(await sayfaUid(t.sayfa));
        await t.sayfa.getByText('Onaylandın').waitFor({ timeout: 15_000 });
        olcumler.push({ ekran: 'lobi', cihaz: ad, ...(await t.sayfa.evaluate(olc)) });
        if (ad === '390x844') kontrastSorunlari.push(...(await t.sayfa.evaluate(kontrast)).map((s) => `lobi: ${s}`));
        kisiler.push({ ad, ...t });
      }
      // Yönetici ekranları (320x568)
      for (const [ad, rota, bekle_] of [
        ['yon-panel', '#/yonetim', '.sayac-kart'],
        ['yon-eserler', '#/yonetim/eserler', '.eser-kart'],
        ['yon-katilimcilar', '#/yonetim/katilimcilar', '.liste-satir'],
        ['yon-ekle', '#/yonetim/ekle', '.foto-alan'],
        ['yon-baslat', '#/yonetim/baslat', '.kart-gece'],
      ]) {
        await y.goto(`${KOK}/?hizli${rota}`);
        await y.locator(bekle_).first().waitFor({ timeout: 10_000 });
        await bekle(300);
        olcumler.push({ ekran: ad, cihaz: '320x568', ...(await y.evaluate(olc)) });
        kontrastSorunlari.push(...(await y.evaluate(kontrast)).map((s) => `${ad}: ${s}`));
      }
      await y.locator('.kart-gece .rakam', { hasText: /^4$/ }).first().waitFor();
      await y.getByRole('button', { name: 'Turnuvayı başlat' }).click();
      await y.getByText('Bu ekran açık kalsın.', { exact: false }).waitFor({ timeout: 15_000 });

      await Promise.all(
        kisiler.map(async (k) => {
          await k.sayfa.getByText('İlk eşleşme başlıyor').waitFor({ timeout: 20_000 });
          olcumler.push({ ekran: 'tur', cihaz: k.ad, ...(await k.sayfa.evaluate(olc)) });
          if (k.ad === '390x844') {
            hareketSuresi = await k.sayfa.locator('.yildiz.buyuk > .dis').evaluate((e) => getComputedStyle(e).animationDuration);
            kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `tur: ${s}`));
          }
        }),
      );
      // 1. eşleşme: ölç, oy ver, sonuç ekranını ölç
      await Promise.all(
        kisiler.map(async (k) => {
          await oyButonu(k.sayfa).waitFor({ timeout: 20_000 });
          await gorsellerHazir(k.sayfa);
          olcumler.push({ ekran: 'oy', cihaz: k.ad, ...(await k.sayfa.evaluate(olc)) });
          if (k.ad === '390x844') kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `oy: ${s}`));
          await oyButonu(k.sayfa).click();
          await k.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
          if (k.ad === '390x844') kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `oy-verdi: ${s}`));
        }),
      );
      olcumler.push({ ekran: 'yon-canli', cihaz: '320x568', ...(await y.evaluate(olc)) });
      kontrastSorunlari.push(...(await y.evaluate(kontrast)).map((s) => `yon-canli: ${s}`));
      await Promise.all(
        kisiler.map(async (k) => {
          await k.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
          await bekle(200);
          olcumler.push({ ekran: 'sonuc', cihaz: k.ad, ...(await k.sayfa.evaluate(olc)) });
          if (k.ad === '390x844') kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `sonuc: ${s}`));
        }),
      );
      // Kalan eşleşmeler: herkes A'ya oy verir
      for (let i = 0; i < 2; i++) {
        await Promise.all(
          kisiler.map(async (k) => {
            await oyButonu(k.sayfa).waitFor({ timeout: 20_000 });
            await oyButonu(k.sayfa).click();
          }),
        );
        await kisiler[0].sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
      }
      await Promise.all(
        kisiler.map(async (k) => {
          await k.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 30_000 });
          await bekle(700);
          olcumler.push({ ekran: 'kazanan', cihaz: k.ad, ...(await k.sayfa.evaluate(olc)) });
          if (k.ad === '390x844') kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `kazanan: ${s}`));
          await k.sayfa.goto(`${KOK}/?hizli#/agac`);
          await k.sayfa.locator('.mac-satir').first().waitFor();
          await bekle(300);
          olcumler.push({ ekran: 'agac', cihaz: k.ad, ...(await k.sayfa.evaluate(olc)) });
          if (k.ad === '390x844') kontrastSorunlari.push(...(await k.sayfa.evaluate(kontrast)).map((s) => `agac: ${s}`));
        }),
      );
      await y.goto(`${KOK}/?hizli#/yonetim`);
      await y.getByText('Kazanan', { exact: true }).waitFor({ timeout: 15_000 });
      olcumler.push({ ekran: 'yon-bitti', cihaz: '320x568', ...(await y.evaluate(olc)) });
      kontrastSorunlari.push(...(await y.evaluate(kontrast)).map((s) => `yon-bitti: ${s}`));
      // Yönetici listelerindeki ikon butonları (bitti durumunda "Sil" de görünür)
      for (const rota of ['#/yonetim/eserler', '#/yonetim/katilimcilar']) {
        await y.goto(`${KOK}/?hizli${rota}`);
        await y.locator('.sil-buton, .cikar-buton').first().waitFor({ timeout: 10_000 });
        yonButonlari.push(
          ...(await y.locator('.sil-buton, .cikar-buton').evaluateAll((l) =>
            l.map((b) => ({ sinif: b.className, ad: (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent).trim() })),
          )),
        );
      }
    } finally {
      await y.setViewportSize({ width: 390, height: 844 });
      await kapat(...kisiler);
    }
  });

  test('hiçbir ekranda yatay taşma (yana kaydırma) yok', () => {
    const tasanlar = olcumler.filter((o) => o.sw > o.vw).map((o) => `${o.ekran}@${o.cihaz}: ${o.sw}>${o.vw}`);
    assert.deepEqual(tasanlar, []);
  });

  test('oylama ekranı her boyutta kaydırmadan tek ekrana sığar', () => {
    const oy = olcumler.filter((o) => o.ekran === 'oy');
    assert.equal(oy.length, CIHAZLAR.length);
    const sorun = oy.filter((o) => o.sh > o.vh || o.alt.alt > o.vh).map((o) => `${o.cihaz}: sayfa ${o.sh}, alt ${o.alt.alt} > ${o.vh}`);
    assert.deepEqual(sorun, []);
  });

  // Bu test şunu korur: Yatay tutulan telefonda iki karo üst üste dizilir; eser çerçevesi ~55x73 px kalır,
  // 84 px'lik sayaç yıldızı iki eserin de üçte birinden fazlasını kapatır.
  test('yatay ekranda eserler değerlendirilebilir boyutta ve sayaç eserleri kapatmıyor', () => {
    const sorun = [];
    for (const o of olcumler.filter((x) => x.ekran === 'oy')) {
      for (const [taraf, c] of [['A', o.cerA], ['B', o.cerB]]) {
        const ortu = kesisim(c, o.yildiz) / (c.w * c.h);
        if (c.h < 120) sorun.push(`${o.cihaz}: ${taraf} çerçevesi ${c.w}x${c.h} px (en az 120 px yükseklik beklenir)`);
        if (ortu > 0.15) sorun.push(`${o.cihaz}: sayaç ${taraf} eserinin %${Math.round(ortu * 100)}'ini kapatıyor`);
      }
    }
    assert.deepEqual(sorun, []);
  });

  // Bu test şunu korur: 320x568 ve 360x640'ta sonuç ekranındaki kişisel kart ("Senin oyun A’ya gitti", "Bildin") ekranın altında kalıyor;
  // ekran yalnızca 4 sn göründüğü için kimse kaydırmıyor.
  test('sonuç ekranında "senin oyun" kartı dikey telefonlarda kaydırmadan görünür', () => {
    const sorun = olcumler
      .filter((o) => o.ekran === 'sonuc' && o.vh > o.vw)
      .filter((o) => !o.elenen || o.elenen.alt > o.vh)
      .map((o) => `${o.cihaz}: kart altı ${o.elenen?.alt} > ${o.vh}`);
    assert.deepEqual(sorun, []);
  });

  // Bu test şunu korur: ağaç sekmeleri 40 px, "Yeni katılım" anahtarı 36 px yüksekliğinde.
  test('dokunma hedefleri en az 44x44 px', () => {
    const kucuk = new Set();
    for (const o of olcumler) for (const h of o.hedefler) if (h.w < 44 || h.h < 44) kucuk.add(`${o.ekran}: ${h.sinif} "${h.ad}" ${h.w}x${h.h}`);
    assert.deepEqual([...kucuk], []);
  });

  test('iOS Safari yakınlaştırmasın diye tüm metin girişleri en az 16 px', () => {
    const girdiler = olcumler.flatMap((o) => o.girdiler.map((g) => ({ ...g, ekran: o.ekran })));
    assert.ok(girdiler.length > 0, 'ölçülecek giriş alanı bulunamadı');
    assert.deepEqual(girdiler.filter((g) => g.px < 16), []);
  });

  test('hareket azaltma tercihi (prefers-reduced-motion) dönen yıldızı durdurur', () => {
    assert.ok(hareketSuresi !== null, 'tur ekranı ölçülemedi');
    assert.ok(parseFloat(hareketSuresi) < 0.01, `animasyon süresi: ${hareketSuresi}`);
  });

  test('metin kontrastı WCAG AA (sahne ve atölye temaları)', () => {
    assert.deepEqual([...new Set(kontrastSorunlari)], []);
  });

  // Bu test şunu korur: "Sil" ve "Çıkar" ikon butonlarının erişilebilir adı yok (yalnızca aria-hidden SVG).
  test('yönetici listelerindeki ikon butonlarının erişilebilir adı var', () => {
    assert.ok(yonButonlari.length > 0, 'buton bulunamadı');
    assert.deepEqual(yonButonlari.filter((b) => !b.ad), []);
  });
});

// ───────── Bağlantı ve oy dayanıklılığı ─────────

test('çevrimdışı şeridi: bağlantı kopunca görünür, dönünce kaybolur, lobi canlı kalır', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  let veli;
  try {
    await ali.ctx.setOffline(true);
    await ali.sayfa.locator('.baglanti-serit').waitFor({ state: 'visible', timeout: 3_000 });
    await ali.ctx.setOffline(false);
    await ali.sayfa.locator('.baglanti-serit').waitFor({ state: 'hidden', timeout: 10_000 });
    veli = await katil('Veli');
    await ali.sayfa.locator('.cip', { hasText: 'Veli' }).waitFor({ timeout: 15_000 });
  } finally {
    await kapat(ali, veli);
  }
});

// Bu test şunu korur: Oy, sunucu onaylamadan "Oyun alındı" olarak gösteriliyor (participant.js oyVer → secim hemen atanıyor).
// Bağlantı süre bitiminden sonra dönerse oy reddediliyor ama sonuç ekranı yine "Senin oyun A’ya gitti" diyor.
test('çevrimdışıyken verilen oy sunucu onaylamadan "Oyun alındı" sayılmaz; sayılmayan oy sonuçta sahiplenilmez', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const veli = await katil('Veli');
  const sorunlar = [];
  try {
    await baslat(2, { hizli: false }); // oy 10 sn, sonuç 4 sn
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await gorsellerHazir(ali.sayfa);
    await ali.ctx.setOffline(true);
    await oyButonu(ali.sayfa).click();
    await bekle(1_500);
    const alt = await ali.sayfa.locator('.oylama-alt').innerText();
    if (/Oyun alındı/.test(alt)) sorunlar.push(`çevrimdışıyken ekranda: ${JSON.stringify(alt)}`);
    await oyButonu(veli.sayfa, 'B').click();
    // Yönetici oylamayı kapatana kadar (süre + 2 sn) Ali çevrimdışı kalır
    await yonetici.sayfa.getByText('Sonuç gösteriliyor').waitFor({ timeout: 20_000 });
    await ali.ctx.setOffline(false);
    await ali.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
    await bekle(1_500);
    const oran = await ali.sayfa.locator('.oran').getAttribute('aria-label');
    const kart = await ali.sayfa.locator('.elenen').innerText();
    if (oran === 'A yüzde 0, B yüzde 100' && /Senin oyun A’ya gitti/.test(kart)) sorunlar.push(`sayılmayan oy sonuç ekranında sahipleniliyor: ${JSON.stringify(kart)} (${oran})`);
  } finally {
    await kapat(ali, veli);
  }
  assert.deepEqual(sorunlar, []);
});

// Bu test şunu korur: Kafe Wi-Fi'si "bağlı" ama internet yokken (navigator.onLine === true) Firestore akışı kopuyor,
// anlık görüntü fromCache=true geliyor; app.js:180 `fromCache && !navigator.onLine` yüzünden şerit hiç görünmüyor.
test('Wi-Fi bağlı görünüp Firestore’a ulaşılamadığında da "Bağlantı yok" şeridi görünür', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali', {}, {
    initScript: () => {
      // Tarayıcı ağın "bağlı" olduğunu sanır (captive / internetsiz Wi-Fi)
      Object.defineProperty(Navigator.prototype, 'onLine', { get: () => true, configurable: true });
      window.addEventListener('offline', (e) => e.stopImmediatePropagation(), true);
    },
  });
  const cdp = await ali.ctx.newCDPSession(ali.sayfa);
  try {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await ali.sayfa.locator('.baglanti-serit').waitFor({ state: 'visible', timeout: 10_000 });
  } finally {
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    await kapat(ali);
  }
});

// Bu test şunu korur: Oylama ekranı açılırken bağlantı ~1 sn kopunca getDoc reddediliyor, cerceve() "hatali" kalıyor ve
// hiç yeniden denenmiyor. Bağlantı dönse de eşleşme boyunca oy verilemiyor; alt metin "Eserler yükleniyor…" diyor.
// Senaryo: katılımcı tanıtım sırasında "Ağaç" ekranına bakıp oylama başlayınca geri dönüyor (ön yükleme yok).
test('kısa bağlantı kesintisinden sonra eser görselleri yeniden yüklenir ve oy verilebilir', { skip: ATLA, timeout: 90_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const cdp = await ali.ctx.newCDPSession(ali.sayfa);
  const ag = (o = {}) => cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, ...o });
  let bildirim = '';
  try {
    await cdp.send('Network.enable');
    await ali.sayfa.evaluate(() => {
      location.hash = '#/agac';
    });
    await baslat(2, { hizli: false }); // oy süresi 10 sn
    await yonetici.sayfa.getByText('Oylama sürüyor').waitFor({ timeout: 20_000 });
    await bekle(300);
    await ag({ latency: 1200 }); // kalabalık Wi-Fi
    await ali.sayfa.evaluate(() => {
      location.hash = '#/';
    });
    await ali.sayfa.locator('.karo.a').waitFor({ timeout: 10_000 });
    await ag({ offline: true });
    await bekle(1_000);
    await ag();
    try {
      await gorsellerHazir(ali.sayfa, 4_000);
    } catch {
      await ali.sayfa.locator('.karo.a').click({ force: true });
      bildirim = await ali.sayfa.locator('.bildirimler').innerText().catch(() => '');
      const durum = await ali.sayfa.evaluate(() => [Array.from(document.querySelectorAll('.karo .cerceve')).map((c) => c.className), document.querySelector('.oylama-alt')?.innerText]);
      assert.fail(`bağlantı döndükten 4 sn sonra çerçeveler: ${JSON.stringify(durum)}; dokununca: ${JSON.stringify(bildirim)}`);
    }
    await oyButonu(ali.sayfa).click();
    await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
  } finally {
    await ag().catch(() => {});
    await kapat(ali);
  }
});

// Bu test şunu korur: Yönetici telefonu kilitlenir/uyursa (host döngüsü durur) katılımcılar süresiz "Süre doldu. Sonuç hesaplanıyor…"
// görür; turEkrani/sonucEkrani'ndeki "ara" mesajı yalnızca paused=true iken çıkar.
test('yönetici telefonu uyursa katılımcılara bekleme sebebi gösterilir', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  try {
    await baslat(2);
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await yonetici.sayfa.evaluate(async () => (await import('/js/host.js')).hostDurdur());
    await oyButonu(ali.sayfa).click();
    // Süre (5 sn) + kapanış payı (2 sn) + 8 sn: artık katılımcıya neden beklendiği söylenmeli
    await ali.sayfa.getByText(/yönetici/i).first().waitFor({ timeout: HIZLI.voteMs + HIZLI.kapanis + 8_000 });
  } finally {
    await yonetici.sayfa.evaluate(async () => (await import('/js/host.js')).hostBaslat()).catch(() => {});
    await kapat(ali);
  }
});

test('yönetici sayfası oylamada yenilense ve ikinci yönetici cihazı açık olsa da turnuva tutarlı biter', { skip: ATLA, timeout: 120_000 }, async () => {
  await turnuvaHazirla(4);
  const ali = await katil('Ali');
  const veli = await katil('Veli');
  const yon2 = await baglam();
  try {
    await yoneticiGirisi(yon2); // ikinci host döngüsü
    await baslat(4);
    // 1. eşleşme: oylar arasında yönetici sayfası yenilenir
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await oyButonu(ali.sayfa).click();
    await yonetici.sayfa.reload();
    await oyButonu(veli.sayfa, 'B').click();
    await ali.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 30_000 });
    // 2. eşleşme ve final
    for (const [a, v] of [['A', 'A'], ['B', 'B']]) {
      await oyButonu(ali.sayfa, a).waitFor({ timeout: 30_000 });
      await oyButonu(ali.sayfa, a).click();
      await oyButonu(veli.sayfa, v).click();
      await ali.sayfa.getByText('Oyun alındı').waitFor();
      await veli.sayfa.getByText('Oyun alındı').waitFor();
    }
    await ali.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 30_000 });
    const s = await fsOku('state/current');
    assert.equal(s.status, 'finished');
    assert.ok(s.winner?.name, 'kazanan adı yazılmalı');
    const gercek = s.bracket.eslesmeler.map((m, i) => ({ m, i })).filter(({ m }) => !m.bye);
    assert.equal(gercek.length, 3);
    for (const { m, i } of gercek) {
      const oylar = await oylariOku(`${s.runId}-${i}`);
      assert.ok(m.w === 'a' || m.w === 'b', `eşleşme ${i} sonuçsuz`);
      assert.equal(m.va, oylar.filter((o) => o.choice === 'a').length, `eşleşme ${i} A sayısı`);
      assert.equal(m.vb, oylar.filter((o) => o.choice === 'b').length, `eşleşme ${i} B sayısı`);
      assert.equal(oylar.length, 2, `eşleşme ${i}: iki oy beklenir`);
    }
  } finally {
    await yonetici.sayfa.goto(`${KOK}/?hizli#/yonetim`).catch(() => {});
    await kapat(ali, veli, yon2);
  }
});

test('çift dokunma tek oy sayılır; sayfa yenilenince oy hatırlanır; geç katılan oy verebilir', { skip: ATLA, timeout: 90_000 }, async () => {
  await turnuvaHazirla(4);
  const ali = await katil('Ali');
  let gec;
  try {
    await baslat(4, { hizli: false }); // geç katılan için 10 sn'lik oylama
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await gorsellerHazir(ali.sayfa);
    const a = await ali.sayfa.locator('.karo.a').boundingBox();
    const b = await ali.sayfa.locator('.karo.b').boundingBox();
    // A'ya iki kez, hemen ardından B'ye dokun (parmak kayması / sabırsız dokunuş)
    await ali.sayfa.touchscreen.tap(a.x + a.width / 2, a.y + a.height / 2);
    await ali.sayfa.touchscreen.tap(a.x + a.width / 2, a.y + a.height / 2);
    await ali.sayfa.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
    await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
    const s = await fsOku('state/current');
    const oylar = await oylariOku(s.matchKey);
    assert.deepEqual(oylar.map((o) => o.choice), ['a']);
    await ali.sayfa.reload();
    await ali.sayfa.locator('.karo.a.secili').waitFor({ timeout: 10_000 });
    await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
    // 2. eşleşmede yeni biri linke girip katılır ve oy verir
    await ali.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    gec = await baglam({ genislik: 360, yukseklik: 640 });
    await gec.sayfa.goto(`${KOK}/?hizli`);
    await gec.sayfa.getByLabel('Adın').fill('Geç Kalan');
    await gec.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
    // Geç gelen onay bekler; yönetici onaylayınca oy verebilir.
    await gec.sayfa.getByText('Onay bekleniyor').waitFor({ timeout: 10_000 });
    await katilimciOnayla(await sayfaUid(gec.sayfa));
    await oyButonu(gec.sayfa, 'B').waitFor({ timeout: 10_000 });
    await gorsellerHazir(gec.sayfa);
    await oyButonu(gec.sayfa, 'B').click();
    await gec.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
  } finally {
    await kapat(ali, gec);
  }
});

// Bu test şunu korur: Kişinin kendi oyu yalnızca localStorage'da tutuluyor (store.js oyum/oyYaz). Depolama yoksa
// (gizli sekme, bazı uygulama içi tarayıcılar, temizlenmiş veri) yenilemeden sonra ekran oy verilmemiş gibi davranıyor
// ve sonuç ekranı "Bu eşleşmede oy vermedin." diyor; oysa kurallar kişinin kendi oy belgesini okumasına izin veriyor.
test('yerel kayıt olmasa da kişinin kendi oyu sunucudan hatırlanır', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(2);
  const ali = await katil('Ali');
  const sorunlar = [];
  try {
    await baslat(2);
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await gorsellerHazir(ali.sayfa);
    await oyButonu(ali.sayfa).click();
    await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
    await ali.sayfa.evaluate(() => localStorage.removeItem('cenga-oylar'));
    await ali.sayfa.reload();
    try {
      await ali.sayfa.getByText('Oyun alındı').waitFor({ timeout: 2_500 });
    } catch {
      sorunlar.push(`yenileme sonrası oylama ekranı: ${JSON.stringify(await ali.sayfa.locator('main').innerText().catch(() => ''))}`);
    }
    await ali.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
    const kart = await ali.sayfa.locator('.elenen').innerText();
    if (!/Senin oyun A’ya gitti/.test(kart)) sorunlar.push(`sonuç kartı: ${JSON.stringify(kart)}`);
  } finally {
    await kapat(ali);
  }
  assert.deepEqual(sorunlar, []);
});

// Bu test şunu korur: Aynı tur içindeki bir sonraki eşleşmenin görselleri oylama sırasında değil, yalnızca 4 sn'lik
// sonuç ekranında indiriliyor. participant.js:322 oylama sırasında sonrakiniOnYukle(s) çağırıyor ama siradaki()
// o anda henüz kazananı olmayan MEVCUT eşleşmeyi döndürüyor; yani çağrı boşa gidiyor.
test('oylama sırasında bir sonraki eşleşmenin görselleri önceden indirilir', { skip: ATLA, timeout: 60_000 }, async () => {
  await turnuvaHazirla(4);
  const ali = await katil('Ali');
  const istenen = new Set();
  ali.sayfa.on('request', (r) => {
    let govde = '';
    try {
      govde = decodeURIComponent((r.postData() || '').replace(/\+/g, ' '));
    } catch {
      govde = r.postData() || '';
    }
    for (const m of govde.matchAll(/documents\/paintings\/(p\d+)/g)) istenen.add(m[1]);
  });
  try {
    await baslat(4);
    await oyButonu(ali.sayfa).waitFor({ timeout: 20_000 });
    await gorsellerHazir(ali.sayfa);
    await bekle(1_500); // oylama sürüyor (5 sn)
    const s = await fsOku('state/current');
    assert.equal(s.phase, 'voting');
    const sonraki = s.bracket.eslesmeler[1];
    const eksik = [sonraki.a, sonraki.b].filter((id) => !istenen.has(id));
    assert.deepEqual(eksik, [], `oylama sırasında istenen eserler: ${[...istenen].join(', ')}`);
  } finally {
    await kapat(ali);
  }
});

// ───────── Yükleme ve kaynaklar ─────────

// Bu test şunu korur: Google Fonts CSS'i <head>'de engelleyici <link>. Yanıt gelmezse (kafe Wi-Fi'si, filtreli ağ)
// sayfa hiç çizilmiyor ve modül betikleri de (app.js, yedek.js) stil sayfası beklendiği için çalışmıyor.
test('Google Fonts yanıt vermezse katılım ekranı yine de birkaç saniyede açılır', { skip: ATLA, timeout: 30_000 }, async () => {
  await turnuvaHazirla(2);
  const t = await baglam({ fontlar: 'asili' });
  try {
    t.sayfa.goto(`${KOK}/?hizli`, { waitUntil: 'commit' }).catch(() => {});
    await t.sayfa.getByLabel('Adın').waitFor({ timeout: 6_000 });
  } finally {
    await kapat(t);
  }
});

async function ekleEkraniAc() {
  await turnuvaHazirla(0);
  const y = yonetici.sayfa;
  await y.goto(`${KOK}/?hizli#/yonetim/ekle`);
  await y.getByText('Eseri iyi ışıkta').waitFor({ timeout: 10_000 });
  await y.evaluate(() => {
    // Önceki testten kalan bildirimleri temizle; yalnızca bundan sonrakileri topla.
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

/** Sayfada test fotoğrafı üretir: üstte kırmızı şerit, ortada mavi daire. */
async function fotograf(sayfa, { w, h, tip = 'image/jpeg', q = 0.9, gurultu = 0 }) {
  const veri = await sayfa.evaluate(
    ([w, h, tip, q, gurultu]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#e6e1d8';
      x.fillRect(0, 0, w, h);
      x.fillStyle = '#d2432a';
      x.fillRect(0, 0, w, Math.round(h * 0.15));
      x.fillStyle = '#2f4be0';
      x.beginPath();
      x.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, Math.PI * 2);
      x.fill();
      if (gurultu) {
        const img = x.getImageData(0, 0, w, h);
        const d = img.data;
        for (let p = 0; p < d.length; p += 4) {
          const n = (Math.random() - 0.5) * gurultu;
          d[p] += n;
          d[p + 1] += n;
          d[p + 2] += n;
        }
        x.putImageData(img, 0, 0);
      }
      return c.toDataURL(tip, q);
    },
    [w, h, tip, q, gurultu],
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

const galeriGirdisi = (y) => y.locator('input[type=file]:not([capture])');

test('kamera yolu: EXIF yönü, PNG/WebP ve çift dokunuşla kaydet tek eser üretir', { skip: ATLA, timeout: 60_000 }, async () => {
  const y = await ekleEkraniAc();
  assert.equal(await y.locator('input[type=file][capture=environment]').count(), 1, 'arka kamera girdisi olmalı');
  // Telefon dikey tutulup çekilmiş: piksel 1200x900, EXIF 6 (90° döndür)
  await galeriGirdisi(y).setInputFiles({ name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: exifYonu(await fotograf(y, { w: 1200, h: 900 }), 6) });
  await y.locator('.foto-alan .cerceve img').waitFor();
  await y.getByLabel('Boyayanın adı').fill('Exif Altı');
  await y.getByRole('button', { name: /Kaydet, sıradakini çek/ }).dblclick();
  await y.getByText('Kaydedildi: Exif Altı').waitFor({ timeout: 15_000 });
  for (const [tip, uzanti] of [['image/png', 'png'], ['image/webp', 'webp']]) {
    await galeriGirdisi(y).setInputFiles({ name: `foto.${uzanti}`, mimeType: tip, buffer: await fotograf(y, { w: 800, h: 1000, tip }) });
    await y.locator('.foto-alan .cerceve img').waitFor();
    await y.getByLabel('Boyayanın adı').fill(`Tip ${uzanti}`);
    await y.getByRole('button', { name: /Kaydet ve listeye dön/ }).click();
    await y.getByText(`Kaydedildi: Tip ${uzanti}`).waitFor({ timeout: 15_000 });
    await y.goto(`${KOK}/?hizli#/yonetim/ekle`);
  }
  const kayitlar = await y.evaluate(async () => {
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
      const kirmizi = (px, py) => {
        const [r, g, b] = x.getImageData(px, py, 1, 1).data;
        return r > 170 && g < 110 && b < 90;
      };
      out.push({ ad: adlar.get(d.id), w: img.naturalWidth, h: img.naturalHeight, sagKirmizi: kirmizi(img.naturalWidth - 4, img.naturalHeight / 2), ustKirmizi: kirmizi(img.naturalWidth / 2, 4) });
    }
    return out.sort((a, b) => a.ad.localeCompare(b.ad));
  });
  assert.deepEqual(kayitlar.map((k) => k.ad), ['Exif Altı', 'Tip png', 'Tip webp'], 'çift dokunuş iki kayıt üretmemeli');
  const exif = kayitlar[0];
  assert.ok(exif.w < exif.h, `EXIF 6 dikey kaydedilmeli: ${exif.w}x${exif.h}`);
  assert.ok(exif.sagKirmizi && !exif.ustKirmizi, 'şerit sağa dönmüş olmalı');
  for (const k of kayitlar.slice(1)) assert.ok(k.ustKirmizi && k.w === 640 && k.h === 800, `${k.ad}: ${JSON.stringify(k)}`);
});

// Bu test şunu korur: HEIC (Samsung "yüksek verimli fotoğraf", iCloud'dan inen dosyalar) Chrome'da çözülemiyor;
// images.js tarayıcının İngilizce hata metnini olduğu gibi gösteriyor ("The source image cannot be decoded.").
test('çözülemeyen fotoğrafta (HEIC) yöneticiye Türkçe ve yol gösteren bir mesaj çıkar', { skip: ATLA, timeout: 30_000 }, async () => {
  const y = await ekleEkraniAc();
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'binary'), Buffer.alloc(4000, 7)]);
  await galeriGirdisi(y).setInputFiles({ name: 'IMG_1234.HEIC', mimeType: 'image/heic', buffer: heic });
  await y.waitForFunction(() => window.__bildirimler.length > 0, null, { timeout: 10_000 });
  const mesaj = (await y.evaluate(() => window.__bildirimler))[0];
  assert.doesNotMatch(mesaj, /source image|decode/i, `mesaj: ${mesaj}`);
  assert.match(mesaj, /fotoğraf|görsel|HEIC|biçim/i, `mesaj: ${mesaj}`);
});

// Bu test şunu korur: 12 MP fotoğraf (4032x3024) ana iş parçacığında küçültülüyor: tam boy bitmapten iki kez yüksek
// kaliteli drawImage + eşzamanlı toDataURL döngüsü. 4x CPU yavaşlatmada ~3.3 sn tek uzun görev; ekran donuyor ve
// "Döndür" her dokunuşta aynısını tekrarlıyor. Eşik makineye bağlıdır.
test('büyük kamera fotoğrafı işlenirken arayüz 1 sn’den uzun donmaz (4x CPU yavaşlatma)', { skip: ATLA, timeout: 60_000 }, async () => {
  const y = await ekleEkraniAc();
  // Fotoğraf ayrı bir sayfada üretilir: üretimin bellek/çöp toplama yükü ölçülen sayfaya karışmasın.
  const uretici = await yonetici.ctx.newPage();
  await uretici.goto(`${KOK}/saat.txt`);
  const buyuk = await fotograf(uretici, { w: 4032, h: 3024, q: 0.95, gurultu: 60 });
  await uretici.close();
  const cdp = await yonetici.ctx.newCDPSession(y);
  try {
    await y.evaluate(() => {
      // Yalnızca dosya seçildikten (change) sonraki uzun görevler sayılır; Playwright'ın dosyayı
      // sayfaya aktarması (test aracının kendi işi) ölçüme girmesin.
      window.__uzun = [];
      window.__secim = Infinity;
      document.addEventListener('change', () => (window.__secim = performance.now()), true);
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__uzun.push([e.startTime, Math.round(e.duration)]);
      }).observe({ type: 'longtask' });
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await galeriGirdisi(y).setInputFiles({ name: 'buyuk.jpg', mimeType: 'image/jpeg', buffer: buyuk });
    await y.locator('.foto-alan .cerceve img').waitFor({ timeout: 60_000 });
    await bekle(300);
    const uzun = await y.evaluate(() => window.__uzun.filter(([bas]) => bas >= window.__secim).map(([, sure]) => sure));
    assert.ok(Math.max(0, ...uzun) < 1000, `uzun görevler (ms): ${uzun.join(', ')} — dosya ${(buyuk.length / 1e6).toFixed(1)} MB`);
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
  }
});

// Bu test şunu korur: wake.js al() bekleyen bir istek varken ikinci isteği engellemiyor ve istek dönünce `istek` bayrağını
// yeniden kontrol etmiyor. Ardışık iki çizimde iki kilit alınıyor, kapatınca yalnız biri bırakılıyor;
// turnuva bitince ekran açık kalıp pil tüketiyor.
test('ekran uyanık kilidi (Wake Lock) sızmaz: hızlı ardışık çizimler tek kilit alır, kapatınca hepsi bırakılır', { skip: ATLA, timeout: 30_000 }, async () => {
  const t = await baglam();
  try {
    await t.ctx.addInitScript(() => {
      window.__wl = { istek: 0, aktif: 0 };
      const wl = {
        request() {
          window.__wl.istek++;
          return new Promise((r) =>
            setTimeout(() => {
              window.__wl.aktif++;
              const s = new EventTarget();
              s.released = false;
              s.release = async () => {
                if (s.released) return;
                s.released = true;
                window.__wl.aktif--;
                s.dispatchEvent(new Event('release'));
              };
              r(s);
            }, 200),
          );
        },
      };
      Object.defineProperty(Navigator.prototype, 'wakeLock', { get: () => wl, configurable: true });
    });
    await t.sayfa.goto(`${KOK}/?hizli`);
    await t.sayfa.getByLabel('Adın').waitFor();
    await bekle(500);
    const sonuc = await t.sayfa.evaluate(async () => {
      const { uyanikTut } = await import('/js/wake.js');
      const dur = (ms) => new Promise((r) => setTimeout(r, ms));
      uyanikTut(true);
      uyanikTut(true); // ikinci anlık görüntü, istek dönmeden
      await dur(400);
      const sirasinda = { ...window.__wl };
      uyanikTut(false);
      await dur(50);
      uyanikTut(true);
      uyanikTut(false); // istek dönmeden kapat (turnuva bitti)
      await dur(400);
      return { sirasinda, sonra: { ...window.__wl } };
    });
    assert.equal(sonuc.sirasinda.aktif, 1, `aynı anda tutulan kilit: ${JSON.stringify(sonuc)}`);
    assert.equal(sonuc.sonra.aktif, 0, `kapatıldıktan sonra açık kalan kilit: ${JSON.stringify(sonuc)}`);
  } finally {
    await kapat(t);
  }
});
