// Güvenlik denetimi (tur 2): uçtan uca (Auth + Firestore + Hosting emülatörleri + Playwright).
// Gerçek uygulama kodu, gerçek Firebase SDK'sı ve gerçek firestore.rules ile çalışır.
// Testler DOĞRU/GÜVENLİ davranışı ister: açık varken ilgili test başarısız olur.
// "[BULGU]" ile başlayan testler bu turda bulunan açıkları gösterir; diğerleri doğrulanan güvenlik özellikleridir.
//
// Çalıştırma (kilitle):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only auth,firestore,hosting \
//     "node --test --test-concurrency=1 tests/e2e/guvenlik2.test.js"
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, collection, updateDoc, serverTimestamp, setLogLevel } from 'firebase/firestore';
import { playwrightYukle, KOK, AUTH, FIRESTORE, PROJE, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, telefon, bekle } from './helpers.js';
import { baslangicDurumu } from '../../public/js/bracket.js';

setLogLevel('silent');

const pw = playwrightYukle();
const atla = { skip: !pw && 'Playwright kurulu değil' };
let tarayici;
let env;

// 1x1 geçerli JPEG.
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: PROJE, firestore: { host, port: Number(port) } });
  if (pw) tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
  await env?.cleanup();
});

// ───────── Yardımcılar ─────────

const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;

async function yonetimle(fn) {
  let sonuc;
  await env.withSecurityRulesDisabled(async (ctx) => {
    sonuc = await fn(ctx.firestore());
  });
  return sonuc;
}

const durumOku = () => yonetimle(async (db) => (await getDoc(doc(db, 'state', 'current'))).data());

async function durumBekle(kosul, sure = 30_000) {
  const son = Date.now() + sure;
  for (;;) {
    const d = await durumOku();
    if (kosul(d)) return d;
    if (Date.now() > son) throw new Error(`durum beklenen hale gelmedi: ${JSON.stringify({ status: d?.status, phase: d?.phase, cur: d?.cur })}`);
    await bekle(150);
  }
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

/** Saldırganın betiği: genel API anahtarıyla anonim hesap (tarayıcı gerekmez). */
async function anonimHesap() {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-anahtar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) throw new Error(`anonim hesap açılamadı: ${JSON.stringify(j)}`);
  return { uid: j.localId, jeton: j.idToken };
}

