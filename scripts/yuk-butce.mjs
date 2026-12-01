#!/usr/bin/env node
// Etkinlik başına Firestore okuma/yazma, ağ çıkışı ve Hosting aktarımı tahmini (Spark planı sınırlarına göre).
// Model, uygulamanın gerçek erişim kalıbından kurulmuştur (dosya:satır referansları aşağıda); tests/e2e/yuk.test.js
// çalıştırıldıysa test-results/yuk-ana.json içindeki ölçümlerle karşılaştırma da yazdırılır.
//
// Kullanım:  node scripts/yuk-butce.mjs [--kisi=30] [--eser=30] [--turnuva=2] [--oyOrani=0.9] [--yonetici=1]
//            [--gorselKB=480] [--kucukKB=90] [--agac=1] [--yenileme=1] [--saat=3] [--yuklemeSirasindaAcik=1]
// Parametre verilmezse "tipik" ve "kötü durum" senaryoları birlikte yazdırılır.
import { readFileSync, existsSync } from 'node:fs';
import { agacKur, VARSAYILAN_SURELER } from '../public/js/bracket.js';

const SPARK = { okuma: 50_000, yazma: 20_000, silme: 20_000, firestoreCikisAylik: 10 * 1024 ** 3, hostingGunluk: 360 * 1024 ** 2, depolama: 1024 ** 3 };
const KB = 1000;
const MB = 1000 * 1000;

const kok = new URL('../', import.meta.url);
const host = readFileSync(new URL('public/js/host.js', kok), 'utf8');
const KAPANIS_PAYI = Number(/export const KAPANIS_PAYI = (\d+)/.exec(host)[1]);
const S = VARSAYILAN_SURELER;

function bracketBilgi(E) {
  const a = agacKur(Array.from({ length: E }, (_, i) => `e${i}`), () => 0.5);
  return { P: a.P, R: a.R, M: E - 1, agac: a };
}

/** Durum belgesinin (tüm ağaç) yaklaşık boyutu: ölçümden (bayt/düğüm) ya da 190 B/düğüm + 400 B. */
function durumBoyutu(E, olcum) {
  const { P } = bracketBilgi(E);
  if (olcum?.okuma?.durumBelgesiBayt && olcum?.ayar?.ESER) {
    const p0 = bracketBilgi(olcum.ayar.ESER).P;
    const dugum = (olcum.okuma.durumBelgesiBayt - 400) / (p0 - 1);
    return Math.round(400 + dugum * (P - 1));
  }
  return 400 + 190 * (P - 1);
}

