// Katılımcı ekranları (Sahne teması).

import { db, doc, getDoc, setDoc, collection, onSnapshot, serverTimestamp } from './firebase.js';
import { sunucuSimdi, ms } from './clock.js';
import { ayarlar } from './ayarlar.js';
import { h, ikon, yildiz, serit, cerceve, kucukEser, bildir, titret, yuzde, harfeYonelme, adTemizle, adGecerli, turaYonelme, kisaTurAdi } from './ui.js';
import { eserGorseli, onYukle, kucukResimler, oyum, oyYaz, sunucudakiOyum, yerelOku, yerelYaz } from './store.js';
import { siradaki, turIciSira, kazananEser } from './bracket.js';
import { KAPANIS_PAYI } from './host.js';

// Faz süresi bu kadar aşılırsa yönetici telefonunun beklendiği söylenir.
const HOST_GECIKME = 6000;

// ───────── Ortak parçalar ─────────

function ustSatir(sag) {
  return h('div', { class: 'ust-satir' }, h('span', { class: 'marka' }, ayarlar.markaKisa), sag || serit(3, true, true));
}

function agacButonu() {
  return h('a', { class: 'btn btn-ikincil btn-kucuk', href: '#/agac' }, ikon('agac', 18), 'Ağaç');
}

function eslesmeBilgisi(s) {
  const es = s.bracket.eslesmeler;
  const m = es[s.cur];
  const tur = s.bracket.turlar[m.r - 1];
  const { sira, toplam } = turIciSira(es, s.cur);
  return { m, tur, sira, toplam };
}

/** Şu anki ve sıradaki birkaç eşleşmenin görsellerini arka planda indir. */
function onumuzdekileriYukle(s, adet = 1) {
  const es = s?.bracket?.eslesmeler;
  if (!es) return;
  const bas = typeof s.cur === 'number' ? s.cur : 0;
  let say = 0;
  for (let i = bas; i < es.length && say <= adet; i++) {
    const m = es[i];
    if (m.w && i !== bas) continue;
    if (m.a || m.b) {
      onYukle(m.a, m.b);
      say++;
    }
  }
}

/** Onay bekleyen katılımcıya ekranın üstünde gösterilen küçük rozet. */
function onayRozeti() {
  const el = h('span', { class: 'rozet rozet-cumle rozet-uyari-buyuk', hidden: true, role: 'status' }, 'Katıldın · onay bekleniyor');
  return {
    el,
    guncelle(c) {
      el.hidden = !c.ben || c.ben.approved === true;
    },
  };
}

/** Aynı eşleşmenin en güncel durumu (ör. devam edilince phaseAt yenilenir). */
function guncelDurum(c, s) {
  return c.oyun && c.oyun.matchKey === s.matchKey ? c.oyun : s;
}

/** Duraklatma ya da yönetici telefonu beklenirken gösterilen bilgi. */
function beklemeMesaji() {
  const metin = h('span');
  const el = h('div', { class: 'uyari', role: 'status', hidden: true }, ikon('duraklat', 22), metin);
  return {
    el,
    goster(durum) {
      el.hidden = !durum;
      const yazi = durum === 'ara' ? 'Kısa bir ara verildi. Yönetici devam ettirince buradan sürecek.' : 'Yönetici telefonu bekleniyor. Turnuva birazdan devam edecek.';
      if (durum && metin.textContent !== yazi) metin.textContent = yazi;
    },
  };
}

// ───────── Yükleniyor / hata ─────────

export function yukleniyorEkrani(kok) {
  kok.append(
    h('main', { class: 'ekran ortali' }, h('div', { class: 'yukleniyor-gosterge', 'aria-label': 'Yükleniyor' }, h('span'), h('span'), h('span'))),
  );
  return {};
}

export function hataEkrani(kok, c) {
  const metin =
    c.hata === 'yapilandirma'
      ? 'Firebase yapılandırması bulunamadı. Bu sayfa Firebase Hosting üzerinden açılmalı.'
      : 'Bağlanılamadı. İnternet bağlantını kontrol edip sayfayı yenile.';
  kok.append(
    h(
      'main',
      { class: 'ekran ortali' },
      h('h1', { class: 'baslik' }, 'Bir sorun var'),
      h('p', { class: 'govde soluk' }, metin),
      h('button', { class: 'btn btn-birincil', type: 'button', onClick: () => location.reload() }, 'Sayfayı yenile'),
    ),
  );
  return {};
}

// ───────── Katıl ─────────

