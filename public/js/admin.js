// Yönetici ekranları (Atölye teması).

import {
  db,
  auth,
  doc,
  collection,
  onSnapshot,
  setDoc,
  updateDoc,
  writeBatch,
  runTransaction,
  serverTimestamp,
  increment,
  signInWithEmailAndPassword,
  signOut,
} from './firebase.js';
import { sunucuSimdi, ms } from './clock.js';
import { ayarlar } from './ayarlar.js';
import { h, ikon, yildiz, cerceve, bildir, basHarf, onceMetni, yuzde, adTemizle } from './ui.js';
import { dosyaOku, hazirla } from './images.js';
import { kucukResimler, tumKucukResimler, kucukEkle, kucukSil, eserGorseli } from './store.js';
import { agacKur, baslangicDurumu, tahminiSure, turIciSira, siradaki, kazananEser, VARSAYILAN_SURELER, EN_AZ_ESER } from './bracket.js';
import { ciktiZipHazirla } from './cikti.js';
import { hostHatasi, hostDinle, toplamOy } from './host.js';

const durumRef = () => doc(db, 'state', 'current');

// ───────── Yönetici verisi (eser adları ve katılımcılar) ─────────

export const yon = { sanatcilar: null, katilimcilar: null };
let dinleyiciler = [];

/** Hata olursa birkaç saniye sonra yeniden abone olan dinleyici (son bilinen veri korunur). */
function kaliciDinle(yol, isle, ad) {
  let birak = () => {};
  let zaman = null;
  let bitti = false;
  const abone = () => {
    birak = onSnapshot(collection(db, yol), isle, (e) => {
      console.warn(`${ad} okunamadı, yeniden deneniyor`, e);
      if (bitti) return;
      clearTimeout(zaman);
      zaman = setTimeout(abone, 3000);
    });
  };
  abone();
  return () => {
    bitti = true;
    clearTimeout(zaman);
    birak();
  };
}

export function yoneticiVerisiniDinle(yenile) {
  yoneticiVerisiniBirak();
  dinleyiciler.push(
    kaliciDinle(
      'artists',
      (q) => {
        const liste = [];
        q.forEach((d) => {
          if (d.id.startsWith('__')) return;
          liste.push({ id: d.id, ad: String(d.get('name') || ''), t: ms(d.get('createdAt')) || 0 });
        });
        liste.sort((a, b) => a.t - b.t);
        yon.sanatcilar = liste;
        yenile();
      },
      'Eser adları',
    ),
    kaliciDinle(
      'participants',
      (q) => {
        const liste = [];
        q.forEach((d) => {
          const v = d.data();
          liste.push({ id: d.id, ad: String(v.name || ''), t: ms(v.joinedAt) || 0, approved: typeof v.approved === 'boolean' ? v.approved : null });
        });
        liste.sort((a, b) => a.t - b.t);
        yon.katilimcilar = liste;
        yenile();
      },
      'Katılımcılar',
    ),
  );
}

export function yoneticiVerisiniBirak() {
  dinleyiciler.forEach((d) => d());
  dinleyiciler = [];
  yon.sanatcilar = null;
  yon.katilimcilar = null;
}

// approved: true = onaylı (oy verebilir), null = onay bekliyor, false = çıkarıldı.
const aktifKatilimcilar = () => (yon.katilimcilar || []).filter((k) => k.approved !== false);
const onayliKatilimcilar = () => (yon.katilimcilar || []).filter((k) => k.approved === true);
const bekleyenKatilimcilar = () => (yon.katilimcilar || []).filter((k) => k.approved === null);

async function onayla(liste, deger = true) {
  for (let i = 0; i < liste.length; i += 400) {
    const batch = writeBatch(db);
    for (const k of liste.slice(i, i + 400)) batch.update(doc(db, 'participants', k.id), { approved: deger });
    await batch.commit();
  }
}

/** Yalnızca ekranda adı görülen kişileri onaylar (sonradan gelen ve görülmemiş biri onaylanmaz). */
async function gorulenleriOnayla(liste) {
  const hala = new Set(bekleyenKatilimcilar().map((k) => k.id));
  const onaylanacak = liste.filter((k) => hala.has(k.id));
  if (!onaylanacak.length) return;
  try {
    await onayla(onaylanacak);
    bildir(`${onaylanacak.length} kişi onaylandı.`);
  } catch (e) {
    islemHatasi(e);
  }
}

const adAnahtari = (ad) => String(ad || '').normalize('NFKC').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();

/**
 * Onay bekleyenlerin adlarını gösteren şerit; "Onayla" yalnızca bu adları onaylar.
 * Liste değiştiği anda buton kısa süre kilitlenir: yeni beliren ad görülmeden onaylanmasın.
 */
function onaySeridi({ listeBaglantisi = false } = {}) {
  const metin = h('p', { class: 'kucuk', style: { margin: '0', fontWeight: '800' } });
  const adlar = h('div', { class: 'cip-liste onay-adlari' });
  const buton = h('button', { class: 'btn btn-birincil btn-kucuk', type: 'button' }, ikon('onay', 18, 2.6), 'Hepsini onayla');
  const el = h(
    'div',
    { class: 'onay-serit', hidden: true, role: 'status' },
    h('div', { class: 'yigin', style: { gap: '6px', flex: '1', minWidth: '0' } }, metin, adlar),
    h('div', { class: 'yigin', style: { gap: '4px', alignItems: 'stretch' } }, buton, listeBaglantisi ? h('a', { class: 'baglanti', href: '#/yonetim/katilimcilar', style: { color: 'inherit' } }, 'Liste') : null),
  );
  let gosterilen = [];
  let imza = '';
  let kilit = null;
  buton.addEventListener('click', () => gorulenleriOnayla(gosterilen));
  return {
    el,
    guncelle() {
      const bek = bekleyenKatilimcilar();
      el.hidden = bek.length === 0;
      const yeni = bek.map((k) => `${k.id}:${k.ad}`).join('|');
      if (yeni === imza) return;
      imza = yeni;
      gosterilen = bek.slice();
      metin.textContent = `${bek.length} kişi onay bekliyor`;
      adlar.replaceChildren(...bek.map((k) => h('span', { class: 'cip' }, k.ad)));
      buton.disabled = true;
      clearTimeout(kilit);
      kilit = setTimeout(() => {
        buton.disabled = false;
      }, 1200);
    },
  };
}

// ───────── Ortak parçalar ─────────

function ustCubuk({ geri, baslik, sag }) {
  return h(
    'header',
    { class: 'yon-ust' },
    geri ? h('a', { class: 'btn-ikon', href: geri, 'aria-label': 'Geri' }, ikon('geri', 22, 2.2)) : h('span', { class: 'marka' }, ayarlar.markaKisa),
    h('span', { class: 'baslik-metin' }, geri ? baslik : ''),
    sag || null,
  );
}

function durumRozeti(s) {
  if (s?.status === 'running') return s.paused ? h('span', { class: 'rozet rozet-hazirlik' }, 'DURAKLATILDI') : h('span', { class: 'rozet rozet-canli' }, 'CANLI');
  if (s?.status === 'finished') return h('span', { class: 'rozet rozet-bitti' }, 'BİTTİ');
  return h('span', { class: 'rozet rozet-hazirlik' }, 'HAZIRLIK');
}

