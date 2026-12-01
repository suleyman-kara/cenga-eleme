// Fotoğrafı arka planda (Web Worker) çözer ve küçültür; ana iş parçacığı ve arayüz donmaz.
// Girdi: { dosya: File, kenar: number }. Çıktı: { ok: true, bmp: ImageBitmap } ya da { ok: false }.
self.onmessage = async (e) => {
  const { dosya, kenar } = e.data || {};
  try {
    const kaynak = await createImageBitmap(dosya, { imageOrientation: 'from-image' });
    const olcek = Math.min(1, kenar / Math.max(kaynak.width, kaynak.height));
    const w = Math.max(1, Math.round(kaynak.width * olcek));
    const h = Math.max(1, Math.round(kaynak.height * olcek));
    const tuval = new OffscreenCanvas(w, h);
    const c = tuval.getContext('2d');
    c.imageSmoothingQuality = 'high';
    c.drawImage(kaynak, 0, 0, w, h);
    kaynak.close();
    const bmp = tuval.transferToImageBitmap();
    self.postMessage({ ok: true, bmp }, [bmp]);
  } catch {
    self.postMessage({ ok: false });
  }
};