export function katilEkrani(kok, c, eylem) {
  const girdi = h('input', {
    id: 'ad',
    type: 'text',
    autocomplete: 'given-name',
    autocapitalize: 'words',
    enterkeyhint: 'go',
    maxlength: 24,
    placeholder: 'Örn. Ayşe',
    value: yerelOku('cenga-ad', ''),
    'aria-describedby': 'ad-yardim',
  });
  const yardim = h('p', { class: 'yardim', id: 'ad-yardim' }, 'Diğer katılımcılar adını görür.');
  const alan = h('div', { class: 'alan' }, h('label', { for: 'ad' }, 'Adın'), girdi, yardim);
  const buton = h('button', { class: 'btn btn-birincil', type: 'submit' }, 'Turnuvaya katıl', ikon('ileri', 20, 2.4));
  const kapaliNot = h('p', { class: 'not', role: 'status' }, 'Yeni katılım şu an kapalı. Katılmak istiyorsan yöneticiye haber ver.');
  let gonderiyor = false;

  function hataGoster(metin) {
    alan.classList.toggle('hata', !!metin);
    yardim.textContent = metin || 'Diğer katılımcılar adını görür.';
    if (metin) girdi.focus();
  }

  async function gonder(e) {
    e.preventDefault();
    if (gonderiyor) return;
    const ad = adTemizle(girdi.value);
    if (ad.length < 2) return hataGoster('Adını yaz, en az 2 harf.');
    if (!adGecerli(ad)) return hataGoster("Adında yalnızca harf, rakam, boşluk ve . ' - kullan.");
    hataGoster('');
    gonderiyor = true;
    buton.disabled = true;
    buton.textContent = 'Katılıyorsun…';
    try {
      await eylem.katil(ad);
      yerelYaz('cenga-ad', ad);
    } catch (err) {
      console.warn(err);
      const kapali = c.oyun && c.oyun.joinOpen === false;
      hataGoster(
        err?.code === 'permission-denied'
          ? kapali
            ? 'Yeni katılım kapalı. Yöneticiye haber ver.'
            : 'Katılamadın. Sayfayı yenileyip tekrar dene.'
          : 'Bağlantı sorunu. Tekrar dene.',
      );
      buton.disabled = false;
      buton.replaceChildren('Turnuvaya katıl', ikon('ileri', 20, 2.4));
    } finally {
      gonderiyor = false;
    }
  }

  const gorsel = h(
    'div',
    { class: 'giris-gorsel', 'aria-hidden': 'true' },
    h('div', { class: 'mini-karo a' }, h('span', { class: 'harf harf-a' }, 'A'), h('span', { class: 'cerceve soru' }, '?')),
    h('div', { class: 'mini-karo b' }, h('span', { class: 'harf harf-b' }, 'B'), h('span', { class: 'cerceve soru' }, '?')),
    yildiz('vs', 'VS').el,
  );

  kok.append(
    h(
      'main',
      { class: 'ekran' },
      ustSatir(),
      gorsel,
      h(
        'div',
        { class: 'yigin' },
        h('p', { class: 'etiket' }, ayarlar.ustEtiket),
        h('h1', { class: 'manset' }, ayarlar.etkinlikAdi),
        h('p', { class: 'govde soluk' }, 'Eserler ikişer ikişer karşılaşır. Her eşleşmede ', h('strong', { style: { color: 'var(--murekkep)' } }, '10 saniyen'), ' var: beğendiğin esere dokun.'),
      ),
      h(
        'form',
        { class: 'yigin itele', novalidate: true, onSubmit: gonder },
        kapaliNot,
        alan,
        buton,
        h('p', { class: 'kucuk soluk ortada' }, 'Eserlerde isim görünmez. Boyayan en sonda açıklanır.'),
      ),
      h('a', { class: 'baglanti', href: '#/yonetim' }, 'Yönetici girişi'),
    ),
  );

  function guncelle(c2) {
    const kapali = c2.oyun && c2.oyun.joinOpen === false;
    kapaliNot.hidden = !kapali;
    girdi.disabled = !!kapali;
    if (!gonderiyor) buton.disabled = !!kapali;
  }
  guncelle(c);
  return { guncelle };
}

// ───────── Bekleme (lobi) ─────────

