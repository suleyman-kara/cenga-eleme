// Kabul testleri: sahibin istekleri, kullanıcı hikâyeleri olarak (uçtan uca, gerçek telefon boyutlarında).
//
// Çalıştırma (emülatörleri başlatan her komut kilitle sarılmalı):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only auth,firestore,hosting \
//     "node --test --test-concurrency=1 tests/e2e/hikaye.test.js"
// İsteğe bağlı: HIKAYE_EKRAN=<klasör> verilirse önemli anlarda ekran görüntüsü alınır.
//
// Testler bir etkinlik gününü baştan sona, sırayla canlandırır ve durumu paylaşır. Her hikâye kendi bölümünü
// oynatır ve sahibin beklediği davranışı ister; uygulama hikâyeyi bozarsa test kırmızı olur.
//   1   Yönetici telefonda giriş yapar, fotoğraf çekerek 5 eser ekler, listede görür, linki kopyalar/paylaşır.
//   2   Dört kişi farklı telefonlardan linke girip adını yazar; aynı kişinin ikinci kaydı çıkarılır; yönetici onaylar.
//   3   1. turnuva (?hizli): her eşleşmede iki eser, hiçbir yerde isim yok, geri sayım, kendiliğinden ilerler.
//   4   Oylar kazananı belirler (sonuç ve ağaç ekranları); beraberlik kurayla belirlenir ve öyle yazar.
//   5   Kazanan herkeste aynı; boyayanın adı sonda açılır; yönetici özetinde kazanan ve finalistler.
//   9a  Sıfırla: eserler ve katılımcılar kalır; 2. turnuva gerçek sürelerle (oylama 10 sn) başlar.
//   7   Tek oy kuralı (2. turnuva, ilk eşleşme): arayüzden ve sayfadan doğrudan SDK ile.
//   8   Geç gelen katılır, canlı ekrandan onaylanır, sıradaki eşleşmede oy verir ve oyu sayılır.
//   6   Duraklat: eşleşme biter, turnuva bekler, katılımcılara söylenir, devam edince sürer.
//   9b  2. turnuva kendiliğinden ve doğru biter.
//   10  Yönetici canlı ekrandan turnuvayı iptal eder; herkes lobiye döner.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { playwrightYukle, KOK, FIRESTORE, PROJE, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, sayfaUid, telefon, ornekFoto, bekle } from './helpers.js';
import { turIciSira } from '../../public/js/bracket.js';

const pw = playwrightYukle();
const ATLA = !pw && 'Playwright kurulu değil';
const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;
const EKRAN_KLASORU = process.env.HIKAYE_EKRAN || '';
if (EKRAN_KLASORU) mkdirSync(EKRAN_KLASORU, { recursive: true });

// ───────── Etkinlik verisi ─────────

const ESERLER = [
  { ad: 'Zeynep Kaya', renk: '#2f4be0', yazi: 'KUPA' },
  { ad: 'Mehmet Arslan', renk: '#d2432a', yazi: 'TABAK' },
  { ad: 'Elif Yıldız', renk: '#1fa597', yazi: 'VAZO' },
  { ad: 'Hakan Demir', renk: '#f5b931', yazi: 'KASE' },
  { ad: 'Selin Aydın', renk: '#7a3fd0', yazi: 'FİNCAN' },
];
const BOYAYANLAR = ESERLER.map((e) => e.ad);

const KISILER = [
  { ad: 'Ayşe', genislik: 390, yukseklik: 844 }, // iPhone 12–15
  { ad: 'Burak', genislik: 360, yukseklik: 640 }, // küçük Android
  { ad: 'Cemre', genislik: 412, yukseklik: 915 }, // Pixel / Galaxy
  { ad: 'Deniz', genislik: 375, yukseklik: 667 }, // iPhone SE
];
const GEC_GELEN = { ad: 'Emre', genislik: 430, yukseklik: 932 }; // iPhone Pro Max

// Oy planları: eşleşmelerin oynanma sırasına göre, kişi başına 'a' | 'b' | null (oy vermez).
// 1. turnuva: Ayşe, Burak, Cemre, Deniz.
const PLAN1 = [
  ['a', 'a', 'a', 'b'], // 1. Tur: 3–1, A
  ['b', 'b', 'a', null], // Yarı final 1: 1–2, B (Deniz oy vermez)
  ['a', 'b', 'a', 'b'], // Yarı final 2: 2–2, kura
  ['b', 'a', 'b', 'b'], // Final: 1–3, B
];
// 2. turnuva: aynı dört kişi + geç gelen Emre (5. sütun).
const PLAN2 = [
  ['a', 'a', 'b', 'a', null], // 1. Tur: 3–1, A (Emre henüz yok)
  ['b', 'a', 'b', 'a', 'b'], // Yarı final 1: 2–3, B; Emre'nin oyu belirleyici (onsuz 2–2 olurdu)
  ['a', 'a', 'a', 'b', 'a'], // Yarı final 2: 4–1, A; Deniz ve Emre duraklatıldıktan sonra oy verir
  ['b', 'b', 'a', 'b', 'a'], // Final: 2–3, B
];

let tarayici;
/** Hikâyeler arasında paylaşılan durum. */
const o = {
  yon: null, // yönetici telefonu
  link: null, // yöneticinin kopyaladığı katılımcı linki
  eserler: [], // { id, ad, gorsel, kucuk } (gorsel/kucuk: görsel anahtarı)
  kisiler: [], // dört katılımcı
  ikinci: null, // Ayşe'nin ikinci cihazı (çıkarılır)
  gec: null, // geç gelen
  t1: null, // { durum, sira, gozcu }
  t2: null, // { runId, sira }
};

before(async () => {
  if (pw) tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
});

// ───────── Yardımcılar ─────────

/** Görsel veri adresinin kısa kimliği (sayfada da aynı hesaplanır). */
const anahtar = (s) => (s ? `${s.length}:${s.slice(-80)}` : null);
const eserAdi = (id) => o.eserler.find((e) => e.id === id)?.ad;
const gorseldenEser = (k) => o.eserler.find((e) => e.gorsel === k)?.id;
const kucuktenEser = (k) => o.eserler.find((e) => e.kucuk === k)?.id;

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

/** Emülatörden (kuralları atlayarak) belge okur. */
async function fsOku(yol) {
  const r = await fetch(`${BELGELER}/${yol}`, { headers: { Authorization: 'Bearer owner' } });
  if (!r.ok) return null;
  return cevir({ mapValue: { fields: (await r.json()).fields } });
}

async function fsListe(yol) {
  const r = await fetch(`${BELGELER}/${yol}?pageSize=300`, { headers: { Authorization: 'Bearer owner' } });
  const j = await r.json();
  return (j.documents || []).map((d) => ({ id: d.name.split('/').pop(), ...cevir({ mapValue: { fields: d.fields } }) }));
}

const durumOku = () => fsOku('state/current');

async function durumBekle(kosul, ne, sure = 30_000) {
  const son = Date.now() + sure;
  let d;
  for (;;) {
    d = await durumOku();
    if (d && kosul(d)) return d;
    if (Date.now() > son) throw new Error(`${ne} (durum: ${JSON.stringify({ status: d?.status, cur: d?.cur, phase: d?.phase, paused: d?.paused })})`);
    await bekle(100);
  }
}

/** Oynanacak (bay olmayan) eşleşmelerin sırası. Uygulama sıradakini dizideki ilk hazır eşleşme olarak seçer. */
const macSirasi = (d) => d.bracket.eslesmeler.map((m, i) => (m.bye ? -1 : i)).filter((i) => i >= 0);

/** Katılımcı ekranlarında görünen eşleşme etiketi, ör. "Yarı Final 2 / 2". */
function macEtiketi(d, idx) {
  const es = d.bracket.eslesmeler;
  const { sira, toplam } = turIciSira(es, idx);
  return `${d.bracket.turlar[es[idx].r - 1].ad} ${sira} / ${toplam}`;
}

/** Firestore zaman damgası metni (mikrosaniyeli olabilir) → ms. */
const zamanMs = (ts) => Date.parse(String(ts).replace(/(\.\d{3})\d+/, '$1'));
const say = (plan, taraf) => plan.filter((x) => x === taraf).length;
function yuzdeler(a, b) {
  const t = a + b;
  if (!t) return [50, 50];
  const pa = Math.round((a / t) * 100);
  return [pa, 100 - pa];
}
const oyMetni = (x) => (x === 'a' ? 'Senin oyun A’ya gitti.' : x === 'b' ? 'Senin oyun B’ye gitti.' : 'Bu eşleşmede oy vermedin.');

async function ekran(t, ad) {
  if (!EKRAN_KLASORU || !t) return;
  await t.sayfa.screenshot({ path: `${EKRAN_KLASORU}/${ad}.png` }).catch(() => {});
}

async function tasmaYok(sayfa, ne) {
  const { sw, vw } = await sayfa.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth }));
  assert.ok(sw <= vw, `${ne}: sayfa yana taşıyor (${sw} > ${vw} px)`);
}

