// Mantık denetimi: uçtan uca (emülatör + Playwright).
// Çalıştırma: firebase emulators:exec --project demo-cenga --only auth,firestore,hosting "node --test --test-concurrency=1 tests/e2e/mantik.test.js"
//
// Veri, kuralları atlayan test ortamıyla (rules-unit-testing) doğrudan tohumlanır; uygulama kodu ve
// firestore.rules gerçek haliyle çalışır. Başarısız olan testler bir hatayı gösterir: test DOĞRU davranışı bekler.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, deleteDoc, collection, serverTimestamp } from 'firebase/firestore';
import { playwrightYukle, KOK, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, telefon, bekle } from './helpers.js';
import { baslangicDurumu, kapanisDurumu, ilerlemeDurumu } from '../../public/js/bracket.js';

const pw = playwrightYukle();
let tarayici;
let env;

// 1x1 geçerli JPEG (tarayıcıda decode edilebilir).
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const HIZLI = { introMs: 1500, voteMs: 5000, resultMs: 2000 };

before(async () => {
  if (!pw) return;
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-cenga', firestore: { host, port: Number(port) } });
  tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
  await env?.cleanup();
});

const atla = { skip: !pw && 'Playwright kurulu değil' };

async function yonetimle(fn) {
  let sonuc;
  await env.withSecurityRulesDisabled(async (ctx) => {
    sonuc = await fn(ctx.firestore());
  });
  return sonuc;
}

async function sifirdan() {
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
}

async function eserleriTohumla(ids) {
  await yonetimle(async (db) => {
    for (const id of ids) {
      await setDoc(doc(db, 'paintings', id), { image: JPEG });
      await setDoc(doc(db, 'thumbs', id), { thumb: JPEG });
      await setDoc(doc(db, 'artists', id), { name: `Boyayan ${id}`, createdAt: serverTimestamp() });
    }
    await setDoc(doc(db, 'state', 'current'), { status: 'lobby', joinOpen: true, paintingCount: ids.length, paused: false });
  });
}

const durumOku = () => yonetimle(async (db) => (await getDoc(doc(db, 'state', 'current'))).data());

async function durumBekle(kosul, sure = 30_000) {
  const son = Date.now() + sure;
  for (;;) {
    const d = await durumOku();
    if (kosul(d)) return d;
    if (Date.now() > son) throw new Error(`durum beklenen hale gelmedi: ${JSON.stringify({ status: d?.status, phase: d?.phase, cur: d?.cur })}`);
    await bekle(100);
  }
}

/** Bracket ile çalışan bir durumu doğrudan yazar (rastgelelik sabit: kura hep aynı). */
async function turnuvaYaz(ids, runId, ekstra = {}, sureler = HIZLI) {
  const yeni = baslangicDurumu(ids, runId, sureler, () => 0.5);
  await yonetimle((db) =>
    setDoc(doc(db, 'state', 'current'), { ...yeni, joinOpen: true, paintingCount: ids.length, phaseAt: serverTimestamp(), ...ekstra }),
  );
  return yeni;
}

async function oturumHazir(t) {
  for (let i = 0; i < 150; i++) {
    if (await t.sayfa.evaluate(async () => !!(await import('/js/firebase.js')).auth?.currentUser).catch(() => false)) return;
    await bekle(100);
  }
}

async function yoneticiGir(t, rota = '#/yonetim') {
  await t.sayfa.goto(`${KOK}/?hizli${rota}`);
  await t.sayfa.getByLabel('E-posta').waitFor({ timeout: 15_000 });
  // Yönetim rotasında anonim oturum açılmaz; giriş formu hemen kullanılabilir.
  await t.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await t.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await t.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
  await t.sayfa.locator('#eposta').waitFor({ state: 'detached', timeout: 20_000 });
}