export function lobiEkrani(kok, c) {
  const sayiKisi = h('span', { class: 'rakam' }, '…');
  const sayiEser = h('span', { class: 'rakam' }, String(c.oyun?.paintingCount ?? 0));
  const cipler = h('div', { class: 'cip-liste' });
  const kapali = h('p', { class: 'not', hidden: true }, 'Yeni katılım kapalı. Sen zaten içeridesin.');
  let kisiler = [];

  // Liste yalnızca katılmış kişilere açık: katılım sunucuya ulaşmadan dinleme reddedilebilir; yeniden dene.
  let durdurucu = null;
  let yenidenZamani = null;
  let bitti = false;
  const dinle = () => {
    if (bitti) return;
    durdurucu = onSnapshot(
    collection(db, 'participants'),
    (q) => {
      kisiler = [];
      q.forEach((d) => {
        const v = d.data();
        if (v.approved !== false) kisiler.push({ id: d.id, ad: String(v.name || ''), t: ms(v.joinedAt) || 0 });
      });
      kisiler.sort((x, y) => x.t - y.t);
      ciz();
    },
    (e) => {
      console.warn('Katılımcılar okunamadı', e);
      clearTimeout(yenidenZamani);
      yenidenZamani = setTimeout(dinle, 2000);
    },
  );
  };
  dinle();
  const durdur = () => {
    bitti = true;
    clearTimeout(yenidenZamani);
    durdurucu?.();
  };

  function ciz() {
    sayiKisi.textContent = String(kisiler.length);
    const benId = c.user?.uid;
    const ben = kisiler.find((k) => k.id === benId);
    const digerleri = kisiler.filter((k) => k.id !== benId);
    const goster = digerleri.slice(-11).reverse();
    const parcalar = [];
    if (ben) parcalar.push(h('span', { class: 'cip ben' }, `${ben.ad} (sen)`));
    for (const k of goster) parcalar.push(h('span', { class: 'cip' }, k.ad));
    const kalan = digerleri.length - goster.length;
    if (kalan > 0) parcalar.push(h('span', { class: 'cip duz' }, `+${kalan} kişi`));
    cipler.replaceChildren(...parcalar);
  }

  const durumEtiketi = h('p', { class: 'etiket durum-etiket' });
  const durumMetni = h('p', { class: 'govde soluk' });
  const adim = (gorsel, metin) => h('div', { class: 'adim' }, h('span', { class: 'adim-gorsel' }, gorsel), h('span', { class: 'kucuk' }, metin));

  kok.append(
    h(
      'main',
      { class: 'ekran' },
      ustSatir(h('span', { class: 'kim' }, h('span', { class: 'harf-kare a' }, (c.ben?.name || '?')[0].toLocaleUpperCase('tr-TR')), h('span', { class: 'kim-ad' }, c.ben?.name || ''))),
      h(
        'section',
        { class: 'kart yigin', 'aria-live': 'polite' },
        durumEtiketi,
        h('h1', { class: 'baslik' }, 'Turnuva birazdan başlıyor'),
        durumMetni,
      ),
      kapali,
      h(
        'div',
        { class: 'satir-esit' },
        h('div', { class: 'kart-cizgi sayi-kart' }, sayiKisi, h('span', { class: 'kucuk soluk' }, 'katılımcı')),
        h('div', { class: 'kart-cizgi sayi-kart' }, sayiEser, h('span', { class: 'kucuk soluk' }, 'eser yarışacak')),
      ),
      h(
        'section',
        { class: 'yigin-3' },
        h('h2', { class: 'etiket' }, 'Nasıl oynanır'),
        adim(h('span', { class: 'ikili' }, h('span', { class: 'harf-kare a' }, 'A'), h('span', { class: 'harf-kare b' }, 'B')), 'Ekranına iki eser gelir.'),
        adim(h('span', { class: 'sure-rozet' }, '10 sn'), 'Beğendiğine dokun. Her eşleşmede tek oy.'),
        adim(ikon('yukari', 26, 2.2), 'Çok oy alan üst tura çıkar. Boyayan en sonda açıklanır.'),
      ),
      h('section', { class: 'yigin-3' }, h('h2', { class: 'etiket' }, 'Katılanlar'), cipler),
    ),
  );

  function guncelle(c2) {
    c = c2;
    sayiEser.textContent = String(c2.oyun?.paintingCount ?? 0);
    kapali.hidden = !(c2.oyun && c2.oyun.joinOpen === false);
    const onayli = c2.ben?.approved === true;
    durumEtiketi.classList.toggle('bekliyor', !onayli);
    durumEtiketi.replaceChildren(h('span', { class: 'nabiz-nokta' }), onayli ? 'Onaylandın' : 'Onay bekleniyor');
    durumMetni.textContent = onayli
      ? 'Yönetici başlatınca bu ekran kendiliğinden değişir. Ekranı açık tut.'
      : 'Yönetici seni onaylayınca oy verebileceksin. Ekranı açık tut.';
  }
  guncelle(c);
  return { guncelle, yokEt: durdur };
}

// ───────── Tur başlıyor ─────────