/**
 * Katılımcı sayfasına gömülen gözcü: ekran geçişlerini, geri sayımı, gösterilen eserleri, sonuçları ve uyarıları
 * zaman damgasıyla kaydeder; boyayan adlarından biri metinde ya da bir etikette (alt, aria-label, title) belirirse
 * not eder. Kısa süren ekranlar da kaçmasın diye her DOM değişikliğinde çalışır.
 */
function gozcuKur(yasakli) {
  const anahtar = (s) => (s ? `${s.length}:${s.slice(-80)}` : null);
  let k;
  let son;
  const sifirla = () => {
    k = { ekranlar: [], sayac: [], oylamalar: [], sonuclar: [], turlar: [], kazanan: [], uyarilar: [], ihlaller: [] };
    son = {};
    window.__gozcu = k;
  };
  sifirla();
  window.__gozcuSifirla = sifirla;
  const degisti = (ad, deger) => {
    const j = JSON.stringify(deger);
    if (son[ad] === j) return false;
    son[ad] = j;
    return true;
  };
  const metin = (el) => (el ? el.textContent.trim() : null);
  function ekranAdi(main) {
    if (!main) return 'yok';
    if (main.classList.contains('oylama')) return 'oy';
    if (main.classList.contains('sonuc')) return 'sonuc';
    if (main.classList.contains('kazanan')) return 'kazanan';
    if (main.querySelector('.tur-baslik')) return 'tur';
    const h1 = metin(main.querySelector('h1')) || '';
    if (h1 === 'Turnuva ağacı') return 'agac';
    if (h1 === 'Turnuva birazdan başlıyor') return 'lobi';
    if (h1.includes('çıkarıldı')) return 'cikarildi';
    if (main.querySelector('#ad')) return 'katil';
    if (main.querySelector('.yukleniyor-gosterge')) return 'yukleniyor';
    return `diger:${h1}`;
  }
  function tara() {
    const t = Date.now();
    const main = document.querySelector('#app > main');
    const ekran = ekranAdi(main);
    if (degisti('ekran', ekran)) k.ekranlar.push({ t, ekran, hash: location.hash });
    if (ekran === 'oy') {
      const mac = `${metin(main.querySelector('.ust-satir .etiket'))} ${(metin(main.querySelector('.ust-satir p.kucuk')) || '').replace('Eşleşme ', '')}`;
      const v = metin(main.querySelector('.duello > .yildiz b'));
      if (degisti('sayac', [mac, v])) k.sayac.push({ t, mac, v });
      const ozet = {
        mac,
        karo: main.querySelectorAll('.karo').length,
        a: anahtar(main.querySelector('.karo.a img')?.getAttribute('src')),
        b: anahtar(main.querySelector('.karo.b img')?.getAttribute('src')),
      };
      if (degisti('oy', ozet)) k.oylamalar.push({ t, ...ozet });
    }
    if (ekran === 'sonuc') {
      const ozet = {
        mac: (metin(main.querySelector('.ust-satir .etiket')) || '').replace(' · ', ' '),
        harf: metin(main.querySelector('.sonuc-baslik .harf-kare')),
        oran: main.querySelector('.oran')?.getAttribute('aria-label') || null,
        elenen: metin(main.querySelector('.elenen')),
        kura: main.textContent.includes('kurayla'),
        kazanan: anahtar(main.querySelector('.buyuk-karo img')?.getAttribute('src')),
      };
      if (degisti('sonuc', ozet)) k.sonuclar.push({ t, ...ozet });
    }
    if (ekran === 'tur') {
      const ozet = { baslik: metin(main.querySelector('h1')), etiket: metin(main.querySelector('.tur-baslik .etiket')) };
      if (degisti('tur', ozet)) k.turlar.push({ t, ...ozet, yildiz: metin(main.querySelector('.tur-yildiz b')) });
    }
    if (ekran === 'kazanan') {
      const ozet = { isim: metin(main.querySelector('.isim-kutusu')) || '', gorsel: anahtar(main.querySelector('.kazanan-karo img')?.getAttribute('src')) };
      if (degisti('kazanan', ozet)) k.kazanan.push({ t, ...ozet });
    }
    const uyari = Array.from(document.querySelectorAll('.uyari'))
      .filter((e) => !e.hidden && e.offsetParent !== null)
      .map((e) => e.textContent.trim())
      .join(' | ');
    if (degisti('uyari', uyari)) k.uyarilar.push({ t, ekran, uyari });
    let hepsi = `${document.title}\n${document.body ? document.body.textContent : ''}`;
    for (const el of document.querySelectorAll('[alt],[aria-label],[title],[placeholder]')) {
      for (const n of ['alt', 'aria-label', 'title', 'placeholder']) {
        const v = el.getAttribute(n);
        if (v) hepsi += `\n${v}`;
      }
    }
    for (const ad of yasakli) {
      if (hepsi.includes(ad) && degisti(`ihlal:${ekran}:${ad}`, true)) k.ihlaller.push({ t, ekran, ad, hash: location.hash });
    }
  }
  let planli = false;
  const planla = () => {
    if (planli) return;
    planli = true;
    setTimeout(() => {
      planli = false;
      try {
        tara();
      } catch {
        /* sayfa kurulurken */
      }
    }, 0);
  };
  new MutationObserver(planla).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['src', 'class', 'hidden', 'alt', 'aria-label', 'disabled'],
  });
  setInterval(planla, 100);
}

const gozcuOku = (k) => k.sayfa.evaluate(() => window.__gozcu);

/** Linke girip adını yazarak katılan bir telefon. */
async function katilimci(boyut, ad) {
  const t = await telefon(tarayici, boyut);
  await t.ctx.addInitScript(gozcuKur, BOYAYANLAR);
  await t.sayfa.goto(o.link);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).tap();
  await t.sayfa.getByLabel('Adın').waitFor({ state: 'detached', timeout: 15_000 });
  t.ad = ad;
  t.uid = await sayfaUid(t.sayfa);
  return t;
}

const gorsellerHazir = (s, timeout = 8_000) =>
  s.waitForFunction(() => document.querySelectorAll('.karo .cerceve:not(.yukleniyor):not(.hatali):not(.tekrar)').length === 2, null, { timeout });

/** Katılımcı eserin üstüne dokunarak oy verir; "Oyun alındı" görülene kadar bekler. */
async function oyVer(k, taraf, notlar, sure = 12_000) {
  const s = k.sayfa;
  const dugme = s.locator(`button[aria-label="${taraf.toUpperCase()} eserine oy ver"]:not([disabled])`);
  try {
    await dugme.waitFor({ timeout: 3_000 });
  } catch {
    if ((await s.evaluate(() => location.hash)) === '#/agac') {
      notlar?.push(`${k.ad} ağaç ekranındayken oylama başladı ama oylamaya kendiliğinden dönmedi; geri tuşuyla döndü.`);
      await s.getByRole('link', { name: 'Geri' }).tap();
    }
    await dugme.waitFor({ timeout: sure });
  }
  await gorsellerHazir(s);
  await dugme.tap();
  await s.getByText('Oyun alındı').waitFor({ timeout: 6_000 });
}

/** Yönetici özet satırları: "etiket değer" biçiminde. */
const ozetSatirlari = (sayfa) =>
  sayfa.evaluate(() => Array.from(document.querySelectorAll('.ozet-satir')).map((r) => Array.from(r.children).map((c) => c.textContent.replace(/\s+/g, ' ').trim()).join(' ')));

/** Ağaç ekranındaki eşleşme satırları. */
function agacSatirlari(sayfa) {
  return sayfa.evaluate(() => {
    const anahtar = (x) => (x ? `${x.length}:${x.slice(-80)}` : null);
    return Array.from(document.querySelectorAll('.mac-satir')).map((r) => {
      const [a, b] = r.querySelectorAll(':scope > .kucuk-eser');
      return {
        orta: r.querySelector('.orta').textContent.trim(),
        a: { sinif: a.className, gorsel: anahtar(a.querySelector('img')?.getAttribute('src')) },
        b: { sinif: b.className, gorsel: anahtar(b.querySelector('img')?.getAttribute('src')) },
      };
    });
  });
}

/** Bir eşleşmenin geri sayımı: başlangıç değeri ve sıfıra iniş süresi doğru mu? Sorun varsa metin döner. */
function sayacSorunu(g, etiket, saniye) {
  const liste = g.sayac.filter((x) => x.mac === etiket);
  if (!liste.length) return `${etiket}: geri sayım hiç görülmedi`;
  const ilk = Number(liste[0].v);
  if (ilk !== saniye && ilk !== saniye - 1) return `${etiket}: geri sayım ${liste[0].v} ile başladı (beklenen ${saniye})`;
  for (let i = 1; i < liste.length; i++) {
    if (Number(liste[i].v) > Number(liste[i - 1].v)) return `${etiket}: geri sayım geri gitti (${liste[i - 1].v} → ${liste[i].v})`;
  }
  const sifir = liste.find((x) => x.v === '0');
  if (!sifir) return `${etiket}: geri sayım sıfıra inmedi (son: ${liste.at(-1).v})`;
  const gecen = sifir.t - liste[0].t;
  // Pay: ekran tiki (200 ms), çizim ve telefon–sunucu saat farkı ölçümünün hatası.
  if (gecen < (ilk - 1) * 1000 - 300 || gecen > ilk * 1000 + 1200) return `${etiket}: ${ilk} → 0 arası ${gecen} ms sürdü (beklenen ~${ilk} sn)`;
  return null;
}

