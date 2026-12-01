// Sunucu saatiyle telefon saati arasındaki farkı ölçer.
// Geri sayımlar hep sunucu saatine göre hesaplanır; böylece herkes aynı anda aynı saniyeyi görür.

import { db, doc, setDoc, getDocFromServer, serverTimestamp } from './firebase.js';

let fark = 0;
let sonEsitleme = 0;
let devam = null;

export function sunucuSimdi() {
  return Date.now() + fark;
}

export function saatFarki() {
  return fark;
}

export async function saatEsitle(uid, zorla = false) {
  if (!uid) return;
  if (!zorla && Date.now() - sonEsitleme < 5 * 60 * 1000) return;
  if (devam) return devam;
  devam = (async () => {
    try {
      const ref = doc(db, 'clocks', uid);
      const t0 = Date.now();
      await setDoc(ref, { t: serverTimestamp() });
      const t1 = Date.now();
      const snap = await getDocFromServer(ref);
      const t = snap.get('t');
      if (t && typeof t.toMillis === 'function') {
        fark = t.toMillis() - (t0 + t1) / 2;
        sonEsitleme = Date.now();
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