export function turEkrani(kok, c) {
  const s = c.oyun;
  const onay = onayRozeti();
  const { m, tur } = eslesmeBilgisi(s);
  const R = s.bracket.R;
  const y = yildiz('buyuk', '3');
  const alt = h('p', { class: 'kucuk ortada soluk' }, 'Telefonunu elinde tut.');
  const ust = h('p', { class: 'ortada', style: { fontSize: '17px', fontWeight: '800', margin: '0' } }, 'İlk eşleşme başlıyor');
  const bekleme = beklemeMesaji();
  onumuzdekileriYukle(s);

  const ilerleme = h('div', { class: 'tur-ilerleme' });
  s.bracket.turlar.forEach((t, i) => {
    const r = i + 1;
    const sinif = r < m.r ? 'gecti' : r === m.r ? 'simdi' : '';
    ilerleme.append(h('div', { class: `tur-parca ${sinif}`.trim() }, h('span', { class: 'cizgi' }), h('span', { class: 'ad' }, kisaTurAdi(t.ad))));
  });

  kok.append(
    h(
      'main',
      { class: 'ekran' },
      ustSatir(agacButonu()),
      h(
        'div',
        { class: 'yigin ortada tur-baslik' },
        h('p', { class: 'etiket', style: { color: 'var(--safran)' } }, `Tur ${m.r} / ${R}`),
        h('h1', { class: 'manset' }, tur.ad),
        h('p', { class: 'govde soluk' }, `${tur.gercek} eşleşme · ${tur.eser} eser yarışıyor`),
        m.r === 1 && s.bracket.bay > 0 && s.bracket.turlar[1]
          ? h('p', { class: 'kucuk soluk' }, `${s.bracket.bay} eser doğrudan ${turaYonelme(s.bracket.turlar[1].ad)} geçti.`)
          : null,
        onay.el,
      ),
      h('div', { class: 'tur-yildiz', role: 'timer', 'aria-label': 'İlk eşleşmeye kalan süre' }, y.el),
      h('div', { class: 'yigin ortada' }, ust, alt),
      bekleme.el,
      h('div', { class: 'itele' }, ilerleme),
    ),
  );

  function tik() {
    const g = guncelDurum(c, s);
    const kalan = ms(g.phaseAt) + g.introMs - sunucuSimdi();
    bekleme.goster(kalan < -1500 && g.paused ? 'ara' : kalan < -HOST_GECIKME && !g.paused ? 'host' : null);
    y.yaz(String(Math.max(1, Math.min(Math.ceil(g.introMs / 1000), Math.ceil(kalan / 1000)))));
  }
  onay.guncelle(c);
  tik();
  return {
    tik,
    guncelle(c2) {
      c = c2;
      onay.guncelle(c2);
      tik();
    },
  };
}

// ───────── Oylama ─────────

