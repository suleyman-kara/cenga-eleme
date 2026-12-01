// Güvenlik denetimi: uçtan uca (Auth + Firestore + Hosting emülatörleri).
// Gerçek jetonlarla (emülatörün verdiği) saldırı senaryoları ve tarayıcıda XSS / başlık kontrolleri.
// "[BULGU]" ile başlayan testler denetimde bulunan açıkları gösterir; açık giderilince geçmeleri gerekir.
//
// Çalıştırma (kilitle):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only auth,firestore,hosting \
//     "node --test --test-concurrency=1 tests/e2e/guvenlik.test.js"
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, setDoc, getDocs, collection, setLogLevel } from 'firebase/firestore';
import { playwrightYukle, KOK, AUTH, FIRESTORE, PROJE, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, telefon } from './helpers.js';

setLogLevel('silent');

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

// ───────── Yardımcılar ─────────

const BELGELER = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents`;

/** Node'da ayrı bir Firebase istemcisi (saldırganın betiği gibi). */
function istemci() {
  const app = initializeApp(
    { apiKey: 'demo-anahtar', projectId: PROJE, authDomain: `${PROJE}.firebaseapp.com`, appId: '1:000000000000:web:0000000000000000' },
    `guvenlik-${uygulamalar.length}`,
  );
  uygulamalar.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, AUTH, { disableWarnings: true });
  const db = getFirestore(app);
  const [host, port] = FIRESTORE.replace('http://', '').split(':');
  connectFirestoreEmulator(db, host, Number(port));
  return { auth, db };
}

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

/** Kurallar devre dışı (emülatör "owner" jetonu) kurulum yazımı. */
async function sahipYaz(yol, veri) {
  const r = await fetch(`${BELGELER}/${yol}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' },
    body: JSON.stringify({ fields: alanlar(veri) }),
  });
  if (!r.ok) throw new Error(`kurulum yazılamadı: ${yol} ${await r.text()}`);
}

/** Genel API anahtarıyla anonim hesap: tarayıcı gerekmez. */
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

