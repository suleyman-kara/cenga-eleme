// Güvenlik denetimi: Firestore kuralları.
// Saldırgan modeli: tarayıcı geliştirici araçlarıyla Firestore SDK'sını doğrudan çağıran bir katılımcı
// (anonim kimlik) ya da yalnızca linki bilen bir yabancı.
//
// Testler DOĞRU/GÜVENLİ davranışı ister: açık varken ilgili test başarısız olur.
// "[BULGU]" ile başlayan testler denetimde bulunan açıkları gösterir; diğerleri doğrulanan güvenlik özellikleridir.
//
// Çalıştırma (kilitle):
//   flock <kilit> npx firebase emulators:exec --project demo-cenga --only firestore \
//     "node --test --test-concurrency=1 tests/rules/guvenlik.test.js"
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  collectionGroup,
  query,
  where,
  limit,
  getDocs,
  getCountFromServer,
  serverTimestamp,
  Timestamp,
  writeBatch,
  setLogLevel,
} from 'firebase/firestore';

setLogLevel('silent');

const kurallar = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
// Yönetici kurallarda UID ile sabitlenir; e-posta yalnızca jetonda taşınan bir bilgidir.
const ADMIN_UID = /function adminUid\(\)\s*\{\s*return '([^']+)'/.exec(kurallar)[1];
const ADMIN = 'yonetici@test.local';
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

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

// ───────── Kimlikler ─────────

// Gerçek yönetici: konsoldan açılmış e-posta/şifre hesabı (UID'si kurallarda yazılı).
const yonetici = () =>
  env.authenticatedContext(ADMIN_UID, { email: ADMIN, email_verified: false, firebase: { sign_in_provider: 'password' } }).firestore();
const kullanici = (uid = 'ayse') => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const misafir = () => env.unauthenticatedContext().firestore();
const ozel = (uid, token) => env.authenticatedContext(uid, token).firestore();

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

async function katilimci(uid = 'ayse', ekstra = { approved: true }) {
  await kur((db) => setDoc(doc(db, `participants/${uid}`), { name: `K ${uid}`.slice(0, 24), joinedAt: Timestamp.now(), ...ekstra }));
}

async function eserler() {
  await kur(async (db) => {
    for (const id of ['e1', 'e2']) {
      await setDoc(doc(db, `paintings/${id}`), { image: JPEG });
      await setDoc(doc(db, `thumbs/${id}`), { thumb: JPEG });
      await setDoc(doc(db, `artists/${id}`), { name: `Boyayan ${id}`, createdAt: Timestamp.now() });
    }
  });
}

const oy = (db, uid = 'ayse', key = 'run1-0', veri = { choice: 'a', at: serverTimestamp() }) =>
  setDoc(doc(db, `matches/${key}/votes/${uid}`), veri);

/** İstek reddedilmeli; kabul edilirse açıklayıcı bir hata ile testi düşürür. */
async function reddedilmeli(soz, aciklama) {
  try {
    await assertFails(soz);
  } catch (e) {
    throw new Error(`GÜVENLİK AÇIĞI: ${aciklama} (istek kabul edildi)`);
  }
}

// ═════════════════════════ Yönetici yetkisi ═════════════════════════

test('[BULGU] istemciden kayıt olmuş, e-postası doğrulanmamış hesap yönetici e-postasıyla yönetici olamaz', async () => {
  // E-posta/şifre sağlayıcısı açıkken herkes istemciden (genel API anahtarıyla) kayıt olabilir.
  // Yönetici e-postası henüz kayıtlı değilse (kurulum sırası, yer tutucu e-posta yayında kaldıysa,
  // yönetici hesabı silinip yeniden açılırken...) ilk kayıt olan saldırgan bu jetonu alır:
  const saldirgan = ozel('saldirgan-uid', { email: ADMIN, email_verified: false, firebase: { sign_in_provider: 'password' } });
  await eserler();
  await katilimci('ayse');
  await reddedilmeli(setDoc(doc(saldirgan, 'state/current'), { status: 'finished', winner: { pid: 'e1', name: 'Saldırgan' } }), 'doğrulanmamış hesap durum belgesini yazdı');
  await reddedilmeli(getDocs(collection(saldirgan, 'artists')), 'doğrulanmamış hesap boyayan adlarını okudu');
  await reddedilmeli(updateDoc(doc(saldirgan, 'participants/ayse'), { approved: false }), 'doğrulanmamış hesap katılımcı çıkardı');
});