export function oylamaEkrani(kok, c) {
  let s = c.oyun;
  const key = s.matchKey;
  const { m, tur, sira, toplam } = eslesmeBilgisi(s);
  const uid = c.user.uid;
  // kabul: sunucunun kabul ettiği oy; secim: dokunulan ama henüz onaylanmamış oy.
  let kabul = oyum(key);
  let secim = kabul;
  let gonderiliyor = false;

  const ca = cerceve(() => eserGorseli(m.a), '');
  const cb = cerceve(() => eserGorseli(m.b), '');
  ca.bekle.then(() => tik());
  cb.bekle.then(() => tik());

  if (!kabul) {
    sunucudakiOyum(key, uid).then((v) => {
      if (v && !kabul) {
        kabul = v;
        secim = v;
        tik();
      }
    });
  }

  const rozet = () => h('span', { class: 'rozet rozet-cumle rozet-dolu-tamam oyun-rozet' }, ikon('onay', 14, 3), 'Oyun');
  const rozetA = rozet();
  const rozetB = rozet();
  const karoA = h('button', { class: 'karo a', type: 'button', 'aria-label': 'A eserine oy ver', onClick: () => oyVer('a') }, h('span', { class: 'harf harf-a' }, 'A'), ca.el, rozetA);
  const karoB = h('button', { class: 'karo b', type: 'button', 'aria-label': 'B eserine oy ver', onClick: () => oyVer('b') }, h('span', { class: 'harf harf-b' }, 'B'), cb.el, rozetB);
  const sayac = yildiz('sayac', '10');
  sayac.el.setAttribute('role', 'timer');
  const cubuk = h('span');
  const alt = h('div', { class: 'oylama-alt', 'aria-live': 'polite' });
  let altDurum = '';

  onumuzdekileriYukle(s);

  kok.append(
    h(
      'main',
      { class: 'ekran sabit oylama' },
      h('h1', { class: 'gizli-metin' }, `${tur.ad}, eşleşme ${sira} / ${toplam}: beğendiğin esere oy ver`),
      h(
        'div',
        { class: 'ust-satir' },
        h('div', { class: 'yigin', style: { gap: '2px' } }, h('p', { class: 'etiket' }, tur.ad), h('p', { class: 'kucuk', style: { fontSize: '16px', fontWeight: '800' } }, `Eşleşme ${sira} / ${toplam}`)),
        h('span', { class: 'rozet rozet-cumle rozet-bekle' }, 'Tek oy hakkın var'),
      ),
      h('div', { class: 'cubuk', 'aria-hidden': 'true' }, cubuk),
      h('div', { class: 'duello' }, karoA, karoB, sayac.el),
      alt,
    ),
  );

  const kalan = () => ms(s.phaseAt) + s.voteMs - sunucuSimdi();
  const onayli = () => c.ben?.approved === true;
  const acik = () => s.phase === 'voting' && kalan() > 0;

  async function oyVer(taraf) {
    if (secim || gonderiliyor || !acik()) return;
    if (!onayli()) {
      bildir('Oy vermek için yöneticinin seni onaylaması gerekiyor.');
      return;
    }
    if (!ca.hazirMi() || !cb.hazirMi()) {
      bildir('Eserler yükleniyor, bir saniye.');
      return;
    }
    secim = taraf;
    gonderiliyor = true;
    titret(30);
    tik();
    const ref = doc(db, 'matches', key, 'votes', uid);
    try {
      await setDoc(ref, { choice: taraf, at: serverTimestamp() });
      kabul = taraf;
      oyYaz(key, taraf);
    } catch (e) {
      // Oy aslında kaydolmuş olabilir (ör. bağlantı kopup yeniden gönderildiyse).
      let kayitli = null;
      try {
        const snap = await getDoc(ref);
        if (snap.exists() && !snap.metadata.hasPendingWrites && !snap.metadata.fromCache) kayitli = snap.get('choice');
      } catch {
        /* yok say */
      }
      if (kayitli === 'a' || kayitli === 'b') {
        kabul = kayitli;
        secim = kayitli;
        oyYaz(key, kayitli);
      } else {
        secim = null;
        bildir(e?.code === 'permission-denied' ? 'Oyun sayılmadı: süre dolmuştu.' : 'Oy gönderilemedi. Tekrar dokun.');
      }
    } finally {
      gonderiliyor = false;
      tik();
    }
  }

  function altYaz(durum) {
    if (durum === altDurum) return;
    altDurum = durum;
    const bilgi = (metin) => h('span', { class: 'kucuk soluk' }, metin);
    if (durum === 'bekle') {
      alt.replaceChildren(h('span', { style: { fontSize: '16px', fontWeight: '800' } }, 'Beğendiğin esere dokun'));
    } else if (durum === 'onaysiz') {
      alt.replaceChildren(h('span', { class: 'rozet rozet-cumle rozet-uyari-buyuk' }, 'Onay bekleniyor'), bilgi('Yönetici onaylayınca oy verebilirsin.'));
    } else if (durum === 'yukleniyor') {
      alt.replaceChildren(bilgi('Eserler yükleniyor…'));
    } else if (durum === 'gonderiliyor') {
      alt.replaceChildren(h('span', { class: 'rozet rozet-cumle rozet-bekle' }, 'Gönderiliyor…'), bilgi('Oyun sunucuya iletiliyor.'));
    } else if (durum === 'verdi') {
      alt.replaceChildren(h('span', { class: 'rozet rozet-cumle rozet-tamam' }, ikon('onay', 14, 3), 'Oyun alındı'), bilgi('Sonuç süre bitince gelir.'));
    } else if (durum === 'host') {
      alt.replaceChildren(bilgi('Süre doldu. Yönetici telefonu bekleniyor…'));
    } else if (durum === 'bitti-verdi') {
      alt.replaceChildren(bilgi('Süre doldu. Sonuç hesaplanıyor…'));
    } else {
      alt.replaceChildren(bilgi('Süre doldu, bu eşleşmede oy vermedin.'));
    }
  }

  function tik() {
    const k = kalan();
    const sn = Math.max(0, Math.min(Math.ceil(s.voteMs / 1000), Math.ceil(k / 1000)));
    sayac.yaz(String(sn));
    sayac.el.setAttribute('aria-label', `${sn} saniye kaldı`);
    sayac.acil(k <= 3000);
    cubuk.style.width = `${Math.max(0, Math.min(100, (k / s.voteMs) * 100))}%`;
    cubuk.style.background = k <= 3000 ? 'var(--mercan)' : 'var(--safran)';
    const bitti = !acik();
    const hazir = ca.hazirMi() && cb.hazirMi();
    const kilitli = !!secim || bitti || gonderiliyor || !onayli();
    karoA.disabled = kilitli;
    karoB.disabled = kilitli;
    karoA.classList.toggle('secili', secim === 'a');
    karoB.classList.toggle('secili', secim === 'b');
    karoA.classList.toggle('sonuk', (secim && secim !== 'a') || (bitti && !secim) || (!secim && !onayli()));
    karoB.classList.toggle('sonuk', (secim && secim !== 'b') || (bitti && !secim) || (!secim && !onayli()));
    rozetA.hidden = kabul !== 'a';
    rozetB.hidden = kabul !== 'b';
    if (bitti) {
      const gecikme = (s.phase === 'voting' || s.phase === 'closing') && k < -(KAPANIS_PAYI + HOST_GECIKME);
      altYaz(gecikme ? 'host' : kabul ? 'bitti-verdi' : 'bitti');
    } else if (gonderiliyor) altYaz('gonderiliyor');
    else if (kabul) altYaz('verdi');
    else if (!onayli()) altYaz('onaysiz');
    else altYaz(hazir ? 'bekle' : 'yukleniyor');
  }
  tik();
  return {
    tik,
    guncelle(c2) {
      c = c2;
      if (c2.oyun?.matchKey === key) s = c2.oyun;
      tik();
    },
  };
}