export function model(p, olcum) {
  const K = p.kisi;
  const A = p.yonetici;
  const E = p.eser;
  const T = p.turnuva;
  const { R, M } = bracketBilgi(E);
  const V = Math.round(K * p.oyOrani);
  const W = 1 + R + 3 * M; // turnuva başına durum yazımı: başlat + tur tanıtımı→oylama + (kapat, sonuç, ilerle) × M
  const sayimCagrisi = Math.ceil((S.voteMs + KAPANIS_PAYI + 300) / 2000) + 1; // admin.js canliEkrani: 2 sn'de bir sayım + eşleşme başında 1
  const durumBayt = durumBoyutu(E, olcum);
  const satirlar = [];
  const ekle = (grup, ad, okuma, yazma, cikis, kaynak) => satirlar.push({ grup, ad, okuma: Math.round(okuma), yazma: Math.round(yazma), cikis: Math.round(cikis), kaynak });

  // ── Hazırlık ──
  ekle('hazırlık', 'Eser yükleme (görsel+küçük+ad+sayaç)', 0, 4 * E, 0, 'admin.js:477-482 writeBatch (4 belge)');
  ekle('hazırlık', 'Eser eklerken açık telefonlara durum (paintingCount)', (K * p.yuklemeSirasindaAcik + A) * E, 0, (K * p.yuklemeSirasindaAcik + A) * E * 400, 'admin.js:482 + app.js:246 durum dinleyicisi');
  ekle('hazırlık', 'Yönetici: eserler ekranı küçük resimleri (her ziyaret tümü)', E * p.eserlerZiyaret, 0, E * p.eserlerZiyaret * p.kucukKB * KB, 'admin.js:617 tumKucukResimler → store.js:505 getDocs(thumbs)');
  ekle('hazırlık', 'Yönetici dinleyicileri (adlar, katılımcılar, yetki)', (E + 1 + 2 * K + 1) * A, 0, 0, 'admin.js:33-62, app.js:319');

  // ── Lobi ──
  ekle('lobi', 'Katılım yazımı + kural okuması (joinOpen)', K, K, 0, 'app.js:51, firestore.rules joinOpen() exists+get');
  ekle('lobi', 'Kendi belgesi dinleyicisi (ilk + katılım + onay)', 3 * K, 0, 3 * K * 150, 'app.js:288 beniDinle');
  ekle('lobi', 'Lobi: katılımcılar koleksiyonu (her katılım ve onay herkese)', 2 * K * K, 0, 2 * K * K * 150, 'participant.js:194 onSnapshot(participants) — O(K²)');
  ekle('lobi', 'Onaylar (Hepsini onayla)', 0, K, 0, 'admin.js:77 writeBatch update');
  ekle('lobi', 'Durum dinleyicisi ilk okuma', K + A, 0, (K + A) * 400, 'app.js:246');

  // ── Turnuva (T kez) ──
  ekle('turnuva', `Durum belgesi yazımı (${W}/turnuva)`, 0, T * W, 0, 'host.js:108-185 + app.js:56');
  ekle('turnuva', 'Durum dinleyicileri: her yazım tüm telefonlara (tüm ağaç)', T * W * (K + A), 0, T * W * (K + A) * durumBayt, 'app.js:246 (tek belge, ~' + Math.round(durumBayt / 100) / 10 + ' KB)');
  ekle('turnuva', 'Host işlemleri (tx.get)', T * W * A, 0, T * W * A * durumBayt, 'host.js:109,138,150,165 runTransaction');
  ekle('turnuva', 'Host oy listesi (kapanıştan sonra)', T * M * Math.max(1, V) * Math.max(1, A * 0.5 + 0.5), 0, T * M * V * 120, 'host.js:120 getDocs(votes)');
  ekle('turnuva', `Yönetici canlı oy sayacı (~${sayimCagrisi}/eşleşme)`, T * M * sayimCagrisi * A, 0, 0, 'admin.js:872 setInterval(oylariSay, 2000) → host.js:133 count');
  ekle('turnuva', 'Yönetici canlı ekran küçük resimleri', T * E * A, 0, T * E * A * p.kucukKB * KB, 'admin.js:822 tumKucukResimler');
  ekle('turnuva', 'Oy yazımı', 0, T * M * V, T * M * V * 150, 'participant.js:401 setDoc(votes/uid)');
  ekle('turnuva', 'Oy kuralları: get(state)+get(participant)', T * M * V * 2, 0, 0, 'firestore.rules voteOk()');
  ekle('turnuva', 'Oylama ekranında kendi oyunu okuma (yerel kayıt yok)', T * M * K, 0, T * M * V * 150, 'participant.js:343 → store.js:554 sunucudakiOyum');
  ekle('turnuva', 'Sonuç ekranında kendi oyunu okuma (oy vermeyenler)', T * M * (K - V), 0, 0, 'participant.js:517');
  ekle('turnuva', 'Tam boy görseller (telefon başına her eser 1 kez + yenilemeler)', K * E * (1 + p.yenileme), 0, K * E * (1 + p.yenileme) * p.gorselKB * KB, 'store.js:457 getDoc(paintings) + participant.js:32 ön yükleme');
  ekle('turnuva', 'Ağaç ekranı küçük resimleri', K * p.agac * E * (1 + p.yenileme), 0, K * p.agac * E * (1 + p.yenileme) * p.kucukKB * KB, 'participant.js:730 kucukResimler(tüm ağaç)');
  ekle('turnuva', 'Kazananın adı', T, 0, 0, 'host.js:162');
  ekle('turnuva', 'Kazanan ekranı görseli (yönetici)', T * A, 0, T * A * p.gorselKB * KB, 'admin.js:1063');

  // ── Sıfırlama (T-1 kez) ──
  ekle('sıfırlama', 'Sıfırlama yazımı + durum dağıtımı', (T - 1) * (K + A), T - 1, (T - 1) * (K + A) * 400, 'app.js:63-72');
  // Aynı sayfada 30 dk içinde yeniden dinlenen sorgu, SDK'nın devam jetonuyla yalnızca değişenleri alır (testte ölçülen ≈0);
  // sayfası yenilenen (ya da 30 dk'dan uzun ara veren) telefon tüm listeyi yeniden okur.
  ekle('sıfırlama', 'Lobi yeniden açılır: yenilenen telefonlar tüm listeyi okur', (T - 1) * K * K * Math.min(1, p.yenileme), 0, (T - 1) * K * K * Math.min(1, p.yenileme) * 150, 'participant.js:194');

  const toplam = satirlar.reduce((t, s) => ({ okuma: t.okuma + s.okuma, yazma: t.yazma + s.yazma, cikis: t.cikis + s.cikis }), { okuma: 0, yazma: 0, cikis: 0 });

  // Hosting: ilk yükleme (sıkıştırılmış tahmin) + saat/nabız HEAD istekleri.
  // Ölçüm varsa tarayıcının Hosting emülatöründen aldığı tel boyutu (gzip'li) kullanılır; yoksa ham 1,35 MB'ın ~%42'si.
  const sikistirilmis = olcum?.ag?.tarayici1?.lobi?.hosting || Math.round(1_350_000 * 0.42);
  const headBayt = olcum?.ag?.tarayici1?.turnuva?.saatIstek ? olcum.ag.tarayici1.turnuva.saat / olcum.ag.tarayici1.turnuva.saatIstek : 900;
  const headSaatlik = 3600 / 5 + 200; // app.js:236 nabız 5 sn + clock.js saat eşitleme (~10 istek / 3 dk)
  const hosting = {
    ilkYukleme: (K + A) * (1 + p.yenileme) * sikistirilmis,
    head: (K + A) * p.saat * headSaatlik * (headBayt + 300), // +300 B üretimde eklenen başlıklar (alt-svc, x-cache, hsts…)
    headIstek: Math.round((K + A) * p.saat * headSaatlik),
  };
  hosting.toplam = hosting.ilkYukleme + hosting.head;
  const depolama = E * (p.gorselKB + p.kucukKB) * KB + T * M * V * 200 + K * 200;
  return { p, R, M, V, W, durumBayt, satirlar, toplam, hosting, depolama };
}