async function katil(t, ad) {
  await t.sayfa.goto(`${KOK}/?hizli`);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await t.sayfa.getByLabel('Adın').waitFor({ state: 'detached', timeout: 15_000 });
  const uid = await t.sayfa.evaluate(async () => (await import('/js/firebase.js')).auth.currentUser.uid);
  // Yönetici onayı (yalnızca onaylılar oy verebilir).
  await katilimciOnayla(uid);
  return uid;
}

const oyButonu = (t, harf) => t.sayfa.locator(`button[aria-label="${harf} eserine oy ver"]:not([disabled])`);

async function kapatHepsi(...liste) {
  for (const x of liste) await x?.ctx.close().catch(() => {});
}

// ───────────────────────── Doğrulanan davranışlar (geçmesi beklenir) ─────────────────────────

test(
  'iki yönetici cihazı, çift dokunuşla başlatma, geç katılan, sayfa yenileme: turnuva doğru biter',
  { ...atla, timeout: 240_000 },
  async () => {
    await sifirdan();
    const ids = ['p1', 'p2', 'p3', 'p4'];
    await eserleriTohumla(ids);
    const y1 = await telefon(tarayici);
    const y2 = await telefon(tarayici);
    const k1 = await telefon(tarayici);
    const k2 = await telefon(tarayici);
    const k3 = await telefon(tarayici);
    const ziyaretci = await telefon(tarayici);
    try {
      await yoneticiGir(y1);
      await yoneticiGir(y2);
      await y1.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
      await y2.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
      await katil(k1, 'Ayşe');
      await katil(k2, 'Burak');

      await y1.sayfa.goto(`${KOK}/?hizli#/yonetim/baslat`);
      const basla = y1.sayfa.getByRole('button', { name: 'Turnuvayı başlat' });
      await basla.waitFor();
      await basla.dblclick();
      await y1.sayfa.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });
      const d0 = await durumOku();
      assert.equal(d0.status, 'running');

      const beklenenOy = [];
      for (let mac = 0; mac < 3; mac++) {
        const oyVerenler = mac === 0 ? [k1, k2] : [k1, k2, k3];
        for (const [i, t] of oyVerenler.entries()) {
          const b = oyButonu(t, i === 2 ? 'B' : 'A');
          await b.waitFor({ timeout: 30_000 });
          await b.click();
          await t.sayfa.getByText('Oyun alındı').waitFor({ timeout: 10_000 });
        }
        beklenenOy.push(oyVerenler.length);
        if (mac === 0) {
          // Oy verdikten sonra sayfayı yenileyen katılımcı oyunun alındığını görmeli (ya da sonuçta "Senin oyun").
          await k1.sayfa.reload();
          await k1.sayfa.getByText(/Oyun alındı|Senin oyun A’ya gitti/).first().waitFor({ timeout: 15_000 });
          // İlk eşleşme sürerken yeni biri katılır; sonraki eşleşmelerde oy verir.
          await katil(k3, 'Cem');
        }
        await k1.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
      }

      const son = await durumBekle((d) => d.status === 'finished', 30_000);
      const es = son.bracket.eslesmeler;
      const oynanan = es.map((m, i) => [m, i]).filter(([m]) => !m.bye);
      assert.equal(oynanan.length, 3);
      for (const [j, [m, idx]] of oynanan.entries()) {
        const n = await yonetimle(async (db) => (await getDocs(collection(db, 'matches', `${son.runId}-${idx}`, 'votes'))).size);
        assert.equal(m.va + m.vb, n, `eşleşme ${idx}: sayılan oy = verilen oy`);
        assert.equal(n, beklenenOy[j], `eşleşme ${idx}: beklenen oy sayısı`);
      }
      const final = es[es.length - 1];
      assert.equal(son.winner.pid, final[final.w]);
      assert.equal(son.winner.name, `Boyayan ${son.winner.pid}`);

      for (const t of [k1, k2, k3]) {
        await t.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 20_000 });
        await t.sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 10_000 });
        assert.equal((await t.sayfa.locator('.isim-kutusu .manset').innerText()).trim(), son.winner.name);
        assert.match(await t.sayfa.locator('main').textContent(), /4 eser · 3 eşleşme/);
      }
      // Katılmamış ziyaretçi de kazananı görür.
      await ziyaretci.sayfa.goto(`${KOK}/?hizli`);
      await ziyaretci.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 20_000 });
      for (const y of [y1, y2]) await y.sayfa.locator('.kart-gece', { hasText: son.winner.name }).waitFor({ timeout: 15_000 });
      // Yönetici özetinde katılım satırı: 3 kişi · 3 eşleşme · 8 oy (2 + 3 + 3).
      await y1.sayfa.getByText('3 kişi · 3 eşleşme · 8 oy').waitFor({ timeout: 10_000 });
    } finally {
      await kapatHepsi(y1, y2, k1, k2, k3, ziyaretci);
    }
  },
);