// ───────── Sonuç ─────────

export function sonucEkrani(kok, c) {
  const s = c.oyun;
  const onay = onayRozeti();
  const { m, tur, sira, toplam } = eslesmeBilgisi(s);
  const w = m.w || 'a';
  const l = w === 'a' ? 'b' : 'a';
  let benim = oyum(s.matchKey);
  const [pa, pb] = yuzde(m.va, m.vb);
  const es = s.bracket.eslesmeler;
  const sonrakiIdx = siradaki(es);
  const sonraki = sonrakiIdx >= 0 ? es[sonrakiIdx] : null;
  const ustTur = m.n !== null ? s.bracket.turlar[m.r] : null;
  onumuzdekileriYukle(s);

  const kazananCerceve = cerceve(() => eserGorseli(m[w]), `Kazanan ${w.toUpperCase()} eseri`);
  const kaybeden = h('span', { class: 'kucuk-eser elendi' });
  eserGorseli(m[l])
    .then((src) => src && kaybeden.append(h('img', { src, alt: '' })))
    .catch(() => {});

  const oyMetniEl = h('span', { class: 'kucuk soluk' });
  const oyRozetiYeri = h('span', { style: { display: 'contents' } });
  function oyuGoster() {
    oyMetniEl.textContent = benim ? `Senin oyun ${harfeYonelme(benim)} gitti.` : 'Bu eşleşmede oy vermedin.';
    oyRozetiYeri.replaceChildren(benim === w ? h('span', { class: 'rozet rozet-cumle rozet-tamam' }, ikon('onay', 14, 3), 'Bildin') : '');
  }
  oyuGoster();
  if (!benim && c.ben) {
    sunucudakiOyum(s.matchKey, c.user?.uid).then((v) => {
      if (v) {
        benim = v;
        oyuGoster();
      }
    });
  }

  const geriSayim = h('span', null, '');
  const ilerlemeCubugu = h('span');
  const bekleme = beklemeMesaji();

  const baslik = m.tie
    ? h('div', { class: 'yigin sonuc-ust', style: { gap: '4px' } }, h('div', { class: 'sonuc-baslik' }, h('span', { class: `harf-kare buyuk ${w}` }, w.toUpperCase()), h('h1', { class: 'manset' }, 'kazandı')), h('p', { class: 'kucuk soluk' }, 'Oylar eşitti; kazanan kurayla belirlendi.'))
    : h('div', { class: 'sonuc-baslik sonuc-ust' }, h('span', { class: `harf-kare buyuk ${w}` }, w.toUpperCase()), h('h1', { class: 'manset' }, 'kazandı'));

  kok.append(
    h(
      'main',
      { class: 'ekran sonuc' },
      h(
        'div',
        { class: 'ust-satir' },
        h('div', { class: 'yigin', style: { gap: '2px' } }, h('p', { class: 'etiket' }, `${tur.ad} · ${sira} / ${toplam}`), h('p', { class: 'kucuk', style: { fontSize: '16px', fontWeight: '800' } }, 'Sonuç')),
        agacButonu(),
      ),
      onay.el,
      baslik,
      h(
        'div',
        { class: `buyuk-karo ${w}` },
        kazananCerceve.el,
        h('span', { class: 'rozet rozet-cumle alt-rozet' }, ikon('yukari', 14, 3), ustTur ? `${turaYonelme(ustTur.ad)} çıktı` : 'Şampiyon'),
      ),
      h(
        'div',
        { class: 'yigin oran-blok' },
        h('div', { class: 'oran', role: 'img', 'aria-label': `A yüzde ${pa}, B yüzde ${pb}` }, h('span', { class: 'a', style: { flexGrow: String(Math.max(pa, 3)) } }), h('span', { class: 'b', style: { flexGrow: String(Math.max(pb, 3)) } })),
        h(
          'div',
          { class: 'oran-etiket' },
          h('span', null, h('span', { class: 'harf-kare a' }, 'A'), h('strong', { class: 'rakam' }, `%${pa}`), h('span', { class: 'soluk' }, `${m.va} oy`)),
          h('span', null, h('span', { class: 'soluk' }, `${m.vb} oy`), h('strong', { class: 'rakam' }, `%${pb}`), h('span', { class: 'harf-kare b' }, 'B')),
        ),
      ),
      h(
        'div',
        { class: 'kart elenen' },
        kaybeden,
        h('div', { class: 'yigin', style: { gap: '2px', flex: '1', minWidth: '0' } }, h('span', { style: { fontWeight: '800' } }, `${l.toUpperCase()} elendi`), oyMetniEl),
        oyRozetiYeri,
      ),
      bekleme.el,
      h('div', { class: 'itele sonraki-satir' }, h('span', { class: 'cubuk beyaz', style: { flex: '1' } }, ilerlemeCubugu), geriSayim),
    ),
  );

  function tik() {
    const g = guncelDurum(c, s);
    const gecen = sunucuSimdi() - ms(g.phaseAt);
    const kalan = g.resultMs - gecen;
    ilerlemeCubugu.style.width = `${Math.max(0, Math.min(100, (gecen / g.resultMs) * 100))}%`;
    bekleme.goster(kalan < -2500 && g.paused ? 'ara' : kalan < -HOST_GECIKME && !g.paused ? 'host' : null);
    let metin;
    if (!sonraki) metin = 'Kazanan açıklanıyor…';
    else if (sonraki.r !== m.r) metin = `Sıradaki tur: ${s.bracket.turlar[sonraki.r - 1].ad}`;
    else metin = kalan > 0 ? `Sıradaki eşleşme ${Math.ceil(kalan / 1000)} sn` : 'Sıradaki eşleşme geliyor…';
    if (geriSayim.textContent !== metin) geriSayim.textContent = metin;
  }
  onay.guncelle(c);
  tik();
  return {
    tik,
    guncelle(c2) {
      c = c2;
      onay.guncelle(c2);
      tik();
    },
  };
}