/** Salon Wi-Fi'si: turnuva başında tüm telefonlar aynı anda ön yükleme yapar (store.js: 3 paralel, FIFO). */
export function wifiPatlamasi(K, E, gorselBayt, mbps) {
  const { agac } = bracketBilgi(E);
  const es = agac.eslesmeler;
  const oynanan = es.map((m, i) => ({ m, i })).filter(({ m }) => !m.bye);
  const B = (mbps * 1e6) / 8 / K; // telefon başına adil pay (bayt/sn)
  // Nominal zaman çizelgesi (gerçek süreler + ölçülen ~0,7 sn ek yük).
  const ek = 700;
  const baslar = [];
  let t = 0;
  let tur = 0;
  for (const { m } of oynanan) {
    if (m.r !== tur) {
      tur = m.r;
      t += S.introMs;
    }
    baslar.push(t);
    t += S.voteMs + KAPANIS_PAYI + ek + S.resultMs;
  }
  // FIFO kuyruk: turnuva başında şu anki + sonraki 3 eşleşme; her eşleşme başında pencere bir kayar.
  const sira = [];
  const eklenen = new Set();
  const pencere = (j) => {
    let say = 0;
    for (let i = oynanan[j].i; i < es.length && say <= 3; i++) {
      const m = es[i];
      if (m.w && i !== oynanan[j].i) continue; // participant.js:39
      if (m.a || m.b) {
        for (const id of [m.a, m.b]) if (id && !eklenen.has(id)) {
          eklenen.add(id);
          sira.push({ id, eklenme: j === 0 ? 0 : baslar[j] - S.resultMs, kalan: gorselBayt, bitis: null });
        }
        say++;
      }
    }
  };
  oynanan.forEach((_, j) => pencere(j));
  // İşlemci paylaşımı: en fazla 3 indirme aynı anda, bant eşit bölünür.
  let simdi = 0;
  const bitenler = new Map();
  while (sira.some((x) => x.bitis === null)) {
    const bekleyen = sira.filter((x) => x.bitis === null && x.eklenme <= simdi);
    if (!bekleyen.length) {
      simdi = Math.min(...sira.filter((x) => x.bitis === null).map((x) => x.eklenme));
      continue;
    }
    const aktif = bekleyen.slice(0, 3);
    const hiz = B / aktif.length / 1000; // bayt/ms
    const sonrakiEkleme = Math.min(Infinity, ...sira.filter((x) => x.bitis === null && x.eklenme > simdi).map((x) => x.eklenme));
    const dt = Math.min(Math.min(...aktif.map((x) => x.kalan)) / hiz, sonrakiEkleme - simdi);
    for (const x of aktif) {
      x.kalan -= hiz * dt;
      if (x.kalan <= 1e-6) {
        x.bitis = simdi + dt;
        bitenler.set(x.id, x.bitis);
      }
    }
    simdi += dt;
  }
  return oynanan.map(({ m }, j) => {
    const hazir = Math.max(bitenler.get(m.a) ?? 0, bitenler.get(m.b) ?? 0);
    const oylamaBasi = baslar[j];
    return { eslesme: j + 1, oylamaBasi, hazir, oySuresi: Math.max(0, Math.min(S.voteMs, oylamaBasi + S.voteMs - hazir)) };
  });
}

