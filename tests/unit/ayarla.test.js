import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ayarla, dogrula } from '../../scripts/ayarla.mjs';

const KOK = new URL('../../', import.meta.url);

function geciciKopya() {
  const dizin = mkdtempSync(join(tmpdir(), 'ayarla-'));
  const yollar = { kurallar: join(dizin, 'firestore.rules'), firebaserc: join(dizin, '.firebaserc') };
  copyFileSync(new URL('firestore.rules', KOK), yollar.kurallar);
  copyFileSync(new URL('.firebaserc', KOK), yollar.firebaserc);
  return yollar;
}

const PROJE = 'deneme-proje-1';
const UID = 'AbCdEf1234567890XyZ';

test('ayarla: UID ve proje kimliğini yazar, ikinci çalıştırma dosyaları değiştirmez', () => {
  const yollar = geciciKopya();
  const ilk = ayarla(PROJE, UID, yollar);
  assert.ok(ilk.every((s) => s.degisti));
  const kurallar = readFileSync(yollar.kurallar, 'utf8');
  assert.match(kurallar, new RegExp(`function adminUid\\(\\)\\s*\\{\\s*return '${UID}';`));
  assert.equal(JSON.parse(readFileSync(yollar.firebaserc, 'utf8')).projects.default, PROJE);

  const rcOnce = readFileSync(yollar.firebaserc, 'utf8');
  const ikinci = ayarla(PROJE, UID, yollar);
  assert.ok(ikinci.every((s) => !s.degisti));
  assert.equal(readFileSync(yollar.kurallar, 'utf8'), kurallar);
  assert.equal(readFileSync(yollar.firebaserc, 'utf8'), rcOnce);
});

test('ayarla: mevcut değer ne olursa olsun üzerine yazar; kuralların geri kalanı korunur', () => {
  const yollar = geciciKopya();
  ayarla(PROJE, UID, yollar);
  const once = readFileSync(yollar.kurallar, 'utf8');
  const sonuc = ayarla('baska-proje-2', 'ZzYy9876543210QqWw', yollar);
  assert.equal(sonuc[0].onceki, UID);
  const sonra = readFileSync(yollar.kurallar, 'utf8');
  assert.equal(sonra.replace('ZzYy9876543210QqWw', UID), once);
});

test('dogrula: geçersiz proje kimliği ve UID reddedilir', () => {
  for (const kotu of ['', 'kisa', 'BuyukHarf-proje', 'bosluk var proje', 'a'.repeat(31), 'proje_alt']) {
    assert.throws(() => dogrula(kotu, UID), /Proje kimliği/, kotu);
  }
  for (const kotu of ['', 'kisa123', 'uid-tire-var-123', "uid'tirnak12345", 'a'.repeat(129)]) {
    assert.throws(() => dogrula(PROJE, kotu), /UID/, kotu);
  }
  assert.doesNotThrow(() => dogrula(PROJE, UID));
});

test('depodaki firestore.rules ve .firebaserc yer tutucu değerleri taşır (gerçek kimlik yok)', () => {
  assert.match(readFileSync(new URL('firestore.rules', KOK), 'utf8'), /return 'YONETICI-UID-BURAYA';/);
  assert.equal(JSON.parse(readFileSync(new URL('.firebaserc', KOK), 'utf8')).projects.default, 'firebase-proje-kimligin');
});