// ───────── Kazanan ─────────

export function kazananEkrani(kok, c) {
  const s = c.oyun;
  const pid = s.winner?.pid;
  const ad = s.winner?.name || 'İsimsiz';
  const es = s.bracket?.eslesmeler || [];
  const kazandigi = es.filter((m) => !m.bye && kazananEser(m) === pid).length;
  const gercekSayi = es.filter((m) => !m.bye).length;
  const final = es[es.length - 1];
  let finalYuzde = null;
  if (final && final.w) {
    const [pa, pb] = yuzde(final.va, final.vb);
    finalYuzde = final.w === 'a' ? pa : pb;
  }
  const gorulduAnahtar = `cenga-acildi-${s.runId}`;
  const dahaOnce = yerelOku(gorulduAnahtar) === '1';
  const isimKutusu = h('div', { class: 'isim-kutusu', 'aria-live': 'polite' });
  const bekleyen = h('div', { class: 'yukleniyor-gosterge', 'aria-label': 'Açıklanıyor' }, h('span'), h('span'), h('span'));
  const isim = h('p', { class: 'manset acilis' }, ad);
  isimKutusu.append(dahaOnce ? isim : bekleyen);
  let zaman = null;
  if (!dahaOnce) {
    zaman = setTimeout(() => {
      isimKutusu.replaceChildren(isim);
      yerelYaz(gorulduAnahtar, '1');
      titret([40, 60, 40]);
    }, 3000);
  }
  const istatistik = [`${kazandigi} eşleşme kazandı`];
  if (finalYuzde !== null) istatistik.push(`finalde %${finalYuzde} oy`);

  kok.append(
    h(
      'main',
      { class: 'ekran kazanan' },
      ustSatir(h('span', { class: 'rozet rozet-bitti' }, 'BİTTİ')),
      serit(9),
      h('div', { class: 'yigin ortada' }, h('p', { class: 'etiket', style: { color: 'var(--safran)' } }, `${gercekSayi + 1} eser · ${gercekSayi} eşleşme`), h('h1', { class: 'manset' }, 'Kazanan eser')),
      h(
        'div',
        { class: 'kazanan-karo' },
        h('div', { class: 'buyuk-karo safran' }, cerceve(() => eserGorseli(pid), 'Kazanan eser').el),
        h('div', { class: 'madalya-yeri' }, yildiz('madalya', '1').el),
      ),
      h('div', { class: 'yigin ortada' }, h('p', { class: 'kucuk soluk' }, 'Bu eseri boyayan'), isimKutusu, h('p', { class: 'kucuk soluk' }, istatistik.join(' · '))),
      h('a', { class: 'btn btn-ikincil itele', href: '#/agac' }, ikon('agac', 20), 'Turnuva ağacını gör'),
    ),
  );
  return {
    yokEt() {
      clearTimeout(zaman);
    },
  };
}

// ───────── Çıkarıldı ─────────

export function cikarildiEkrani(kok) {
  kok.append(
    h(
      'main',
      { class: 'ekran ortali' },
      ustSatir(),
      h('div', { class: 'yigin ortada itele' }, h('h1', { class: 'baslik' }, 'Bu cihaz turnuvadan çıkarıldı'), h('p', { class: 'govde soluk' }, 'Bir yanlışlık olduğunu düşünüyorsan yöneticiye söyle.')),
      h('div', { class: 'itele' }),
    ),
  );
  return {};
}

// ───────── Turnuva ağacı ─────────