// ───────── Yazdırma ─────────

const sayi = (x) => Math.round(x).toLocaleString('en-US');
const mb = (b) => `${(b / MB).toFixed(1)} MB`;
const yuzde = (x, s) => `${((100 * x) / s).toFixed(1)}%`;

function yazdir(ad, r) {
  console.log(`\n═══ ${ad} ═══`);
  console.log(`kişi=${r.p.kisi} yönetici=${r.p.yonetici} eser=${r.p.eser} turnuva=${r.p.turnuva} oyOranı=${r.p.oyOrani} görsel=${r.p.gorselKB}KB küçük=${r.p.kucukKB}KB ağaç=${r.p.agac} yenileme=${r.p.yenileme} saat=${r.p.saat}`);
  console.log(`eşleşme=${r.M} tur=${r.R} oy/eşleşme=${r.V} durum yazımı/turnuva=${r.W} durum belgesi≈${(r.durumBayt / 1000).toFixed(1)} KB`);
  console.log('grup       | okuma   | yazma | çıkış     | kalem (kaynak)');
  for (const s of r.satirlar) {
    if (!s.okuma && !s.yazma && !s.cikis) continue;
    console.log(`${s.grup.padEnd(10)} | ${sayi(s.okuma).padStart(7)} | ${sayi(s.yazma).padStart(5)} | ${mb(s.cikis).padStart(9)} | ${s.ad} (${s.kaynak})`);
  }
  console.log(`TOPLAM     | ${sayi(r.toplam.okuma).padStart(7)} | ${sayi(r.toplam.yazma).padStart(5)} | ${mb(r.toplam.cikis).padStart(9)} |`);
  console.log(`Spark: okuma ${yuzde(r.toplam.okuma, SPARK.okuma)} of 50K/gün · yazma ${yuzde(r.toplam.yazma, SPARK.yazma)} of 20K/gün · silme 0 · Firestore çıkış ${yuzde(r.toplam.cikis, SPARK.firestoreCikisAylik)} of 10 GiB/ay · depolama ${mb(r.depolama)} (${yuzde(r.depolama, SPARK.depolama)} of 1 GiB)`);
  console.log(`Hosting: ilk yükleme ${mb(r.hosting.ilkYukleme)} + HEAD (saat/nabız) ${sayi(r.hosting.headIstek)} istek ${mb(r.hosting.head)} = ${mb(r.hosting.toplam)} (${yuzde(r.hosting.toplam, SPARK.hostingGunluk)} of 360 MB/gün)`);
}

