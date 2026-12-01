// Sunucu saatiyle telefon saati arasındaki farkı ölçer; geri sayımlar hep sunucu saatine göre hesaplanır.
//
// Firestore'a yazmadan ölçeriz: Firebase Hosting her yanıta saniye çözünürlüklü bir `Date` başlığı ekler.
// /saat.txt adresine art arda küçük HEAD istekleri atıp başlıktaki saniyenin değiştiği anı yakalarız;
// o an telefon saatinde ne zamana denk geliyorsa fark odur. Gidiş-dönüşü uzun (yavaş/takılan) örnekler
// atılır, en dar aralıklı ölçüm tutulur. Oy sayımının doğruluğu bu ölçüme bağlı değildir (kurallar korur);
// bu yalnızca ekrandaki sayaçların herkeste aynı anda bitmesi içindir.

let fark = 0;
let olculdu = false;
let enIyiHata = Infinity;
let sonOlcum = 0;
let devam = null;
let ardisikBasarisiz = 0;

const EN_FAZLA_GIDIS_DONUS = 700;
const ARALIK = 110;

export function sunucuSimdi() {
  return Date.now() + fark;
}

export function saatFarki() {
  return fark;
}

export function saatOlculduMu() {
  return olculdu;
}

const bekle = (ms) => new Promise((r) => setTimeout(r, ms));

async function ornek() {
  const t0 = Date.now();
  const iptal = new AbortController();
  const zaman = setTimeout(() => iptal.abort(), 2500);
  let yanit;
  try {
    yanit = await fetch(`/saat.txt?t=${t0}`, { method: 'HEAD', cache: 'no-store', signal: iptal.signal });
  } finally {
    clearTimeout(zaman);
  }
  const t1 = Date.now();
  const tarih = Date.parse(yanit.headers.get('date') || '');
  if (!Number.isFinite(tarih)) throw new Error('date-yok');
  return { t0, t1, sn: tarih };
}

/**
 * Bir ölçüm turu (genelde ~1 sn, en fazla ~7 sn): art arda gelen iki hızlı örnek arasında saniye geçişini yakalar.
 * Yavaş örnek zinciri böler; geçiş yakalanamazsa en hızlı tek örnekten kaba tahmin yapılır.
 */
async function olc() {
  let onceki = null;
  let enHizli = null;
  let enYavas = null;
  const bitis = Date.now() + 7000;
  while (Date.now() < bitis) {
    let s;
    try {
      s = await ornek();
    } catch {
      onceki = null;
      await bekle(ARALIK);
      continue;
    }
    const sure = s.t1 - s.t0;
    if (sure > EN_FAZLA_GIDIS_DONUS) {
      if (!enYavas || sure < enYavas.t1 - enYavas.t0) enYavas = s;
      onceki = null;
    } else {
      if (!enHizli || sure < enHizli.t1 - enHizli.t0) enHizli = s;
      if (onceki && s.sn > onceki.sn) {
        // Sunucu saati, önceki örneğin damgasıyla bu örneğin damgası arasında s.sn'ye geçti.
        const oncekiOrta = (onceki.t0 + onceki.t1) / 2;
        const buOrta = (s.t0 + s.t1) / 2;
        const gecis = (oncekiOrta + buOrta) / 2;
        const hata = (buOrta - oncekiOrta) / 2 + sure / 2;
        return { fark: s.sn - gecis, hata };
      }
      onceki = s;
    }
    await bekle(ARALIK);
  }
  if (!enHizli && enYavas) enHizli = enYavas;
  if (enHizli) {
    // Saniyenin ortası varsayımı (yavaş örnekte hata payı daha geniştir ama yine de sınırlıdır).
    return { fark: enHizli.sn + 500 - (enHizli.t0 + enHizli.t1) / 2, hata: 500 + (enHizli.t1 - enHizli.t0) / 2 };
  }
  return null;
}

/** Saati eşitler. Daha dar hatalı bir ölçüm gelirse onu kullanır. */
export function saatEsitle(zorla = false) {
  if (devam) return devam;
  if (!zorla && Date.now() - sonOlcum < 3 * 60 * 1000) return Promise.resolve();
  devam = (async () => {
    try {
      const sonuc = await olc();
      if (sonuc) {
        sonOlcum = Date.now();
        ardisikBasarisiz = 0;
        // Daha dar hatalı (ya da benzer) ölçüm gelirse onu kullan. Yeni ölçüm eskisiyle iki hata
        // payının toplamından fazla çelişiyorsa telefon saati değişmiştir (ör. otomatik saat düzeltmesi):
        // eski ölçüm artık geçersizdir.
        const celiski = olculdu && Math.abs(sonuc.fark - fark) > sonuc.hata + enIyiHata;
        if (sonuc.hata <= enIyiHata + 150 || !olculdu || celiski) {
          fark = sonuc.fark;
          enIyiHata = sonuc.hata;
          olculdu = true;
        }
      } else if (++ardisikBasarisiz <= 10) {
        // Ağ çok yavaştı: birkaç saniye sonra yeniden dene.
        setTimeout(() => saatEsitle(true), 3000);
      }
    } catch (e) {
      console.warn('Saat eşitlenemedi', e);
    } finally {
      devam = null;
    }
  })();
  return devam;
}

/** Firestore zaman damgası ya da tahmini değerden milisaniye. */
export function ms(ts) {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return null;
}
