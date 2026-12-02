// Turnuva sonrası çıktı: saf fonksiyonlar (veri, rapor, CSV) ve ZIP toplayıcı.
import { zipOlustur } from './zip.js';
import { ayarlar } from './ayarlar.js';

const PAD = (n) => String(n).padStart(2, '0');

/** Dosya adında güvenli kısım: Türkçe harfler kalır, yol/denetim karakterleri gider. */
export function guvenliAd(ad) {
  const t = String(ad || '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 40)
    .trim();
  return t || 'adsiz';
}

/** Durum + sanatçı listesi ([{ id, ad }]) → düz çıktı nesnesi. */
export function ciktiVerisi(durum, sanatcilar = []) {
  const b = durum?.bracket || { R: 0, turlar: [], eslesmeler: [] };
  const es = b.eslesmeler || [];
  const adlar = new Map((sanatcilar || []).filter((e) => e && !String(e.id).startsWith('__')).map((e) => [e.id, e.ad]));
  const ad = (pid) => (pid ? adlar.get(pid) || '—' : null);

  // Eserler: sanatçı sırası, sonra ağaçta olup listede olmayanlar.
  const idler = [...adlar.keys()];
  for (const m of es) for (const p of [m.a, m.b]) if (p && !adlar.has(p) && !idler.includes(p)) idler.push(p);
  const kullanilan = new Set();
  const eserler = idler.map((id, i) => {
    const sira = i + 1;
    let dosya = `fotograflar/${PAD(sira)}-${guvenliAd(adlar.get(id))}.jpg`;
    for (let k = 2; kullanilan.has(dosya.toLowerCase()); k++) dosya = `fotograflar/${PAD(sira)}-${guvenliAd(adlar.get(id))} (${k}).jpg`;
    kullanilan.add(dosya.toLowerCase());
    return { sira, id, ad: ad(id), dosya };
  });
  const dosyaDe = new Map(eserler.map((e) => [e.id, e.dosya]));

  const turlar = (b.turlar || []).map((t, i) => {
    const r = i + 1;
    const maclar = es
      .filter((m) => m.r === r)
      .map((m, n) => {
        const kz = m.w ? m[m.w] : null;
        return {
          no: n + 1,
          a: ad(m.a),
          b: ad(m.b),
          aId: m.a || null,
          bId: m.b || null,
          oyA: m.va || 0,
          oyB: m.vb || 0,
          kazanan: kz ? ad(kz) : null,
          kazananId: kz || null,
          bay: !!m.bye,
          kura: !!m.tie && !m.bye,
        };
      });
    return { tur: r, ad: t.ad, maclar };
  });

  const final = es[es.length - 1];
  const kazPid = durum?.winner?.pid || (final?.w ? final[final.w] : null);
  const finalistPid = final?.w ? final[final.w === 'a' ? 'b' : 'a'] : null;
  const yariFinalistler = b.R >= 2 ? es.filter((m) => m.r === b.R - 1 && m.w && !m.bye).map((m) => m[m.w === 'a' ? 'b' : 'a']).filter(Boolean) : [];
  const yer = (pid) => (pid ? { id: pid, ad: ad(pid), dosya: dosyaDe.get(pid) || null } : null);
  const bitis = durum?.finishedAt;
  const bitisMs = bitis && typeof bitis.toMillis === 'function' ? bitis.toMillis() : bitis && bitis.seconds ? bitis.seconds * 1000 : typeof bitis === 'number' ? bitis : null;

  return {
    ozet: {
      baslik: ayarlar.raporBasligi,
      tarih: bitisMs ? new Date(bitisMs).toISOString() : null,
      eserSayisi: eserler.length,
      turSayisi: turlar.length,
      eslesmeSayisi: es.filter((m) => !m.bye).length,
      toplamOy: es.reduce((t, m) => t + (m.bye ? 0 : (m.va || 0) + (m.vb || 0)), 0),
      kazanan: durum?.winner?.name || ad(kazPid),
    },
    turlar,
    siralama: { kazanan: yer(kazPid), finalist: yer(finalistPid), yariFinalistler: yariFinalistler.map(yer) },
    eserler,
  };
}

const kac = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const yuzdeMetni = (a, b) => (a + b > 0 ? `%${Math.round((a / (a + b)) * 100)}` : '');

/** Kendi içinde tam, yazdırılabilir Türkçe rapor. Görseller ZIP içindeki göreli yollardır. */
export function raporHtml(veri) {
  const { ozet, turlar, siralama, eserler } = veri;
  const resim = (dosya, ad) => (dosya ? `<img src="${kac(dosya)}" alt="${kac(ad || '')}" loading="lazy">` : '');
  const tarih = ozet.tarih ? new Date(ozet.tarih).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const kaz = siralama.kazanan;
  const taraf = (m, t) => {
    const ad = t === 'a' ? m.a : m.b;
    const oy = t === 'a' ? m.oyA : m.oyB;
    const diger = t === 'a' ? m.oyB : m.oyA;
    const kz = m.kazananId && m.kazananId === (t === 'a' ? m.aId : m.bId);
    return `<td class="${kz ? 'kz' : ''}"><b>${kac(ad ?? '—')}</b>${m.bay ? '' : `<span>${oy} oy ${yuzdeMetni(oy, diger)}</span>`}</td>`;
  };
  const turHtml = turlar
    .map(
      (t) => `<section class="tur"><h2>${kac(t.ad)}</h2><table>${t.maclar
        .map((m) => {
          const not = m.bay ? 'Bay geçti' : m.kura ? 'Oylar eşit, kura ile belirlendi' : '';
          return `<tr><th>${m.no}</th>${taraf(m, 'a')}${m.bay ? '<td class="bay">Bay</td>' : taraf(m, 'b')}<td class="not">${m.kazanan ? `Kazanan: ${kac(m.kazanan)}` : ''}${not ? `<br><em>${not}</em>` : ''}</td></tr>`;
        })
        .join('')}</table></section>`,
    )
    .join('');
  const yerler = [
    siralama.finalist ? `<li><b>İkinci (finalist):</b> ${kac(siralama.finalist.ad)}</li>` : '',
    siralama.yariFinalistler.length ? `<li><b>Yarı finalistler:</b> ${siralama.yariFinalistler.map((y) => kac(y.ad)).join(', ')}</li>` : '',
  ].join('');
  return `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${kac(ozet.baslik)} - Sonuçlar</title>
<style>
*{box-sizing:border-box}body{font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1b1f;background:#fbf9f3;margin:0;padding:24px;max-width:900px;margin-inline:auto}
h1{font-size:28px;margin:0 0 4px}h2{font-size:20px;margin:28px 0 8px;border-bottom:2px solid #1b1b1f;padding-bottom:4px}
.alt{color:#555;margin:0 0 16px}
.kazanan{display:flex;gap:16px;align-items:center;background:#fff;border:2px solid #1b1b1f;border-radius:12px;padding:16px}
.kazanan img{width:140px;height:186px;object-fit:cover;border-radius:8px}.kazanan .ad{font-size:28px;font-weight:800;overflow-wrap:anywhere}
.kazanan ul{margin:8px 0 0;padding-left:18px}
table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
th{width:28px;color:#777}td span{display:block;font-size:13px;color:#555}td.kz{background:#fff3cf}td.bay{color:#777}td.not{font-size:13px;color:#444}
.galeri{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
.galeri figure{margin:0;break-inside:avoid}.galeri img{width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:8px;display:block;background:#eee}
.galeri figcaption{font-weight:700;margin-top:4px;overflow-wrap:anywhere}.galeri small{color:#777;font-weight:400}
.tur{break-inside:avoid}
@page{size:A4;margin:14mm}
@media print{body{background:#fff;padding:0;font-size:12px;max-width:none}.kazanan img{width:100px;height:133px}.galeri{grid-template-columns:repeat(4,1fr)}h2{break-after:avoid}}
</style></head><body>
<h1>${kac(ozet.baslik)}</h1>
<p class="alt">${kac(tarih)}${tarih ? ' · ' : ''}${ozet.eserSayisi} eser · ${ozet.eslesmeSayisi} eşleşme · ${ozet.toplamOy} oy</p>
<section class="kazanan">${kaz ? resim(kaz.dosya, kaz.ad) : ''}<div><div class="alt">Kazanan</div><div class="ad">${kac(ozet.kazanan ?? '—')}</div><ul>${yerler}</ul></div></section>
${turHtml}
<h2>Tüm eserler</h2>
<div class="galeri">${eserler.map((e) => `<figure>${resim(e.dosya, e.ad)}<figcaption>${kac(e.ad ?? '—')} <small>#${e.sira}</small></figcaption></figure>`).join('')}</div>
</body></html>
`;
}

const csvAlan = (v) => {
  const s = String(v ?? '');
  return /[",;\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Excel için UTF-8 BOM'lu CSV. */
export function sonuclarCsv(veri) {
  const satirlar = [['tur', 'eşleşme', 'A', 'B', 'A oy', 'B oy', 'kazanan', 'not (bay/kura)']];
  for (const t of veri.turlar) {
    for (const m of t.maclar) satirlar.push([t.ad, m.no, m.a ?? '', m.b ?? '', m.bay ? '' : m.oyA, m.bay ? '' : m.oyB, m.kazanan ?? '', m.bay ? 'bay' : m.kura ? 'kura' : '']);
  }
  return '﻿' + satirlar.map((s) => s.map(csvAlan).join(',')).join('\r\n') + '\r\n';
}

function dataUrlBayt(url) {
  const virgul = url.indexOf(',');
  const ikili = atob(url.slice(virgul + 1));
  const bayt = new Uint8Array(ikili.length);
  for (let i = 0; i < ikili.length; i++) bayt[i] = ikili.charCodeAt(i);
  return bayt;
}

/**
 * Tüm eserlerin görsellerini toplayıp ZIP üretir. kaynak: test için { eserGorseli, kucukResimler }.
 * ilerleme(yapilan, toplam) her eserden sonra çağrılır.
 */
export async function ciktiZipHazirla(durum, sanatcilar, ilerleme = () => {}, kaynak = null) {
  const k = kaynak || (await import('./store.js'));
  const veri = ciktiVerisi(durum, sanatcilar);
  const toplam = veri.eserler.length;
  const dosyalar = [];
  let yapilan = 0;
  ilerleme(0, toplam);
  for (const e of veri.eserler) {
    let url = null;
    try {
      url = await k.eserGorseli(e.id, false);
    } catch {
      try {
        url = (await k.kucukResimler([e.id])).get(e.id) || null;
      } catch {
        url = null;
      }
    }
    if (url) dosyalar.push({ ad: e.dosya, veri: dataUrlBayt(url) });
    else e.dosya = null;
    ilerleme(++yapilan, toplam);
  }
  for (const t of [veri.siralama.kazanan, veri.siralama.finalist, ...veri.siralama.yariFinalistler]) {
    if (t) t.dosya = veri.eserler.find((e) => e.id === t.id)?.dosya || null;
  }
  return zipOlustur([
    ...dosyalar,
    { ad: 'rapor.html', veri: raporHtml(veri) },
    { ad: 'sonuclar.csv', veri: sonuclarCsv(veri) },
    { ad: 'sonuclar.json', veri: JSON.stringify(veri, null, 2) },
  ]);
}