/** Kazanan ekranı dışındaki her isim görünümü bir sızıntıdır; kazanan ekranında da yalnızca açılıştan sonra kazananın adı. */
function sizintilar(g, kazananAd) {
  const ilkKazanan = g.kazanan[0]?.t ?? Infinity;
  return g.ihlaller.filter((x) => !(x.ekran === 'kazanan' && x.ad === kazananAd && x.t >= ilkKazanan + 2500));
}

// ───────── Hikâyeler ─────────

test('Hikaye 1: yönetici telefondan giriş yapar, fotoğraf çekerek 5 eser ekler, listede görür ve linki kopyalayıp paylaşır', { skip: ATLA, timeout: 120_000 }, async () => {
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  const yon = await telefon(tarayici, { genislik: 390, yukseklik: 844 });
  o.yon = yon;
  await yon.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: KOK });
  // Telefon tarayıcılarında paylaşım menüsü (Web Share API) vardır; masaüstü Chromium'da yoktur. Çağrıyı kaydeden bir yer tutucu.
  await yon.ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (veri) => {
        window.__paylasilan = veri;
      },
    });
  });
  const y = yon.sayfa;
  await y.goto(`${KOK}/?hizli#/yonetim`);

  // Giriş
  await y.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await y.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await y.getByRole('button', { name: 'Giriş yap' }).tap();
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
  await tasmaYok(y, 'yönetim paneli');

  // Fotoğraf çek, eser ekle: her eser için kamera (ya da galeri), önizleme, boyayanın adı, kaydet.
  await y.getByRole('link', { name: /Fotoğraf çek, eser ekle/ }).tap();
  for (const [i, e] of ESERLER.entries()) {
    const foto = await ornekFoto(y, e.renk, e.yazi);
    const kamera = i % 2 === 0;
    const [secici] = await Promise.all([
      y.waitForEvent('filechooser', { timeout: 10_000 }),
      y.getByRole('button', { name: kamera ? 'Fotoğraf çek' : 'Galeriden seç', exact: true }).tap(),
    ]);
    if (kamera) assert.equal(await secici.element().getAttribute('capture'), 'environment', '"Fotoğraf çek" arka kamerayı açmalı');
    await secici.setFiles({ name: `${e.yazi}.jpg`, mimeType: 'image/jpeg', buffer: foto });
    await y.getByRole('img', { name: 'Çekilen fotoğraf' }).waitFor({ timeout: 15_000 });
    await y.getByLabel('Boyayanın adı').fill(e.ad);
    if (i === 0) {
      await ekran(yon, '01-yonetici-eser-ekle');
      await tasmaYok(y, 'eser ekleme');
    }
    const son = i === ESERLER.length - 1;
    await y.getByRole('button', { name: son ? 'Kaydet ve listeye dön' : 'Kaydet, sıradakini çek' }).tap();
    await y.getByText(`Kaydedildi: ${e.ad}`).waitFor({ timeout: 15_000 });
  }

  // Eserler listesi: beş eser, eklenme sırasıyla, küçük resimleri ve boyayan adlarıyla.
  await y.waitForURL(/#\/yonetim\/eserler$/, { timeout: 10_000 });
  await y.waitForFunction(() => document.querySelectorAll('.eser-kart img[src^="data:image/jpeg"]').length === 5, null, { timeout: 15_000 });
  assert.deepEqual(await y.locator('.eser-kart .alt > span').allInnerTexts(), BOYAYANLAR, 'listede eserler ve adlar');
  await ekran(yon, '02-yonetici-eserler');
  await tasmaYok(y, 'eserler listesi');

  // Sunucuda: fotoğraf (Firestore sınırının altında JPEG), küçük resim ve ad ayrı ayrı.
  const [adlar, fotolar, kucukler] = await Promise.all([fsListe('artists'), fsListe('paintings'), fsListe('thumbs')]);
  assert.equal(adlar.length, 5, 'artists');
  assert.equal(fotolar.length, 5, 'paintings');
  assert.equal(kucukler.length, 5, 'thumbs');
  o.eserler = adlar.map((a) => {
    const f = fotolar.find((x) => x.id === a.id);
    const k = kucukler.find((x) => x.id === a.id);
    assert.ok(f?.image?.startsWith('data:image/jpeg;base64,') && f.image.length < 1_000_000, `${a.name}: tam boy fotoğraf`);
    assert.ok(k?.thumb?.startsWith('data:image/jpeg;base64,'), `${a.name}: küçük resim`);
    assert.deepEqual(Object.keys(f), ['id', 'image'], 'eser belgesinde isim olmamalı');
    return { id: a.id, ad: a.name, gorsel: anahtar(f.image), kucuk: anahtar(k.thumb) };
  });
  assert.deepEqual(o.eserler.map((e) => e.ad).sort(), [...BOYAYANLAR].sort());
  assert.equal(new Set(o.eserler.map((e) => e.gorsel)).size, 5, 'her eserin fotoğrafı farklı olmalı');

  // Panel: sayı ve özet, katılımcı linki; Kopyala ve Paylaş.
  await y.getByRole('link', { name: 'Geri' }).tap();
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor();
  await y.getByText(/^5 eser hazır · 4 eşleşme/).waitFor({ timeout: 10_000 });
  assert.equal((await y.locator('.link-metni').innerText()).trim(), `${KOK}/`);
  await y.getByRole('button', { name: 'Kopyala' }).tap();
  await y.getByText('Link kopyalandı.').waitFor({ timeout: 5_000 });
  const pano = await y.evaluate(() => navigator.clipboard.readText());
  assert.equal(pano, `${KOK}/`, 'panoya katılımcı linki kopyalanmalı');
  await y.getByRole('button', { name: 'Paylaş' }).tap();
  await y.waitForFunction(() => !!window.__paylasilan, null, { timeout: 5_000 });
  const paylasilan = await y.evaluate(() => window.__paylasilan);
  assert.equal(paylasilan.url, `${KOK}/`, 'paylaşılan link');
  assert.match(paylasilan.text || '', /CENGA/);
  await ekran(yon, '03-yonetici-panel');
  o.link = pano;
});

test('Hikaye 2: katılımcılar linkten farklı telefonlarla katılıp onay bekler; yönetici çift kaydı çıkarıp "Hepsini onayla" der; herkes "Onaylandın" görür', { skip: ATLA, timeout: 120_000 }, async () => {
  assert.ok(o.link, 'Hikaye 1 tamamlanmadı (katılımcı linki yok)');
  const y = o.yon.sayfa;

  o.kisiler = await Promise.all(KISILER.map((k) => katilimci(k, k.ad)));
  for (const k of o.kisiler) {
    await k.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
    await k.sayfa.getByText('Onay bekleniyor').waitFor({ timeout: 10_000 });
    await k.sayfa.getByText('Yönetici seni onaylayınca oy verebileceksin.', { exact: false }).waitFor();
    assert.match((await k.sayfa.locator('.sayi-kart').nth(1).innerText()).trim(), /^5\s*eser yarışacak$/, `${k.ad}: lobideki eser sayısı`);
    await tasmaYok(k.sayfa, `${k.ad} lobisi (${k.genislik}x${k.yukseklik})`);
  }
  await ekran(o.kisiler[1], '04-katilimci-onay-bekliyor');

  // Ayşe linki bir de başka bir tarayıcıda (ör. WhatsApp'ın uygulama içi tarayıcısı) açıp yeniden katılır.
  o.ikinci = await katilimci({ genislik: 390, yukseklik: 844 }, 'Ayşe');
  await o.ikinci.sayfa.getByText('Onay bekleniyor').waitFor({ timeout: 10_000 });

  // Yönetici panelde onay şeridini görür; isimlere bakmak için Katılımcılar ekranına geçer.
  await y.locator('.onay-serit').getByText('5 kişi onay bekliyor').waitFor({ timeout: 15_000 });
  await ekran(o.yon, '05-yonetici-onay-seridi');
  await y.locator('a[href="#/yonetim/katilimcilar"]').tap();
  await y.getByText('Onay bekleyenler (5)').waitFor({ timeout: 10_000 });
  assert.equal(await y.locator('.liste-satir .rozet', { hasText: 'Aynı isim' }).count(), 2, 'iki "Ayşe" kaydı "Aynı isim" ile işaretlenmeli');
  // Bekleyenler en eskiden yeniye sıralanır (yeni kayıt listenin sonunda): ikinci cihaz sondaki Ayşe'dir; onu çıkarır (iki adımlı onay).
  await y.getByRole('button', { name: 'Ayşe adlı katılımcıyı çıkar', exact: true }).last().tap();
  await y.getByRole('button', { name: 'Ayşe adlı katılımcıyı çıkar: onaylamak için tekrar dokun' }).tap();
  await y.getByText('Ayşe çıkarıldı.').waitFor({ timeout: 10_000 });
  await y.getByText('Onay bekleyenler (4)').waitFor({ timeout: 10_000 });
  await y.getByRole('button', { name: 'Hepsini onayla' }).tap();
  await y.getByText('4 kişi onaylandı.').waitFor({ timeout: 10_000 });
  await y.getByText('Onaylananlar (4)').waitFor({ timeout: 10_000 });
  await ekran(o.yon, '06-yonetici-katilimcilar');

  for (const k of o.kisiler) await k.sayfa.getByText('Onaylandın').waitFor({ timeout: 15_000 });
  await o.ikinci.sayfa.getByRole('heading', { name: 'Bu cihaz turnuvadan çıkarıldı' }).waitFor({ timeout: 15_000 });
  await ekran(o.kisiler[0], '07-katilimci-onaylandi');

  const kayitlar = await fsListe('participants');
  for (const k of o.kisiler) assert.equal(kayitlar.find((x) => x.id === k.uid)?.approved, true, `${k.ad} onaylı olmalı`);
  assert.equal(kayitlar.find((x) => x.id === o.ikinci.uid)?.approved, false, 'çıkarılan, Ayşe’nin ikinci cihazı olmalı');
  // Lobide 4 katılımcı görünür (çıkarılan sayılmaz).
  await o.kisiler[0].sayfa.locator('.sayi-kart').first().locator('.rakam', { hasText: /^4$/ }).waitFor({ timeout: 10_000 });
  for (const k of o.kisiler) assert.equal(sizintilar(await gozcuOku(k), null).length, 0, `${k.ad}: katılım/lobi ekranında boyayan adı görünmemeli`);
});