test('katılım kapalıyken yeni gelen katılamaz; katılmış kişi sayfayı yenileyince lobiye döner', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k1 = await telefon(tarayici);
  const k2 = await telefon(tarayici);
  try {
    await katil(k1, 'Ayşe');
    await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { joinOpen: false }, { merge: true }));
    await k2.sayfa.goto(`${KOK}/?hizli`);
    await k2.sayfa.getByText('Yeni katılım şu an kapalı.', { exact: false }).waitFor({ timeout: 15_000 });
    assert.equal(await k2.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).isDisabled(), true);
    await k1.sayfa.reload();
    await k1.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
  } finally {
    await kapatHepsi(k1, k2);
  }
});

// ───────────────────────── Bulgular (hata varken başarısız olur) ─────────────────────────

test('saat eşitleme: ilk saat istekleri 4 sn takılsa da (zayıf ağ) ölçülen fark 1 sn toleransı aşmamalı', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k = await telefon(tarayici);
  try {
    // Saat, /saat.txt yanıtlarının Date başlığından ölçülür. İlk iki istek 4 sn gecikiyor.
    let n = 0;
    await k.ctx.route(/\/saat\.txt/, async (r) => {
      if (n++ < 2) await bekle(4000);
      await r.continue();
    });
    await k.sayfa.goto(`${KOK}/?hizli`);
    await k.sayfa.getByLabel('Adın').waitFor({ timeout: 15_000 });
    const son = Date.now() + 30_000;
    while (!(await k.sayfa.evaluate(async () => (await import('/js/clock.js')).saatOlculduMu()))) {
      if (Date.now() > son) throw new Error('saat ölçülemedi');
      await bekle(200);
    }
    // Tarayıcı, emülatör ve test aynı makinede: gerçek saat farkı ~0 ms.
    const fark = await k.sayfa.evaluate(async () => (await import('/js/clock.js')).saatFarki());
    assert.ok(Math.abs(fark) < 1000, `ölçülen saat farkı ${Math.round(fark)} ms (gerçek ~0 ms)`);
  } finally {
    await kapatHepsi(k);
  }
});

