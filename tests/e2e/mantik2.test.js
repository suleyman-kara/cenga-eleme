// Mantık denetimi (tur 2): uçtan uca (emülatör + Playwright).
// Çalıştırma: firebase emulators:exec --project demo-cenga --only auth,firestore,hosting "node --test --test-concurrency=1 tests/e2e/mantik2.test.js"
//
// Veri, kuralları atlayan test ortamıyla (rules-unit-testing) doğrudan tohumlanır; uygulama kodu, Firebase SDK'sı ve
// firestore.rules gerçek halleriyle çalışır. [BULGU] ile başlayan testler bir hatayı gösterir: DOĞRU davranışı bekler.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, getDocs, collection, updateDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import { playwrightYukle, KOK, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, katilimciOnayla, sayfaUid, telefon, bekle } from './helpers.js';
import { baslangicDurumu, kapanisDurumu, ilerlemeDurumu } from '../../public/js/bracket.js';

const pw = playwrightYukle();
let tarayici;
let env;

// 1x1 geçerli JPEG.
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';
const HIZLI = { introMs: 1500, voteMs: 5000, resultMs: 2000 };

before(async () => {
  if (!pw) return;
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
  env = await initializeTestEnvironment({ projectId: 'demo-cenga', firestore: { host, port: Number(port) } });
  tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
  await env?.cleanup();
});

const atla = { skip: !pw && 'Playwright kurulu değil' };

async function yonetimle(fn) {
  let sonuc;
  await env.withSecurityRulesDisabled(async (ctx) => {
    sonuc = await fn(ctx.firestore());
  });
  return sonuc;
}

async function sifirdan() {
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
}

async function eserleriTohumla(ids) {
  await yonetimle(async (db) => {
    for (const id of ids) {
      await setDoc(doc(db, 'paintings', id), { image: JPEG });
      await setDoc(doc(db, 'thumbs', id), { thumb: JPEG });
      await setDoc(doc(db, 'artists', id), { name: `Boyayan ${id}`, createdAt: serverTimestamp() });
    }
    await setDoc(doc(db, 'state', 'current'), { status: 'lobby', joinOpen: true, paintingCount: ids.length, paused: false });
  });
}

const durumOku = () => yonetimle(async (db) => (await getDoc(doc(db, 'state', 'current'))).data());

async function durumBekle(kosul, sure = 30_000) {
  const son = Date.now() + sure;
  for (;;) {
    const d = await durumOku();
    if (kosul(d)) return d;
    if (Date.now() > son) throw new Error(`durum beklenen hale gelmedi: ${JSON.stringify({ status: d?.status, phase: d?.phase, cur: d?.cur, paused: d?.paused })}`);
    await bekle(150);
  }
}

async function kosulBekle(kosul, sure = 20_000, aciklama = 'koşul') {
  const son = Date.now() + sure;
  for (;;) {
    if (await kosul().catch(() => false)) return;
    if (Date.now() > son) throw new Error(`${aciklama} gerçekleşmedi`);
    await bekle(150);
  }
}

/** Ağaçla çalışan bir durumu doğrudan yazar (kura sabit). ekstra, phaseAt dahil her alanı ezer. */
async function turnuvaYaz(ids, runId, ekstra = {}, sureler = HIZLI) {
  const yeni = baslangicDurumu(ids, runId, sureler, () => 0.5);
  await yonetimle((db) =>
    setDoc(doc(db, 'state', 'current'), { ...yeni, joinOpen: true, paintingCount: ids.length, phaseAt: serverTimestamp(), ...ekstra }),
  );
  return yeni;
}

const gecmis = (ms) => Timestamp.fromMillis(Date.now() - ms);

