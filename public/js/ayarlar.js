// Etkinliğe özgü metinler ve süreler tek yerde. Kendi etkinliğin için buradaki değerleri değiştir.
// Not: public/index.html içindeki <title> ve meta açıklaması statik bir varsayılandır
// (JavaScript çalışmadan önce görünür); etkinlik adını değiştirirsen onları da güncelle.
// Depolama anahtarları (ör. 'cenga-oylar') bilerek değiştirilmedi: mevcut kullanıcıların kayıtları korunur.

export const ayarlar = {
  etkinlikAdi: 'Seramik Boyama Turnuvası',
  ustEtiket: 'CENGA · Seramik atölyesi',
  markaKisa: 'CENGA',
  // Paylaşım metni/başlığı ve indirilen rapor başlığı:
  paylasimAdi: 'CENGA Seramik Boyama Turnuvası',
  raporBasligi: 'CENGA seramik boyama turnuvası',
  sureler: { introMs: 3000, voteMs: 10000, resultMs: 4000 },
};

export default ayarlar;