test('yönetici olmayan hiçbir kimlik yönetici işlemi yapamaz (sağlayıcı, e-posta, büyük/küçük harf)', async () => {
  await eserler();
  await katilimci('ayse');
  await durum();
  const kimlikler = {
    misafir: misafir(),
    katilimci: kullanici('ayse'),
    'anonim + yönetici e-postası': ozel('a1', { email: ADMIN, firebase: { sign_in_provider: 'anonymous' } }),
    'google + yönetici e-postası': ozel('a2', { email: ADMIN, email_verified: true, firebase: { sign_in_provider: 'google.com' } }),
    'özel jeton + yönetici e-postası': ozel('a3', { email: ADMIN, email_verified: true, firebase: { sign_in_provider: 'custom' } }),
    'şifre + BÜYÜK HARFLİ e-posta': ozel('a4', { email: ADMIN.toUpperCase(), email_verified: true, firebase: { sign_in_provider: 'password' } }),
    'şifre + başka e-posta': ozel('a5', { email: `x${ADMIN}`, email_verified: true, firebase: { sign_in_provider: 'password' } }),
    'şifre + e-posta yok': ozel('a6', { firebase: { sign_in_provider: 'password' } }),
  };
  for (const [ad, db] of Object.entries(kimlikler)) {
    await reddedilmeli(setDoc(doc(db, 'state/current'), { status: 'lobby' }), `${ad}: durum yazdı`);
    await reddedilmeli(updateDoc(doc(db, 'state/current'), { paused: true }), `${ad}: duraklattı`);
    await reddedilmeli(updateDoc(doc(db, 'state/current'), { joinOpen: true }), `${ad}: katılımı açtı`);
    await reddedilmeli(deleteDoc(doc(db, 'state/current')), `${ad}: durumu sildi`);
    await reddedilmeli(setDoc(doc(db, 'paintings/x'), { image: JPEG }), `${ad}: eser ekledi`);
    await reddedilmeli(setDoc(doc(db, 'paintings/e1'), { image: JPEG }), `${ad}: eser değiştirdi`);
    await reddedilmeli(deleteDoc(doc(db, 'paintings/e1')), `${ad}: eser sildi`);
    await reddedilmeli(setDoc(doc(db, 'thumbs/e1'), { thumb: JPEG }), `${ad}: küçük resim değiştirdi`);
    await reddedilmeli(setDoc(doc(db, 'artists/e1'), { name: 'Sahte', createdAt: serverTimestamp() }), `${ad}: boyayan adı değiştirdi`);
    await reddedilmeli(getDoc(doc(db, 'artists/e1')), `${ad}: boyayan adını okudu`);
    await reddedilmeli(updateDoc(doc(db, 'participants/ayse'), { approved: false }), `${ad}: katılımcı çıkardı`);
    await reddedilmeli(deleteDoc(doc(db, 'participants/ayse')), `${ad}: katılımcı sildi`);
  }
  // Gerçek yönetici aynı işlemleri yapabilir (kontrol).
  const y = yonetici();
  await assertSucceeds(updateDoc(doc(y, 'state/current'), { paused: true }));
  await assertSucceeds(getDoc(doc(y, 'artists/e1')));
  await assertSucceeds(updateDoc(doc(y, 'participants/ayse'), { approved: false }));
});

test('katılımcı kendi belgesinde "approved" alanını değiştiremez (kendini onaylayamaz, çıkarılmışsa geri dönemez), belgeyi silip yeniden oluşturamaz', async () => {
  await durum({ status: 'lobby', phase: null, matchKey: null });
  await katilimci('ayse', { approved: false });
  const db = kullanici('ayse');
  await reddedilmeli(updateDoc(doc(db, 'participants/ayse'), { approved: true }), 'çıkarılan kişi kendini yeniden onayladı');
  await reddedilmeli(setDoc(doc(db, 'participants/ayse'), { name: 'Ayşe', joinedAt: serverTimestamp() }), 'çıkarılan kişi belgesini üzerine yazdı');
  await reddedilmeli(deleteDoc(doc(db, 'participants/ayse')), 'çıkarılan kişi belgesini sildi');
  // Yönetici "approved" alanına bool dışında değer yazamaz, başka alan değiştiremez.
  await reddedilmeli(updateDoc(doc(yonetici(), 'participants/ayse'), { approved: 'evet' }), 'approved alanına metin yazıldı');
  await reddedilmeli(updateDoc(doc(yonetici(), 'participants/ayse'), { approved: true, name: 'X' }), 'yönetici katılımcı adını değiştirdi');
});