function sayfa(kok, ...parcalar) {
  const govde = h('main', { class: 'yon-govde' });
  kok.append(parcalar[0], govde);
  for (const p of parcalar.slice(1)) if (p) govde.append(p);
  return govde;
}

/** İki adımlı onay: ilk dokunuşta buton "Emin misin?" olur. */
// İki adımlı onayların "kurulmuş" durumu: liste yeniden çizilse de (ör. yeni biri katıldı) korunur.
const kurulu = new Map(); // anahtar → bitiş zamanı

function onayliButon(etiket, onayEtiketi, eylem, sinif = 'btn btn-tehlike', ariaEtiketi = null, anahtar = null) {
  let bekliyor = false;
  let zaman = null;
  const b = h('button', { class: sinif, type: 'button', 'aria-label': ariaEtiketi, 'data-anahtar': anahtar }, etiket);
  const kur = (kalan) => {
    bekliyor = true;
    b.textContent = onayEtiketi;
    if (ariaEtiketi) b.setAttribute('aria-label', `${ariaEtiketi}: onaylamak için tekrar dokun`);
    clearTimeout(zaman);
    zaman = setTimeout(() => {
      bekliyor = false;
      if (anahtar) kurulu.delete(anahtar);
      b.replaceChildren(etiket);
      if (ariaEtiketi) b.setAttribute('aria-label', ariaEtiketi);
    }, kalan);
  };
  if (anahtar && kurulu.get(anahtar) > Date.now()) kur(kurulu.get(anahtar) - Date.now());
  b.addEventListener('click', async () => {
    if (!bekliyor) {
      if (anahtar) kurulu.set(anahtar, Date.now() + 4000);
      kur(4000);
      return;
    }
    clearTimeout(zaman);
    if (anahtar) kurulu.delete(anahtar);
    bekliyor = false;
    b.disabled = true;
    try {
      await eylem();
    } finally {
      b.disabled = false;
      b.replaceChildren(etiket);
      if (ariaEtiketi) b.setAttribute('aria-label', ariaEtiketi);
    }
  });
  return b;
}

function islemHatasi(e, varsayilan = 'İşlem yapılamadı. Tekrar dene.') {
  console.warn(e);
  if (e?.code === 'permission-denied') bildir('Yetki reddedildi. Yönetici hesabıyla giriş yaptığından emin ol.');
  else if (e?.code === 'unavailable') bildir('Bağlantı yok. İnternetini kontrol et.');
  else bildir(e?.message && !e.code ? e.message : varsayilan);
}

export async function durumuHazirla(s) {
  if (s) return;
  await setDoc(durumRef(), { status: 'lobby', joinOpen: true, paintingCount: 0, paused: false }, { merge: true });
}

// ───────── Giriş ─────────

export function girisEkrani(kok) {
  const eposta = h('input', { id: 'eposta', type: 'email', autocomplete: 'username', inputmode: 'email', autocapitalize: 'off', spellcheck: 'false' });
  const sifre = h('input', { id: 'sifre', type: 'password', autocomplete: 'current-password' });
  const goster = h('button', { class: 'btn-ikon', type: 'button', 'aria-label': 'Şifreyi göster', 'aria-pressed': 'false' }, ikon('goz', 22));
  goster.addEventListener('click', () => {
    const acik = sifre.type === 'password';
    sifre.type = acik ? 'text' : 'password';
    goster.setAttribute('aria-pressed', String(acik));
    goster.setAttribute('aria-label', acik ? 'Şifreyi gizle' : 'Şifreyi göster');
    goster.replaceChildren(ikon(acik ? 'gozKapali' : 'goz', 22));
  });
  const hata = h('p', { class: 'kucuk hata-metni', role: 'alert' });
  const buton = h('button', { class: 'btn btn-birincil', type: 'submit' }, 'Giriş yap');
  let gonderiyor = false;

  async function gonder(e) {
    e.preventDefault();
    if (gonderiyor) return;
    hata.textContent = '';
    if (!eposta.value.trim() || !sifre.value) {
      hata.textContent = 'E-posta ve şifreyi yaz.';
      return;
    }
    gonderiyor = true;
    buton.disabled = true;
    buton.textContent = 'Giriş yapılıyor…';
    try {
      await signInWithEmailAndPassword(auth, eposta.value.trim(), sifre.value);
    } catch (err) {
      const kod = err?.code || '';
      hata.textContent =
        kod === 'auth/too-many-requests'
          ? 'Çok fazla deneme oldu. Biraz bekleyip tekrar dene.'
          : kod === 'auth/network-request-failed'
            ? 'Bağlantı yok. İnternetini kontrol et.'
            : 'E-posta ya da şifre hatalı.';
      buton.disabled = false;
      buton.textContent = 'Giriş yap';
    } finally {
      gonderiyor = false;
    }
  }

  sayfa(
    kok,
    ustCubuk({ sag: h('span', { class: 'etiket', style: { color: 'var(--gece-soluk)' } }, 'Yönetici') }),
    h('div', { class: 'yigin', style: { marginTop: '16px' } }, h('h1', { class: 'manset' }, 'Yönetici girişi'), h('p', { class: 'govde soluk' }, 'Eser eklemek ve turnuvayı yönetmek için giriş yap.')),
    h(
      'form',
      { class: 'yigin-3', novalidate: true, onSubmit: gonder },
      h('div', { class: 'alan' }, h('label', { for: 'eposta' }, 'E-posta'), eposta),
      h('div', { class: 'alan' }, h('label', { for: 'sifre' }, 'Şifre'), h('div', { class: 'sifre-kutu' }, sifre, goster)),
      hata,
      buton,
    ),
    h('p', { class: 'kucuk soluk' }, 'Yönetici hesabı kurulumda bir kez Firebase konsolundan açılır.'),
    h('a', { class: 'baglanti itele', href: '#/' }, ikon('geri', 18, 2.2), 'Katılımcı ekranına dön'),
  );
  setTimeout(() => eposta.focus(), 50);
  return {};
}

export function yetkisizEkrani(kok, c) {
  sayfa(
    kok,
    ustCubuk({}),
    h('h1', { class: 'baslik', style: { marginTop: '16px' } }, 'Bu hesap yönetici değil'),
    h('p', { class: 'govde soluk', style: { overflowWrap: 'anywhere' } }, `${c.user?.email || 'Bu hesap'} ile giriş yaptın. Bu hesabı yönetici yapmak için aşağıdaki kimliği firestore.rules dosyasındaki adminUid satırına yazıp yeniden yayınla (npm run deploy).`),
    h(
      'section',
      { class: 'kart yigin' },
      h('p', { class: 'etiket' }, 'Kullanıcı kimliğin (UID)'),
      h('p', { class: 'link-metni', id: 'uid' }, c.user?.uid || ''),
      h(
        'button',
        {
          class: 'btn btn-ikincil btn-kucuk',
          type: 'button',
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(c.user?.uid || '');
              bildir('Kimlik kopyalandı.');
            } catch {
              bildir(c.user?.uid || '', 8000);
            }
          },
        },
        ikon('kopyala', 18),
        'Kimliği kopyala',
      ),
    ),
    h('button', { class: 'btn btn-koyu', type: 'button', onClick: () => signOut(auth) }, 'Çıkış yap'),
    h('a', { class: 'baglanti', href: '#/' }, 'Katılımcı ekranına dön'),
  );
  return {};
}

// ───────── Panel (hazırlık) ─────────