export function agacEkrani(kok, c) {
  let s = c.oyun;
  const sekmeler = h('div', { class: 'sekmeler', role: 'tablist', 'aria-label': 'Turlar' });
  const liste = h('div', { class: 'yigin', style: { gap: '10px' }, role: 'tabpanel' });
  const altBaslik = h('span', { class: 'kucuk soluk' });
  let kucukler = new Map();
  let secili = null;

  /** Küçük resim; yöneticiye boyayanın adını da gösterir (katılımcılar hiçbir zaman görmez). */
  function eserSutunu(id, sinif) {
    const resim = kucukEser(id ? kucukler.get(id) || '' : null, sinif);
    const ad = id && c.adlar ? c.adlar.get(id) : null;
    return ad ? h('div', { class: 'eser-sutun' }, resim, h('span', { class: 'eser-adi' }, ad)) : resim;
  }

  function varsayilanTur() {
    if (!s?.bracket) return 1;
    if (s.status === 'running' && s.cur !== null && s.cur !== undefined) return s.bracket.eslesmeler[s.cur].r;
    return s.bracket.R;
  }

  function ciz() {
    if (!s?.bracket) {
      altBaslik.textContent = 'Turnuva başlayınca burada görünecek.';
      sekmeler.replaceChildren();
      liste.replaceChildren(h('p', { class: 'not' }, 'Eşleşmeler turnuva başlayınca kura ile belirlenir.'));
      return;
    }
    const b = s.bracket;
    const es = b.eslesmeler;
    const gercekSayi = es.filter((m) => !m.bye).length;
    altBaslik.textContent = `${gercekSayi + 1} eser · ${gercekSayi} eşleşme · ${b.R} tur`;
    if (secili === null || secili > b.R) secili = varsayilanTur();
    sekmeler.replaceChildren(
      ...b.turlar.map((t, i) =>
        h('button', { class: 'sekme', type: 'button', role: 'tab', 'aria-selected': String(i + 1 === secili), onClick: () => { secili = i + 1; ciz(); } }, t.ad),
      ),
    );
    const satirlar = [];
    if (secili === 1 && b.bay > 0) {
      satirlar.push(h('p', { class: 'not' }, `${b.bay} eser bu turu bay geçip doğrudan bir üst tura çıktı.`));
    }
    let no = 0;
    es.forEach((m, idx) => {
      if (m.r !== secili || m.bye) return;
      no++;
      const bitti = !!m.w;
      const canli = s.status === 'running' && idx === s.cur && s.phase !== 'result';
      const sinifA = bitti ? (m.w === 'a' ? 'kazanan-a' : 'elendi') : '';
      const sinifB = bitti ? (m.w === 'b' ? 'kazanan-b' : 'elendi') : '';
      let orta;
      if (bitti) orta = [h('span', { class: 'rakam', style: { fontSize: '18px' } }, `${m.va} – ${m.vb}`), h('span', { class: 'kucuk soluk', style: { fontSize: '12px' } }, m.tie ? 'kura' : 'oy')];
      else if (canli) orta = [h('span', { class: 'rozet rozet-cumle rozet-simdi' }, 'Şimdi oylanıyor')];
      else orta = [h('span', { class: 'rozet rozet-cumle rozet-bekle' }, 'Bekliyor')];
      satirlar.push(
        h(
          'div',
          { class: `mac-satir${canli ? ' canli' : ''}` },
          h('span', { class: 'no' }, String(no)),
          eserSutunu(m.a, sinifA),
          h('div', { class: 'orta' }, orta),
          eserSutunu(m.b, sinifB),
        ),
      );
    });
    liste.replaceChildren(...satirlar);
  }

  function resimleriAl() {
    const idler = [];
    for (const m of s?.bracket?.eslesmeler || []) idler.push(m.a, m.b);
    kucukResimler(idler.filter(Boolean))
      .then((harita) => {
        kucukler = harita;
        ciz();
      })
      .catch(() => {});
  }

  kok.append(
    h(
      'main',
      { class: 'ekran' },
      h(
        'div',
        { class: 'ust-satir', style: { justifyContent: 'flex-start', marginLeft: '-8px' } },
        h('a', { class: 'btn-ikon', href: c.yonetici ? '#/yonetim' : '#/', 'aria-label': 'Geri' }, ikon('geri', 22, 2.2)),
        h('div', { class: 'yigin', style: { gap: '2px' } }, h('h1', { class: 'baslik' }, 'Turnuva ağacı'), altBaslik),
      ),
      sekmeler,
      liste,
    ),
  );
  ciz();
  resimleriAl();
  return {
    guncelle(c2) {
      const onceki = s?.bracket?.eslesmeler?.length;
      c = c2;
      s = c2.oyun;
      if (s?.bracket?.eslesmeler?.length !== onceki) resimleriAl();
      ciz();
    },
  };
}
