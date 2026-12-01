// Güvenlik denetimi (tur 2): Firestore kuralları.
// Saldırgan modeli: geliştirici araçlarıyla SDK'yı / REST'i doğrudan çağıran bir katılımcı (anonim kimlik),
// onaysız ya da çıkarılmış bir katılımcı, ya da yalnızca linki bilen bir yabancı.
//
// Testler DOĞRU/GÜVENLİ davranışı ister: açık varken ilgili test başarısız olur.
// "[BULGU]" ile başlayan testler bu turda bulunan açıkları gösterir; diğerleri doğrulanan güvenlik özellikleridir.
//
// Çalıştırma (kilitle):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only firestore \
//     "node --test --test-concurrency=1 tests/rules/guvenlik2.test.js"
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  getCountFromServer,
  serverTimestamp,
  increment,
  arrayUnion,
  Timestamp,
  writeBatch,
  setLogLevel,
} from 'firebase/firestore';

setLogLevel('silent');

const kurallar = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const ADMIN_UID = /function adminUid\(\)\s*\{\s*return '([^']+)'/.exec(kurallar)[1];

let env;

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({
    projectId: 'demo-cenga',
    firestore: { rules: kurallar, host, port: Number(port) },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
});

// ───────── Kimlikler ve kurulum ─────────

const yonetici = () =>
  env.authenticatedContext(ADMIN_UID, { email: 'yonetici@test.local', firebase: { sign_in_provider: 'password' } }).firestore();
const kullanici = (uid = 'ayse') => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();