export function panelEkrani(kok, c) {
  durumuHazirla(c.oyun).catch((e) => islemHatasi(e));
  const link = `${location.origin}/`;
  const eserSayi = h('span', { class: 'rakam' }, '…');
  const kisiSayi = h('span', { class: 'rakam' }, '…');
  const eserOnizleme = h('div', { class: 'onizleme' });
  const kisiOnizleme = h('div', { class: 'onizleme kisiler' });
  const baslatNot = h('p', { class: 'kucuk soluk ortada' });
  const baslat = h('a', { class: 'btn btn-koyu', href: '#/yonetim/baslat' }, 'Turnuvayı başlat', ikon('ileri', 20, 2.4));
  const onay = onaySeridi();

  async function kopyala() {
    try {
      await navigator.clipboard.writeText(link);
      bildir('Link kopyalandı.');
    } catch {
      bildir(link, 6000);
    }
  }
  async function paylas() {
    const metin = `${ayarlar.paylasimAdi}: oylamaya katıl`;
    if (navigator.share) {
      try {
        await navigator.share({ title: ayarlar.paylasimAdi, text: metin, url: link });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${metin}\n${link}`)}`, '_blank', 'noopener');
  }

  sayfa(
    kok,
    ustCubuk({ sag: durumRozeti(c.oyun) }),
    h('h1', { class: 'baslik', style: { fontSize: '26px', lineHeight: '32px', fontWeight: '800' } }, 'Yönetim paneli'),
    onay.el,
    h(
      'section',
      { class: 'kart yigin-3' },
      h('div', { class: 'yigin', style: { gap: '4px' } }, h('p', { class: 'etiket' }, 'Katılımcı linki'), h('p', { class: 'link-metni' }, link)),
      h(
        'div',
        { class: 'satir-esit' },
        h('button', { class: 'btn btn-ikincil btn-kucuk', type: 'button', onClick: kopyala }, ikon('kopyala', 18), 'Kopyala'),
        h('button', { class: 'btn btn-ikincil btn-kucuk', type: 'button', onClick: paylas }, ikon('paylas', 18), 'Paylaş'),
      ),
    ),
    h(
      'div',
      { class: 'satir-esit' },
      h('a', { class: 'kart sayac-kart', href: '#/yonetim/eserler' }, eserOnizleme, h('div', { class: 'sayac-alt' }, h('div', { class: 'sayi-kart' }, eserSayi, h('span', { class: 'kucuk soluk' }, 'eser')), ikon('sag', 20, 2.2))),
      h('a', { class: 'kart sayac-kart', href: '#/yonetim/katilimcilar' }, kisiOnizleme, h('div', { class: 'sayac-alt' }, h('div', { class: 'sayi-kart' }, kisiSayi, h('span', { class: 'kucuk soluk' }, 'katılımcı')), ikon('sag', 20, 2.2))),
    ),
    h('a', { class: 'btn btn-birincil', href: '#/yonetim/ekle', style: { minHeight: '64px' } }, ikon('kamera', 24), 'Fotoğraf çek, eser ekle'),
    h('div', { class: 'yigin itele' }, baslat, baslatNot, h('a', { class: 'baglanti', href: '#/' }, 'Katılımcı ekranını aç'), h('button', { class: 'baglanti', type: 'button', onClick: () => signOut(auth) }, 'Çıkış yap')),
  );

  let sonOnizleme = '';
  function guncelle(c2) {
    const eserler = yon.sanatcilar;
    const kisiler = aktifKatilimcilar();
    eserSayi.textContent = eserler ? String(eserler.length) : '…';
    kisiSayi.textContent = yon.katilimcilar ? String(kisiler.length) : '…';
    const n = eserler ? eserler.length : 0;
    const yeterli = n >= EN_AZ_ESER;
    baslat.setAttribute('aria-disabled', String(!yeterli));
    baslat.classList.toggle('pasif', !yeterli);
    baslatNot.textContent = yeterli
      ? `${n} eser hazır · ${n - 1} eşleşme · yaklaşık ${Math.max(1, Math.round(tahminiSure(n) / 60000))} dakika`
      : 'Başlatmak için en az 2 eser ekle.';
    kisiOnizleme.replaceChildren(...kisiler.slice(-3).map((k) => h('span', { class: 'avatar' }, basHarf(k.ad))));
    onay.guncelle();
    // Durum belgesindeki sayı eser listesinden saparsa düzelt.
    if (eserler && c2.oyun && c2.oyun.paintingCount !== n && c2.oyun.status !== 'running') {
      setDoc(durumRef(), { paintingCount: n }, { merge: true }).catch(() => {});
    }
    const ilk = (eserler || []).slice(-3).map((e) => e.id);
    const imza = ilk.join(',');
    if (imza !== sonOnizleme) {
      sonOnizleme = imza;
      kucukResimler(ilk)
        .then((harita) => {
          eserOnizleme.replaceChildren(...ilk.map((id) => h('span', { class: 'mini' }, harita.get(id) ? h('img', { src: harita.get(id), alt: '' }) : null)));
        })
        .catch(() => {});
    }
  }
  baslat.addEventListener('click', (e) => {
    if (baslat.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      bildir('Başlatmak için en az 2 eser ekle.');
    }
  });
  guncelle(c);
  return { guncelle };
}

// ───────── Eser ekle ─────────

export function ekleEkrani(kok, c) {
  let kaynak = null;
  let ceyrek = 0;
  let hazir = null;
  let kaydediyor = false;
  let eklenen = 0;
  let islemNo = 0; // her yeni fotoğraf/döndürme bir öncekini geçersiz kılar
  let isleniyor = false; // fotoğraf hazırlanırken kayıt kapalı (eski fotoğraf yeni adla kaydedilmesin)

  const kamera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const galeri = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const sayacRozet = h('span', { class: 'rozet rozet-cumle rozet-tamam', hidden: true });
  const alanKutu = h('div', { class: 'foto-alan' });
  const adGirdi = h('input', { id: 'boyayan', type: 'text', maxlength: 60, autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'done', placeholder: 'Örn. Elif Y.', 'aria-describedby': 'boyayan-yardim' });
  const adYardim = h('p', { class: 'yardim', id: 'boyayan-yardim' }, 'Sadece sen görürsün. Bu eser kazanırsa herkese açıklanır.');
  const adAlan = h('div', { class: 'alan' }, h('label', { for: 'boyayan' }, 'Boyayanın adı'), adGirdi, adYardim);
  // Klavyedeki "Bitti/Enter" kaydeder (fotoğraf hazırsa).
  const adFormu = h(
    'form',
    {
      novalidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        if (pasifMi()) {
          adGirdi.blur();
          return;
        }
        kaydet('devam');
      },
    },
    adAlan,
  );
  const kaydetDevam = h('button', { class: 'btn btn-birincil', type: 'button' }, ikon('kamera', 22), 'Kaydet, sıradakini çek');
  const kaydetBitir = h('button', { class: 'btn btn-ikincil', type: 'button' }, 'Kaydet ve listeye dön');
  const kapaliNot = h('p', { class: 'not', hidden: true }, 'Turnuva başladı; artık eser eklenemez.');

  kamera.addEventListener('change', () => dosyaSecildi(kamera));
  galeri.addEventListener('change', () => dosyaSecildi(galeri));

  async function dosyaSecildi(girdi) {
    const dosya = girdi.files && girdi.files[0];
    girdi.value = '';
    if (!dosya) return;
    const no = ++islemNo;
    isleniyor = true;
    hazir = null; // eski fotoğraf artık geçerli değil
    kaynak = null;
    ciz2();
    alanKutu.replaceChildren(h('div', { class: 'yukleniyor-gosterge', 'aria-label': 'Hazırlanıyor' }, h('span'), h('span'), h('span')));
    try {
      const k = await dosyaOku(dosya);
      if (no !== islemNo) return;
      kaynak = k;
      ceyrek = 0;
      await isle(no);
      if (no === islemNo && hazir) setTimeout(() => adGirdi.focus(), 50);
    } catch (e) {
      if (no !== islemNo) return;
      console.warn(e);
      kaynak = null;
      hazir = null;
      isleniyor = false;
      bildir(e?.message || 'Fotoğraf açılamadı. Tekrar dene.');
      ciz();
    }
  }

  async function isle(no = ++islemNo) {
    isleniyor = true;
    ciz2();
    await new Promise((r) => requestAnimationFrame(r));
    const k = kaynak;
    try {
      const sonuc = await hazirla(k, ceyrek);
      if (no === islemNo && k === kaynak) hazir = sonuc;
    } finally {
      if (no === islemNo) {
        isleniyor = false;
        ciz();
      }
    }
  }

  const pasifMi = () => !hazir || isleniyor || kaydediyor || c.oyun?.status === 'running';

  function ciz() {
    if (!hazir) {
      alanKutu.replaceChildren(
        h('p', { class: 'govde soluk ortada' }, 'Eseri iyi ışıkta, üstten ya da önden çek.'),
        h('div', { class: 'yigin', style: { width: '100%', maxWidth: '280px' } }, h('button', { class: 'btn btn-birincil', type: 'button', onClick: () => kamera.click() }, ikon('kamera', 22), 'Fotoğraf çek'), h('button', { class: 'btn btn-ikincil', type: 'button', onClick: () => galeri.click() }, ikon('galeri', 20), 'Galeriden seç')),
      );
    } else {
      const cer = cerceve(Promise.resolve(hazir.image), 'Çekilen fotoğraf');
      alanKutu.replaceChildren(
        cer.el,
        h(
          'div',
          { class: 'araclar' },
          h('button', { class: 'btn btn-ikincil btn-kucuk', type: 'button', onClick: () => kamera.click() }, ikon('kamera', 18), 'Yeniden çek'),
          h('button', {
            class: 'btn btn-ikincil btn-kucuk',
            type: 'button',
            onClick: () => {
              ceyrek = (ceyrek + 1) % 4;
              isle().catch((e) => islemHatasi(e));
            },
          }, ikon('dondur', 18), 'Döndür'),
        ),
      );
    }
    ciz2();
  }

  async function kaydet(sonra) {
    if (kaydediyor || !hazir || isleniyor) return;
    if (c.oyun?.status === 'running') return bildir('Turnuva başladı; artık eser eklenemez.');
    const ad = adTemizle(adGirdi.value, 60);
    if (!ad) {
      adAlan.classList.add('hata');
      adYardim.textContent = 'Boyayanın adını yaz.';
      adGirdi.focus();
      return;
    }
    adAlan.classList.remove('hata');
    adYardim.textContent = 'Sadece sen görürsün. Bu eser kazanırsa herkese açıklanır.';
    kaydediyor = true;
    const kaydedilen = hazir;
    ciz();
    try {
      const id = doc(collection(db, 'paintings')).id;
      const batch = writeBatch(db);
      batch.set(doc(db, 'paintings', id), { image: kaydedilen.image });
      batch.set(doc(db, 'thumbs', id), { thumb: kaydedilen.thumb });
      batch.set(doc(db, 'artists', id), { name: ad, createdAt: serverTimestamp() });
      batch.set(durumRef(), { paintingCount: increment(1) }, { merge: true });
      let yavasBildirim = null;
      const yavas = setTimeout(() => {
        yavasBildirim = bildir('Bağlantı bekleniyor. Kayıt internete bağlanınca tamamlanacak; sayfayı kapatma.', 60_000);
      }, 4000);
      try {
        await batch.commit();
      } finally {
        clearTimeout(yavas);
        yavasBildirim?.remove();
      }
      kucukEkle(id, kaydedilen.thumb);
      eklenen++;
      sayacRozet.hidden = false;
      sayacRozet.textContent = `${eklenen} eklendi`;
      // Kayıt sürerken yeni fotoğraf seçildiyse onu silme.
      if (hazir === kaydedilen) {
        kaynak = null;
        hazir = null;
        if (adTemizle(adGirdi.value, 60) === ad) adGirdi.value = '';
      }
      bildir(`Kaydedildi: ${ad}`);
      if (sonra === 'liste') location.hash = '#/yonetim/eserler';
    } catch (e) {
      islemHatasi(e, 'Kaydedilemedi. Tekrar dene.');
    } finally {
      kaydediyor = false;
      ciz();
    }
  }
  kaydetDevam.addEventListener('click', () => kaydet('devam'));
  kaydetBitir.addEventListener('click', () => kaydet('liste'));

  sayfa(
    kok,
    ustCubuk({ geri: '#/yonetim', baslik: 'Eser ekle', sag: sayacRozet }),
    kapaliNot,
    alanKutu,
    adFormu,
    h('div', { class: 'yigin itele' }, kaydetDevam, kaydetBitir, h('p', { class: 'kucuk soluk ortada' }, 'Fotoğraf yüklenmeden önce küçültülür.')),
    kamera,
    galeri,
  );
  ciz();
  return {
    guncelle(c2) {
      c = c2;
      kapaliNot.hidden = c2.oyun?.status !== 'running';
      ciz2();
    },
  };
  function ciz2() {
    const pasif = pasifMi();
    kaydetDevam.disabled = pasif;
    kaydetBitir.disabled = pasif;
  }
}