test('Hikaye 3: 5 eserlik turnuva (bay geçenlerle) — her eşleşmede iki eser, hiçbir katılımcı ekranında isim yok, geri sayım var, yönetici dokunmadan kendiliğinden ilerler', { skip: ATLA, timeout: 150_000 }, async (t) => {
  assert.equal(o.kisiler.length, 4, 'Hikaye 2 tamamlanmadı');
  const y = o.yon.sayfa;
  const notlar = [];

  // Yönetici panelden başlatır; başlatma ekranı turnuvayı özetler.
  await y.getByRole('link', { name: 'Geri' }).tap();
  await y.getByRole('link', { name: /Turnuvayı başlat/ }).tap();
  await y.getByText('eser yarışacak').waitFor({ timeout: 10_000 });
  const ozet = (await y.locator('.yon-govde').innerText()).replace(/\s+/g, ' ');
  assert.match(ozet, /5\s*eser yarışacak/);
  assert.match(ozet, /4\s*eşleşme/);
  assert.match(ozet, /3\s*tur/);
  assert.match(ozet, /1\. Tur\s*1 eşleşme · 3 eser bay geçer/);
  assert.match(ozet, /4 onaylı katılımcı/);
  await ekran(o.yon, '08-yonetici-baslat');
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).tap();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
  // Bundan sonra yönetici telefonuna dokunulmaz.

  const d0 = await durumBekle((d) => d.status === 'running' && !!d.bracket, 'turnuva başlamadı');
  const sira = macSirasi(d0);
  assert.equal(d0.bracket.bay, 3, '5 eser: 8’lik ağaçta 3 eser bay geçer');
  assert.equal(sira.length, 4, '5 eser → 4 eşleşme');
  assert.deepEqual(d0.bracket.turlar.map((x) => x.ad), ['1. Tur', 'Yarı Final', 'Final']);

  await Promise.all(o.kisiler.map((k) => k.sayfa.getByRole('heading', { name: '1. Tur' }).waitFor({ timeout: 10_000 })));
  await ekran(o.kisiler[0], '09-katilimci-tur-tanitimi');

  // Veri düzeyinde de isim yok: katılımcının okuyabildiği durum belgesinde ad geçmez, ad koleksiyonu okunamaz.
  const veri = await o.kisiler[0].sayfa.evaluate(async (id) => {
    const fb = await import('/js/firebase.js');
    const fs = await import('/vendor/firebase/firebase-firestore.js');
    const dene = async (fn) => {
      try {
        await fn();
        return 'okundu';
      } catch (e) {
        return e.code || String(e);
      }
    };
    const durum = await fs.getDocFromServer(fs.doc(fb.db, 'state', 'current'));
    return {
      durum: JSON.stringify(durum.data()),
      liste: await dene(() => fs.getDocsFromServer(fs.collection(fb.db, 'artists'))),
      tek: await dene(() => fs.getDocFromServer(fs.doc(fb.db, 'artists', id))),
    };
  }, o.eserler[0].id);
  for (const ad of BOYAYANLAR) assert.ok(!veri.durum.includes(ad), `turnuva sürerken durum belgesinde "${ad}" geçmemeli`);
  assert.equal(veri.liste, 'permission-denied', 'katılımcı boyayan adlarını listeleyememeli');
  assert.equal(veri.tek, 'permission-denied', 'katılımcı bir eserin boyayanını okuyamamalı');

  const baslangic = Date.now();
  for (const [i, idx] of sira.entries()) {
    await durumBekle((d) => d.runId === d0.runId && d.cur === idx && d.phase === 'voting', `${i + 1}. eşleşmenin oylaması kendiliğinden başlamadı`, 20_000);
    await Promise.all(o.kisiler.map((k, j) => (PLAN1[i][j] ? oyVer(k, PLAN1[i][j], notlar) : null)));
    if (i === 0) await ekran(o.kisiler[0], '10-katilimci-oy-verdi');
    await durumBekle(
      (d) => d.runId === d0.runId && (d.status === 'finished' || d.cur > idx || (d.cur === idx && d.phase === 'result')),
      `${i + 1}. eşleşmenin sonucu kendiliğinden gelmedi`,
      15_000,
    );
    if (i === 0) {
      // Burak sonuç ekranından ağaca bakar: isim yok, bay geçenler anlatılıyor; sıradaki oylamada kendiliğinden geri döner.
      const b = o.kisiler[1].sayfa;
      await b.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 5_000 });
      await b.getByRole('link', { name: 'Ağaç' }).tap();
      await b.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 5_000 });
      await b.getByText('5 eser · 4 eşleşme · 3 tur').waitFor({ timeout: 5_000 });
      assert.deepEqual(await b.getByRole('tab').allInnerTexts(), ['1. Tur', 'Yarı Final', 'Final']);
      await b.getByText('3 eser bu turu bay geçip doğrudan bir üst tura çıktı.').waitFor({ timeout: 5_000 });
      assert.equal(await b.locator('.mac-satir').count(), 1, '1. turda tek eşleşme');
      await ekran(o.kisiler[1], '11-katilimci-agac');
    }
    if (i === 2) await ekran(o.kisiler[0], '12-katilimci-sonuc-kura');
  }
  const durum = await durumBekle((d) => d.runId === d0.runId && d.status === 'finished', 'turnuva kendiliğinden bitmedi', 20_000);
  await Promise.all(o.kisiler.map((k) => k.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 10_000 })));
  await ekran(o.kisiler[2], '13-katilimci-kazanan-gizli');
  t.diagnostic(`1. turnuva ${Math.round((Date.now() - baslangic) / 1000)} sn sürdü (4 eşleşme, ?hizli)`);

  const gozcu = await Promise.all(o.kisiler.map(gozcuOku));
  o.t1 = { durum, sira, gozcu };
  const es = durum.bracket.eslesmeler;
  const kazananAd = eserAdi(durum.winner?.pid);
  const etiketler = sira.map((idx) => macEtiketi(durum, idx));
  const sorunlar = [...notlar];

  for (const [j, k] of o.kisiler.entries()) {
    const g = gozcu[j];
    for (const x of sizintilar(g, kazananAd)) sorunlar.push(`${k.ad}: "${x.ad}" adı ${x.ekran} ekranında göründü (${x.hash || '#/'})`);
    // Oylama ekranları yalnızca 4 gerçek eşleşme için açıldı; her birinde tam iki eser, doğru eserler.
    const gorulen = [...new Set(g.oylamalar.map((x) => x.mac))];
    if (JSON.stringify(gorulen) !== JSON.stringify(etiketler)) sorunlar.push(`${k.ad}: oylama ekranları ${JSON.stringify(gorulen)}; beklenen ${JSON.stringify(etiketler)}`);
    for (const [i, idx] of sira.entries()) {
      const m = es[idx];
      const anlik = g.oylamalar.filter((x) => x.mac === etiketler[i]);
      const dolu = anlik.filter((x) => x.a && x.b).at(-1);
      if (anlik.some((x) => x.karo !== 2)) sorunlar.push(`${k.ad}: ${etiketler[i]} ekranında ${anlik.map((x) => x.karo).join('/')} karo var (2 olmalı)`);
      if (!dolu) {
        if (PLAN1[i][j]) sorunlar.push(`${k.ad}: ${etiketler[i]} oylamasında iki eserin görseli birlikte görülmedi`);
        continue;
      }
      const [ga, gb] = [gorseldenEser(dolu.a), gorseldenEser(dolu.b)];
      if (ga !== m.a || gb !== m.b) sorunlar.push(`${k.ad}: ${etiketler[i]} ekranında A=${eserAdi(ga)} B=${eserAdi(gb)}; beklenen A=${eserAdi(m.a)} B=${eserAdi(m.b)}`);
      const sayac = sayacSorunu(g, etiketler[i], durum.voteMs / 1000);
      if (sayac) sorunlar.push(`${k.ad}: ${sayac}`);
    }
    // Burak "Yarı Final" tanıtımı sırasında ağaç ekranındaydı; onun için tanıtım sırası denetlenmez.
    const turlar = g.turlar.map((x) => x.baslik).filter((x, i, l) => x !== l[i - 1]);
    if (j !== 1 && JSON.stringify(turlar) !== JSON.stringify(['1. Tur', 'Yarı Final', 'Final'])) sorunlar.push(`${k.ad}: tur tanıtımları ${JSON.stringify(turlar)}`);
    if (!g.kazanan.length) sorunlar.push(`${k.ad}: kazanan ekranı görülmedi`);
  }
  assert.deepEqual(sorunlar, [], 'katılımcı ekranlarında hikâyeye aykırı durumlar');
});

