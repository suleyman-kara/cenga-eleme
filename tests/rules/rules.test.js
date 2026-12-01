// Firestore güvenlik kuralları testleri. Çalıştırma: npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  getDocs,
  getCountFromServer,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';

const kurallar = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const ADMIN_UID = /function adminUid\(\)\s*\{\s*return '([^']+)'/.exec(kurallar)[1];
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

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

const yonetici = () => env.authenticatedContext(ADMIN_UID, { email: 'yonetici@test.local', firebase: { sign_in_provider: 'password' } }).firestore();
const kullanici = (uid = 'ayse') => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const misafir = () => env.unauthenticatedContext().firestore();

async function kur(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

async function oylamaDurumu(ekstra = {}) {
  await kur((db) =>
    setDoc(doc(db, 'state/current'), {
      status: 'running',
      phase: 'voting',
      matchKey: 'run1-0',
      cur: 0,
      runId: 'run1',
      voteMs: 10000,
      introMs: 3500,
      resultMs: 4000,
      paused: false,
      joinOpen: true,
      phaseAt: Timestamp.fromMillis(Date.now()),
      ...ekstra,
    }),
  );
}

async function katilimci(uid = 'ayse', ekstra = { approved: true }) {
  await kur((db) => setDoc(doc(db, `participants/${uid}`), { name: 'Ayşe', joinedAt: Timestamp.now(), ...ekstra }));
}

// ───────── Yönetici yetkisi ─────────

test('durum belgesi: giriş yapan okur, misafir okuyamaz', async () => {
  await oylamaDurumu();
  await assertSucceeds(getDoc(doc(kullanici(), 'state/current')));
  await assertFails(getDoc(doc(misafir(), 'state/current')));
});

test('durum belgesine yalnızca yönetici yazar', async () => {
  await assertFails(setDoc(doc(kullanici(), 'state/current'), { status: 'running' }));
  await assertSucceeds(setDoc(doc(yonetici(), 'state/current'), { status: 'lobby', joinOpen: true }));
  await assertFails(setDoc(doc(yonetici(), 'state/baska'), { x: 1 }));
});

test('yönetici yalnızca kurallardaki UID ile tanınır; e-posta tek başına yetki vermez', async () => {
  const ayniEposta = env.authenticatedContext('sahte', { email: 'yonetici@test.local', firebase: { sign_in_provider: 'password' } }).firestore();
  await assertFails(setDoc(doc(ayniEposta, 'state/current'), { status: 'lobby' }));
  const baska = env.authenticatedContext('baska', { email: 'baska@ornek.com', firebase: { sign_in_provider: 'password' } }).firestore();
  await assertFails(setDoc(doc(baska, 'state/current'), { status: 'lobby' }));
});

test('oylama süresi dolmadan yönetici bile oylamayı kapatamaz', async () => {
  await oylamaDurumu();
  await assertFails(updateDoc(doc(yonetici(), 'state/current'), { phase: 'closing' }));
  await assertFails(updateDoc(doc(yonetici(), 'state/current'), { phase: 'result' }));
  // Duraklatma ve sıfırlama (runId değişir) her zaman serbest
  await assertSucceeds(updateDoc(doc(yonetici(), 'state/current'), { paused: true }));
  await assertSucceeds(updateDoc(doc(yonetici(), 'state/current'), { status: 'lobby', runId: null, phase: null }));
  await oylamaDurumu({ phaseAt: Timestamp.fromMillis(Date.now() - 11_200) });
  await assertSucceeds(updateDoc(doc(yonetici(), 'state/current'), { phase: 'closing' }));
});

test('kapanış fazına geçildikten sonra oy kabul edilmez', async () => {
  await katilimci('ayse');
  await oylamaDurumu({ phase: 'closing' });
  await assertFails(oy(kullanici('ayse')));
});

test('boyayan adları yalnızca yöneticiye açık', async () => {
  await kur((db) => setDoc(doc(db, 'artists/e1'), { name: 'Elif', createdAt: Timestamp.now() }));
  await assertFails(getDoc(doc(kullanici(), 'artists/e1')));
  await assertFails(getDocs(collection(kullanici(), 'artists')));
  await assertSucceeds(getDoc(doc(yonetici(), 'artists/e1')));
  await assertFails(setDoc(doc(kullanici(), 'artists/e2'), { name: 'X', createdAt: serverTimestamp() }));
  await assertSucceeds(setDoc(doc(yonetici(), 'artists/e2'), { name: 'Can', createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(yonetici(), 'artists/e3'), { name: 'Can', createdAt: serverTimestamp(), fazla: 1 }));
});

test('eser görselleri: herkes tek tek okur, listeleme yalnızca yöneticiye; yalnızca yönetici geçerli JPEG yazar', async () => {
  await assertSucceeds(setDoc(doc(yonetici(), 'paintings/e1'), { image: JPEG }));
  await assertSucceeds(getDoc(doc(kullanici(), 'paintings/e1')));
  await assertFails(getDocs(collection(kullanici(), 'paintings')));
  await assertSucceeds(getDocs(collection(yonetici(), 'paintings')));
  await assertFails(setDoc(doc(kullanici(), 'paintings/e2'), { image: JPEG }));
  await assertFails(setDoc(doc(yonetici(), 'paintings/e3'), { image: 'data:image/svg+xml;base64,PHN2Zz4=' }));
  await assertFails(setDoc(doc(yonetici(), 'paintings/e4'), { image: JPEG, artist: 'Elif' }));
  await assertFails(setDoc(doc(yonetici(), 'paintings/e5'), { image: `data:image/jpeg;base64,${'A'.repeat(1_000_000)}` }));
  await assertSucceeds(setDoc(doc(yonetici(), 'thumbs/e1'), { thumb: JPEG }));
  await assertSucceeds(getDoc(doc(kullanici(), 'thumbs/e1')));
  await assertFails(getDocs(collection(kullanici(), 'thumbs')));
  await assertFails(setDoc(doc(kullanici(), 'thumbs/e2'), { thumb: JPEG }));
  await assertFails(deleteDoc(doc(kullanici(), 'paintings/e1')));
  await assertSucceeds(deleteDoc(doc(yonetici(), 'paintings/e1')));
});

// ───────── Katılım ─────────

test('katılımcı yalnızca kendi belgesini, geçerli adla oluşturur', async () => {
  const db = kullanici('ayse');
  await assertSucceeds(setDoc(doc(db, 'participants/ayse'), { name: 'Ayşe', joinedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, 'participants/mehmet'), { name: 'Mehmet', joinedAt: serverTimestamp() }));
  const can = kullanici('can');
  await assertFails(setDoc(doc(can, 'participants/can'), { name: 'C', joinedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(can, 'participants/can'), { name: 'x'.repeat(25), joinedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(can, 'participants/can'), { name: 'Can', joinedAt: serverTimestamp(), approved: true }));
  for (const kotu of [' Can', 'Can ', 'C\u200bn', 'Ca\u202en', 'C\nan', 'Ca  n', '   ', 'C\u0000n']) {
    await assertFails(setDoc(doc(can, 'participants/can'), { name: kotu, joinedAt: serverTimestamp() }));
  }
  await assertSucceeds(setDoc(doc(can, 'participants/can'), { name: 'Çağrı Öz', joinedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(can, 'participants/can'), { name: 'Can', joinedAt: Timestamp.fromMillis(0) }));
  await assertFails(setDoc(doc(misafir(), 'participants/x'), { name: 'Misafir', joinedAt: serverTimestamp() }));
});

test('katılımcı belgesini değiştiremez, kendini onaylayamaz; yalnızca yönetici "approved" alanını değiştirir', async () => {
  await katilimci('ayse', {});
  await assertFails(updateDoc(doc(kullanici('ayse'), 'participants/ayse'), { name: 'Başka' }));
  await assertFails(updateDoc(doc(kullanici('ayse'), 'participants/ayse'), { approved: true }));
  await assertFails(setDoc(doc(kullanici('ayse'), 'participants/ayse'), { name: 'Ayşe', joinedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(yonetici(), 'participants/ayse'), { approved: true }));
  await assertSucceeds(updateDoc(doc(yonetici(), 'participants/ayse'), { approved: false }));
  await assertFails(updateDoc(doc(yonetici(), 'participants/ayse'), { approved: 'evet' }));
  await assertFails(updateDoc(doc(yonetici(), 'participants/ayse'), { name: 'Değişti' }));
});

test('katılım kapalıyken yeni katılımcı giremez', async () => {
  await kur((db) => setDoc(doc(db, 'state/current'), { status: 'lobby', joinOpen: false }));
  await assertFails(setDoc(doc(kullanici('yeni'), 'participants/yeni'), { name: 'Yeni', joinedAt: serverTimestamp() }));
  await kur((db) => setDoc(doc(db, 'state/current'), { status: 'lobby', joinOpen: true }));
  await assertSucceeds(setDoc(doc(kullanici('yeni'), 'participants/yeni'), { name: 'Yeni', joinedAt: serverTimestamp() }));
});

// ───────── Oy ─────────

const oy = (db, uid = 'ayse', key = 'run1-0', veri = { choice: 'a', at: serverTimestamp() }) => setDoc(doc(db, `matches/${key}/votes/${uid}`), veri);

test('oylama açıkken katılımcı bir kez oy verir; ikinci oy reddedilir', async () => {
  await oylamaDurumu();
  await katilimci('ayse');
  const db = kullanici('ayse');
  await assertSucceeds(oy(db));
  await assertFails(oy(db, 'ayse', 'run1-0', { choice: 'b', at: serverTimestamp() }));
  await assertFails(updateDoc(doc(db, 'matches/run1-0/votes/ayse'), { choice: 'b' }));
  await assertFails(deleteDoc(doc(db, 'matches/run1-0/votes/ayse')));
});

test('başkası adına oy verilemez', async () => {
  await oylamaDurumu();
  await katilimci('ayse');
  await katilimci('mehmet');
  await assertFails(oy(kullanici('ayse'), 'mehmet'));
});

test('katılmamış, onay bekleyen ya da çıkarılmış kişi oy veremez', async () => {
  await oylamaDurumu();
  await assertFails(oy(kullanici('yabanci'), 'yabanci'));
  await katilimci('bekleyen', {});
  await assertFails(oy(kullanici('bekleyen'), 'bekleyen'));
  await katilimci('ayse', { approved: false });
  await assertFails(oy(kullanici('ayse')));
});

test('süre dolduktan sonra oy reddedilir (1 sn tolerans)', async () => {
  await oylamaDurumu({ phaseAt: Timestamp.fromMillis(Date.now() - 11500) });
  await katilimci('ayse');
  await assertFails(oy(kullanici('ayse')));
  await oylamaDurumu({ phaseAt: Timestamp.fromMillis(Date.now() - 8000) });
  await assertSucceeds(oy(kullanici('ayse')));
});

test('yalnızca güncel eşleşmeye ve oylama fazında oy verilir', async () => {
  await katilimci('ayse');
  await oylamaDurumu();
  await assertFails(oy(kullanici('ayse'), 'ayse', 'run1-1'));
  await assertFails(oy(kullanici('ayse'), 'ayse', 'eski-0'));
  await oylamaDurumu({ phase: 'result' });
  await assertFails(oy(kullanici('ayse')));
  await oylamaDurumu({ phase: 'intro' });
  await assertFails(oy(kullanici('ayse')));
  await oylamaDurumu({ status: 'finished' });
  await assertFails(oy(kullanici('ayse')));
});

test('oy içeriği doğrulanır', async () => {
  await oylamaDurumu();
  await katilimci('ayse');
  const db = kullanici('ayse');
  await assertFails(oy(db, 'ayse', 'run1-0', { choice: 'c', at: serverTimestamp() }));
  await assertFails(oy(db, 'ayse', 'run1-0', { choice: 'a', at: Timestamp.fromMillis(Date.now()) }));
  await assertFails(oy(db, 'ayse', 'run1-0', { choice: 'a', at: serverTimestamp(), agirlik: 5 }));
  await assertFails(oy(db, 'ayse', 'run1-0', { choice: 'a' }));
});

test('oylar: kişi yalnızca kendi oyunu görür; sayımı yalnızca yönetici yapar', async () => {
  await oylamaDurumu();
  await katilimci('ayse');
  await katilimci('mehmet');
  await assertSucceeds(oy(kullanici('ayse')));
  await assertSucceeds(getDoc(doc(kullanici('ayse'), 'matches/run1-0/votes/ayse')));
  await assertFails(getDoc(doc(kullanici('mehmet'), 'matches/run1-0/votes/ayse')));
  await assertFails(getDocs(collection(kullanici('ayse'), 'matches/run1-0/votes')));
  await assertFails(getCountFromServer(collection(kullanici('ayse'), 'matches/run1-0/votes')));
  const sayim = await assertSucceeds(getCountFromServer(collection(yonetici(), 'matches/run1-0/votes')));
  if (sayim.data().count !== 1) throw new Error(`Beklenen 1 oy, bulunan ${sayim.data().count}`);
});

// ───────── Diğer ─────────

test('eski saat koleksiyonu artık kapalı (saat Hosting başlığından ölçülür)', async () => {
  await assertFails(setDoc(doc(kullanici('ayse'), 'clocks/ayse'), { t: serverTimestamp() }));
});

test('tanımsız koleksiyonlar kapalı', async () => {
  await assertFails(setDoc(doc(kullanici(), 'baska/x'), { a: 1 }));
  await assertFails(getDoc(doc(kullanici(), 'baska/x')));
});