// ───────── Eserler ─────────

export function eserlerEkrani(kok, c) {
  const izgara = h('div', { class: 'eser-izgara' });
  const sayi = h('span', { class: 'sag-metin' }, '');
  const bos = h('p', { class: 'not', hidden: true }, 'Henüz eser yok. Aşağıdaki butonla ilk eseri ekle.');
  let kucukler = new Map();
  let imza = '';

  async function sil(e) {
    if (c.oyun?.status === 'running') return bildir('Turnuva sürerken eser silinemez.');
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'paintings', e.id));
      batch.delete(doc(db, 'thumbs', e.id));
      batch.delete(doc(db, 'artists', e.id));
      batch.set(durumRef(), { paintingCount: increment(-1) }, { merge: true });
      await batch.commit();
      kucukSil(e.id);
      bildir(`Silindi: ${e.ad}`);
    } catch (err) {
      islemHatasi(err, 'Silinemedi. Tekrar dene.');
    }
  }

  function ciz() {
    const eserler = yon.sanatcilar || [];
    sayi.textContent = yon.sanatcilar ? String(eserler.length) : '';
    bos.hidden = !yon.sanatcilar || eserler.length > 0;
    const calisiyor = c.oyun?.status === 'running';
    const odak = document.activeElement?.dataset?.anahtar || null;
    izgara.replaceChildren(
      ...eserler.map((e, i) => {
        const src = kucukler.get(e.id);
        return h(
          'article',
          { class: 'eser-kart' },
          h('span', { class: 'cerceve' }, h('span', { class: 'no' }, String(i + 1)), src ? h('img', { src, alt: `${e.ad} adlı kişinin eseri` }) : null),
          h(
            'div',
            { class: 'alt' },
            h('span', null, e.ad),
            calisiyor ? null : onayliButon(ikon('cop', 20), 'Sil?', () => sil(e), 'btn-ikon sil-buton', `${e.ad} adlı kişinin eserini sil`, `sil:${e.id}`),
          ),
        );
      }),
    );
    if (odak) kok.querySelector(`[data-anahtar="${CSS.escape(odak)}"]`)?.focus();
  }

  function resimler() {
    const idler = (yon.sanatcilar || []).map((e) => e.id);
    const yeni = idler.join(',');
    if (yeni === imza) return;
    imza = yeni;
    tumKucukResimler(idler)
      .then((harita) => {
        kucukler = harita;
        ciz();
      })
      .catch(() => {});
  }

  sayfa(
    kok,
    ustCubuk({ geri: '#/yonetim', baslik: 'Eserler', sag: sayi }),
    h('div', { class: 'not', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, ikon('kilit', 20), 'İsimleri sadece sen görürsün.'),
    bos,
    izgara,
    c.oyun?.status === 'running' ? null : h('div', { class: 'yuzen-alt' }, h('a', { class: 'btn btn-birincil', href: '#/yonetim/ekle' }, ikon('kamera', 22), 'Eser ekle')),
  );
  ciz();
  resimler();
  return {
    guncelle(c2) {
      c = c2;
      ciz();
      resimler();
    },
  };
}