// ═════════════════════════ Oy bütünlüğü ═════════════════════════

test('oy: ikinci oy, oy değiştirme, silme, başkası adına, sahte zaman ve geçersiz içerik reddedilir', async () => {
  await durum();
  await katilimci('ayse');
  await katilimci('mehmet');
  const db = kullanici('ayse');
  await assertSucceeds(oy(db));
  await reddedilmeli(oy(db, 'ayse', 'run1-0', { choice: 'b', at: serverTimestamp() }), 'oy üzerine yazıldı');
  await reddedilmeli(setDoc(doc(db, 'matches/run1-0/votes/ayse'), { choice: 'b' }, { merge: true }), 'oy birleştirme ile değişti');
  await reddedilmeli(updateDoc(doc(db, 'matches/run1-0/votes/ayse'), { choice: 'b' }), 'oy güncellendi');
  await reddedilmeli(deleteDoc(doc(db, 'matches/run1-0/votes/ayse')), 'oy silindi');
  await reddedilmeli(oy(db, 'mehmet'), 'başkası adına oy verildi');
  await reddedilmeli(oy(db, 'hayalet'), 'olmayan kişi adına oy verildi');
  const m = kullanici('mehmet');
  for (const [veri, neden] of [
    [{ choice: 'A', at: serverTimestamp() }, 'büyük harfli seçim'],
    [{ choice: 1, at: serverTimestamp() }, 'sayı seçim'],
    [{ choice: ['a'], at: serverTimestamp() }, 'liste seçim'],
    [{ choice: null, at: serverTimestamp() }, 'boş seçim'],
    [{ choice: 'a', at: Timestamp.fromMillis(Date.now() - 60_000) }, 'geçmiş zaman damgası'],
    [{ choice: 'a', at: Timestamp.fromMillis(Date.now() + 60_000) }, 'gelecek zaman damgası'],
    [{ choice: 'a', at: serverTimestamp(), agirlik: 100 }, 'fazla alan'],
    [{ at: serverTimestamp() }, 'seçimsiz oy'],
  ]) {
    await reddedilmeli(oy(m, 'mehmet', 'run1-0', veri), `geçersiz oy kabul edildi: ${neden}`);
  }
});

test('oy: oylama penceresi dışında, başka eşleşmeye ya da eski turnuvaya oy verilemez', async () => {
  await katilimci('ayse');
  const db = kullanici('ayse');
  const durumlar = [
    [{ phase: 'intro' }, 'tanıtım fazı'],
    [{ phase: 'result' }, 'sonuç fazı'],
    [{ status: 'finished', phase: null }, 'bitmiş turnuva'],
    [{ status: 'lobby', phase: null, matchKey: null }, 'lobi'],
    [{ paused: true, phase: 'intro' }, 'duraklatılmış tanıtım'],
    [{ phaseAt: Timestamp.fromMillis(Date.now() - 11_200) }, 'süre + 1 sn sonrası'],
    [{ phaseAt: null }, 'zamanı olmayan faz'],
  ];
  for (const [ek, neden] of durumlar) {
    await durum(ek);
    await reddedilmeli(oy(db), `oy kabul edildi: ${neden}`);
  }
  await durum();
  await reddedilmeli(oy(db, 'ayse', 'run1-1'), 'sıradaki eşleşmeye önceden oy verildi');
  await reddedilmeli(oy(db, 'ayse', 'eskirun-0'), 'eski turnuvanın eşleşmesine oy verildi');
  await kur((db2) => deleteDoc(doc(db2, 'state/current')));
  await reddedilmeli(oy(db), 'durum belgesi yokken oy verildi');
});

