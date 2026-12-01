// Turnuva sürerken ekranın kararmasını engeller (destekleyen tarayıcılarda).

let kilit = null;
let istek = false;
let aliniyor = null;

async function al() {
  if (!istek || kilit || aliniyor || document.visibilityState !== 'visible') return;
  if (!('wakeLock' in navigator)) return;
  aliniyor = navigator.wakeLock
    .request('screen')
    .then((k) => {
      if (!istek) {
        // Beklerken vazgeçildi: hemen bırak.
        k.release().catch(() => {});
        return;
      }
      kilit = k;
      k.addEventListener('release', () => {
        if (kilit === k) kilit = null;
      });
    })
    .catch(() => {})
    .finally(() => {
      aliniyor = null;
    });
  await aliniyor;
}

export function uyanikTut(acik) {
  if (istek === !!acik && (acik ? kilit || aliniyor : !kilit)) return;
  istek = !!acik;
  if (istek) {
    al();
  } else if (kilit) {
    const k = kilit;
    kilit = null;
    k.release().catch(() => {});
  }
}

export function uyanikMi() {
  return !!kilit;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') al();
});