test('yönetici saati ~3,5 sn ileri ölçülmüşse oylama, katılımcıların ekranında süre varken kapanmamalı', { ...atla, timeout: 90_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y = await telefon(tarayici);
  const k1 = await telefon(tarayici);
  const k2 = await telefon(tarayici);
  try {
    // Önceki testte gösterilen ölçüm hatasının eşdeğeri: eşitlemeden SONRA yönetici telefonunun Date.now'ı kaydırılır.
    await y.ctx.addInitScript(() => {
      const gercek = Date.now.bind(Date);
      let kayma = 0;
      Date.now = () => gercek() + kayma;
      window.__saatKaydir = (ms) => {
        kayma = ms;
      };
    });
    await yoneticiGir(y);
    await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
    await bekle(1500); // saat eşitlemesi biter
    await katil(k1, 'Ayşe');
    await katil(k2, 'Burak');
    await y.sayfa.evaluate(() => window.__saatKaydir(3500));
    const sure = { introMs: 1500, voteMs: 6000, resultMs: 3000 };
    await turnuvaYaz(['p1', 'p2'], 'runB', {}, sure);
    const oy = await durumBekle((d) => d.phase === 'voting', 20_000);
    const T = oy.phaseAt.toMillis();
    await oyButonu(k1, 'A').waitFor({ timeout: 10_000 });
    await oyButonu(k1, 'A').click();
    // İkinci katılımcı, kendi (doğru) saatine göre 0,7 sn kala dokunur.
    await bekle(T + sure.voteMs - 700 - Date.now());
    const kalanSn = await k2.sayfa.locator('.yildiz b').first().innerText().catch(() => '?');
    const acik = (await oyButonu(k2, 'B').count()) > 0;
    if (acik) await oyButonu(k2, 'B').click();
    const sonuc = await durumBekle((d) => d.phase === 'result' || d.status === 'finished', 20_000);
    const kapanis = sonuc.phaseAt.toMillis() - T;
    const m = sonuc.bracket.eslesmeler[0];
    assert.ok(
      acik && m.va + m.vb === 2 && kapanis >= sure.voteMs + 1000,
      `oylama başladıktan ${kapanis} ms sonra kapandı (süre ${sure.voteMs} ms + 1000 ms tolerans); ` +
        `0,7 sn kala ikinci katılımcının oy butonu ${acik ? 'açıktı' : 'yoktu'} (ekran: "${kalanSn}"); sayılan oy ${m.va + m.vb}/2`,
    );
  } finally {
    await kapatHepsi(y, k1, k2);
  }
});

test('yönetici sayfası Firestore bağlantısı yokken açılırsa, bağlantı gelince yönetici tanınmalı ve turnuva ilerlemeli', { ...atla, timeout: 90_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y = await telefon(tarayici);
  try {
    await yoneticiGir(y);
    await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
    // Telefon kısa bir süre Firestore'a ulaşamazken sayfa yenilenir (ör. etkinlikte zayıf Wi-Fi).
    let engel = true;
    await y.ctx.route(/127\.0\.0\.1:8080|localhost:8080/, (r) => (engel ? r.abort() : r.continue()));
    await y.sayfa.reload();
    const ekran = await Promise.race([
      y.sayfa.getByText('Bu hesap yönetici değil').waitFor({ timeout: 25_000 }).then(() => 'yetkisiz'),
      y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 25_000 }).then(() => 'panel'),
    ]).catch(() => 'yukleniyor');
    engel = false;
    await bekle(8000);
    // Bağlantı geri geldi; turnuva başlatılmış olsun (ör. ikinci cihazdan). Host bu telefonda çalışmalı.
    await turnuvaYaz(['p1', 'p2'], 'runC');
    await bekle(6000);
    const d = await durumOku();
    const panelVar = (await y.sayfa.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').count()) > 0;
    const yetkisizVar = (await y.sayfa.getByText('Bu hesap yönetici değil').count()) > 0;
    assert.ok(
      !yetkisizVar && panelVar && d.phase !== 'intro',
      `bağlantı kesikken ekran: ${ekran}; bağlantı geldikten 14 sn sonra: ` +
        `${yetkisizVar ? '"Bu hesap yönetici değil"' : panelVar ? 'canlı yönetim' : 'başka ekran'}, turnuva fazı: ${d.phase}`,
    );
  } finally {
    await kapatHepsi(y);
  }
});