// ───────── Katılımcılar ─────────

export function katilimcilarEkrani(kok, c) {
  const sayi = h('span', { class: 'sag-metin' }, '');
  const anahtar = h('button', { class: 'anahtar', type: 'button', role: 'switch', 'aria-label': 'Yeni katılım' });
  const anahtarMetin = h('span', { class: 'kucuk soluk' });
  const bekleyenler = h('section', { class: 'yigin-3' });
  const onaylilar = h('section', { class: 'yigin-3' });
  const cikarilanlar = h('section', { class: 'yigin-3', hidden: true });

  anahtar.addEventListener('click', async () => {
    const acik = c.oyun?.joinOpen !== false;
    anahtar.disabled = true;
    try {
      await setDoc(durumRef(), { joinOpen: !acik }, { merge: true });
    } catch (e) {
      islemHatasi(e);
    } finally {
      anahtar.disabled = false;
    }
  });

  async function degistir(k, deger, mesaj) {
    try {
      await updateDoc(doc(db, 'participants', k.id), { approved: deger });
      bildir(mesaj);
    } catch (e) {
      islemHatasi(e);
    }
  }

  function satir(k, rozetler, sim, ...butonlar) {
    return h(
      'div',
      { class: 'liste-satir', 'data-id': k.id },
      h('span', { class: 'avatar' }, basHarf(k.ad)),
      h(
        'div',
        { class: 'bilgi' },
        h('span', { class: 'ad' }, h('span', null, k.ad)),
        h('span', { class: 'kucuk soluk satir-alt' }, h('span', null, onceMetni(k.t, sim)), ...rozetler.map((r) => h('span', { class: 'rozet rozet-uyari' }, r))),
      ),
      ...butonlar,
    );
  }

  const cikarButonu = (k) =>
    onayliButon(ikon('kapat', 20, 2.2), 'Çıkar?', () => degistir(k, false, `${k.ad} çıkarıldı.`), 'btn-ikon cikar-buton', `${k.ad} adlı katılımcıyı çıkar`, `cikar:${k.id}`);
  let gorulenBekleyen = [];
  let bekleyenImza = '';
  let kilitBitis = 0;
  let kilitZaman = null;

  function ciz() {
    const acik = c.oyun?.joinOpen !== false;
    anahtar.setAttribute('aria-checked', String(acik));
    anahtarMetin.textContent = acik ? 'Açık: linke giren herkes katılabilir.' : 'Kapalı: yeni kimse katılamaz.';
    const tum = yon.katilimcilar || [];
    const aktif = tum.filter((k) => k.approved !== false);
    sayi.textContent = yon.katilimcilar ? String(aktif.length) : '';
    const say = new Map();
    for (const k of aktif) {
      const a = adAnahtari(k.ad);
      say.set(a, (say.get(a) || 0) + 1);
    }
    // Aynı adla çıkarılmış bir kayıttan SONRA katılan, büyük olasılıkla çıkarılan kişinin yeniden girişidir.
    const cikAdlari = new Map();
    for (const k of tum) {
      if (k.approved !== false) continue;
      const a = adAnahtari(k.ad);
      cikAdlari.set(a, Math.min(cikAdlari.get(a) ?? Infinity, k.t));
    }
    const rozetler = (k) => {
      const r = [];
      if (say.get(adAnahtari(k.ad)) > 1) r.push('Aynı isim');
      if (k.approved !== false && k.t > (cikAdlari.get(adAnahtari(k.ad)) ?? Infinity)) r.push('Daha önce çıkarıldı');
      return r;
    };
    const sim = sunucuSimdi();
    const odak = document.activeElement?.dataset?.anahtar || null;

    // Bekleyenler en eskiden yeniye: yeni gelen listenin sonuna eklenir, parmağın altındaki satır kaymaz.
    const bek = tum.filter((k) => k.approved === null);
    gorulenBekleyen = bek.slice();
    // Liste değişince "Hepsini onayla" bir an kilitlenir: yeni gelen, görülmeden onaylanmasın.
    const imza = bek.map((k) => k.id).join('|');
    if (imza !== bekleyenImza) {
      if (bekleyenImza) kilitBitis = Date.now() + 1200;
      bekleyenImza = imza;
    }
    const hepsiButon = h('button', { class: 'btn btn-birincil btn-kucuk', type: 'button', onClick: () => gorulenleriOnayla(gorulenBekleyen) }, ikon('onay', 18, 2.6), 'Hepsini onayla');
    if (Date.now() < kilitBitis) {
      hepsiButon.disabled = true;
      clearTimeout(kilitZaman);
      kilitZaman = setTimeout(() => {
        hepsiButon.disabled = false;
      }, kilitBitis - Date.now());
    }
    bekleyenler.hidden = bek.length === 0;
    bekleyenler.replaceChildren(
      h('div', { class: 'ust-satir' }, h('h2', { class: 'etiket' }, `Onay bekleyenler (${bek.length})`), hepsiButon),
      h(
        'div',
        { class: 'liste' },
        ...bek.map((k) =>
          satir(
            k,
            rozetler(k),
            sim,
            h('button', { class: 'btn-ikon onayla-buton', type: 'button', 'aria-label': `${k.ad} adlı katılımcıyı onayla`, onClick: () => degistir(k, true, `${k.ad} onaylandı.`) }, ikon('onay', 20, 2.6)),
            cikarButonu(k),
          ),
        ),
      ),
    );

    const ona = tum.filter((k) => k.approved === true).slice().reverse();
    onaylilar.replaceChildren(
      h('h2', { class: 'etiket' }, `Onaylananlar (${ona.length})`),
      h(
        'div',
        { class: 'liste' },
        ...(ona.length
          ? ona.map((k) => satir(k, rozetler(k), sim, cikarButonu(k)))
          : [h('p', { class: 'kucuk soluk', style: { padding: '16px 0' } }, bek.length ? 'Henüz kimse onaylanmadı.' : 'Henüz kimse katılmadı.')]),
      ),
    );

    const cik = tum.filter((k) => k.approved === false);
    cikarilanlar.hidden = cik.length === 0;
    cikarilanlar.replaceChildren(
      h('h2', { class: 'etiket' }, `Çıkarılanlar (${cik.length})`),
      h(
        'div',
        { class: 'liste' },
        ...cik.map((k) => satir(k, [], sim, h('button', { class: 'btn-ikon', type: 'button', 'aria-label': `${k.ad} adlı katılımcıyı geri al`, onClick: () => degistir(k, true, `${k.ad} geri alındı.`) }, ikon('geriAl', 20)))),
      ),
    );
    if (odak) kok.querySelector(`[data-anahtar="${CSS.escape(odak)}"]`)?.focus();
  }

  sayfa(
    kok,
    ustCubuk({ geri: '#/yonetim', baslik: 'Katılımcılar', sag: sayi }),
    h('section', { class: 'kart', style: { display: 'flex', alignItems: 'center', gap: '12px' } }, h('div', { class: 'yigin', style: { gap: '2px', flex: '1' } }, h('span', { style: { fontWeight: '800' } }, 'Yeni katılım'), anahtarMetin), anahtar),
    h('p', { class: 'kucuk soluk' }, 'Yalnızca onayladığın kişiler oy verebilir. Salondakileri onayla; tanımadığın ya da aynı kişinin ikinci kaydını çıkar.'),
    bekleyenler,
    onaylilar,
    cikarilanlar,
  );
  ciz();
  return {
    guncelle(c2) {
      c = c2;
      ciz();
    },
  };
}