test('oy: katılmamış, çıkarılmış ya da oturumsuz kişi oy veremez; çıkarılınca oy hakkı biter', async () => {
  await durum();
  await reddedilmeli(oy(kullanici('yabanci'), 'yabanci'), 'katılmamış kişi oy verdi');
  await reddedilmeli(oy(misafir(), 'yabanci'), 'oturumsuz kişi oy verdi');
  await katilimci('ayse');
  await updateDoc(doc(yonetici(), 'participants/ayse'), { approved: false });
  await reddedilmeli(oy(kullanici('ayse')), 'çıkarılmış kişi oy verdi');
  // Katılım + oy aynı toplu yazımda da geçmez.
  const db = kullanici('yeni');
  const b = writeBatch(db);
  b.set(doc(db, 'participants/yeni'), { name: 'Yeni', joinedAt: serverTimestamp() });
  b.set(doc(db, 'matches/run1-0/votes/yeni'), { choice: 'a', at: serverTimestamp() });
  await reddedilmeli(b.commit(), 'aynı toplu yazımda katılıp oy verildi');
});

test('[BULGU] oy: tek saldırgan çok sayıda anonim hesapla oy çoğaltamaz (kişi başı tek oy)', async () => {
  // Anonim hesap açmak bedava ve sınırsıza yakın (geliştirici araçlarında signInAnonymously ya da
  // genel API anahtarıyla accounts:signUp). Kurallar "kişi" değil yalnızca "uid" başına tek oy sağlıyor.
  await durum();
  for (const uid of ['ayse', 'mehmet', 'can']) {
    await katilimci(uid);
    await assertSucceeds(oy(kullanici(uid), uid, 'run1-0', { choice: 'a', at: serverTimestamp() }));
  }
  const SAHTE = 40;
  let kabul = 0;
  for (let i = 0; i < SAHTE; i++) {
    const uid = `sahte${i}`;
    const db = kullanici(uid);
    try {
      await setDoc(doc(db, `participants/${uid}`), { name: `Misafir ${i}`, joinedAt: serverTimestamp() });
      await oy(db, uid, 'run1-0', { choice: 'b', at: serverTimestamp() });
      kabul++;
    } catch {
      /* reddedildi */
    }
  }
  const sayim = await getCountFromServer(query(collection(yonetici(), 'matches/run1-0/votes'), where('choice', '==', 'b')));
  assert.equal(sayim.data().count, kabul);
  assert.ok(
    kabul < SAHTE,
    `GÜVENLİK AÇIĞI: tek kişi ${SAHTE} sahte anonim hesapla ${kabul} oy kullandı; 3 gerçek oyu ezdi. ` +
      'Yönetici onayı / katılımcı üst sınırı gibi sunucu tarafı bir sınır yok.',
  );
});

test('oylar gizli: başkasının oyu, liste, sayım, koleksiyon grubu sorgusu ve eşleşme belgesi okunamaz', async () => {
  await durum();
  await katilimci('ayse');
  await katilimci('mehmet');
  await assertSucceeds(oy(kullanici('ayse')));
  const m = kullanici('mehmet');
  await reddedilmeli(getDoc(doc(m, 'matches/run1-0/votes/ayse')), 'başkasının oyu okundu');
  await reddedilmeli(getDocs(collection(m, 'matches/run1-0/votes')), 'oylar listelendi');
  await reddedilmeli(getDocs(query(collection(m, 'matches/run1-0/votes'), where('choice', '==', 'a'))), 'A oyları sorgulandı');
  await reddedilmeli(getCountFromServer(query(collection(m, 'matches/run1-0/votes'), where('choice', '==', 'a'))), 'canlı A sayısı alındı');
  await reddedilmeli(getDocs(collectionGroup(m, 'votes')), 'koleksiyon grubu ile tüm oylar okundu');
  await reddedilmeli(getDocs(query(collectionGroup(m, 'votes'), where('choice', '==', 'b'))), 'koleksiyon grubu sayımı');
  await reddedilmeli(getDocs(collection(m, 'matches')), 'eşleşmeler listelendi');
  await reddedilmeli(getDoc(doc(m, 'matches/run1-0')), 'eşleşme belgesi okundu');
  await reddedilmeli(setDoc(doc(m, 'matches/run1-0'), { va: 99 }), 'eşleşme belgesine yazıldı');
  // Var olan ve olmayan oy için aynı yanıt: varlık bilgisi sızmaz.
  await reddedilmeli(getDoc(doc(m, 'matches/run1-0/votes/yokkisi')), 'olmayan oy okundu');
});

// ═════════════════════════ Boyayan gizliliği ═════════════════════════