test('bir eserin görseli ilk denemede gelmezse, görsel sonra erişilebilir olunca katılımcı oy verebilmeli', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k = await telefon(tarayici);
  try {
    const uid = await katil(k, 'Ayşe');
    // Görsel o an okunamıyor (burada belge geçici olarak yok; gerçekte ağ hatası/çevrimdışı okuma aynı yola düşer).
    const yedek = await yonetimle(async (db) => (await getDoc(doc(db, 'paintings', 'p2'))).data());
    await yonetimle((db) => deleteDoc(doc(db, 'paintings', 'p2')));
    const yeni = await turnuvaYaz(['p1', 'p2'], 'runD', { phase: 'voting', voteMs: 40_000 });
    await k.sayfa.locator('button[aria-label="A eserine oy ver"]').waitFor({ timeout: 15_000 });
    await bekle(2000);
    await yonetimle((db) => setDoc(doc(db, 'paintings', 'p2'), yedek));
    await bekle(3000);
    await k.sayfa.locator('button[aria-label="A eserine oy ver"]').click();
    await bekle(3000);
    const oy = await yonetimle(async (db) => (await getDoc(doc(db, 'matches', yeni.matchKey, 'votes', uid))).exists());
    const toast = await k.sayfa.locator('.bildirim').allInnerTexts();
    assert.ok(oy, `oy kaydedilmedi; ekrandaki uyarı: ${JSON.stringify(toast)}`);
  } finally {
    await kapatHepsi(k);
  }
});

test('ağaç ekranındaki katılımcı, oylama başlayınca oylamaya yönlendirilmeli', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2', 'p3']);
  const k = await telefon(tarayici);
  try {
    await katil(k, 'Ayşe');
    await k.sayfa.evaluate(() => {
      location.hash = '#/agac';
    });
    await k.sayfa.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 10_000 });
    await turnuvaYaz(['p1', 'p2', 'p3'], 'runE', { phase: 'voting', voteMs: 10_000 });
    await bekle(3000);
    const butonlar = await k.sayfa.locator('button[aria-label$="eserine oy ver"]').count();
    assert.ok(butonlar > 0, '10 sn\'lik oylama sürerken katılımcı hâlâ ağaç ekranında; oy verme ekranı gelmedi');
  } finally {
    await kapatHepsi(k);
  }
});

test('"Yeni turnuva için sıfırla": ekran metni doğru söyler; eski oylar yeni turnuvaya karışmaz', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y = await telefon(tarayici);
  try {
    const bas = baslangicDurumu(['p1', 'p2'], 'runF', HIZLI, () => 0.5);
    const kap = { ...bas, ...kapanisDurumu({ ...bas, phase: 'voting' }, 1, 0) };
    const bit = ilerlemeDurumu(kap);
    await yonetimle(async (db) => {
      await setDoc(doc(db, 'participants', 'u1'), { name: 'Ayşe', joinedAt: serverTimestamp() });
      await setDoc(doc(db, 'matches', 'runF-0', 'votes', 'u1'), { choice: 'a', at: serverTimestamp() });
      await setDoc(doc(db, 'state', 'current'), {
        ...kap,
        status: 'finished',
        phase: null,
        cur: null,
        matchKey: null,
        winner: { pid: bit.winnerPid, name: `Boyayan ${bit.winnerPid}` },
        phaseAt: serverTimestamp(),
        joinOpen: true,
        paintingCount: 2,
      });
    });
    await yoneticiGir(y);
    await y.sayfa.getByText('Eserler ve katılımcılar kalır; ağaç ve sonuçlar sıfırlanır.').waitFor({ timeout: 20_000 });
    const sifirla = y.sayfa.getByRole('button', { name: /Yeni turnuva için sıfırla/ });
    await sifirla.click();
    await y.sayfa.getByRole('button', { name: /Emin misin/ }).click();
    await y.sayfa.getByText('Turnuva sıfırlandı.').waitFor({ timeout: 10_000 });
    const d = await durumOku();
    assert.equal(d.status, 'lobby');
    assert.equal(d.runId, null);
    assert.equal(d.bracket, null);
    // Eski oy belgesi eski runId'nin anahtarı altında kalır; yeni turnuva yeni runId ile başlayacağı için okunmaz.
    const yeni = baslangicDurumu(['p1', 'p2'], 'runG', HIZLI, () => 0.5);
    assert.notEqual(yeni.matchKey, 'runF-0');
  } finally {
    await kapatHepsi(y);
  }
});