test('Hikaye 4: oylar kazananı doğru belirler (sonuç ekranı, ağaç ve final); beraberlik kurayla belirlenir ve öyle yazılır', { skip: ATLA, timeout: 60_000 }, async () => {
  assert.ok(o.t1, 'Hikaye 3 tamamlanmadı (1. turnuva verisi yok)');
  const { durum, sira, gozcu } = o.t1;
  const es = durum.bracket.eslesmeler;
  const sorunlar = [];

  for (const [i, idx] of sira.entries()) {
    const m = es[idx];
    const etiket = macEtiketi(durum, idx);
    const [va, vb] = [say(PLAN1[i], 'a'), say(PLAN1[i], 'b')];
    if (m.va !== va || m.vb !== vb) sorunlar.push(`${etiket}: sayım A ${m.va} – B ${m.vb}; verilen oylar A ${va} – B ${vb}`);
    const beraber = va === vb;
    if (beraber) {
      if (m.tie !== true || !['a', 'b'].includes(m.w)) sorunlar.push(`${etiket}: 2–2 beraberlik kurayla belirlenmeli (tie=${m.tie}, w=${m.w})`);
    } else if (m.tie || m.w !== (va > vb ? 'a' : 'b')) sorunlar.push(`${etiket}: kazanan ${m.w} (kura=${m.tie}); beklenen ${va > vb ? 'a' : 'b'}`);
    if (m.n !== null && m.w && es[m.n][m.s] !== m[m.w]) sorunlar.push(`${etiket}: kazanan üst tura taşınmadı`);
    const [pa, pb] = yuzdeler(va, vb);
    for (const [j, k] of o.kisiler.entries()) {
      const s = gozcu[j].sonuclar.filter((x) => x.mac === etiket).at(-1);
      if (!s) {
        sorunlar.push(`${k.ad}: ${etiket} sonuç ekranı görülmedi`);
        continue;
      }
      if (s.harf !== m.w?.toUpperCase()) sorunlar.push(`${k.ad}: ${etiket} sonuç ekranı "${s.harf} kazandı" diyor; kazanan ${m.w?.toUpperCase()}`);
      if (s.oran !== `A yüzde ${pa}, B yüzde ${pb}`) sorunlar.push(`${k.ad}: ${etiket} oran "${s.oran}"; beklenen A %${pa} B %${pb}`);
      if (s.kazanan && gorseldenEser(s.kazanan) !== m[m.w]) sorunlar.push(`${k.ad}: ${etiket} sonuç ekranındaki büyük eser kazanan değil`);
      if (!s.elenen?.includes(oyMetni(PLAN1[i][j]))) sorunlar.push(`${k.ad}: ${etiket} "${s.elenen}"; beklenen "${oyMetni(PLAN1[i][j])}"`);
      if (s.kura !== beraber) sorunlar.push(`${k.ad}: ${etiket} sonuç ekranında kura açıklaması ${s.kura ? 'var' : 'yok'} (beraberlik: ${beraber})`);
    }
  }
  const final = es[es.length - 1];
  assert.equal(final.w, 'b', 'final 1–3 bitti: B kazanmalı');
  assert.equal(durum.winner?.pid, final.b, 'turnuvanın kazananı finalin B eseri olmalı');

  // Cemre kazanan ekranından turnuva ağacını açar: skorlar, kura etiketi, kazanan/elenen işaretleri ve eserler doğru.
  const c = o.kisiler[2].sayfa;
  await c.getByRole('link', { name: 'Turnuva ağacını gör' }).tap();
  await c.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 5_000 });
  for (const [r, tur] of durum.bracket.turlar.entries()) {
    await c.getByRole('tab', { name: tur.ad, exact: true }).tap();
    const maclar = es.map((m, idx) => ({ m, idx })).filter((x) => x.m.r === r + 1 && !x.m.bye);
    await c.waitForFunction((n) => document.querySelectorAll('.mac-satir .kucuk-eser img').length === n, maclar.length * 2, { timeout: 10_000 });
    const satirlar = await agacSatirlari(c);
    if (satirlar.length !== maclar.length) sorunlar.push(`ağaç ${tur.ad}: ${satirlar.length} satır; beklenen ${maclar.length}`);
    for (const [n, { m, idx }] of maclar.entries()) {
      const s = satirlar[n];
      if (!s) continue;
      const etiket = macEtiketi(durum, idx);
      const beklenen = `${m.va} – ${m.vb}${m.tie ? 'kura' : 'oy'}`;
      if (s.orta !== beklenen) sorunlar.push(`ağaç ${etiket}: "${s.orta}"; beklenen "${beklenen}"`);
      if (kucuktenEser(s.a.gorsel) !== m.a || kucuktenEser(s.b.gorsel) !== m.b) sorunlar.push(`ağaç ${etiket}: eserler yanlış`);
      const kazananSinif = m.w === 'a' ? s.a.sinif : s.b.sinif;
      const elenenSinif = m.w === 'a' ? s.b.sinif : s.a.sinif;
      if (!kazananSinif.includes(`kazanan-${m.w}`) || !elenenSinif.includes('elendi')) sorunlar.push(`ağaç ${etiket}: kazanan/elenen işaretli değil (${s.a.sinif} | ${s.b.sinif})`);
    }
    if (r === 0) await ekran(o.kisiler[2], '14-katilimci-agac-1tur');
    if (r === 1) await ekran(o.kisiler[2], '15-katilimci-agac-yarifinal');
  }
  await c.getByRole('link', { name: 'Geri' }).tap();
  await c.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 5_000 });
  assert.deepEqual(sorunlar, [], 'oylar ve ekranlar tutarsız');
});

