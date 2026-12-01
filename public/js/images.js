// Telefonda çekilen fotoğrafı küçültüp JPEG veri adresine çevirir.
// Firestore belgesi en fazla 1 MiB olabilir; eserleri ~150–600 KB arasında tutarız.

const BUYUK = { kenar: 1280, kalite: 0.82, sinir: 700_000 };
const KUCUK = { kenar: 320, kalite: 0.72, sinir: 90_000 };

export async function dosyaOku(dosya) {
  if (!dosya || !/^image\//.test(dosya.type || 'image/')) throw new Error('Bu dosya bir fotoğraf değil.');
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(dosya, { imageOrientation: 'from-image' });
    } catch {
      /* eski tarayıcı: <img> ile dene */
    }
  }
  const url = URL.createObjectURL(dosya);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function boyut(kaynak) {
  return { w: kaynak.naturalWidth || kaynak.width, h: kaynak.naturalHeight || kaynak.height };
}

/** Kaynağı döndürüp en uzun kenarı `kenar` olacak şekilde tuvale çizer. */
export function ciz(kaynak, ceyrek = 0, kenar = BUYUK.kenar) {
  const { w, h } = boyut(kaynak);
  if (!w || !h) throw new Error('Fotoğraf okunamadı.');
  const olcek = Math.min(1, kenar / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * olcek));
  const ch = Math.max(1, Math.round(h * olcek));
  const yan = ceyrek % 2 === 1;
  const tuval = document.createElement('canvas');
  tuval.width = yan ? ch : cw;
  tuval.height = yan ? cw : ch;
  const c = tuval.getContext('2d');
  c.fillStyle = '#fbf9f3';
  c.fillRect(0, 0, tuval.width, tuval.height);
  c.imageSmoothingQuality = 'high';
  c.translate(tuval.width / 2, tuval.height / 2);
  c.rotate((ceyrek % 4) * (Math.PI / 2));
  c.drawImage(kaynak, -cw / 2, -ch / 2, cw, ch);
  return tuval;
}

function jpeg(kaynak, ceyrek, ayar) {
  let kenar = ayar.kenar;
  for (let deneme = 0; deneme < 6; deneme++) {
    const tuval = ciz(kaynak, ceyrek, kenar);
    for (let q = ayar.kalite; q >= 0.5; q -= 0.08) {
      const veri = tuval.toDataURL('image/jpeg', q);
      if (!veri.startsWith('data:image/jpeg;base64,')) throw new Error('Bu tarayıcı JPEG üretemiyor.');
      if (veri.length <= ayar.sinir) return veri;
    }
    kenar = Math.round(kenar * 0.8);
  }
  throw new Error('Fotoğraf yeterince küçültülemedi.');
}

/** Kayıt için tam boy ve küçük resmi hazırlar. */
export function hazirla(kaynak, ceyrek = 0) {
  return { image: jpeg(kaynak, ceyrek, BUYUK), thumb: jpeg(kaynak, ceyrek, KUCUK) };
}

export function gecerliGorsel(veri) {
  return typeof veri === 'string' && veri.startsWith('data:image/jpeg;base64,') ? veri : null;
}