test('yönetici, otomatik anonim giriş bitmeden giriş yaparsa yönetici oturumu korunmalı', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y = await telefon(tarayici);
  try {
    // Yavaş ağ: uygulamanın açılışta başlattığı anonim giriş isteği 2,5 sn sürüyor.
    await y.ctx.route(/accounts:signUp/, async (r) => {
      await bekle(2500);
      await r.continue();
    });
    await y.sayfa.goto(`${KOK}/?hizli#/yonetim`);
    await y.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
    await y.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
    await y.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
    await bekle(6000);
    const oturum = await y.sayfa.evaluate(async () => {
      const u = (await import('/js/firebase.js')).auth.currentUser;
      return { anonim: u?.isAnonymous, eposta: u?.email || null };
    });
    const panel = (await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).count()) > 0;
    assert.ok(panel && !oturum.anonim, `giriş yapıldıktan sonra oturum: ${JSON.stringify(oturum)}, panel görünüyor mu: ${panel}`);
  } finally {
    await kapatHepsi(y);
  }
});

test('oylar kapanıştan ÖNCE sayılıyor: kurallarca kabul edilen (yolda kalmış) oy sonuca girmeli', { ...atla, timeout: 90_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y = await telefon(tarayici);
  const k1 = await telefon(tarayici);
  const k2 = await telefon(tarayici);
  try {
    await y.ctx.addInitScript(() => {
      const gercek = Date.now.bind(Date);
      let kayma = 0;
      Date.now = () => gercek() + kayma;
      window.__saatKaydir = (ms) => {
        kayma = ms;
      };
    });
    await yoneticiGir(y);
    await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });
    await bekle(1500);
    await katil(k1, 'Ayşe');
    await katil(k2, 'Burak');
    // Yönetici telefonu: saat farkı ~1,9 sn ileri ölçülmüş (bkz. saat eşitleme testi) ve mobil ağda
    // işlem (commit) isteği ~1,5 sn sürüyor.
    await y.sayfa.evaluate(() => window.__saatKaydir(1900));
    await y.ctx.route(/documents:commit/, async (r) => {
      await bekle(1500);
      await r.continue().catch(() => {});
    });
    const sure = { introMs: 1500, voteMs: 5000, resultMs: 3000 };
    const yeni = await turnuvaYaz(['p1', 'p2'], 'runK', { phase: 'voting' }, sure);
    const T = (await durumOku()).phaseAt.toMillis();
    const oyYaz = (t, secim) =>
      t.sayfa.evaluate(async (secim) => {
        const { db, doc, getDoc, setDoc, serverTimestamp, auth } = await import('/js/firebase.js');
        const key = (await getDoc(doc(db, 'state', 'current'))).get('matchKey');
        try {
          await setDoc(doc(db, 'matches', key, 'votes', auth.currentUser.uid), { choice: secim, at: serverTimestamp() });
          return 'kabul';
        } catch (e) {
          return e.code;
        }
      }, secim);
    await bekle(T + 1000 - Date.now());
    assert.equal(await oyYaz(k1, 'b'), 'kabul');
    // Son anda dokunulan ve sunucuya süre bitiminden 0,7 sn sonra ulaşan oy (kurallar +1 sn tolerans tanır).
    await bekle(T + sure.voteMs + 700 - Date.now());
    const gec = await oyYaz(k2, 'a');
    const sonuc = await durumBekle((d) => d.phase === 'result', 20_000);
    const m = sonuc.bracket.eslesmeler[0];
    const belgeler = await yonetimle(async (db) => (await getDocs(collection(db, 'matches', yeni.matchKey, 'votes'))).size);
    assert.ok(
      m.va + m.vb === belgeler,
      `kurallar ${belgeler} oyu kabul etti (geç oy: ${gec}), sonuçta ${m.va + m.vb} oy var: A ${m.va} – B ${m.vb}`,
    );
  } finally {
    await kapatHepsi(y, k1, k2);
  }
});
