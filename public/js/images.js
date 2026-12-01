// Telefonda çekilen fotoğrafı küçültüp JPEG veri adresine çevirir.
// Firestore belgesi en fazla 1 MiB olabilir; eserleri ~150–350 KB arasında tutarız.
// Büyük (12 MP) fotoğraf yalnızca bir kez küçültülür; sonraki adımlar (döndürme, küçük resim)
// bu küçük kopyadan yapılır ve JPEG kodlaması toBlob ile ana iş parçacığını kilitlemeden yapılır.

const BUYUK = { kenar: 1080, kalite: 0.82, sinir: 480_000 };
const KUCUK = { kenar: 320, kalite: 0.72, sinir: 90_000 };
const CALISMA_KENARI = 1080;

const ACILAMADI =
  'Bu fotoğraf açılamadı. iPhone kullanıyorsan Ayarlar > Kamera > Biçimler bölümünden "En Uyumlu"yu seç ya da fotoğrafın ekran görüntüsünü alıp onu yükle.';

function boyut(kaynak) {
  return { w: kaynak.naturalWidth || kaynak.width, h: kaynak.naturalHeight || kaynak.height };
}

/** Arka plan işçisiyle çöz ve küçült (destekleyen tarayıcılarda). Olmazsa null. */
function iscideCozumle(dosya) {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return Promise.resolve(null);
  return new Promise((coz) => {
    let isci;
    try {
      isci = new Worker('/js/foto-isci.js');
    } catch {
      return coz(null);
    }
    const bitir = (sonuc) => {
      clearTimeout(zaman);
      isci.terminate();
      coz(sonuc);
    };
    const zaman = setTimeout(() => bitir(null), 30_000);
    isci.onmessage = (e) => bitir(e.data && e.data.ok ? e.data.bmp : null);
    isci.onerror = () => bitir(null);
    isci.postMessage({ dosya, kenar: CALISMA_KENARI });
  });
}

async function cozumle(dosya) {
  const isciden = await iscideCozumle(dosya);
  if (isciden) return isciden;
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(dosya, { imageOrientation: 'from-image' });
    } catch {
      /* bu tarayıcı biçimi çözemedi ya da seçenekleri desteklemiyor: <img> ile dene */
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

/**
 * Dosyayı okur ve hemen en uzun kenarı 1080 px olan bir çalışma tuvaline küçültür.
 * Büyük orijinal bellekte tutulmaz.
 */
export async function dosyaOku(dosya) {
  if (!dosya || (dosya.type && !/^image\//.test(dosya.type))) throw new Error('Bu dosya bir fotoğraf değil.');
  let kaynak;
  try {
    kaynak = await cozumle(dosya);
  } catch {
    throw new Error(ACILAMADI);
  }
  try {
    const { w, h } = boyut(kaynak);
    if (!w || !h) throw new Error(ACILAMADI);
    const olcek = Math.min(1, CALISMA_KENARI / Math.max(w, h));
    const tuval = document.createElement('canvas');
    tuval.width = Math.max(1, Math.round(w * olcek));
    tuval.height = Math.max(1, Math.round(h * olcek));
    const c = tuval.getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.drawImage(kaynak, 0, 0, tuval.width, tuval.height);
    return tuval;
  } finally {
    if (typeof kaynak?.close === 'function') kaynak.close();
  }
}

/** Kaynağı döndürüp en uzun kenarı `kenar` olacak şekilde yeni tuvale çizer. */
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

function jpegBlob(tuval, kalite) {
  return new Promise((coz) => {
    if (typeof tuval.toBlob !== 'function') return coz(null);
    tuval.toBlob((b) => coz(b), 'image/jpeg', kalite);
  });
}

function veriAdresi(blob) {
  return new Promise((coz, reddet) => {
    const r = new FileReader();
    r.onload = () => coz(String(r.result));
    r.onerror = () => reddet(r.error);
    r.readAsDataURL(blob);
  });
}

async function jpeg(kaynak, ceyrek, ayar) {
  let kenar = ayar.kenar;
  for (let deneme = 0; deneme < 6; deneme++) {
    const tuval = ciz(kaynak, ceyrek, kenar);
    for (let q = ayar.kalite; q >= 0.5; q -= 0.08) {
      const blob = await jpegBlob(tuval, q);
      const veri = blob ? await veriAdresi(blob) : tuval.toDataURL('image/jpeg', q);
      if (!veri.startsWith('data:image/jpeg;base64,')) throw new Error('Bu tarayıcı JPEG üretemiyor.');
      if (veri.length <= ayar.sinir) return veri;
    }
    kenar = Math.round(kenar * 0.8);
  }
  throw new Error('Fotoğraf yeterince küçültülemedi.');
}

/** Kayıt için tam boy ve küçük resmi hazırlar. */
export async function hazirla(kaynak, ceyrek = 0) {
  const image = await jpeg(kaynak, ceyrek, BUYUK);
  const thumb = await jpeg(kaynak, ceyrek, KUCUK);
  return { image, thumb };
}

export function gecerliGorsel(veri) {
  return typeof veri === 'string' && veri.startsWith('data:image/jpeg;base64,') ? veri : null;
}