// ───────── Başlat ─────────

export function baslatEkrani(kok, c, eylem) {
  const govde = h('div', { class: 'yigin-3' });
  const buton = h('button', { class: 'btn btn-birincil', type: 'button' }, ikon('oynat', 20), 'Turnuvayı başlat');
  const not = h('p', { class: 'kucuk soluk ortada' });
  const onay = onaySeridi();
  let basliyor = false;

  buton.addEventListener('click', async () => {
    if (basliyor) return;
    const eserler = yon.sanatcilar || [];
    if (eserler.length < EN_AZ_ESER) return bildir('En az 2 eser gerekli.');
    basliyor = true;
    buton.disabled = true;
    buton.textContent = 'Başlatılıyor…';
    try {
      await eylem.baslat(eserler.map((e) => e.id));
      location.hash = '#/yonetim';
    } catch (e) {
      islemHatasi(e, 'Başlatılamadı. Tekrar dene.');
      buton.disabled = false;
      buton.replaceChildren(ikon('oynat', 20), 'Turnuvayı başlat');
    } finally {
      basliyor = false;
    }
  });

  function ciz() {
    const n = (yon.sanatcilar || []).length;
    const kisi = onayliKatilimcilar().length;
    onay.guncelle();
    if (c.oyun?.status === 'running') {
      govde.replaceChildren(h('p', { class: 'not' }, 'Turnuva zaten sürüyor.'), h('a', { class: 'btn btn-koyu', href: '#/yonetim' }, 'Canlı yönetime git'));
      buton.hidden = true;
      not.textContent = '';
      return;
    }
    buton.hidden = false;
    if (n < EN_AZ_ESER) {
      govde.replaceChildren(h('p', { class: 'not' }, 'Turnuvayı başlatmak için en az 2 eser ekle.'));
      buton.disabled = true;
      not.textContent = '';
      return;
    }
    if (!basliyor) buton.disabled = false;
    const ornek = agacKur(Array.from({ length: n }, (_, i) => `e${i}`), () => 0.5);
    const dk = Math.max(1, Math.round(tahminiSure(n) / 60000));
    govde.replaceChildren(
      h(
        'section',
        { class: 'kart-gece yigin-3' },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '10px' } }, h('span', { class: 'rakam', style: { fontSize: '40px', lineHeight: '44px' } }, String(n)), h('span', { class: 'kucuk soluk', style: { fontSize: '16px' } }, 'eser yarışacak')),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' } },
          ...[
            [String(n - 1), 'eşleşme'],
            [String(ornek.R), 'tur'],
            [`~${dk} dk`, 'süre'],
          ].map(([a, b]) => h('div', { class: 'yigin', style: { gap: '2px' } }, h('span', { class: 'rakam', style: { fontSize: '20px', lineHeight: '24px' } }, a), h('span', { class: 'kucuk soluk', style: { fontSize: '13px' } }, b))),
        ),
      ),
      h(
        'section',
        { class: 'kart', style: { padding: '6px 16px' } },
        ...ornek.turlar.map((t, i) => h('div', { class: 'ozet-satir' }, h('span', null, t.ad), h('span', null, i === 0 && ornek.bay ? `${t.gercek} eşleşme · ${ornek.bay} eser bay geçer` : `${t.gercek} eşleşme`))),
      ),
      h(
        'div',
        { class: 'cip-liste' },
        h('span', { class: 'cip ayar' }, `Oylama ${VARSAYILAN_SURELER.voteMs / 1000} sn`),
        h('span', { class: 'cip ayar' }, `Sonuç ekranı ${VARSAYILAN_SURELER.resultMs / 1000} sn`),
        h('span', { class: 'cip ayar' }, 'Eşleşmeler kurayla'),
        h('span', { class: 'cip ayar' }, 'Beraberlikte kura'),
      ),
      h('div', { class: 'uyari' }, ikon('telefon', 22), h('span', null, 'Turnuvayı bu telefon ilerletir. Bitene kadar bu ekranı açık tut, telefonu kilitleme.')),
    );
    const bek = bekleyenKatilimcilar().length;
    not.textContent = `${kisi} onaylı katılımcı${bek ? `, ${bek} kişi onay bekliyor (onaylanmayanlar oy veremez)` : ''}. Başladıktan sonra eser eklenemez.`;
  }

  sayfa(kok, ustCubuk({ geri: '#/yonetim', baslik: 'Turnuvayı başlat' }), onay.el, govde, h('div', { class: 'yigin itele' }, buton, not));
  ciz();
  return {
    guncelle(c2) {
      c = c2;
      ciz();
    },
  };
}

// ───────── Canlı yönetim ─────────