async function yoneticiGir(t, rota = '#/yonetim') {
  // Emülatör ilk girişte ara sıra yavaş kalabiliyor: bir kez yeniden dener (test altyapısı, bulgu değil).
  for (let deneme = 1; ; deneme++) {
    await t.sayfa.goto(`${KOK}/?hizli${rota}`);
    await t.sayfa.getByLabel('E-posta').waitFor({ timeout: 15_000 });
    await t.sayfa.getByLabel('E-posta').fill(ADMIN_EPOSTA);
    await t.sayfa.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
    await t.sayfa.getByRole('button', { name: 'Giriş yap' }).click();
    try {
      await t.sayfa.locator('#eposta').waitFor({ state: 'detached', timeout: 15_000 });
      return;
    } catch (e) {
      if (deneme >= 2) throw new Error(`yönetici girişi olmadı: ${await t.sayfa.locator('main').innerText().catch(() => '')} | ${t.hatalar.join(' | ')}`);
    }
  }
}

/** Linke girip adını yazar; onay: true (onaylı), false (çıkarıldı), null (onay bekliyor). */
async function katil(t, ad, onay = true) {
  await t.sayfa.goto(`${KOK}/?hizli`);
  await t.sayfa.getByLabel('Adın').fill(ad);
  await t.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
  await t.sayfa.getByLabel('Adın').waitFor({ state: 'detached', timeout: 15_000 });
  const uid = await sayfaUid(t.sayfa);
  if (onay !== null) await katilimciOnayla(uid, onay);
  return uid;
}

const oyButonu = (t, harf) => t.sayfa.locator(`button[aria-label="${harf} eserine oy ver"]`);
const uyari = (t, metin) => t.sayfa.locator('.uyari', { hasText: metin });

async function kapatHepsi(...liste) {
  for (const x of liste) await x?.ctx.close().catch(() => {});
}

// ───────────────────────── Bulgular (hata varken başarısız olur) ─────────────────────────

test(
  '[BULGU] kapanışta dinleme bağlantısı kopuksa host oyları önbellekten (boş) sayıp 0–0 kura sonucu yazmamalı',
  { ...atla, timeout: 150_000 },
  async () => {
    await sifirdan();
    await eserleriTohumla(['p1', 'p2']);
    await yonetimle(async (db) => {
      for (const [u, ad] of [['u1', 'Ayşe'], ['u2', 'Burak'], ['u3', 'Cem']]) {
        await setDoc(doc(db, 'participants', u), { name: ad, joinedAt: serverTimestamp(), approved: true });
      }
    });
    // Oylama sürüyor; üç onaylı katılımcı süresinde oy vermiş (A 2 – B 1).
    const yeni = await turnuvaYaz(['p1', 'p2'], 'runA', { phase: 'voting' }, { introMs: 1500, voteMs: 600_000, resultMs: 3000 });
    await yonetimle(async (db) => {
      for (const [u, c] of [['u1', 'a'], ['u2', 'a'], ['u3', 'b']]) {
        await setDoc(doc(db, 'matches', yeni.matchKey, 'votes', u), { choice: c, at: serverTimestamp() });
      }
    });
    const y = await telefon(tarayici);
    try {
      await yoneticiGir(y);
      await y.sayfa.getByText('Bu ekran açık kalsın. Turnuvayı bu telefon ilerletiyor.').waitFor({ timeout: 20_000 });
      await kosulBekle(
        () => y.sayfa.evaluate(async () => (await import('/js/admin.js')).yon.katilimcilar?.filter((k) => k.approved === true).length === 3),
        15_000,
        'katılımcı listesinin yüklenmesi',
      );
      // Telefon ekranı kilitlendi (host döngüsü durdu); bu sırada oylama kapandı ("closing").
      await y.sayfa.evaluate(async () => (await import('/js/host.js')).hostDurdur());
      await yonetimle((db) => updateDoc(doc(db, 'state', 'current'), { phase: 'closing' }));
      await y.sayfa.evaluate(
        () =>
          new Promise((coz) => {
            import('/js/firebase.js').then((f) => {
              const dur = f.onSnapshot(f.doc(f.db, 'state', 'current'), (s) => {
                if (s.get('phase') === 'closing' && !s.metadata.fromCache) {
                  dur();
                  coz();
                }
              });
            });
          }),
      );
      // Wi-Fi kısa süre gidip geliyor; dinleme akışı (WebChannel) henüz yeniden kurulamıyor, tek seferlik RPC'ler (işlem) çalışıyor.
      const dinleme = /google\.firestore\.v1\.Firestore\/Listen\/channel/;
      await y.ctx.route(dinleme, (r) => r.abort());
      await y.ctx.setOffline(true);
      await bekle(1500);
      await y.ctx.setOffline(false);
      // Ekran açıldı: host döngüsü yeniden çalışır.
      await y.sayfa.evaluate(async () => (await import('/js/host.js')).hostBaslat());
      let d;
      const son = Date.now() + 30_000;
      do {
        await bekle(500);
        d = await durumOku();
      } while (d.phase === 'closing' && Date.now() < son);
      const bagliykenYazildi = d.phase !== 'closing';
      if (!bagliykenYazildi) {
        // Doğru davranış: sunucudan okunamayan oylarla sonuç yazılmadı. Bağlantı dönünce sonuç doğru yazılmalı.
        await y.ctx.unroute(dinleme);
        d = await durumBekle((x) => x.phase === 'result' || x.status === 'finished', 90_000);
      }
      const m = d.bracket.eslesmeler[0];
      assert.deepEqual(
        { va: m.va, vb: m.vb, tie: m.tie },
        { va: 2, vb: 1, tie: false },
        `kurallarca kabul edilmiş 3 oy (A 2 – B 1) varken sonuç A ${m.va} – B ${m.vb}${m.tie ? ' (kura)' : ''} yazıldı` +
          (bagliykenYazildi ? ' (dinleme akışı kopukken)' : ''),
      );
    } finally {
      await kapatHepsi(y);
    }
  },
);