/** Firestore REST ile yalnızca oluşturma; zaman alanı sunucu saatiyle (kurallar bunu ister). */
async function olustur(jeton, yol, alanlar, zamanAlani) {
  const r = await fetch(`${BELGELER}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jeton}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: `projects/${PROJE}/databases/(default)/documents/${yol}`, fields: alanlar },
          updateTransforms: [{ fieldPath: zamanAlani, setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  return r.ok;
}

/** Anonim hesap açıp verilen adla katılır (istemci temizliği atlanır). */
async function katilRest(ad) {
  const h = await anonimHesap();
  const kabul = await olustur(h.jeton, `participants/${h.uid}`, { name: { stringValue: ad } }, 'joinedAt');
  return { ...h, ad, kabul };
}

async function yoneticiGir(t, rota = '#/yonetim') {
  await t.sayfa.goto(`${KOK}/?hizli${rota}`);
  await t.sayfa.getByLabel('E-posta').waitFor({ timeout: 15_000 });
  await t.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await t.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await t.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
  await t.sayfa.locator('#eposta').waitFor({ state: 'detached', timeout: 20_000 });
}

async function katilimcilariOku() {
  return yonetimle(async (db) => (await getDocs(collection(db, 'participants'))).docs.map((d) => ({ id: d.id, ...d.data() })));
}

// ═════════════════════════ Oy sayımı bütünlüğü ═════════════════════════

test(
  '[BULGU] yönetici telefonu sayım anında çevrimdışıysa sonuç, sunucudaki oylar yerine boş önbellekten (0–0, kura) yazılmamalı',
  { ...atla, timeout: 120_000 },
  async () => {
    // host.js oySayilari(), getDocs() ile sayar. Firestore SDK'sı kendini çevrimdışı sayarken getDocs() hata vermez,
    // yerel önbellekten döner. Yönetici telefonu oyları hiç dinlemediği için önbellek boştur: { va: 0, vb: 0 }.
    // Ardından sonucYaz() işlemi (transaction) bağlantı gelir gelmez sunucuya ulaşır ve 0–0 "eşitlik, kura ile"
    // sonucunu yazar. Salondaki Wi-Fi'nin sayım anında birkaç saniye gitmesi yeterli; hiçbir uyarı çıkmaz.
    await emulatorleriTemizle();
    await yoneticiHesabiAc();
    await eserleriTohumla(['e1', 'e2']);
    const kisiler = [];
    for (const ad of ['Ayşe', 'Burak']) {
      const k = await katilRest(ad);
      assert.ok(k.kabul);
      await katilimciOnayla(k.uid);
      kisiler.push(k);
    }
    const y = await telefon(tarayici);
    try {
      await yoneticiGir(y);
      await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 30_000 });
      // Adımları elle sıralamak için döngüyü durdur; durum dinleyicisini izle.
      await y.sayfa.evaluate(async () => {
        (await import('/js/host.js')).hostDurdur();
        const f = await import('/js/firebase.js');
        window.__faz = null;
        f.onSnapshot(f.doc(f.db, 'state', 'current'), (s) => {
          window.__faz = s.get('phase');
        });
      });
      const sure = { introMs: 1500, voteMs: 3000, resultMs: 60_000 };
      const yeni = baslangicDurumu(['e1', 'e2'], 'runC', sure, () => 0.5);
      await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { ...yeni, phase: 'voting', joinOpen: true, paintingCount: 2, phaseAt: serverTimestamp() }));
      // İki onaylı katılımcı da B'ye oy verir (kurallar kabul eder).
      for (const k of kisiler) {
        assert.ok(await olustur(k.jeton, `matches/${yeni.matchKey}/votes/${k.uid}`, { choice: { stringValue: 'b' } }, 'at'), 'oy reddedildi');
      }
      // Süre (+1 sn tolerans) dolunca oylama kapanır (normalde host yapar); yönetici telefonu "closing" görür.
      await bekle(sure.voteMs + 1500);
      await yonetimle((db) => updateDoc(doc(db, 'state', 'current'), { phase: 'closing' }));
      for (let i = 0; i < 100 && (await y.sayfa.evaluate(() => window.__faz)) !== 'closing'; i++) await bekle(100);
      assert.equal(await y.sayfa.evaluate(() => window.__faz), 'closing');

      const sorunlar = [];
      // 1) Kök neden: çevrimdışıyken sayım hata vermeden boş önbellekten döner.
      await y.ctx.setOffline(true);
      const cevrimdisi = await y.sayfa.evaluate(async (key) => {
        const host = await import('/js/host.js');
        try {
          return await Promise.race([host.oySayilari(key, null), new Promise((r) => setTimeout(() => r('zaman-asimi'), 15_000))]);
        } catch (e) {
          return `hata: ${e?.code || e?.message}`;
        }
      }, yeni.matchKey);
      if (cevrimdisi && typeof cevrimdisi === 'object' && !(cevrimdisi.va === 0 && cevrimdisi.vb === 2)) {
        sorunlar.push(`çevrimdışı sayım hata vermedi, yanlış sonuç döndü: ${JSON.stringify(cevrimdisi)} (sunucuda A 0 – B 2)`);
      }

      // 2) Gerçek akış: host döngüsü çevrimdışıyken sayar; 1,5 sn sonra bağlantı (işlem/RPC yolu) geri gelir,
      //    canlı dinleme akışı ise birkaç saniye daha toparlanamaz (Wi-Fi bağlı ama akış kopuk).
      await y.sayfa.evaluate(async () => (await import('/js/host.js')).hostBaslat());
      await bekle(1500);
      await y.ctx.route(/google\.firestore\.v1\.Firestore\/Listen\/channel/, (r) => r.abort());
      await y.ctx.setOffline(false);
      const son = await durumBekle((d) => d.phase === 'result', 30_000);
      const m = son.bracket.eslesmeler[son.cur];
      if (!(m.va === 0 && m.vb === 2 && m.w === 'b' && !m.tie)) {
        sorunlar.push(`sunucuda 2 geçerli B oyu varken yazılan sonuç: A ${m.va} – B ${m.vb}, kazanan ${m.w}${m.tie ? ' (eşitlik, kura)' : ''}`);
      }
      assert.deepEqual(sorunlar, [], `GÜVENLİK AÇIĞI (oy bütünlüğü): ${sorunlar.join(' | ')}`);
    } finally {
      await y.ctx.close().catch(() => {});
    }
  },
);

// ═════════════════════════ Onay (sahte hesaplara karşı tek savunma) ═════════════════════════

test(
  '[BULGU] canlı yönetim ekranındaki "Hepsini onayla", adı ekranda hiç gösterilmeyen kişileri (sahte hesaplar) onaylamamalı',
  { ...atla, timeout: 120_000 },
  async () => {
    // Kişi başı tek oy, yöneticinin katılımcıları tek tek tanıyıp onaylamasına dayanıyor. Ancak panel, başlatma ve
    // CANLI ekrandaki onay şeridi yalnızca "N kişi onay bekliyor · Hepsini onayla" gösterir; adlar görünmez ve
    // düğme, dokunma anındaki TÜM bekleyenleri onaylar. Turnuva sürerken geç gelen birini içeri almak isteyen
    // yönetici tek dokunuşla, salondaki bir saldırganın betikle açtığı sahte hesapları da onaylar: sonraki her
    // eşleşmede saldırgan sahte hesap sayısı kadar fazladan oy kullanır.
    await emulatorleriTemizle();
    await yoneticiHesabiAc();
    await eserleriTohumla(['e1', 'e2']);
    for (const ad of ['Ayşe Kaya', 'Burak Demir']) {
      const k = await katilRest(ad);
      await katilimciOnayla(k.uid);
    }
    // Turnuva sürüyor (tanıtımda duraklatılmış: ekran sabit kalsın).
    const yeni = baslangicDurumu(['e1', 'e2'], 'runO', { introMs: 1500, voteMs: 5000, resultMs: 2000 }, () => 0.5);
    await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { ...yeni, paused: true, joinOpen: true, paintingCount: 2, phaseAt: serverTimestamp() }));

    const y = await telefon(tarayici);
    try {
      await yoneticiGir(y);
      await y.sayfa.getByText('Turnuvayı bu telefon ilerletiyor').waitFor({ timeout: 30_000 });
      // Bir geç gelen + saldırganın 5 sahte hesabı (salondakilere benzeyen adlarla).
      const gelenler = [];
      for (const ad of ['Geç Gelen Cem', 'Elif Şahin', 'Mert Aydın', 'Zeynep Ak', 'Can Öz', 'Deniz Er']) gelenler.push(await katilRest(ad));
      assert.ok(gelenler.every((g) => g.kabul));
      const serit = y.sayfa.locator('.onay-serit');
      await serit.getByText('6 kişi onay bekliyor').waitFor({ timeout: 15_000 });
      const ekrandaki = await y.sayfa.evaluate(() => document.body.innerText);
      await serit.getByRole('button', { name: /Hepsini onayla/ }).click();
      let onaylanan = [];
      for (let i = 0; i < 60; i++) {
        onaylanan = (await katilimcilariOku()).filter((k) => k.approved === true && gelenler.some((g) => g.uid === k.id));
        if (onaylanan.length === gelenler.length) break;
        await bekle(150);
      }
      const gorulmeden = onaylanan.map((k) => k.name).filter((ad) => !ekrandaki.includes(ad));
      assert.deepEqual(
        gorulmeden,
        [],
        `GÜVENLİK AÇIĞI: canlı ekranda adı hiç görünmeyen ${gorulmeden.length} kişi tek dokunuşla oy hakkı aldı: ${gorulmeden.join(', ')}`,
      );
    } finally {
      await y.ctx.close().catch(() => {});
    }
  },
);

test(
  '[BULGU] görünmez/Unicode boşluklu kopya ad, yöneticinin "Aynı isim" uyarısını atlatmamalı',
  { ...atla, timeout: 120_000 },
  async () => {
    // İstemci adı temizliyor (adTemizle), kurallar temizlemiyor. Saldırgan REST ile, onaylı "Ayşe Kaya"
    // ile ekranda birebir aynı görünen kopya kayıtlar açar; yönetici listesinde "Aynı isim" rozeti çıkmaz.
    await emulatorleriTemizle();
    await yoneticiHesabiAc();
    await eserleriTohumla(['e1', 'e2']);
    const asil = await katilRest('Ayşe Kaya');
    await katilimciOnayla(asil.uid);
    const kopyalar = [];
    for (const [ad, neden] of [
      ['ayşe kaya', 'küçük harf (kontrol: yakalanmalı)'],
      ['Ayşe Kaya', 'bölünmez boşluk'],
      ['Ayşe Kayaㅤ', 'sonda Hangul dolgu'],
      ['Ayşe Kaya ', 'sonda bölünmez boşluk'],
    ]) {
      kopyalar.push({ ...(await katilRest(ad)), neden });
    }
    const y = await telefon(tarayici);
    try {
      await yoneticiGir(y, '#/yonetim/katilimcilar');
      const kabulSayisi = kopyalar.filter((k) => k.kabul).length;
      await y.sayfa.getByText(kabulSayisi ? `Onay bekleyenler (${kabulSayisi})` : 'Onaylananlar (1)').waitFor({ timeout: 30_000 });
      const satirlar = await y.sayfa.evaluate(() =>
        [...document.querySelectorAll('.liste-satir')].map((s) => ({
          ad: s.querySelector('.ad > span')?.textContent ?? '',
          uyari: !!s.querySelector('.rozet-uyari'),
        })),
      );
      const sorunlar = [];
      for (const k of kopyalar) {
        if (!k.kabul) continue; // sunucu reddettiyse güvenli
        const satir = satirlar.find((s) => s.ad === k.ad);
        if (!satir) sorunlar.push(`${k.neden}: satır bulunamadı`);
        else if (!satir.uyari) sorunlar.push(`${k.neden} ${JSON.stringify(k.ad)}: "Aynı isim" uyarısı yok`);
      }
      assert.deepEqual(sorunlar, [], `GÜVENLİK AÇIĞI: kopya kayıtlar işaretlenmedi: ${sorunlar.join(' | ')}`);
    } finally {
      await y.ctx.close().catch(() => {});
    }
  },
);

// ═════════════════════════ Doğrulanan özellikler (geçmesi beklenir) ═════════════════════════

test('Hosting yalnızca public/ klasörünü sunar; kurallar, yapılandırma, testler indirilemez; saat.txt önbelleğe alınmaz', async () => {
  for (const yol of [
    '/firestore.rules',
    '/firebase.json',
    '/.firebaserc',
    '/package.json',
    '/README.md',
    '/firestore-debug.log',
    '/tests/e2e/helpers.js',
    '/scripts/vendor-firebase.mjs',
    '/node_modules/firebase/package.json',
    '/public/index.html',
  ]) {
    const r = await fetch(`${KOK}${yol}`);
    const govde = await r.text();
    assert.ok(!govde.includes('adminUid') && !govde.includes('"devDependencies"'), `${yol} sunuldu (${r.status})`);
    assert.notEqual(r.status, 200, `${yol} sunuldu`);
  }
  const s = await fetch(`${KOK}/saat.txt?t=${Date.now()}`, { method: 'HEAD' });
  assert.equal(s.status, 200);
  assert.match(s.headers.get('cache-control') || '', /no-store/);
  assert.ok(Number.isFinite(Date.parse(s.headers.get('date') || '')), 'Date başlığı yok');
  assert.ok((s.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));
});

test('katılımcı tarayıcısında host döngüsü çalıştırılsa da turnuva ilerletilemez (yetki yalnızca kurallarda)', { ...atla, timeout: 90_000 }, async () => {
  // Saldırgan katılımcı, geliştirici araçlarından host.js'i kendi telefonunda başlatır ve oylamayı erken
  // kapatmaya / sonucu yazmaya çalışır. Kurallar her adımı reddetmeli; durum değişmemeli.
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  await eserleriTohumla(['e1', 'e2']);
  const yeni = baslangicDurumu(['e1', 'e2'], 'runH', { introMs: 1500, voteMs: 60_000, resultMs: 2000 }, () => 0.5);
  await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { ...yeni, phase: 'voting', joinOpen: true, paintingCount: 2, phaseAt: serverTimestamp() }));
  const k = await telefon(tarayici);
  try {
    await k.sayfa.goto(`${KOK}/?hizli`);
    await k.sayfa.getByLabel('Adın').fill('Saldırgan');
    await k.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
    await k.sayfa.getByLabel('Adın').waitFor({ state: 'detached', timeout: 20_000 });
    const sonuc = await k.sayfa.evaluate(async () => {
      const f = await import('/js/firebase.js');
      const host = await import('/js/host.js');
      const dene = async (fn) => {
        try {
          await fn();
          return 'izin verildi';
        } catch (e) {
          return e.code;
        }
      };
      // Saatini ileri alıp host döngüsünü çalıştır; ayrıca doğrudan kapanış ve sonuç yazımı dene.
      host.hostOnaylilar(() => new Set());
      host.hostDurum({ ...(await f.getDoc(f.doc(f.db, 'state', 'current'))).data(), phaseAt: { toMillis: () => 0 } }, false);
      host.hostBaslat();
      await new Promise((r) => setTimeout(r, 2500));
      host.hostDurdur();
      const ref = f.doc(f.db, 'state', 'current');
      return {
        kapat: await dene(() => f.updateDoc(ref, { phase: 'closing' })),
        sonuc: await dene(() => f.updateDoc(ref, { phase: 'result', 'winner.name': 'Saldırgan' })),
        hata: host.hostHatasi()?.mesaj || null,
      };
    });
    assert.equal(sonuc.kapat, 'permission-denied');
    assert.equal(sonuc.sonuc, 'permission-denied');
    const d = await durumOku();
    assert.equal(d.phase, 'voting');
    assert.equal(d.matchKey, yeni.matchKey);
  } finally {
    await k.ctx.close().catch(() => {});
  }
});