function argumanlar() {
  const out = {};
  for (const a of process.argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

const TIPIK = { kisi: 30, yonetici: 1, eser: 30, turnuva: 2, oyOrani: 0.9, gorselKB: 300, kucukKB: 35, agac: 0.3, yenileme: 0.3, saat: 1.5, yuklemeSirasindaAcik: 0, eserlerZiyaret: 3 };
const KOTU = { kisi: 30, yonetici: 2, eser: 30, turnuva: 2, oyOrani: 1, gorselKB: 480, kucukKB: 90, agac: 1, yenileme: 1, saat: 3, yuklemeSirasindaAcik: 1, eserlerZiyaret: 30 };

const olcumYolu = new URL('test-results/yuk-ana.json', kok);
const olcum = existsSync(olcumYolu) ? JSON.parse(readFileSync(olcumYolu, 'utf8')) : null;

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = argumanlar();
  if (Object.keys(arg).length) yazdir('Verilen parametreler', model({ ...TIPIK, ...arg }, olcum));
  else {
    yazdir('Tipik etkinlik (30 kişi, 30 eser, sıfırlama + 2. turnuva)', model(TIPIK, olcum));
    yazdir('Kötü durum (2 yönetici cihazı, herkes ağacı açar, herkes 1 kez yeniler, 480 KB görseller)', model(KOTU, olcum));
    const prova = model({ ...TIPIK, turnuva: 3 }, olcum);
    console.log(`\nAynı gün prova + etkinlik (3 turnuva, ikinci lobi): okuma ≈ ${sayi(prova.toplam.okuma + 2 * 30 * 30)} (${yuzde(prova.toplam.okuma + 1800, SPARK.okuma)} of 50K)`);
  }

  console.log('\n═══ Salon Wi-Fi: turnuva başındaki görsel patlaması (30 telefon, 30 eser, gerçek süreler) ═══');
  for (const kb of [480, 300, 150]) {
    for (const mbps of [10, 20, 30, 50]) {
      const r = wifiPatlamasi(30, 30, kb * KB, mbps);
      const ilk = r.slice(0, 4).map((x) => `${(x.oySuresi / 1000).toFixed(1)}`).join(' / ');
      const kayip = r.filter((x) => x.oySuresi < 3000).length;
      console.log(`görsel ${String(kb).padStart(3)} KB, ${String(mbps).padStart(2)} Mbps: ilk 4 eşleşmede oy için kalan sn (10 sn'den): ${ilk} · <3 sn kalan eşleşme: ${kayip} · toplam patlama ${(30 * 8 * kb / 1000).toFixed(0)} MB`);
    }
  }

  if (olcum) {
    const a = olcum.ayar;
    const K = a.KISI + 2;
    const m = model({ ...TIPIK, kisi: K, eser: a.ESER, turnuva: 1, oyOrani: 0.9, agac: 0, yenileme: 0, yuklemeSirasindaAcik: 0 }, olcum);
    const M = a.ESER - 1;
    const kb = olcum.okuma.nodeKisiBasi;
    console.log(`\n═══ Model ↔ ölçüm (test: ${a.KISI} Node + 2 tarayıcı, ${a.ESER} eser, 1 turnuva) — Node katılımcısı başına ═══`);
    console.log(`durum dinleyicisi: ölçülen ${kb.durumOkuma} · model ${1 + m.W} (ilk + ${m.W} yazım)`);
    console.log(`lobi dinleyicisi: ölçülen ${kb.lobiOkuma} (ilk lobi) · model ≈ ${2 * K} (K katılım + K onay); sıfırlama sonrası ölçülen ${olcum.okuma.lobiSifirlamaKisiBasi} · model 0 (SDK devam jetonu; sayfa yenilenmişse ${K})`);
    console.log(`tam boy görsel: ölçülen ${kb.gorselOkuma} okuma, ${(kb.gorselBayt / MB).toFixed(1)} MB · model ${a.ESER} okuma, ${((a.ESER * a.GORSEL_KB * KB) / MB).toFixed(1)} MB`);
    console.log(`kendi oyunu okuma: ölçülen ${kb.oyOkuma} · model ${M} + oy vermeyenler`);
    console.log(`kural okuması (katılım 1 + oy başına 2): ölçülen ${kb.kuralOkuma}`);
    console.log(`durum belgesi: ${olcum.okuma.durumBelgesiBayt} B (${a.ESER} eser) → 30 eser için ≈ ${durumBoyutu(30, olcum)} B`);
    if (olcum.okuma.istekAkisi) {
      const ia = olcum.okuma.istekAkisi.turnuva;
      // Emülatör, doküman dinleyicisine giden her anlık görüntüde "get" kuralını yeniden değerlendirir: sunucu tarafı sayım.
      console.log(`emülatör (sunucu tarafı): Node katılımcılarına durum teslimi ${ia.node?.['get state']} · model ${a.KISI} × ${m.W} = ${a.KISI * m.W}`);
      console.log(`emülatör (sunucu tarafı): Node görsel okuması ${ia.node?.['get paintings']} · model ${a.KISI} × ${a.ESER} = ${a.KISI * a.ESER}; kendi oyu okuması ${ia.node?.['get votes']}; kabul/ret oy ${ia.node?.['create votes']}/${ia.node?.['create votes (ret)']}`);
      console.log(`emülatör istek akışı (turnuva, yönetici): ${JSON.stringify(ia.yonetici)} (get state = ${m.W} teslim + ${m.W} tx.get; list votes = ${a.ESER - 1} oy listesi + sayaç sorguları)`);
    }
    console.log(`tarayıcı ağ (turnuva): ${JSON.stringify(olcum.ag.tarayici1.turnuva)} · ilk yükleme (lobi): ${JSON.stringify(olcum.ag.tarayici1.lobi)}`);
  }
}