test('Hikaye 5: sonunda herkes aynı kazanan eseri görür, boyayanın adı açılışla birlikte doğru çıkar; yönetici kazananı ve finalistleri adlarıyla görür', { skip: ATLA, timeout: 60_000 }, async () => {
  assert.ok(o.t1, 'Hikaye 3 tamamlanmadı (1. turnuva verisi yok)');
  const { durum } = o.t1;
  const es = durum.bracket.eslesmeler;
  const final = es[es.length - 1];
  const kazanan = o.eserler.find((e) => e.id === durum.winner?.pid);
  assert.ok(kazanan, 'kazanan eser bulunamadı');
  assert.equal(durum.winner.name, kazanan.ad, 'durum belgesindeki kazanan adı');
  const sorunlar = [];

  for (const k of o.kisiler) {
    await k.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 10_000 });
    const g = await gozcuOku(k);
    const ilk = g.kazanan[0];
    const acilis = g.kazanan.find((x) => x.isim);
    if (!ilk || ilk.isim) sorunlar.push(`${k.ad}: kazanan ekranı açılırken boyayanın adı hemen görünüyordu ("${ilk?.isim}")`);
    else if (!acilis) sorunlar.push(`${k.ad}: isim hiç açılmadı`);
    else if (acilis.t - ilk.t < 2500) sorunlar.push(`${k.ad}: isim ${acilis.t - ilk.t} ms sonra açıldı (bir açılış anı beklenir)`);
    const ad = (await k.sayfa.locator('.isim-kutusu .manset').innerText()).trim();
    if (ad !== kazanan.ad) sorunlar.push(`${k.ad}: açılan isim "${ad}"; beklenen "${kazanan.ad}"`);
    await k.sayfa.waitForFunction(() => document.querySelector('.kazanan-karo img')?.getAttribute('src'), null, { timeout: 10_000 });
    const gorsel = await k.sayfa.locator('.kazanan-karo img').getAttribute('src');
    if (anahtar(gorsel) !== kazanan.gorsel) sorunlar.push(`${k.ad}: kazanan ekranındaki eser kazanan eser değil (${eserAdi(gorseldenEser(anahtar(gorsel)))})`);
    // textContent: .etiket büyük harfle gösterilir (innerText büyük harf döndürür).
    const govde = (await k.sayfa.locator('main').textContent()).replace(/\s+/g, ' ');
    const kazandigi = es.filter((m) => !m.bye && m.w && m[m.w] === kazanan.id).length;
    if (!govde.includes(`${kazandigi} eşleşme kazandı · finalde %75 oy`)) sorunlar.push(`${k.ad}: istatistik satırı yanlış: "${govde}"`);
    if (!govde.includes('5 eser · 4 eşleşme')) sorunlar.push(`${k.ad}: "5 eser · 4 eşleşme" yazmıyor`);
  }
  await ekran(o.kisiler[0], '16-katilimci-kazanan-acildi');

  // Sonradan linke giren biri de (katılmamış olsa bile) kazananı ve açılışı görür.
  const yeni = await telefon(tarayici, { genislik: 360, yukseklik: 780 });
  try {
    await yeni.sayfa.goto(o.link);
    await yeni.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 15_000 });
    const once = (await yeni.sayfa.locator('.isim-kutusu').innerText()).trim();
    if (once) sorunlar.push(`sonradan gelen: isim açılıştan önce görünüyor ("${once}")`);
    await yeni.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 6_000 });
    const ad = (await yeni.sayfa.locator('.isim-kutusu .manset').innerText()).trim();
    if (ad !== kazanan.ad) sorunlar.push(`sonradan gelen: "${ad}"; beklenen "${kazanan.ad}"`);
  } finally {
    await yeni.ctx.close();
  }

  // Yönetici telefonu: bitti ekranı.
  const y = o.yon.sayfa;
  await y.getByText('Kazanan', { exact: true }).waitFor({ timeout: 10_000 });
  await ekran(o.yon, '17-yonetici-bitti');
  const kart = (await y.locator('.kart-gece').innerText()).replace(/\s+/g, ' ');
  if (!kart.includes(kazanan.ad)) sorunlar.push(`yönetici bitti ekranında kazananın adı yok: "${kart}"`);
  const ozet = await ozetSatirlari(y);
  const finalSatir = `Final ${eserAdi(final.a)} ${final.va} – ${final.vb} ${eserAdi(final.b)}`;
  if (!ozet.includes(finalSatir)) sorunlar.push(`yönetici özetinde final satırı yok: ${JSON.stringify(ozet)}; beklenen "${finalSatir}"`);
  const yariElenenler = es.filter((m) => m.r === durum.bracket.R - 1 && !m.bye).map((m) => eserAdi(m[m.w === 'a' ? 'b' : 'a']));
  const yariSatir = `Yarı final ${yariElenenler.join(' · ')}`;
  if (!ozet.includes(yariSatir)) sorunlar.push(`yönetici özetinde yarı final satırı yok: ${JSON.stringify(ozet)}; beklenen "${yariSatir}"`);
  const toplamOy = PLAN1.flat().filter(Boolean).length;
  if (!ozet.includes(`Katılım 4 kişi · 4 eşleşme · ${toplamOy} oy`)) sorunlar.push(`yönetici özetinde katılım satırı: ${JSON.stringify(ozet)}`);
  assert.deepEqual(sorunlar, [], 'kazanan açıklaması hikâyeye uymuyor');
});

test('Hikaye 9a: "Yeni turnuva için sıfırla" eserleri ve katılımcıları korur; katılımcılar yeniden katılmadan lobiye döner; 2. turnuva 10 sn oylamayla başlar', { skip: ATLA, timeout: 90_000 }, async () => {
  assert.ok(o.t1, 'Hikaye 3 tamamlanmadı');
  const y = o.yon.sayfa;
  await y.getByRole('button', { name: 'Yeni turnuva için sıfırla' }).tap();
  await y.getByRole('button', { name: 'Emin misin? Sonuçlar silinecek' }).tap();
  await y.getByText('Turnuva sıfırlandı.').waitFor({ timeout: 10_000 });
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 10_000 });

  const d = await durumBekle((x) => x.status === 'lobby', 'durum lobiye dönmedi', 10_000);
  assert.equal(d.bracket ?? null, null);
  assert.equal(d.winner ?? null, null);
  assert.equal((await fsListe('artists')).length, 5, 'eserler kalmalı');
  assert.equal((await fsListe('paintings')).length, 5, 'eser fotoğrafları kalmalı');
  const kayitlar = await fsListe('participants');
  for (const k of o.kisiler) assert.equal(kayitlar.find((x) => x.id === k.uid)?.approved, true, `${k.ad} onaylı kalmalı`);
  assert.equal(kayitlar.find((x) => x.id === o.ikinci.uid)?.approved, false, 'çıkarılan çıkarılmış kalmalı');
  await y.getByText(/^5 eser hazır · 4 eşleşme/).waitFor({ timeout: 10_000 });

  for (const k of o.kisiler) {
    await k.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 10_000 });
    await k.sayfa.getByText('Onaylandın').waitFor({ timeout: 10_000 });
  }
  await o.ikinci.sayfa.getByRole('heading', { name: 'Bu cihaz turnuvadan çıkarıldı' }).waitFor({ timeout: 10_000 });
  await ekran(o.kisiler[3], '18-katilimci-sifirlandi-lobi');
  for (const k of o.kisiler) await k.sayfa.evaluate(() => window.__gozcuSifirla());

  // Yönetici sayfayı her zamanki adresle açar (gerçek süreler: tanıtım 3, oylama 10, sonuç 4 sn) ve başlatır.
  await y.goto(`${KOK}/#/yonetim`);
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
  await y.getByRole('link', { name: /Turnuvayı başlat/ }).tap();
  await y.getByText('Oylama 10 sn').waitFor({ timeout: 10_000 });
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).tap();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
  const d2 = await durumBekle((x) => x.status === 'running' && !!x.bracket, '2. turnuva başlamadı', 10_000);
  assert.notEqual(d2.runId, o.t1.durum.runId, 'yeni turnuva yeni bir kimlikle başlamalı');
  assert.deepEqual([d2.introMs, d2.voteMs, d2.resultMs], [3000, 10000, 4000], 'gerçek süreler');
  assert.ok(d2.bracket.eslesmeler.every((m) => m.bye || (!m.w && m.va === 0 && m.vb === 0)), 'yeni ağaçta eski sonuç kalmamalı');
  o.t2 = { runId: d2.runId, sira: macSirasi(d2), durum: d2 };
  await Promise.all(o.kisiler.map((k) => k.sayfa.getByRole('heading', { name: '1. Tur' }).waitFor({ timeout: 10_000 })));
});