test('boyayan adları hiçbir yoldan katılımcıya açılmaz (tek belge, liste, sorgu, koleksiyon grubu, varlık)', async () => {
  await eserler();
  await durum({ status: 'finished', phase: null, winner: { pid: 'e1', name: 'Boyayan e1' } });
  for (const db of [kullanici('ayse'), misafir()]) {
    await reddedilmeli(getDoc(doc(db, 'artists/e1')), 'kazananın boyayan belgesi okundu');
    await reddedilmeli(getDoc(doc(db, 'artists/e2')), 'boyayan belgesi okundu');
    await reddedilmeli(getDoc(doc(db, 'artists/olmayan')), 'olmayan boyayan belgesi için farklı yanıt');
    await reddedilmeli(getDoc(doc(db, 'artists/__yetki')), 'yetki belgesi okundu');
    await reddedilmeli(getDocs(collection(db, 'artists')), 'boyayanlar listelendi');
    await reddedilmeli(getDocs(query(collection(db, 'artists'), limit(1))), 'boyayanlar sınırlı sorguyla listelendi');
    await reddedilmeli(getCountFromServer(collection(db, 'artists')), 'boyayan sayısı alındı');
    await reddedilmeli(getDocs(collectionGroup(db, 'artists')), 'koleksiyon grubu ile boyayanlar okundu');
  }
});

test('misafir (oturumsuz) hiçbir şeyi okuyamaz; durum koleksiyonunda yalnızca "current" açıktır', async () => {
  await eserler();
  await durum();
  await katilimci('ayse');
  const m = misafir();
  for (const yol of ['state/current', 'paintings/e1', 'thumbs/e1', 'participants/ayse', 'clocks/ayse']) {
    await reddedilmeli(getDoc(doc(m, yol)), `misafir ${yol} okudu`);
  }
  for (const k of ['paintings', 'thumbs', 'participants', 'state']) {
    await reddedilmeli(getDocs(collection(m, k)), `misafir ${k} listeledi`);
  }
  await kur((db) => setDoc(doc(db, 'state/gizli'), { x: 1 }));
  await reddedilmeli(getDoc(doc(kullanici('ayse'), 'state/gizli')), 'state/gizli okundu');
  await reddedilmeli(getDocs(collection(kullanici('ayse'), 'state')), 'state listelendi');
});

test('[BULGU] eser görselleri ve küçük resimler listelenemez; kimlikler turnuva başlamadan bilinemez (eklenirken canlı izleme yok)', async () => {
  // Yönetici eserleri boyayanın yanında tek tek çekerken saldırgan thumbs koleksiyonunu izleyemez:
  // listeleme yalnızca yöneticiye açık, belge kimlikleri rastgele ve ağaç turnuva başlayınca yayımlanır.
  await durum({ status: 'lobby', phase: null, matchKey: null });
  await eserler();
  const db = kullanici('ayse');
  await reddedilmeli(getDocs(collection(db, 'thumbs')), 'lobi sırasında küçük resimler listelendi');
  await reddedilmeli(getDocs(collection(db, 'paintings')), 'lobi sırasında tam boy eserler listelendi');
  await reddedilmeli(getDocs(query(collection(db, 'thumbs'), limit(1))), 'küçük resimler sorguyla listelendi');
  // Yönetici her zaman listeler; turnuva sürerken katılımcı ağaçtaki kimliklerle tek tek okur.
  await assertSucceeds(getDocs(collection(yonetici(), 'thumbs')));
  await durum();
  await assertSucceeds(getDoc(doc(db, 'paintings/e1')));
  await assertSucceeds(getDoc(doc(db, 'thumbs/e1')));
});

// ═════════════════════════ Ücretsiz plan kötüye kullanımı ═════════════════════════

test('[BULGU] saat belgesi yazılamaz (saat Hosting başlığından ölçülür; yazma kotası tüketilemez)', async () => {
  const db = kullanici('ayse');
  let kabul = 0;
  for (let i = 0; i < 5; i++) {
    try {
      await setDoc(doc(db, 'clocks/ayse'), { t: serverTimestamp() });
      kabul++;
    } catch {
      /* reddedildi */
    }
  }
  assert.equal(kabul, 0, `GÜVENLİK AÇIĞI: saat belgesi ${kabul} kez yazıldı`);
});