test(
  '[BULGU] "Devam et" sonrası katılımcının tanıtım/sonuç ekranı yeni süreyi saymalı, "Yönetici telefonu bekleniyor" dememeli',
  { ...atla, timeout: 120_000 },
  async () => {
    await sifirdan();
    const ids = ['p1', 'p2', 'p3', 'p4'];
    await eserleriTohumla(ids);
    const y = await telefon(tarayici);
    const k = await telefon(tarayici);
    const sorunlar = [];
    try {
      await katil(k, 'Ayşe');
      const sure = { introMs: 8000, voteMs: 5000, resultMs: 8000 };
      // 1) Tanıtım fazında 20 sn'dir duraklatılmış turnuva.
      await turnuvaYaz(ids, 'runP', { paused: true, phaseAt: gecmis(20_000) }, sure);
      await uyari(k, 'Kısa bir ara verildi').waitFor({ timeout: 15_000 });
      await yoneticiGir(y);
      await y.sayfa.getByRole('button', { name: 'Devam et' }).click();
      await durumBekle((d) => d.paused === false);
      await bekle(1500);
      const sayacT = (await k.sayfa.locator('.tur-yildiz .yildiz b').innerText().catch(() => '?')).trim();
      if (await uyari(k, 'Yönetici telefonu bekleniyor').isVisible()) sorunlar.push('tanıtım: devamdan 1,5 sn sonra "Yönetici telefonu bekleniyor" gösteriliyor');
      if (!(Number(sayacT) >= 4)) sorunlar.push(`tanıtım: 8 sn'lik tanıtım yeniden başladı ama sayaç "${sayacT}" gösteriyor`);

      // 2) Sonuç fazında 20 sn'dir duraklatılmış turnuva (aynı turda sıradaki eşleşme var).
      const bas = baslangicDurumu(ids, 'runR', sure, () => 0.5);
      const kap = { ...bas, ...kapanisDurumu({ ...bas, phase: 'voting' }, 2, 1) };
      await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { ...kap, joinOpen: true, paintingCount: 4, paused: true, phaseAt: gecmis(20_000) }));
      await k.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 15_000 });
      await uyari(k, 'Kısa bir ara verildi').waitFor({ timeout: 10_000 });
      await y.sayfa.locator('.rozet', { hasText: 'DURAKLATILDI' }).waitFor({ timeout: 10_000 });
      await y.sayfa.getByRole('button', { name: 'Devam et' }).click();
      await durumBekle((d) => d.paused === false);
      await bekle(1500);
      const geriSayim = (await k.sayfa.locator('.sonraki-satir').innerText().catch(() => '?')).trim();
      if (await uyari(k, 'Yönetici telefonu bekleniyor').isVisible()) sorunlar.push('sonuç: devamdan 1,5 sn sonra "Yönetici telefonu bekleniyor" gösteriliyor');
      if (!/Sıradaki eşleşme \d+ sn/.test(geriSayim)) sorunlar.push(`sonuç: 8 sn'lik sonuç ekranı yeniden başladı ama alt satır "${geriSayim}"`);
    } finally {
      await kapatHepsi(y, k);
    }
    assert.deepEqual(sorunlar, []);
  },
);