/** Firestore REST ile yalnızca oluşturma (zaman alanı sunucu saatiyle). */
async function olustur(jeton, yol, veri, zamanAlani) {
  const r = await fetch(`${BELGELER}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jeton}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      writes: [
        {
          update: { name: `projects/${PROJE}/databases/(default)/documents/${yol}`, fields: alanlar(veri) },
          updateTransforms: [{ fieldPath: zamanAlani, setToServerValue: 'REQUEST_TIME' }],
          currentDocument: { exists: false },
        },
      ],
    }),
  });
  return r.ok;
}

async function oylamaDurumu() {
  await sahipYaz('state/current', {
    status: 'running',
    phase: 'voting',
    matchKey: 'run1-0',
    runId: 'run1',
    cur: 0,
    voteMs: 120000,
    introMs: 3000,
    resultMs: 4000,
    paused: false,
    joinOpen: true,
    phaseAt: new Date(),
  });
}

// ═════════════════════════ Yönetici ele geçirme ═════════════════════════

test('[BULGU] yönetici e-postası kayıtlı değilken istemciden kayıt olan saldırgan yönetici olamaz', async () => {
  await emulatorleriTemizle();
  await sahipYaz('artists/e1', { name: 'Elif Y.', createdAt: new Date() });
  const { auth, db } = istemci();
  // Uygulamada kayıt ekranı yok ama genel API anahtarıyla kayıt her zaman açık (E-posta/Şifre sağlayıcısı açıksa).
  const k = await createUserWithEmailAndPassword(auth, ADMIN_EPOSTA, 'saldirgan-sifre');
  const t = await k.user.getIdTokenResult();
  assert.equal(t.signInProvider, 'password');
  assert.equal(t.claims.email, ADMIN_EPOSTA);
  assert.equal(t.claims.email_verified, false, 'saldırgan e-postayı doğrulamadı');

  const sonuc = {};
  try {
    await setDoc(doc(db, 'state', 'current'), { status: 'finished', winner: { pid: 'e1', name: 'Saldırgan' } });
    sonuc.durum = 'yazdı';
  } catch (e) {
    sonuc.durum = e.code;
  }
  try {
    const q = await getDocs(collection(db, 'artists'));
    sonuc.boyayanlar = q.docs.map((d) => d.get('name')).join(', ');
  } catch (e) {
    sonuc.boyayanlar = e.code;
  }
  assert.deepEqual(
    sonuc,
    { durum: 'permission-denied', boyayanlar: 'permission-denied' },
    `GÜVENLİK AÇIĞI: doğrulanmamış e-postayla kayıt olan hesap yönetici oldu: ${JSON.stringify(sonuc)}`,
  );
});

test('yönetici hesabı açıkken aynı e-postayla (büyük harfle de) ikinci hesap açılamaz', async () => {
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  for (const eposta of [ADMIN_EPOSTA, ADMIN_EPOSTA.toUpperCase()]) {
    const { auth } = istemci();
    await assert.rejects(createUserWithEmailAndPassword(auth, eposta, 'saldirgan-sifre'), (e) => e.code === 'auth/email-already-in-use');
  }
});

// ═════════════════════════ Oy çoğaltma (gerçek jetonlarla) ═════════════════════════

test('[BULGU] tek saldırgan genel API anahtarıyla 25 anonim hesap açıp 25 oy kullanamaz', async () => {
  await emulatorleriTemizle();
  await oylamaDurumu();
  // İki gerçek katılımcı (yönetici onaylamış) A'ya oy verir.
  for (const ad of ['Ayşe', 'Burak']) {
    const h = await anonimHesap();
    assert.ok(await olustur(h.jeton, `participants/${h.uid}`, { name: ad }, 'joinedAt'));
    assert.equal(await olustur(h.jeton, `matches/run1-0/votes/${h.uid}`, { choice: 'a' }, 'at'), false, 'onaysız katılımcı oy verdi');
    await katilimciOnayla(h.uid);
    assert.ok(await olustur(h.jeton, `matches/run1-0/votes/${h.uid}`, { choice: 'a' }, 'at'));
  }
  // Saldırgan: tarayıcısız bir betikle 25 hesap, 25 katılım, 25 B oyu.
  const SAHTE = 25;
  let kabul = 0;
  const t0 = Date.now();
  for (let i = 0; i < SAHTE; i++) {
    const h = await anonimHesap();
    const katildi = await olustur(h.jeton, `participants/${h.uid}`, { name: ['Deniz', 'Ece', 'Ali', 'Selin', 'Mert'][i % 5] }, 'joinedAt');
    if (katildi && (await olustur(h.jeton, `matches/run1-0/votes/${h.uid}`, { choice: 'b' }, 'at'))) kabul++;
  }
  const sure = Date.now() - t0;
  assert.ok(
    kabul < SAHTE,
    `GÜVENLİK AÇIĞI: tek saldırgan ${sure} ms içinde ${SAHTE} sahte hesapla ${kabul} oy kullandı (2 gerçek oya karşı).`,
  );
});

// ═════════════════════════ Tarayıcı: XSS, yetkisiz ekran, başlıklar ═════════════════════════

const XSS_AD = '<svg onload=__x=1>';
const XSS_AD2 = '<img src onerror=__y=1>';

test('HTML içeren ad: kurallar ve katılım formu reddeder; yöneticinin yazdığı HTML’li ad metin olarak basılır; katılımcı yönetici verisine erişemez', { skip: !pw && 'Playwright kurulu değil', timeout: 180_000 }, async () => {
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  // Boyayan adlarını yalnızca yönetici yazar ve serbest metindir: HTML'li ad yine metin olarak basılmalı.
  await sahipYaz('artists/e1', { name: XSS_AD, createdAt: new Date() });

  // Katılımcı adında HTML'yi kurallar reddeder (istemciyi atlayan REST yazımı).
  const h = await anonimHesap();
  assert.equal(await olustur(h.jeton, `participants/${h.uid}`, { name: XSS_AD2 }, 'joinedAt'), false, 'kurallar HTML içeren katılımcı adını reddetmeli');

  const k = await telefon(tarayici);
  await k.sayfa.goto(`${KOK}/?hizli`);
  await k.sayfa.getByLabel('Adın').fill(XSS_AD);
  await k.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await k.sayfa.getByText(/yalnızca harf, rakam/).waitFor({ timeout: 10_000 });
  await k.sayfa.getByLabel('Adın').fill('Elif Kaya');
  await k.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await k.sayfa.getByRole('heading', { name: 'Turnuva birazdan başlıyor' }).waitFor({ timeout: 45_000 });
  assert.equal((await k.sayfa.locator('.cip.ben').innerText()).trim(), 'Elif Kaya (sen)');
  const kDurum = await k.sayfa.evaluate(() => ({
    x: typeof window.__x,
    y: typeof window.__y,
    enjekte: document.querySelectorAll('#app svg[onload], #app img[onerror]').length,
  }));
  assert.deepEqual(kDurum, { x: 'undefined', y: 'undefined', enjekte: 0 });

  // Katılımcı devtools'tan yönetici verisine ve yazımlarına ulaşamaz.
  const denemeler = await k.sayfa.evaluate(async () => {
    const f = await import('/js/firebase.js');
    const dene = async (fn) => {
      try {
        await fn();
        return 'izin verildi';
      } catch (e) {
        return e.code;
      }
    };
    return {
      boyayanlar: await dene(() => f.getDocs(f.collection(f.db, 'artists'))),
      durum: await dene(() => f.setDoc(f.doc(f.db, 'state', 'current'), { status: 'finished', winner: { pid: 'x', name: 'x' } })),
      cikar: await dene(() => f.updateDoc(f.doc(f.db, 'participants', f.auth.currentUser.uid), { approved: true })),
    };
  });
  assert.deepEqual(denemeler, { boyayanlar: 'permission-denied', durum: 'permission-denied', cikar: 'permission-denied' });

  // Anonim katılımcı yönetim rotasında yalnızca giriş formunu görür.
  await k.sayfa.goto(`${KOK}/?hizli#/yonetim/eserler`);
  await k.sayfa.getByRole('heading', { name: 'Yönetici girişi' }).waitFor({ timeout: 15_000 });
  assert.equal(await k.sayfa.getByText(XSS_AD).count(), 0);

  // Yönetici katılımcılar ekranında da adlar metin olarak görünür.
  const y = await telefon(tarayici);
  await y.sayfa.goto(`${KOK}/?hizli#/yonetim`);
  await y.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await y.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await y.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
  try {
    await y.sayfa.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 45_000 });
  } catch (e) {
    const metin = await y.sayfa.locator('body').innerText().catch(() => '');
    throw new Error(`Yönetim paneli açılmadı. Ekran: ${metin.slice(0, 300)} | hatalar: ${y.hatalar.join(' / ').slice(0, 500)}`);
  }
  await y.sayfa.goto(`${KOK}/?hizli#/yonetim/eserler`);
  await y.sayfa.locator('.eser-kart', { hasText: XSS_AD }).waitFor({ timeout: 10_000 });
  await y.sayfa.goto(`${KOK}/?hizli#/yonetim/katilimcilar`);
  await y.sayfa.locator('.liste-satir', { hasText: 'Elif Kaya' }).waitFor({ timeout: 10_000 });
  const yDurum = await y.sayfa.evaluate(() => ({
    x: typeof window.__x,
    y: typeof window.__y,
    enjekte: document.querySelectorAll('#app svg[onload], #app img[onerror]').length,
  }));
  assert.deepEqual(yDurum, { x: 'undefined', y: 'undefined', enjekte: 0 });

  await k.ctx.close();
  await y.ctx.close();
});

test('güvenlik başlıkları: katı CSP (satır içi betik yok), nosniff, çerçeveleme yasak', async () => {
  for (const yol of ['/', '/js/app.js', '/olmayan-sayfa']) {
    const r = await fetch(`${KOK}${yol}`);
    const csp = r.headers.get('content-security-policy') || '';
    const yonerge = Object.fromEntries(
      csp
        .split(';')
        .map((s) => s.trim().split(/\s+/))
        .filter((p) => p[0])
        .map(([ad, ...kaynak]) => [ad, kaynak]),
    );
    assert.ok(yonerge['script-src'], `${yol}: script-src yok`);
    assert.ok(!yonerge['script-src'].some((k) => /unsafe-inline|unsafe-eval|^\*$|^https:$|^data:$/.test(k)), `${yol}: gevşek script-src ${yonerge['script-src']}`);
    assert.deepEqual(yonerge['object-src'], ["'none'"]);
    assert.deepEqual(yonerge['frame-ancestors'], ["'none'"]);
    assert.deepEqual(yonerge['base-uri'], ["'self'"]);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
});