export function canliEkrani(kok, c, eylem) {
  const rozetYeri = h('span');
  const hataSerit = h('div', { class: 'uyari', hidden: true, role: 'alert' });
  const etiket = h('p', { class: 'etiket', style: { color: 'var(--gece-soluk)' } });
  const ikili = h('div', { class: 'canli-ikili' });
  const sayac = yildiz('sayac', '');
  sayac.el.classList.add('canli-yildiz');
  const oyVeren = h('strong', { class: 'rakam', style: { fontSize: '20px' } }, '0');
  const oyToplam = h('span', { class: 'kucuk soluk', style: { fontSize: '15px' } }, ' / 0');
  const oyCubuk = h('span');
  const oyNot = h('p', { class: 'kucuk soluk', style: { fontSize: '13px' } });
  const fazMetni = h('p', { style: { fontWeight: '800', margin: '0' } });
  const durdurButon = h('button', { class: 'btn btn-koyu btn-kucuk', type: 'button', style: { minHeight: '56px', width: '100%' } });
  const durdurNot = h('p', { class: 'kucuk soluk', style: { fontSize: '13px', marginTop: '-6px' } });
  const sonraki = h('div', { class: 'kart', style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px' } });
  const onay = onaySeridi({ listeBaglantisi: true });
  const iptal = onayliButon('Turnuvayı iptal et', 'Emin misin? Turnuva silinecek', async () => {
    try {
      await eylem.sifirla(c.oyun?.runId);
      bildir('Turnuva iptal edildi.');
    } catch (e) {
      islemHatasi(e);
    }
  });
  let kucukler = new Map();
  let anahtar = '';
  let oySorgu = null;
  let sorguAnahtar = '';
  let sonSayi = 0;

  tumKucukResimler((yon.sanatcilar || []).map((e) => e.id))
    .then((m) => {
      kucukler = m;
      anahtar = '';
      ciz();
    })
    .catch(() => {});

  durdurButon.addEventListener('click', async () => {
    durdurButon.disabled = true;
    try {
      const s = c.oyun;
      const gorulen = { runId: s?.runId, paused: !!s?.paused };
      // Ekranda görülen duruma göre işlem yapılır: arada başka bir dokunuş ya da sıfırlama olduysa hiçbir şey yazılmaz.
      await runTransaction(db, async (tx) => {
        const g = await tx.get(durumRef());
        const d = g.exists() ? g.data() : null;
        if (!d || d.status !== 'running' || d.runId !== gorulen.runId || !!d.paused !== gorulen.paused) {
          throw Object.assign(new Error('Durum değişti.'), { code: 'durum-degisti' });
        }
        // Devam edilince bekleyen tanıtım ya da sonuç ekranı herkes için baştan gösterilir.
        const yenidenBaslat = d.paused && (d.phase === 'intro' || d.phase === 'result');
        tx.update(durumRef(), yenidenBaslat ? { paused: false, phaseAt: serverTimestamp() } : { paused: !d.paused });
      });
    } catch (e) {
      if (e?.code === 'durum-degisti') bildir('Durum az önce değişti. Ekrana bakıp tekrar dene.');
      else islemHatasi(e);
    } finally {
      durdurButon.disabled = false;
    }
  });

  const hataBirak = hostDinle(hataGoster);
  function hataGoster(hata) {
    hataSerit.hidden = !hata;
    hataSerit.replaceChildren(ikon('telefon', 22), h('span', null, hata ? hata.mesaj : ''));
  }
  hataGoster(hostHatasi());

  async function oylariSay() {
    const s = c.oyun;
    if (s?.phase !== 'voting' || !s.matchKey) return;
    const k = s.matchKey;
    try {
      sonSayi = await toplamOy(k);
      if (c.oyun?.matchKey === k) ciz(true);
    } catch {
      /* sonraki denemede */
    }
  }
  const sayim = setInterval(oylariSay, 2000);

  function ciz(sadeceSayi = false) {
    const s = c.oyun;
    if (!s?.bracket || s.cur === null || s.cur === undefined) return;
    const es = s.bracket.eslesmeler;
    const m = es[s.cur];
    const tur = s.bracket.turlar[m.r - 1];
    const { sira, toplam } = turIciSira(es, s.cur);
    const kisi = onayliKatilimcilar().length;
    oyToplam.textContent = ` / ${kisi}`;
    onay.guncelle();
    if (sorguAnahtar !== s.matchKey) {
      sorguAnahtar = s.matchKey;
      sonSayi = 0;
      oylariSay();
    }
    const gosterilecek = s.phase === 'result' ? m.va + m.vb : sonSayi;
    oyVeren.textContent = String(gosterilecek);
    oyCubuk.style.width = `${kisi ? Math.min(100, (gosterilecek / kisi) * 100) : 0}%`;
    if (sadeceSayi) return;
    rozetYeri.replaceChildren(durumRozeti(s));
    etiket.textContent = `${tur.ad} · Eşleşme ${sira} / ${toplam}`;
    const yeniAnahtar = `${s.matchKey}|${kucukler.size}|${s.phase}`;
    if (yeniAnahtar !== anahtar) {
      anahtar = yeniAnahtar;
      const kutu = (taraf) => {
        const src = kucukler.get(m[taraf]);
        const kazandi = s.phase === 'result' && m.w === taraf;
        const kaybetti = s.phase === 'result' && m.w && m.w !== taraf;
        return h(
          'div',
          { class: `canli-karo ${taraf}${kaybetti ? ' sonuk' : ''}${kazandi ? ' kazandi' : ''}` },
          h('span', { class: 'cerceve' }, src ? h('img', { src, alt: `${taraf.toUpperCase()} eseri` }) : null),
          h('span', { class: `harf harf-${taraf}` }, taraf.toUpperCase()),
        );
      };
      ikili.replaceChildren(kutu('a'), kutu('b'), sayac.el);
    }
    if (s.phase === 'result') {
      const [pa, pb] = yuzde(m.va, m.vb);
      oyNot.textContent = `Sonuç: A %${pa} (${m.va}) – B %${pb} (${m.vb})${m.tie ? ' · eşitlik, kura ile' : ''}`;
    } else if (s.phase === 'voting' || s.phase === 'closing') {
      oyNot.textContent = 'Hangi esere kaç oy geldiği süre bitince açıklanır.';
    } else {
      oyNot.textContent = `${tur.ad} başlıyor.`;
    }
    durdurButon.replaceChildren(ikon(s.paused ? 'oynat' : 'duraklat', 20), s.paused ? 'Devam et' : 'Duraklat');
    durdurNot.textContent = s.paused
      ? 'Duraklatıldı. Bu eşleşme bittikten sonra turnuva bekler; devam edince sıradaki eşleşme başlar.'
      : 'Duraklatırsan bu eşleşme tamamlanır, sonra turnuva bekler.';
    const sIdx = siradakiSonra(es, s.cur);
    if (sIdx >= 0) {
      const n = es[sIdx];
      const sn = turIciSira(es, sIdx);
      const kutu = (id, taraf) => (id ? h('span', { class: `kucuk-eser kazanan-${taraf}`, style: { width: '36px', height: '48px' } }, kucukler.get(id) ? h('img', { src: kucukler.get(id), alt: '' }) : '?') : h('span', { class: 'kucuk-eser bos', style: { width: '36px', height: '48px' } }, '?'));
      sonraki.hidden = false;
      sonraki.replaceChildren(
        h('div', { style: { display: 'flex', gap: '4px' } }, kutu(n.a, 'a'), kutu(n.b, 'b')),
        h('div', { class: 'yigin', style: { gap: '2px' } }, h('span', { class: 'etiket' }, 'Sıradaki'), h('span', { style: { fontWeight: '800' } }, `${s.bracket.turlar[n.r - 1].ad} · ${sn.sira} / ${sn.toplam}`)),
      );
    } else {
      sonraki.hidden = true;
    }
  }

  function tik() {
    const s = c.oyun;
    if (!s?.bracket || !s.phaseAt) return;
    const t0 = ms(s.phaseAt);
    const simdi = sunucuSimdi();
    let kalan = 0;
    let metin = '';
    if (s.phase === 'intro') {
      kalan = t0 + s.introMs - simdi;
      metin = kalan > 0 ? 'Tur tanıtılıyor' : s.paused ? 'Duraklatıldı' : 'Oylama açılıyor…';
    } else if (s.phase === 'voting' || s.phase === 'closing') {
      kalan = t0 + s.voteMs - simdi;
      metin = kalan > 0 ? 'Oylama sürüyor' : 'Oylar sayılıyor…';
    } else if (s.phase === 'result') {
      kalan = t0 + s.resultMs - simdi;
      metin = kalan > 0 ? 'Sonuç gösteriliyor' : s.paused ? 'Duraklatıldı' : 'Sıradakine geçiliyor…';
    }
    const sn = Math.max(0, Math.ceil(kalan / 1000));
    sayac.yaz(String(sn));
    sayac.acil(s.phase === 'voting' && kalan <= 3000);
    if (fazMetni.textContent !== metin) fazMetni.textContent = metin;
  }

  sayfa(
    kok,
    ustCubuk({ sag: rozetYeri }),
    h('div', { class: 'uyari' }, ikon('telefon', 22), h('span', null, 'Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.')),
    hataSerit,
    onay.el,
    h(
      'section',
      { class: 'kart-gece yigin-3' },
      etiket,
      ikili,
      fazMetni,
      h('div', { class: 'yigin' }, h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } }, h('span', { style: { fontWeight: '800' } }, 'Oy veren'), h('span', null, oyVeren, oyToplam)), h('div', { class: 'cubuk kalin turkuaz' }, oyCubuk), oyNot),
    ),
    h('div', { class: 'satir-esit' }, durdurButon, h('a', { class: 'btn btn-ikincil btn-kucuk', href: '#/agac', style: { minHeight: '56px', width: '100%' } }, ikon('agac', 20), 'Ağaç')),
    durdurNot,
    sonraki,
    h('div', { class: 'yigin itele' }, h('a', { class: 'baglanti', href: '#/' }, 'Katılımcı ekranını aç'), iptal),
  );
  ciz();
  tik();
  return {
    tik,
    guncelle(c2) {
      c = c2;
      ciz();
    },
    yokEt() {
      clearInterval(sayim);
      hataBirak();
    },
  };
}