test('[BULGU] oylama "closing" fazında takılı kalırsa katılımcıya yönetici telefonunun beklendiği söylenmeli', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k = await telefon(tarayici);
  try {
    await katil(k, 'Ayşe');
    // Karşılaştırma: "voting" fazında süre çoktan dolmuşsa uyarı gösteriliyor.
    await turnuvaYaz(['p1', 'p2'], 'runV', { phase: 'voting', phaseAt: gecmis(30_000) });
    await k.sayfa.locator('.oylama-alt', { hasText: 'Yönetici telefonu bekleniyor' }).waitFor({ timeout: 15_000 });
    // Yönetici telefonu oylamayı kapattı ("closing") ve tam o anda kilitlendi / sayım hep başarısız oluyor.
    await turnuvaYaz(['p1', 'p2'], 'runC', { phase: 'closing', phaseAt: gecmis(30_000) });
    await k.sayfa.locator('.oylama-alt').waitFor({ timeout: 15_000 });
    await bekle(2500);
    const alt = (await k.sayfa.locator('.oylama-alt').innerText()).trim();
    assert.match(alt, /[Yy]önetici telefonu bekleniyor/, `oylama 30 sn önce bitti, sonuç yok; katılımcı ekranı: "${alt}"`);
  } finally {
    await kapatHepsi(k);
  }
});

test('[BULGU] ağaç ekranındaki katılımcı, turnuva bitince kazanan açıklamasına yönlendirilmeli', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k = await telefon(tarayici);
  try {
    await katil(k, 'Ayşe');
    // Finalin sonuç ekranı; katılımcı "Ağaç" butonuna dokunur.
    const bas = baslangicDurumu(['p1', 'p2'], 'runT', HIZLI, () => 0.5);
    const kap = { ...bas, ...kapanisDurumu({ ...bas, phase: 'voting' }, 3, 1) };
    await yonetimle((db) => setDoc(doc(db, 'state', 'current'), { ...kap, joinOpen: true, paintingCount: 2, resultMs: 60_000, phaseAt: serverTimestamp() }));
    await k.sayfa.getByRole('heading', { name: 'kazandı' }).waitFor({ timeout: 15_000 });
    await k.sayfa.getByRole('link', { name: 'Ağaç' }).click();
    await k.sayfa.getByRole('heading', { name: 'Turnuva ağacı' }).waitFor({ timeout: 10_000 });
    // Host sonucu ilerletir: turnuva bitti, kazanan açıklanıyor.
    const bit = ilerlemeDurumu(kap);
    await yonetimle((db) =>
      updateDoc(doc(db, 'state', 'current'), {
        status: 'finished',
        phase: null,
        cur: null,
        matchKey: null,
        paused: false,
        phaseAt: serverTimestamp(),
        finishedAt: serverTimestamp(),
        winner: { pid: bit.winnerPid, name: `Boyayan ${bit.winnerPid}` },
      }),
    );
    const geldi = await k.sayfa
      .getByRole('heading', { name: 'Kazanan eser' })
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false);
    assert.ok(geldi, 'turnuva bitti; katılımcı hâlâ ağaç ekranında, kazananın açıklanışını kaçırıyor');
  } finally {
    await kapatHepsi(k);
  }
});

