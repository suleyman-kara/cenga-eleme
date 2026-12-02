// Küçük, bağımlılıksız ZIP yazıcı. Yalnızca STORE (sıkıştırmasız): JPEG zaten sıkışık.
// Dosya adları UTF-8 (genel amaçlı bit 11), Türkçe karakterler bozulmaz. 4 GB altı dosyalar için.

const TABLO = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bayt) {
  let c = 0xffffffff;
  for (let i = 0; i < bayt.length; i++) c = TABLO[(c ^ bayt[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosZaman(d) {
  const yil = Math.max(1980, d.getFullYear());
  return {
    saat: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    gun: ((yil - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** dosyalar: [{ ad, veri: Uint8Array | string }] → Blob (application/zip). */
export function zipOlustur(dosyalar, tarih = new Date()) {
  const enc = new TextEncoder();
  const { saat, gun } = dosZaman(tarih);
  const parcalar = [];
  const merkez = [];
  let konum = 0;
  for (const d of dosyalar) {
    const ad = enc.encode(d.ad);
    const veri = typeof d.veri === 'string' ? enc.encode(d.veri) : d.veri;
    const crc = crc32(veri);
    const yerel = new DataView(new ArrayBuffer(30));
    yerel.setUint32(0, 0x04034b50, true);
    yerel.setUint16(4, 20, true); // gereken sürüm
    yerel.setUint16(6, 0x0800, true); // UTF-8 ad
    yerel.setUint16(8, 0, true); // STORE
    yerel.setUint16(10, saat, true);
    yerel.setUint16(12, gun, true);
    yerel.setUint32(14, crc, true);
    yerel.setUint32(18, veri.length, true);
    yerel.setUint32(22, veri.length, true);
    yerel.setUint16(26, ad.length, true);
    yerel.setUint16(28, 0, true);
    parcalar.push(new Uint8Array(yerel.buffer), ad, veri);

    const m = new DataView(new ArrayBuffer(46));
    m.setUint32(0, 0x02014b50, true);
    m.setUint16(4, 20, true);
    m.setUint16(6, 20, true);
    m.setUint16(8, 0x0800, true);
    m.setUint16(10, 0, true);
    m.setUint16(12, saat, true);
    m.setUint16(14, gun, true);
    m.setUint32(16, crc, true);
    m.setUint32(20, veri.length, true);
    m.setUint32(24, veri.length, true);
    m.setUint16(28, ad.length, true);
    m.setUint32(42, konum, true);
    merkez.push(new Uint8Array(m.buffer), ad);
    konum += 30 + ad.length + veri.length;
  }
  const merkezBoyut = merkez.reduce((t, p) => t + p.length, 0);
  const son = new DataView(new ArrayBuffer(22));
  son.setUint32(0, 0x06054b50, true);
  son.setUint16(8, dosyalar.length, true);
  son.setUint16(10, dosyalar.length, true);
  son.setUint32(12, merkezBoyut, true);
  son.setUint32(16, konum, true);
  return new Blob([...parcalar, ...merkez, new Uint8Array(son.buffer)], { type: 'application/zip' });
}
