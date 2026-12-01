// Uçtan uca testler için ortak yardımcılar.
// Uygulama SDK'yı ve yazı tiplerini kendi alan adından yükler; testler internet olmadan,
// emülatörlere karşı çalışır. Dışarıya giden istekler (olursa) kesilir.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

export function playwrightYukle() {
  try {
    return require('playwright');
  } catch {
    return null;
  }
}

export const KOK = process.env.E2E_URL || 'http://127.0.0.1:5000';
export const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}`;
export const FIRESTORE = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}`;
export const PROJE = 'demo-cenga';

const kurallar = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
/** Kurallardaki adminUid() değeri; test yönetici hesabı bu kimlikle açılır. */
export const ADMIN_UID = /function adminUid\(\)\s*\{\s*return '([^']+)'/.exec(kurallar)[1];
export const ADMIN_EPOSTA = 'yonetici@test.local';
export const ADMIN_SIFRE = 'test-sifresi-123';

export async function emulatorleriTemizle() {
  await fetch(`${FIRESTORE}/emulator/v1/projects/${PROJE}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`${AUTH}/emulator/v1/projects/${PROJE}/accounts`, { method: 'DELETE' });
}

/** Yönetici hesabını kurallardaki UID ile açar (emülatörün yönetici API'si). */
export async function yoneticiHesabiAc(eposta = ADMIN_EPOSTA, sifre = ADMIN_SIFRE, uid = ADMIN_UID) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJE}/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: uid, email: eposta, password: sifre }),
  });
  if (!r.ok) throw new Error(`Yönetici hesabı açılamadı: ${await r.text()}`);
}

/** Katılımcıyı onaylar (yönetici onayının yerine geçer). Belge henüz sunucuya ulaşmadıysa bekler. */
export async function katilimciOnayla(uid, deger = true) {
  const url = `${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents/participants/${uid}?updateMask.fieldPaths=approved&currentDocument.exists=true`;
  const son = Date.now() + 15_000;
  for (;;) {
    const r = await fetch(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
      body: JSON.stringify({ fields: { approved: { booleanValue: deger } } }),
    });
    if (r.ok) return;
    if (Date.now() > son) throw new Error(`Onaylanamadı: ${await r.text()}`);
    await new Promise((c) => setTimeout(c, 150));
  }
}

/** Sayfadaki oturumun kullanıcı kimliği (katıldıktan sonra). */
export async function sayfaUid(sayfa) {
  return sayfa.evaluate(async () => (await import('/js/firebase.js')).auth.currentUser?.uid || null);
}

/** Katılmış ama onay bekleyen tüm katılımcıları onaylar. */
export async function bekleyenleriOnayla() {
  const r = await fetch(`${FIRESTORE}/v1/projects/${PROJE}/databases/(default)/documents/participants?pageSize=300`, { headers: { authorization: 'Bearer owner' } });
  const j = await r.json();
  for (const d of j.documents || []) {
    if (!('approved' in (d.fields || {}))) await katilimciOnayla(d.name.split('/').pop());
  }
}

const SDK = new URL('../../node_modules/firebase/', import.meta.url);

/** Mobil bir tarayıcı bağlamı açar ve ağ isteklerini yerele yönlendirir. */
export async function telefon(tarayici, { genislik = 390, yukseklik = 844 } = {}) {
  const ctx = await tarayici.newContext({
    viewport: { width: genislik, height: yukseklik },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: 'tr-TR',
  });
  await ctx.route(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/(firebase-[a-z]+\.js)$/, async (route) => {
    const dosya = /\/(firebase-[a-z]+\.js)$/.exec(route.request().url())[1];
    await route.fulfill({ status: 200, contentType: 'text/javascript', body: readFileSync(new URL(dosya, SDK)) });
  });
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  // WebChannel bağlantı yoklaması (internet yok): sessizce boş görsel ver.
  await ctx.route(/www\.google\.com\/images\//, (route) => route.fulfill({ status: 204, body: '' }));
  const sayfa = await ctx.newPage();
  const hatalar = [];
  sayfa.on('pageerror', (e) => hatalar.push(`pageerror: ${e.message}`));
  sayfa.on('console', (m) => {
    if (m.type() === 'error') hatalar.push(`console: ${m.text()}`);
  });
  return { ctx, sayfa, hatalar };
}

/** Bir sayfada test için renkli bir JPEG üretir (dosya seçicisine verilecek). */
export async function ornekFoto(sayfa, renk, yazi) {
  const veri = await sayfa.evaluate(
    ([renk, yazi]) => {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 1200;
      const x = c.getContext('2d');
      x.fillStyle = '#e6e1d8';
      x.fillRect(0, 0, 900, 1200);
      x.fillStyle = renk;
      x.beginPath();
      x.arc(450, 600, 320, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = '#fbf9f3';
      x.font = 'bold 160px sans-serif';
      x.textAlign = 'center';
      x.fillText(yazi, 450, 660);
      return c.toDataURL('image/jpeg', 0.9);
    },
    [renk, yazi],
  );
  return Buffer.from(veri.split(',')[1], 'base64');
}

export const bekle = (ms) => new Promise((r) => setTimeout(r, ms));