test('[BULGU] ikinci yönetici cihazındaki eski "Devam et" dokunuşu başlamış oylamanın süresini baştan başlatmamalı', { ...atla, timeout: 90_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const y1 = await telefon(tarayici);
  const y2 = await telefon(tarayici);
  try {
    const sure = { introMs: 1500, voteMs: 20_000, resultMs: 2000 };
    await turnuvaYaz(['p1', 'p2'], 'runD', { paused: true, phaseAt: gecmis(20_000) }, sure);
    await yoneticiGir(y1);
    await yoneticiGir(y2);
    for (const y of [y1, y2]) await y.sayfa.getByRole('button', { name: 'Devam et' }).waitFor({ timeout: 15_000 });
    // İkinci telefonun bağlantısı bir an gidiyor: ekranı "duraklatıldı" halinde kalır.
    await y2.ctx.setOffline(true);
    await bekle(500);
    // Birinci telefondan devam: tanıtım biter, oylama başlar.
    await y1.sayfa.getByRole('button', { name: 'Devam et' }).click();
    const oy = await durumBekle((d) => d.phase === 'voting', 15_000);
    const V = oy.phaseAt.toMillis();
    // İkinci telefondaki yönetici, ekranda hâlâ gördüğü "Devam et"e dokunur; bağlantı az sonra döner.
    await y2.sayfa.getByRole('button', { name: 'Devam et' }).click();
    await bekle(300);
    await y2.ctx.setOffline(false);
    await bekle(4000);
    const d = await durumOku();
    assert.equal(d.matchKey, oy.matchKey);
    assert.ok(
      d.phase !== 'voting' || d.phaseAt.toMillis() === V,
      `oylama ${new Date(V).toISOString()} başlamıştı; eski "Devam et" yazımı başlangıcı ${d.phaseAt.toMillis() - V} ms ileri aldı (oylama süresi uzadı, katılımcı sayaçları baştan başladı)`,
    );
  } finally {
    await kapatHepsi(y1, y2);
  }
});

