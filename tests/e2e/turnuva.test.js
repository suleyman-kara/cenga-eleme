// Uçtan uca: yönetici eser ekler, katılımcılar katılır, turnuva baştan sona oynanır.
// Çalıştırma: npm run test:e2e  (Firebase emülatörleri ve Playwright gerekir)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { playwrightYukle, KOK, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, telefon, ornekFoto } from './helpers.js';

const pw = playwrightYukle();
let tarayici;

before(async () => {
  if (!pw) return;
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
});

const BILINEN = [/Failed to load resource/i];
const temizHatalar = (liste) => liste.filter((h) => !BILINEN.some((r) => r.test(h)));

test('tam turnuva akışı: 3 eser, 3 katılımcı', { skip: !pw && 'Playwright kurulu değil', timeout: 180_000 }, async () => {
  const yon = await telefon(tarayici);
  const y = yon.sayfa;

  // Güvenlik başlıkları (Hosting emülatörü firebase.json'daki başlıkları uygular)
  const yanit = await y.goto(`${KOK}/?hizli#/yonetim`);
  assert.match(yanit.headers()['content-security-policy'] || '', /default-src 'self'/);

  // Yönetici girişi
  await y.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await y.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await y.getByRole('button', { name: 'Giriş yap' }).click();
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });

  // 3 eser ekle (galeriden seç)
  await y.getByRole('link', { name: /Fotoğraf çek, eser ekle/ }).click();
  const eserler = [
    ['#2f4be0', 'A1', 'Zeynep K.'],
    ['#d2432a', 'B2', 'Mehmet A.'],
    ['#1fa597', 'C3', 'Can D.'],
  ];
  for (const [renk, yazi, ad] of eserler) {
    const foto = await ornekFoto(y, renk, yazi);
    await y.locator('input[type=file]:not([capture])').setInputFiles({ name: `${yazi}.jpg`, mimeType: 'image/jpeg', buffer: foto });
    await y.getByLabel('Boyayanın adı').fill(ad);
    await y.getByRole('button', { name: /Kaydet, sıradakini çek/ }).click();
    await y.getByText(`Kaydedildi: ${ad}`).waitFor({ timeout: 15_000 });
  }
  await y.goto(`${KOK}/?hizli#/yonetim/eserler`);
  await y.locator('.eser-kart', { hasText: 'Can D.' }).waitFor();
  assert.equal(await y.locator('.eser-kart').count(), 3);

  // Katılımcılar
  const kisiler = [];
  for (const ad of ['Ayşe', 'Burak', 'Cem']) {
    const t = await telefon(tarayici);
    await t.sayfa.goto(`${KOK}/?hizli`);
    await t.sayfa.getByLabel('Adın').fill(ad);
    await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
    await t.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 15_000 });
    await t.sayfa.getByText('Onay bekleniyor').waitFor();
    kisiler.push(t);
  }
  // Katılımcılar boyayan adlarını göremez
  for (const t of kisiler) assert.equal(await t.sayfa.getByText('Zeynep K.').count(), 0);

  // Yönetici bekleyenleri onaylar (onaysız kişi oy veremez)
  await y.goto(`${KOK}/?hizli#/yonetim/katilimcilar`);
  await y.getByText('Onay bekleyenler (3)').waitFor({ timeout: 15_000 });
  await y.getByRole('button', { name: 'Hepsini onayla' }).click();
  await y.getByText('3 kişi onaylandı.').waitFor({ timeout: 15_000 });
  await y.getByText('Onaylananlar (3)').waitFor();
  for (const t of kisiler) await t.sayfa.getByText('Onaylandın').waitFor({ timeout: 15_000 });

  // Başlat
  await y.goto(`${KOK}/?hizli#/yonetim/baslat`);
  await y.getByRole('button', { name: 'Turnuvayı başlat' }).click();
  await y.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 15_000 });

  // 3 eser → 2 eşleşme. Her eşleşmede Ayşe ve Burak A'ya, Cem B'ye oy verir.
  for (let mac = 0; mac < 2; mac++) {
    for (const [i, t] of kisiler.entries()) {
      const taraf = i < 2 ? 'A' : 'B';
      const buton = t.sayfa.locator(`button[aria-label="${taraf} eserine oy ver"]:not([disabled])`);
      await buton.waitFor({ timeout: 30_000 });
      await buton.click();
      await t.sayfa.getByText('Oyun alındı').waitFor({ timeout: 10_000 });
    }
    for (const t of kisiler) {
      await t.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 20_000 });
    }
    const oran = await kisiler[0].sayfa.locator('.oran').getAttribute('aria-label');
    assert.equal(oran, 'A yüzde 67, B yüzde 33');
    assert.match(await kisiler[0].sayfa.locator('.elenen').innerText(), /Senin oyun A’ya gitti/);
  }

  // Kazanan: önce gizli, 3 sn sonra isim açılır
  for (const t of kisiler) {
    await t.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 30_000 });
  }
  const kazananAdi = (await kisiler[0].sayfa.locator('.isim-kutusu').innerText({ timeout: 10_000 })).trim();
  await kisiler[0].sayfa.locator('.isim-kutusu .manset').waitFor({ timeout: 10_000 });
  const ad = (await kisiler[0].sayfa.locator('.isim-kutusu .manset').innerText()).trim();
  assert.ok(['Zeynep K.', 'Mehmet A.', 'Can D.'].includes(ad), `kazanan adı: ${ad} (${kazananAdi})`);

  // Yönetici ekranı bitti
  await y.getByText('Kazanan', { exact: true }).waitFor({ timeout: 15_000 });
  await y.locator('.kart-gece', { hasText: ad }).waitFor();

  // Tek oy kuralı: aynı kişi aynı eşleşmeye ikinci kez oy veremez (doğrudan istemciden deneme)
  // Turnuva bitti: oy yazımı reddedilmeli.
  const sonuc = await kisiler[0].sayfa.evaluate(async () => {
    const { db, doc, setDoc, serverTimestamp, auth } = await import('/js/firebase.js');
    try {
      await setDoc(doc(db, 'matches', 'herhangi-0', 'votes', auth.currentUser.uid), { choice: 'a', at: serverTimestamp() });
      return 'yazildi';
    } catch (e) {
      return e.code;
    }
  });
  assert.equal(sonuc, 'permission-denied');

  for (const t of [yon, ...kisiler]) {
    assert.deepEqual(temizHatalar(t.hatalar), [], 'tarayıcı konsolunda beklenmeyen hata');
    await t.ctx.close();
  }
});
