// Turnuva sürerken ekranın kararmasını engeller (destekleyen tarayıcılarda).

let kilit = null;
let istek = false;

async function al() {
  if (!istek || kilit || document.visibilityState !== 'visible') return;
  if (!('wakeLock' in navigator)) return;
  try {
    kilit = await navigator.wakeLock.request('screen');
    kilit.addEventListener('release', () => {
      kilit = null;
    });
  } catch {
    kilit = null;
  }
}

export function uyanikTut(acik) {
  istek = !!acik;
  if (istek) {
    al();
  } else if (kilit) {
    kilit.release().catch(() => {});
    kilit = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') al();
});