test('[BULGU] tam boy eserler topluca listelenemez; uygulama yalnızca tek tek okur (okuma/çıkış kotası)', async () => {
  // Her eser ~0,6–1 MB. collection('paintings') tek istekte tüm eserleri indirir; döngüyle günlük 50.000 okuma
  // ve Spark'ın aylık çıkış kotası dakikalar içinde biter. Uygulama paintings için yalnızca getDoc kullanıyor.
  await durum();
  await eserler();
  const db = kullanici('ayse');
  await assertSucceeds(getDoc(doc(db, 'paintings/e1')));
  await reddedilmeli(getDocs(collection(db, 'paintings')), 'tüm tam boy eserler tek sorguda indirildi');
  await reddedilmeli(getDocs(query(collection(db, 'paintings'), limit(1))), 'tam boy eserler sorguyla indirildi');
});

test('katılımcının yazabildiği belgeler küçük ve tek seferlik: ikinci katılım, büyük ad, fazla alan yok', async () => {
  await durum({ status: 'lobby', phase: null, matchKey: null });
  const db = kullanici('ayse');
  await assertSucceeds(setDoc(doc(db, 'participants/ayse'), { name: 'Ayşe', joinedAt: serverTimestamp() }));
  await reddedilmeli(setDoc(doc(db, 'participants/ayse'), { name: 'Ayşe 2', joinedAt: serverTimestamp() }), 'ikinci katılım yazıldı');
  const c = kullanici('can');
  await reddedilmeli(setDoc(doc(c, 'participants/can'), { name: 'x'.repeat(25), joinedAt: serverTimestamp() }), '25 karakterlik ad');
  await reddedilmeli(setDoc(doc(c, 'participants/can'), { name: 'Can', joinedAt: serverTimestamp(), not: 'x'.repeat(500_000) }), 'fazla alanla büyük belge');
  await reddedilmeli(setDoc(doc(c, 'participants/can'), { name: 12345, joinedAt: serverTimestamp() }), 'sayı ad');
  await reddedilmeli(setDoc(doc(c, 'clocks/can'), { t: serverTimestamp(), dolgu: 'x'.repeat(500_000) }), 'saat belgesine dolgu');
  await reddedilmeli(setDoc(doc(c, 'participants/can/ek/x'), { a: 1 }), 'katılımcı alt koleksiyonuna yazıldı');
  await reddedilmeli(setDoc(doc(c, 'matches/run1-0/votes/can/ek/x'), { a: 1 }), 'oy alt koleksiyonuna yazıldı');
  await reddedilmeli(setDoc(doc(c, 'baska/x'), { a: 1 }), 'tanımsız koleksiyona yazıldı');
});

test('[BULGU] katılımcı adı sunucuda da doğrulanır: görünmez/yön değiştiren karakter ve yalnız boşluk reddedilir', async () => {
  // İstemci (ui.js adTemizle) bu karakterleri siler, kurallar silmez: geliştirici araçlarıyla doğrudan yazılabilir.
  // Etki: yöneticinin "Aynı isim" uyarısını atlatan kopya adlar, yönü ters çevrilmiş / boş görünen adlar.
  await durum({ status: 'lobby', phase: null, matchKey: null });
  const adlar = [
    ['‮esya', 'sağdan sola zorlama (RLO)'],
    ['Ay​şe', 'sıfır genişlikli boşluk'],
    ['​​', 'yalnız görünmez karakter'],
    ['   ', 'yalnız boşluk'],
    ['Ayşe\nYönetici', 'satır sonu'],
    ['\u0000\u0007', 'kontrol karakteri'],
  ];
  let i = 0;
  const kabul = [];
  for (const [ad, neden] of adlar) {
    const uid = `k${i++}`;
    try {
      await reddedilmeli(setDoc(doc(kullanici(uid), `participants/${uid}`), { name: ad, joinedAt: serverTimestamp() }), neden);
    } catch {
      kabul.push(neden);
    }
  }
  // Kontrol: normal Türkçe ad kabul edilir.
  await assertSucceeds(setDoc(doc(kullanici('normal'), 'participants/normal'), { name: 'Şükrü Öğüt', joinedAt: serverTimestamp() }));
  assert.deepEqual(kabul, [], `GÜVENLİK AÇIĞI: sunucu şu adları kabul etti: ${kabul.join(', ')}`);
});