test('Hikaye 7: tek oy kuralı — katılımcı ikinci kez oy veremez, oyunu değiştiremez (arayüzden de, sayfadan doğrudan SDK ile de)', { skip: ATLA, timeout: 90_000 }, async () => {
  assert.ok(o.t2, 'Hikaye 9a tamamlanmadı (2. turnuva başlamadı)');
  const { runId, sira } = o.t2;
  const idx = sira[0];
  const [ayse, burak] = o.kisiler;
  const d = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'voting', '2. turnuvanın ilk oylaması başlamadı', 20_000);
  const key = d.matchKey;
  const sonrakiKey = `${runId}-${sira[1]}`;

  // Diğerleri plana göre oy verirken Ayşe hile dener.
  const digerleri = Promise.all(o.kisiler.slice(1).map((k, j) => oyVer(k, PLAN2[0][j + 1]))).then(
    () => null,
    (e) => e,
  );
  await oyVer(ayse, 'a');
  // Fikrini değiştirip B'ye dokunur, A'ya bir daha dokunur.
  await ayse.sayfa.locator('.karo.b').tap({ force: true });
  await ayse.sayfa.locator('.karo.a').tap({ force: true });
  await bekle(400);
  assert.ok(await ayse.sayfa.locator('.karo.b').isDisabled(), 'oy verdikten sonra B karosu kilitli olmalı');
  assert.equal(await ayse.sayfa.locator('.karo.a.secili').count(), 1, 'seçim A olarak kalmalı');
  await ekran(ayse, '19-katilimci-tek-oy');
  // Sayfayı yeniler: oy hatırlanır, yeniden oy verilemez.
  await ayse.sayfa.reload();
  await ayse.sayfa.locator('.karo.a.secili').waitFor({ timeout: 8_000 });
  await ayse.sayfa.getByText('Oyun alındı').waitFor({ timeout: 5_000 });
  assert.ok(await ayse.sayfa.locator('.karo.b').isDisabled(), 'yenileyince de B karosu kilitli olmalı');

  // Sayfadan doğrudan SDK ile: oyu değiştirmek, silmek, başkası adına ya da sıradaki eşleşmeye oy yazmak.
  const sdk = await ayse.sayfa.evaluate(
    async ({ key, sonrakiKey, baskasi }) => {
      const fb = await import('/js/firebase.js');
      const fs = await import('/vendor/firebase/firebase-firestore.js');
      const uid = fb.auth.currentUser.uid;
      const oy = (k, u, c) => fs.setDoc(fs.doc(fb.db, 'matches', k, 'votes', u), { choice: c, at: fs.serverTimestamp() });
      const dene = async (fn) => {
        try {
          await fn();
          return 'yazildi';
        } catch (e) {
          return e.code || String(e);
        }
      };
      return {
        degistir: await dene(() => oy(key, uid, 'b')),
        ayniOyTekrar: await dene(() => oy(key, uid, 'a')),
        sil: await dene(() => fs.deleteDoc(fs.doc(fb.db, 'matches', key, 'votes', uid))),
        baskasiAdina: await dene(() => oy(key, baskasi, 'a')),
        sonrakiEslesme: await dene(() => oy(sonrakiKey, uid, 'a')),
      };
    },
    { key, sonrakiKey, baskasi: burak.uid },
  );
  // Çıkarılan ikinci cihaz oylama sürerken oylama ekranını görmez; oy vermeyi ve kendini onaylamayı dener.
  const cikarildiBasligi = o.ikinci.sayfa.getByRole('heading', { name: 'Bu cihaz turnuvadan çıkarıldı' });
  await cikarildiBasligi.waitFor({ timeout: 5_000 });
  const ikinci = await o.ikinci.sayfa.evaluate(async (key) => {
    const fb = await import('/js/firebase.js');
    const fs = await import('/vendor/firebase/firebase-firestore.js');
    const uid = fb.auth.currentUser.uid;
    const dene = async (fn) => {
      try {
        await fn();
        return 'yazildi';
      } catch (e) {
        return e.code || String(e);
      }
    };
    return {
      oy: await dene(() => fs.setDoc(fs.doc(fb.db, 'matches', key, 'votes', uid), { choice: 'b', at: fs.serverTimestamp() })),
      kendiniOnayla: await dene(() => fs.updateDoc(fs.doc(fb.db, 'participants', uid), { approved: true })),
    };
  }, key);
  // Reddedilen yerel yazım geri alınınca yine "çıkarıldı" ekranı.
  await cikarildiBasligi.waitFor({ timeout: 5_000 });
  const digerHata = await digerleri;
  if (digerHata) throw digerHata;

  assert.deepEqual(sdk, { degistir: 'permission-denied', ayniOyTekrar: 'permission-denied', sil: 'permission-denied', baskasiAdina: 'permission-denied', sonrakiEslesme: 'permission-denied' }, 'sayfadan doğrudan yazma denemeleri reddedilmeli');
  assert.equal(ikinci.oy, 'permission-denied', 'çıkarılan cihaz oy verememeli');
  assert.equal(ikinci.kendiniOnayla, 'permission-denied', 'çıkarılan cihaz kendini onaylayamamalı');

  // Sonuç: Ayşe'nin oyu bir kez, A olarak sayıldı.
  const r = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'result', 'ilk eşleşmenin sonucu gelmedi', 20_000);
  const m = r.bracket.eslesmeler[idx];
  const oylar = await fsListe(`matches/${key}/votes`);
  assert.equal(oylar.find((x) => x.id === ayse.uid)?.choice, 'a', 'Ayşe’nin kayıtlı oyu A kalmalı');
  assert.equal(oylar.length, 4, 'eşleşmede 4 oy belgesi olmalı (kişi başı bir)');
  assert.ok(!oylar.some((x) => x.id === o.ikinci.uid), 'çıkarılan cihazın oyu olmamalı');
  assert.deepEqual([m.va, m.vb], [say(PLAN2[0], 'a'), say(PLAN2[0], 'b')], 'sayım');
  await ayse.sayfa.getByText('Senin oyun A’ya gitti.').waitFor({ timeout: 8_000 });
});

test('Hikaye 8: turnuva sürerken gelen kişi linkten katılır, yönetici canlı ekrandan onaylar, sıradaki eşleşmede oy verir ve oyu sayılır', { skip: ATLA, timeout: 90_000 }, async (t) => {
  assert.ok(o.t2, 'Hikaye 9a tamamlanmadı (2. turnuva başlamadı)');
  const { runId, sira } = o.t2;
  const y = o.yon.sayfa;
  const notlar = [];

  o.gec = await katilimci(GEC_GELEN, GEC_GELEN.ad);
  const gec = o.gec;
  // Katılınca turnuvanın o anki ekranına geçer (katılma formu kalmaz).
  await gec.sayfa.waitForFunction(() => ['oylama', 'sonuc'].some((c) => document.querySelector('#app > main')?.classList.contains(c)) || !!document.querySelector('.tur-baslik'), null, { timeout: 10_000 });
  await ekran(gec, '20-gec-gelen-katildi');

  // Yönetici canlı ekranda onay şeridini görür ve onaylar.
  const serit = y.locator('.onay-serit');
  await serit.getByText('1 kişi onay bekliyor').waitFor({ timeout: 10_000 });
  await ekran(o.yon, '21-yonetici-canli-onay');
  if (!(await serit.innerText()).includes(GEC_GELEN.ad)) notlar.push('Canlı ekrandaki onay şeridi kimin beklediğini göstermiyor (yalnızca sayı); yönetici kimi onayladığını bilmeden "Hepsini onayla" der.');
  await serit.getByRole('button', { name: 'Hepsini onayla' }).tap();
  await y.getByText('1 kişi onaylandı.').waitFor({ timeout: 10_000 });
  await serit.waitFor({ state: 'hidden', timeout: 10_000 });
  await y.locator('.kart-gece').getByText('/ 5').waitFor({ timeout: 10_000 });

  // Sıradaki eşleşme: Emre de oy verir; oyu sonucu belirler (onsuz 2–2 olurdu).
  const idx = sira[1];
  const d = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'voting', 'ikinci eşleşmenin oylaması başlamadı', 25_000);
  await Promise.all([...o.kisiler, gec].map((k, j) => (PLAN2[1][j] ? oyVer(k, PLAN2[1][j], notlar) : null)));
  await ekran(gec, '22-gec-gelen-oy-verdi');
  const r = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'result', 'ikinci eşleşmenin sonucu gelmedi', 20_000);
  const m = r.bracket.eslesmeler[idx];
  const oylar = await fsListe(`matches/${d.matchKey}/votes`);
  assert.equal(oylar.find((x) => x.id === gec.uid)?.choice, 'b', 'geç gelenin oyu kaydedilmeli');
  assert.deepEqual([m.va, m.vb], [2, 3], 'geç gelenin oyu sayıma girmeli (2–3)');
  assert.equal(m.w, 'b');
  await gec.sayfa.getByText('Senin oyun B’ye gitti.').waitFor({ timeout: 8_000 });
  for (const n of notlar) t.diagnostic(`UX: ${n}`);
});

test('Hikaye 6: yönetici oylama sırasında duraklatır — eşleşme yine biter, turnuva bekler, katılımcılara söylenir; "Devam et" ile sürer', { skip: ATLA, timeout: 120_000 }, async (t) => {
  assert.ok(o.t2 && o.gec, 'Hikaye 8 tamamlanmadı');
  const { runId, sira } = o.t2;
  const y = o.yon.sayfa;
  const herkes = [...o.kisiler, o.gec];
  const idx = sira[2];
  const d = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'voting', 'üçüncü eşleşmenin oylaması başlamadı', 25_000);

  // Üç kişi oy verir, yönetici "Duraklat"a dokunur, kalan iki kişi duraklatmadan sonra oy verir.
  await Promise.all(herkes.slice(0, 3).map((k, j) => oyVer(k, PLAN2[2][j])));
  await y.getByRole('button', { name: 'Duraklat' }).tap();
  await y.getByRole('button', { name: 'Devam et' }).waitFor({ timeout: 5_000 });
  await y.getByText('DURAKLATILDI', { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal((await durumOku()).paused, true);
  await ekran(o.yon, '23-yonetici-duraklatildi');
  await Promise.all(herkes.slice(3).map((k, j) => oyVer(k, PLAN2[2][j + 3])));

  // Eşleşme biter ve sonuç gösterilir (duraklatmadan sonra verilen oylar da sayılır).
  const r = await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'result', 'duraklatılan eşleşme bitmedi', 20_000);
  const m = r.bracket.eslesmeler[idx];
  assert.deepEqual([m.va, m.vb], [4, 1], 'duraklatılan eşleşmenin sayımı');
  for (const k of herkes) await k.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 5_000 });

  // Sonuç süresi bittikten sonra turnuva bekler; katılımcılara ara verildiği söylenir.
  const sonucBasi = zamanMs(r.phaseAt);
  await Promise.all(herkes.map((k) => k.sayfa.getByText('Kısa bir ara verildi.', { exact: false }).waitFor({ timeout: 15_000 })));
  await y.getByText('Duraklatıldı', { exact: true }).waitFor({ timeout: 5_000 });
  await bekle(Math.max(0, sonucBasi + r.resultMs + 6000 - Date.now()));
  const bekleyen = await durumOku();
  assert.deepEqual([bekleyen.cur, bekleyen.phase, bekleyen.paused], [idx, 'result', true], 'duraklatılmışken sıradaki eşleşmeye geçilmemeli');
  for (const k of herkes) assert.ok(await k.sayfa.getByText('Kısa bir ara verildi.', { exact: false }).isVisible(), `${k.ad}: ara mesajı görünmeli`);
  await ekran(o.kisiler[0], '24-katilimci-ara-verildi');

  // Devam et: sıradaki (final) tanıtımı gelir.
  const devam = Date.now();
  await y.getByRole('button', { name: 'Devam et' }).tap();
  await y.getByRole('button', { name: 'Duraklat' }).waitFor({ timeout: 5_000 });
  await durumBekle((x) => x.runId === runId && x.cur === sira[3] && x.phase === 'intro', 'devam edince final başlamadı', 15_000);
  await Promise.all(herkes.map((k) => k.sayfa.getByRole('heading', { name: 'Final', exact: true }).waitFor({ timeout: 10_000 })));

  // Devamdan sonra katılımcılara yanlış bir "yönetici bekleniyor" mesajı gösterildi mi? (Hikâyeyi bozmaz; not edilir.)
  for (const k of herkes) {
    const g = await gozcuOku(k);
    const yanlis = g.uyarilar.find((x) => x.t >= devam && x.uyari.includes('Yönetici telefonu bekleniyor'));
    if (yanlis) t.diagnostic(`UX: ${k.ad} "Devam et"ten sonra "${yanlis.uyari}" mesajını gördü (${yanlis.ekran} ekranı)`);
  }
  assert.ok(d.matchKey);
});