/** Şu ankinden sonra oynanacak ilk eşleşme (bir üst turun tarafları henüz belli olmasa da). */
function siradakiSonra(es, cur) {
  for (let i = cur + 1; i < es.length; i++) {
    if (!es[i].w && !es[i].bye) return i;
  }
  return -1;
}

// ───────── Bitti ─────────

export function bittiEkrani(kok, c, eylem) {
  const s = c.oyun;
  const es = s.bracket?.eslesmeler || [];
  const final = es[es.length - 1];
  const kazanan = s.winner || {};
  const toplamOySayisi = es.reduce((t, m) => t + (m.bye ? 0 : m.va + m.vb), 0);
  const kazandigi = es.filter((m) => !m.bye && kazananEser(m) === kazanan.pid).length;
  const kazananOy = es.reduce((t, m) => t + (!m.bye && m.w && m[m.w] === kazanan.pid ? (m.w === 'a' ? m.va : m.vb) : 0), 0);
  const yari = es.filter((m) => m.r === (s.bracket?.R || 1) - 1 && !m.bye);
  const yariKaybeden = yari.map((m) => (m.w ? m[m.w === 'a' ? 'b' : 'a'] : null)).filter(Boolean);

  const kazananAd = h('span', { class: 'baslik', style: { fontWeight: '800', fontSize: '24px', lineHeight: '30px', overflowWrap: 'anywhere' } });
  const ozet = h('section', { class: 'kart', style: { padding: '6px 16px' } });

  const sifirla = onayliButon('Yeni turnuva için sıfırla', 'Emin misin? Sonuçlar silinecek', async () => {
    try {
      await eylem.sifirla(s.runId);
      bildir('Turnuva sıfırlandı.');
    } catch (e) {
      islemHatasi(e);
    }
  });

  const indirYazi = h('span', null, 'Sonuçları indir (ZIP)');
  const indir = h('button', { class: 'btn btn-ikincil', type: 'button' }, ikon('indir', 20), indirYazi);
  indir.addEventListener('click', async () => {
    indir.disabled = true;
    let url = null;
    try {
      const blob = await ciktiZipHazirla(s, yon.sanatcilar || [], (n, t) => {
        indirYazi.textContent = `Fotoğraflar hazırlanıyor ${n}/${t}`;
      });
      url = URL.createObjectURL(blob);
      const d = new Date();
      const gun = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const a = h('a', { href: url, download: `cenga-turnuva-${gun}.zip`, style: { display: 'none' } });
      document.body.append(a);
      a.click();
      a.remove();
      bildir('Sonuçlar indirildi.');
    } catch (e) {
      console.warn('Çıktı hazırlanamadı', e);
      bildir('Sonuçlar indirilemedi. Bağlantını kontrol edip tekrar dene.');
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000);
      indirYazi.textContent = 'Sonuçları indir (ZIP)';
      indir.disabled = false;
    }
  });

  function ciz() {
    const adlar = new Map((yon.sanatcilar || []).map((e) => [e.id, e.ad]));
    const ad = (pid) => adlar.get(pid) || '—';
    const kisi = onayliKatilimcilar().length;
    kazananAd.textContent = kazanan.name || ad(kazanan.pid);
    ozet.replaceChildren(
      ...[
        final && final.w ? h('div', { class: 'ozet-satir' }, h('span', { class: 'etiket' }, 'Final'), h('span', null, `${ad(final.a)} ${final.va} – ${final.vb} ${ad(final.b)}`)) : null,
        yariKaybeden.length ? h('div', { class: 'ozet-satir' }, h('span', { class: 'etiket' }, 'Yarı final'), h('span', null, yariKaybeden.map(ad).join(' · '))) : null,
        h('div', { class: 'ozet-satir' }, h('span', { class: 'etiket' }, 'Katılım'), h('span', null, `${kisi} kişi · ${es.filter((m) => !m.bye).length} eşleşme · ${toplamOySayisi} oy`)),
      ].filter(Boolean),
    );
  }

  sayfa(
    kok,
    ustCubuk({ sag: durumRozeti(s) }),
    h(
      'section',
      { class: 'kart-gece', style: { display: 'flex', gap: '14px', alignItems: 'center' } },
      h('div', { class: 'bitti-karo' }, cerceve(() => eserGorseli(kazanan.pid), 'Kazanan eser').el),
      h('div', { class: 'yigin', style: { gap: '6px', minWidth: '0' } }, h('span', { class: 'etiket', style: { color: 'var(--safran)' } }, 'Kazanan'), kazananAd, h('span', { class: 'kucuk soluk' }, `${kazandigi} eşleşme kazandı · toplam ${kazananOy} oy`)),
    ),
    ozet,
    h('a', { class: 'btn btn-ikincil', href: '#/agac' }, ikon('agac', 20), 'Turnuva ağacı'),
    h('div', { class: 'yigin itele' }, indir, h('p', { class: 'kucuk soluk ortada' }, 'Fotoğraflar, ağaç ve oy sonuçları. Sıfırlamadan önce indir.'), sifirla, h('p', { class: 'kucuk soluk ortada' }, 'Eserler ve katılımcılar kalır; ağaç ve sonuçlar sıfırlanır.')),
  );
  ciz();
  return {
    guncelle(c2) {
      c = c2;
      ciz();
    },
  };
}
