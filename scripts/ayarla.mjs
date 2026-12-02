// Kurulum yardımcısı: Firebase proje kimliğini (.firebaserc) ve yönetici UID'sini (firestore.rules) yazar.
// Kullanım: npm run ayarla -- <proje-kimliği> <yönetici-uid>
// Tekrar çalıştırmak güvenlidir (aynı değerlerde dosyalar değişmez).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PROJE_DESENI = /^[a-z0-9-]{6,30}$/;
const UID_DESENI = /^[A-Za-z0-9]{10,128}$/;
const UID_KALIBI = /(function adminUid\(\)\s*\{\s*return ')([^']*)(';)/;

/** Girdileri doğrular; hata varsa Türkçe iletiyle Error fırlatır. */
export function dogrula(projeKimligi, uid) {
  if (!PROJE_DESENI.test(projeKimligi ?? '')) {
    throw new Error('Proje kimliği 6–30 karakter olmalı; yalnızca küçük harf, rakam ve tire (-) içerebilir.');
  }
  if (!UID_DESENI.test(uid ?? '')) {
    throw new Error('Yönetici UID\'si 10–128 karakter olmalı; yalnızca harf ve rakam içerebilir.');
  }
}

/**
 * Dosyaları günceller. Döndürdüğü liste: [{ dosya, onceki, yeni, degisti }].
 * @param {{ kurallar: string, firebaserc: string }} yollar
 */
export function ayarla(projeKimligi, uid, yollar) {
  dogrula(projeKimligi, uid);
  const sonuc = [];

  const kurallar = readFileSync(yollar.kurallar, 'utf8');
  const eslesme = UID_KALIBI.exec(kurallar);
  if (!eslesme) throw new Error(`${yollar.kurallar} içinde adminUid() işlevi bulunamadı.`);
  const yeniKurallar = kurallar.replace(UID_KALIBI, (_, a, __, c) => `${a}${uid}${c}`);
  if (yeniKurallar !== kurallar) writeFileSync(yollar.kurallar, yeniKurallar);
  sonuc.push({ dosya: 'firestore.rules (adminUid)', onceki: eslesme[2], yeni: uid, degisti: yeniKurallar !== kurallar });

  const rc = JSON.parse(readFileSync(yollar.firebaserc, 'utf8'));
  const oncekiProje = rc?.projects?.default ?? '';
  rc.projects = { ...(rc.projects ?? {}), default: projeKimligi };
  const yeniRc = JSON.stringify(rc, null, 2) + '\n';
  const degisti = oncekiProje !== projeKimligi;
  if (degisti) writeFileSync(yollar.firebaserc, yeniRc);
  sonuc.push({ dosya: '.firebaserc (projects.default)', onceki: oncekiProje, yeni: projeKimligi, degisti });
  return sonuc;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [projeKimligi, uid] = process.argv.slice(2);
  if (!projeKimligi || !uid) {
    console.error('Kullanım: npm run ayarla -- <proje-kimliği> <yönetici-uid>');
    process.exit(1);
  }
  try {
    const kok = new URL('../', import.meta.url);
    const sonuc = ayarla(projeKimligi, uid, {
      kurallar: fileURLToPath(new URL('firestore.rules', kok)),
      firebaserc: fileURLToPath(new URL('.firebaserc', kok)),
    });
    for (const s of sonuc) console.log(`${s.degisti ? 'güncellendi' : 'zaten ayarlı '}  ${s.dosya}: ${s.onceki} -> ${s.yeni}`);
  } catch (e) {
    console.error(`Hata: ${e.message}`);
    process.exit(1);
  }
}