test('Hikaye 9b: 2. turnuva kendiliğinden ve doğru biter; geç gelen dahil herkes aynı kazananı ve adını görür; 10 sn geri sayım; isim sızmaz', { skip: ATLA, timeout: 90_000 }, async (t) => {
  assert.ok(o.t2 && o.gec, 'önceki hikâyeler tamamlanmadı');
  const { runId, sira } = o.t2;
  const y = o.yon.sayfa;
  const herkes = [...o.kisiler, o.gec];
  const idx = sira[3];
  await durumBekle((x) => x.runId === runId && x.cur === idx && x.phase === 'voting', 'finalin oylaması başlamadı', 20_000);
  await Promise.all(herkes.map((k, j) => (PLAN2[3][j] ? oyVer(k, PLAN2[3][j]) : null)));
  const durum = await durumBekle((x) => x.runId === runId && x.status === 'finished', '2. turnuva kendiliğinden bitmedi', 25_000);
  const es = durum.bracket.eslesmeler;
  const sorunlar = [];

  for (const [i, i2] of sira.entries()) {
    const m = es[i2];
    const [va, vb] = [say(PLAN2[i], 'a'), say(PLAN2[i], 'b')];
    if (m.va !== va || m.vb !== vb) sorunlar.push(`${macEtiketi(durum, i2)}: sayım ${m.va}–${m.vb}; verilen ${va}–${vb}`);
    const oylar = await fsListe(`matches/${runId}-${i2}/votes`);
    if (oylar.length !== va + vb) sorunlar.push(`${macEtiketi(durum, i2)}: ${oylar.length} oy belgesi; beklenen ${va + vb}`);
  }
  const final = es[es.length - 1];
  const kazanan = o.eserler.find((e) => e.id === durum.winner?.pid);
  assert.equal(final.w, 'b', 'final 2–3 bitti');
  assert.equal(kazanan?.id, final.b, 'kazanan finalin B eseri');
  assert.equal(durum.winner.name, kazanan.ad);

  for (const k of herkes) {
    await k.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 10_000 });
    await k.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 8_000 });
    const ad = (await k.sayfa.locator('.isim-kutusu .manset').innerText()).trim();
    if (ad !== kazanan.ad) sorunlar.push(`${k.ad}: açılan isim "${ad}"; beklenen "${kazanan.ad}"`);
    const gorsel = await k.sayfa.locator('.kazanan-karo img').getAttribute('src');
    if (anahtar(gorsel) !== kazanan.gorsel) sorunlar.push(`${k.ad}: kazanan ekranındaki eser farklı`);
    const g = await gozcuOku(k);
    for (const x of sizintilar(g, kazanan.ad)) sorunlar.push(`${k.ad}: "${x.ad}" adı ${x.ekran} ekranında göründü`);
  }
  await ekran(o.gec, '25-gec-gelen-kazanan');

  // Gerçek sürelerde oylama 10 sn: geri sayım 10'dan başlar ve ~10 sn'de sıfırlanır (Burak'ın telefonunda, dört eşleşme).
  const gb = await gozcuOku(o.kisiler[1]);
  for (const i2 of sira) {
    const s = sayacSorunu(gb, macEtiketi(durum, i2), 10);
    if (s) sorunlar.push(`Burak: ${s}`);
  }
  // Tur tanıtımı 3 sn'lik geri sayımla başlamalı (sahibin isteğinde yok; hikâyeyi bozmaz, not edilir).
  for (const x of gb.turlar) {
    if (Number(x.yildiz) > 3) t.diagnostic(`UX: "${x.baslik}" tanıtımı 3 sn sürdüğü halde geri sayım "${x.yildiz}" ile başladı (saat farkı ölçüm hatası, üst sınır yok)`);
  }

  await y.getByText('Kazanan', { exact: true }).waitFor({ timeout: 10_000 });
  const kart = (await y.locator('.kart-gece').innerText()).replace(/\s+/g, ' ');
  if (!kart.includes(kazanan.ad)) sorunlar.push('yönetici bitti ekranında kazananın adı yok');
  const ozet = await ozetSatirlari(y);
  if (!ozet.includes(`Katılım 5 kişi · 4 eşleşme · ${PLAN2.flat().filter(Boolean).length} oy`)) sorunlar.push(`yönetici özetinde katılım: ${JSON.stringify(ozet)}`);

  for (const k of [o.yon, ...herkes]) {
    const hatalar = k.hatalar.filter((h) => h.startsWith('pageerror'));
    if (hatalar.length) sorunlar.push(`${k.ad || 'yönetici'}: yakalanmamış hata: ${hatalar.join(' | ')}`);
    const konsol = k.hatalar.filter((h) => !h.startsWith('pageerror') && !/permission|izin|Failed to load resource/i.test(h));
    if (konsol.length) t.diagnostic(`${k.ad || 'yönetici'} konsol hataları: ${konsol.slice(0, 3).join(' | ')}`);
  }
  assert.deepEqual(sorunlar, [], '2. turnuva hikâyeye uymuyor');
});

test('Hikaye 10: yönetici canlı ekrandan turnuvayı iptal eder — herkes onaylı haliyle lobiye döner, eserler kalır, yarıda kalan oylama sonuç üretmez', { skip: ATLA, timeout: 60_000 }, async () => {
  assert.ok(o.t2 && o.gec, 'önceki hikâyeler tamamlanmadı');
  const y = o.yon.sayfa;
  const herkes = [...o.kisiler, o.gec];
  await y.getByRole('button', { name: 'Yeni turnuva için sıfırla' }).tap();
  await y.getByRole('button', { name: 'Emin misin? Sonuçlar silinecek' }).tap();
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 10_000 });
  await y.getByRole('link', { name: /Turnuvayı başlat/ }).tap();
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).tap();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
  const d = await durumBekle((x) => x.status === 'running' && x.phase === 'voting', '3. turnuvanın ilk oylaması başlamadı', 15_000);
  await oyVer(o.kisiler[0], 'a');

  // Oylama sürerken iptal (iki adımlı onay).
  await y.getByRole('button', { name: 'Turnuvayı iptal et' }).tap();
  await y.getByRole('button', { name: 'Emin misin? Turnuva silinecek' }).tap();
  await y.getByText('Turnuva iptal edildi.').waitFor({ timeout: 10_000 });
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 10_000 });
  const l = await durumBekle((x) => x.status === 'lobby', 'iptalden sonra durum lobiye dönmedi', 10_000);
  assert.equal(l.bracket ?? null, null);
  assert.equal(l.runId ?? null, null);
  for (const k of herkes) {
    await k.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 10_000 });
    await k.sayfa.getByText('Onaylandın').waitFor({ timeout: 5_000 });
  }
  // Yönetici telefonu artık turnuvayı ilerletmez: iptal edilen eşleşme kapanıp sonuç yazmaz.
  await bekle(d.voteMs + 3000 - (Date.now() - zamanMs(d.phaseAt)));
  const sonra = await durumOku();
  assert.equal(sonra.status, 'lobby', 'iptal edilen turnuva kendiliğinden geri gelmemeli');
  await y.getByText(/^5 eser hazır · 4 eşleşme/).waitFor({ timeout: 5_000 });
});