async function kur(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

async function durum(ekstra = {}) {
  await kur((db) =>
    setDoc(doc(db, 'state/current'), {
      status: 'running',
      phase: 'voting',
      matchKey: 'run1-0',
      cur: 0,
      runId: 'run1',
      voteMs: 10000,
      introMs: 3000,
      resultMs: 4000,
      paused: false,
      joinOpen: true,
      paintingCount: 2,
      phaseAt: Timestamp.fromMillis(Date.now()),
      ...ekstra,
    }),
  );
}

async function katilimci(uid, ad, ekstra = { approved: true }) {
  await kur((db) => setDoc(doc(db, `participants/${uid}`), { name: ad, joinedAt: Timestamp.now(), ...ekstra }));
}

/** İstek reddedilmeli; kabul edilirse açıklayıcı bir hata ile testi düşürür. */
async function reddedilmeli(soz, aciklama) {
  try {
    await assertFails(soz);
  } catch {
    throw new Error(`GÜVENLİK AÇIĞI: ${aciklama} (istek kabul edildi)`);
  }
}

/** Her ad için ayrı anonim hesapla katılmayı dener; sunucunun KABUL ettiği adların açıklamalarını döndürür. */
async function kabulEdilenAdlar(adlar, onek) {
  const kabul = [];
  let i = 0;
  for (const [ad, neden] of adlar) {
    const uid = `${onek}${i++}`;
    try {
      await setDoc(doc(kullanici(uid), `participants/${uid}`), { name: ad, joinedAt: serverTimestamp() });
      kabul.push(`${neden} ${JSON.stringify(ad)}`);
    } catch {
      /* reddedildi: beklenen */
    }
  }
  return kabul;
}

// ═════════════════════════ Katılımcı adı (tur 1 düzeltmesinin delikleri) ═════════════════════════

test('[BULGU] katılımcı adı: boş görünen / görünmez Unicode karakterlerden oluşan ad sunucuda reddedilir', async () => {
  // Kural (validName) yalnızca ASCII boşluğu, \p{Cc}, \p{Cf}, \p{Zl}, \p{Zp} sınıflarını eler. Ekranda boş
  // görünen başka karakterler serbest: bölünmez boşluk (Zs), ideografik boşluk (Zs), Hangul dolgu harfleri (Lo),
  // Braille boş deseni (So), yalnız birleşik işaretler (Mn). İstemci (adTemizle) bunların bir kısmını temizliyor,
  // kurallar temizlemiyor: geliştirici araçlarıyla doğrudan yazılabiliyor.
  // Etki: yönetici onay listesinde adı boş görünen kişi; kim olduğu anlaşılamadan "Hepsini onayla" ile oy hakkı alır.
  await durum({ status: 'lobby', phase: null, matchKey: null });
  const kabul = await kabulEdilenAdlar(
    [
      ['  ', 'yalnız bölünmez boşluk (U+00A0)'],
      ['　　', 'yalnız ideografik boşluk (U+3000)'],
      ['  ', 'yalnız en boşluğu (U+2000)'],
      ['ㅤㅤ', 'yalnız Hangul dolgu (U+3164)'],
      ['ᅟᅠ', 'yalnız Hangul baş/orta dolgu (U+115F/U+1160)'],
      ['ﾠﾠ', 'yalnız yarım genişlik Hangul dolgu (U+FFA0)'],
      ['⠀⠀', 'yalnız Braille boş deseni (U+2800)'],
      ['́̂̃', 'yalnız birleşik işaret'],
      ['Ay᠎şe', 'Moğol ünlü ayırıcı (görünmez, U+180E)'],
    ],
    'bos',
  );
  // Kontrol: normal Türkçe adlar kabul edilir.
  for (const [i, ad] of ['Şükrü Öğüt', 'Ayşe', 'Zeynep-Nur', 'Ali Can'].entries()) {
    await assertSucceeds(setDoc(doc(kullanici(`normal${i}`), `participants/normal${i}`), { name: ad, joinedAt: serverTimestamp() }));
  }
  assert.deepEqual(kabul, [], `GÜVENLİK AÇIĞI: sunucu boş görünen şu adları kabul etti: ${kabul.join(' | ')}`);
});

test('[BULGU] katılımcı adı: Unicode boşlukla baş/son boşluk ve art arda boşluk yasağı atlatılamaz (kopya ad)', async () => {
  // Kuralın kendi açıklaması "baş/son boşluk, art arda boşluk yok" diyor; ancak trim() ve \s yalnızca ASCII
  // boşlukları tanıyor. "Ayşe" + U+00A0, ekranda "Ayşe" ile aynı görünür; yöneticinin "Aynı isim" uyarısı
  // tam metin karşılaştırdığı için kopya kayıt işaretlenmez (bkz. tests/e2e/guvenlik2.test.js).
  await durum({ status: 'lobby', phase: null, matchKey: null });
  const kabul = await kabulEdilenAdlar(
    [
      ['Ayşe ', 'sonda bölünmez boşluk'],
      ['　Ayşe', 'başta ideografik boşluk'],
      ['Ayşeㅤ', 'sonda Hangul dolgu'],
      ['Ay  şe', 'içte art arda bölünmez boşluk'],
      ['Ayşe  Kaya', 'içte boşluk + bölünmez boşluk'],
    ],
    'kopya',
  );
  // Kontrol: aynı kontroller ASCII boşlukta çalışıyor (tur 1 düzeltmesi).
  await reddedilmeli(setDoc(doc(kullanici('ascii1'), 'participants/ascii1'), { name: 'Ayşe ', joinedAt: serverTimestamp() }), 'sonda ASCII boşluk');
  await reddedilmeli(setDoc(doc(kullanici('ascii2'), 'participants/ascii2'), { name: 'Ay  şe', joinedAt: serverTimestamp() }), 'art arda ASCII boşluk');
  assert.deepEqual(kabul, [], `GÜVENLİK AÇIĞI: sunucu şu kopya/boşluklu adları kabul etti: ${kabul.join(' | ')}`);
});

// ═════════════════════════ Katılımcı listesi: gizlilik ve okuma kotası ═════════════════════════

test('[BULGU] yalnızca linki bilen yabancı (katılmamış anonim hesap) katılımcı adlarını ve onay durumlarını listeleyemez', async () => {
  // participants için "allow read: if signedIn()" listelemeyi de kapsıyor. Linki (WhatsApp iletisi) eline geçiren
  // herkes anonim girişle, KATILMADAN (yani yöneticinin listesinde hiç görünmeden) tüm katılımcı adlarını ve kimin
  // çıkarıldığını okuyabiliyor. Ayrıca her liste isteği N belge okuması sayılır (N = katılımcı sayısı): günlük
  // 50.000 okuma kotası, 30 kişilik listede ~1.700 istekle biter; sahte katılımcılarla N büyüdükçe daha da hızlı.
  // Uygulamada katılımcı listesini yalnızca lobi (katılmış kişi) ve yönetici okuyor.
  await durum({ status: 'lobby', phase: null, matchKey: null });
  await katilimci('ayse', 'Ayşe Kaya');
  await katilimci('burak', 'Burak Demir', { approved: false });
  await katilimci('cem', 'Cem Yıldız', {});
  const yabanci = kullanici('yabanci');
  let okunan = null;
  try {
    const q = await getDocs(collection(yabanci, 'participants'));
    okunan = q.docs.map((d) => `${d.get('name')} (approved: ${d.get('approved')})`);
  } catch {
    /* reddedildi: beklenen */
  }
  // Kontrol: katılmış kişi (lobi) ve yönetici listeyi okuyabilmeli; kişi kendi belgesini her zaman okuyabilmeli.
  await assertSucceeds(getDocs(collection(kullanici('cem'), 'participants')));
  await assertSucceeds(getDocs(collection(yonetici(), 'participants')));
  await assertSucceeds(getDoc(doc(kullanici('cem'), 'participants/cem')));
  assert.equal(okunan, null, `GÜVENLİK AÇIĞI: katılmamış yabancı tüm katılımcıları okudu: ${okunan?.join(', ')}`);
});

// ═════════════════════════ Doğrulanan özellikler (geçmesi beklenir) ═════════════════════════

test('"approved" alanı katılırken dönüşümle (increment / arrayUnion / sunucu zamanı) ya da toplu yazımla kaçırılamaz', async () => {
  await durum({ status: 'lobby', phase: null, matchKey: null });
  const db = kullanici('ayse');
  const yol = doc(db, 'participants/ayse');
  for (const [ek, neden] of [
    [{ approved: true }, 'düz alan'],
    [{ approved: increment(1) }, 'increment dönüşümü'],
    [{ approved: arrayUnion(true) }, 'arrayUnion dönüşümü'],
    [{ approved: serverTimestamp() }, 'sunucu zamanı dönüşümü'],
  ]) {
    await reddedilmeli(setDoc(yol, { name: 'Ayşe', joinedAt: serverTimestamp(), ...ek }), `kendini onaylayarak katıldı: ${neden}`);
  }
  const b = writeBatch(db);
  b.set(yol, { name: 'Ayşe', joinedAt: serverTimestamp() });
  b.set(yol, { approved: true }, { merge: true });
  await reddedilmeli(b.commit(), 'aynı toplu yazımda katılıp kendini onayladı');
  // Belge hâlâ yok: kişi temiz biçimde katılabilir ve onay bekler.
  await assertSucceeds(setDoc(yol, { name: 'Ayşe', joinedAt: serverTimestamp() }));
  let v = null;
  await kur(async (db2) => {
    v = (await getDoc(doc(db2, 'participants/ayse'))).data();
  });
  assert.equal(v?.name, 'Ayşe');
  assert.equal(v.approved, undefined, 'katılımcı onaylı olarak oluştu');
});

test('oy içeriği dönüşümle ya da aynı toplu yazımda ikinci kez yazılamaz; sayım yalnızca yöneticiye açık', async () => {
  await durum();
  await katilimci('ayse', 'Ayşe');
  await katilimci('mehmet', 'Mehmet');
  const db = kullanici('ayse');
  const oy = doc(db, 'matches/run1-0/votes/ayse');
  await reddedilmeli(setDoc(oy, { choice: arrayUnion('a'), at: serverTimestamp() }), 'seçim liste dönüşümüyle yazıldı');
  await reddedilmeli(setDoc(oy, { choice: 'a', at: serverTimestamp(), n: increment(5) }), 'oya sayaç alanı eklendi');
  // Aynı toplu yazımda kendi oyu + başkasının oyu: tamamı reddedilir.
  const b = writeBatch(db);
  b.set(oy, { choice: 'a', at: serverTimestamp() });
  b.set(doc(db, 'matches/run1-0/votes/mehmet'), { choice: 'a', at: serverTimestamp() });
  await reddedilmeli(b.commit(), 'toplu yazımla başkası adına da oy verildi');
  await assertSucceeds(setDoc(oy, { choice: 'a', at: serverTimestamp() }));
  // Onaylı katılımcı bile canlı sayımı göremez.
  await reddedilmeli(getCountFromServer(collection(kullanici('mehmet'), 'matches/run1-0/votes')), 'katılımcı canlı oy sayısını aldı');
  await assertSucceeds(getCountFromServer(collection(yonetici(), 'matches/run1-0/votes')));
});

test('oy penceresi ve kapanış birbirini dışlar: oy kabul edilen anda kapanış reddedilir, kapanışa izin verilen anda oy reddedilir', async () => {
  // Sayımın her zaman kapanmış bir oylamada yapıldığı garantisi buna dayanır (tur 1 düzeltmesi).
  await katilimci('ayse', 'Ayşe');
  await katilimci('can', 'Can');
  // Pencere içinde (bitime ~2 sn): oy geçer, yönetici kapatamaz.
  await durum({ phaseAt: Timestamp.fromMillis(Date.now() - 9000) });
  await assertSucceeds(setDoc(doc(kullanici('ayse'), 'matches/run1-0/votes/ayse'), { choice: 'a', at: serverTimestamp() }));
  await reddedilmeli(setDoc(doc(yonetici(), 'state/current'), { phase: 'closing' }, { merge: true }), 'pencere içinde oylama kapatıldı');
  // Pencere dışında (+1 sn toleransın 1 sn sonrası): oy reddedilir, yönetici kapatabilir.
  await durum({ phaseAt: Timestamp.fromMillis(Date.now() - 12_000) });
  await reddedilmeli(setDoc(doc(kullanici('can'), 'matches/run1-0/votes/can'), { choice: 'b', at: serverTimestamp() }), 'pencere sonrası oy kabul edildi');
  await assertSucceeds(setDoc(doc(yonetici(), 'state/current'), { phase: 'closing' }, { merge: true }));
});
