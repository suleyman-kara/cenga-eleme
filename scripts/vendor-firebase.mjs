// Firebase JS SDK'nın tarayıcı (ESM) dosyalarını node_modules'tan public/vendor/firebase/ altına kopyalar.
// Böylece uygulama SDK'yı kendi alan adından yükler; CSP 'self' ile sınırlanır ve CDN'e bağımlılık kalmaz.
// Kullanım: npm run vendor   (firebase paket sürümünü güncelledikten sonra)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const kaynak = new URL('../node_modules/firebase/', import.meta.url);
const hedef = new URL('../public/vendor/firebase/', import.meta.url);
const surum = JSON.parse(readFileSync(new URL('package.json', kaynak), 'utf8')).version;
mkdirSync(hedef, { recursive: true });

for (const ad of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js']) {
  let icerik = readFileSync(new URL(ad, kaynak), 'utf8');
  // Diğer modüllerin firebase-app.js'i CDN adresinden içe aktarmasını göreli yola çevir.
  icerik = icerik.replace(/from\s*"https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-app\.js"/g, 'from"./firebase-app.js"');
  icerik = icerik.replace(/\/\/# sourceMappingURL=.*$/m, '');
  if (/from\s*"https?:\/\//.test(icerik)) throw new Error(`${ad} hâlâ dış adresten içe aktarıyor.`);
  writeFileSync(new URL(ad, hedef), `/* firebase@${surum} — node_modules/firebase/${ad} (scripts/vendor-firebase.mjs ile kopyalandı) */\n${icerik}`);
  console.log(`${ad} kopyalandı (firebase@${surum})`);
}