test('ad doğrulaması istemci ve sunucuda tutarlı: tek emoji ad ya istemcide reddedilip sunucuya yazılmaz ya da ikisinde de kabul edilir', { ...atla, timeout: 60_000 }, async () => {
  await sifirdan();
  await eserleriTohumla(['p1', 'p2']);
  const k = await telefon(tarayici);
  try {
    await k.sayfa.goto(`${KOK}/?hizli`);
    await k.sayfa.getByLabel('Adın').fill('🙂');
    await k.sayfa.getByRole('button', { name: /Turnuvaya katıl/ }).click();
    const sonuc = await Promise.race([
      k.sayfa.getByLabel('Adın').waitFor({ state: 'detached', timeout: 10_000 }).then(() => 'katıldı'),
      k.sayfa.locator('#ad-yardim', { hasText: /en az 2|yalnızca harf|Katılamadın|Bağlantı/ }).waitFor({ timeout: 10_000 }).then(async () => k.sayfa.locator('#ad-yardim').innerText()),
    ]).catch(() => 'belirsiz');
    const yazilanlar = await yonetimle(async (db) => (await getDocs(collection(db, 'participants'))).docs.map((d) => d.data().name));
    if (sonuc === 'katıldı') {
      assert.deepEqual(yazilanlar, ['🙂'], 'istemci kabul ettiyse sunucu da kabul etmeli (kayıt yazılmış olmalı)');
    } else {
      assert.ok(/en az 2|Adında yalnızca harf, rakam, boşluk ve \. ' - kullan\./.test(sonuc), `tek emoji adla katılma denemesinin sonucu: "${sonuc}"`);
      assert.deepEqual(yazilanlar, [], 'istemci reddettiyse sunucuya hiçbir şey yazılmamalı');
    }
  } finally {
    await kapatHepsi(k);
  }
});

// ───────────────────────── Doğrulanan davranışlar (geçmesi beklenir) ─────────────────────────

test('katılımcı ekran seçimi: ziyaretçi / onay bekleyen / onaylı / çıkarılmış × lobi, oylama, kapanış, bitti', { ...atla, timeout: 150_000 }, async () => {
  await sifirdan();
  const ids = ['p1', 'p2', 'p3', 'p4'];
  await eserleriTohumla(ids);
  const ziyaretci = await telefon(tarayici);
  const bekleyen = await telefon(tarayici);
  const onayli = await telefon(tarayici);
  const cikarilan = await telefon(tarayici);
  const ADIN = (t) => t.sayfa.getByLabel('Adın');
  const CIKARILDI = (t) => t.sayfa.getByRole('heading', { name: 'Bu cihaz turnuvadan çıkarıldı' });
  try {
    await ziyaretci.sayfa.goto(`${KOK}/?hizli`);
    await katil(bekleyen, 'Bekleyen', null);
    await katil(onayli, 'Onaylı', true);
    await katil(cikarilan, 'Çıkarılan', false);

    // Lobi
    await ADIN(ziyaretci).waitFor({ timeout: 10_000 });
    await bekleyen.sayfa.locator('.durum-etiket', { hasText: 'Onay bekleniyor' }).waitFor({ timeout: 10_000 });
    await onayli.sayfa.locator('.durum-etiket', { hasText: 'Onaylandın' }).waitFor({ timeout: 10_000 });
    await CIKARILDI(cikarilan).waitFor({ timeout: 10_000 });

    // Oylama
    await turnuvaYaz(ids, 'runM', { phase: 'voting', voteMs: 60_000 });
    await onayli.sayfa.locator('button[aria-label="A eserine oy ver"]:not([disabled])').waitFor({ timeout: 15_000 });
    await oyButonu(bekleyen, 'A').waitFor({ timeout: 10_000 });
    assert.equal(await oyButonu(bekleyen, 'A').isDisabled(), true, 'onay bekleyenin oy butonu kapalı olmalı');
    await bekleyen.sayfa.locator('.oylama-alt', { hasText: 'Onay bekleniyor' }).waitFor({ timeout: 10_000 });
    await ADIN(ziyaretci).waitFor({ timeout: 10_000 });
    await CIKARILDI(cikarilan).waitFor({ timeout: 10_000 });

    // Kapanış (sayım sürüyor): oylama ekranı kalır, oy verilemez.
    await yonetimle((db) => updateDoc(doc(db, 'state', 'current'), { phase: 'closing' }));
    await onayli.sayfa.locator('.oylama-alt', { hasText: 'Süre doldu' }).waitFor({ timeout: 10_000 });
    assert.equal(await oyButonu(onayli, 'A').isDisabled(), true, 'kapanışta oy butonu kapalı olmalı');

    // Bitti: herkes (katılmamış ve çıkarılmış olanlar dahil) kazananı görür.
    const bas = baslangicDurumu(ids, 'runM', HIZLI, () => 0.5);
    await yonetimle((db) =>
      setDoc(doc(db, 'state', 'current'), { ...bas, status: 'finished', phase: null, cur: null, matchKey: null, joinOpen: true, paintingCount: 4, phaseAt: serverTimestamp(), winner: { pid: 'p1', name: 'Boyayan p1' } }),
    );
    for (const t of [ziyaretci, bekleyen, onayli, cikarilan]) {
      await t.sayfa.getByRole('heading', { name: 'Kazanan eser' }).waitFor({ timeout: 15_000 });
    }
  } finally {
    await kapatHepsi(ziyaretci, bekleyen, onayli, cikarilan);
  }
});
