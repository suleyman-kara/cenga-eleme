// Uçtan uca: bitmiş turnuvanın sonuçları tek ZIP olarak indirilir.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playwrightYukle, KOK, ADMIN_EPOSTA, ADMIN_SIFRE, emulatorleriTemizle, yoneticiHesabiAc, telefon, ornekFoto } from './helpers.js';

const pw = playwrightYukle();
let tarayici;

before(async () => {
  if (!pw) return;
  await emulatorleriTemizle();
  await yoneticiHesabiAc();
  tarayici = await pw.chromium.launch();
});

after(async () => {
  await tarayici?.close();
});

test('bitmiş turnuva: Sonuçları indir (ZIP)', { skip: !pw && 'Playwright kurulu değil', timeout: 120_000 }, async () => {
  const yon = await telefon(tarayici);
  const y = yon.sayfa;
  await y.goto(`${KOK}/?hizli#/yonetim`);
  await y.getByLabel('E-posta').fill(ADMIN_EPOSTA);
  await y.getByLabel('Şifre', { exact: true }).fill(ADMIN_SIFRE);
  await y.getByRole('button', { name: 'Giriş yap' }).click();
  await y.getByRole('heading', { name: 'Yönetim paneli' }).waitFor({ timeout: 20_000 });

  await y.getByRole('link', { name: /Fotoğraf çek, eser ekle/ }).click();
  const adlar = ['Zeynep Şahin', 'Mehmet "Memo" A.', 'Can Ö.'];
  const renkler = ['#2f4be0', '#d2432a', '#1fa597'];
  for (const [i, ad] of adlar.entries()) {
    const foto = await ornekFoto(y, renkler[i], `X${i}`);
    await y.locator('input[type=file]:not([capture])').setInputFiles({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: foto });
    await y.getByLabel('Boyayanın adı').fill(ad);
    await y.getByRole('button', { name: /Kaydet, sıradakini çek/ }).click();
    await y.getByText(`Kaydedildi: ${ad}`).waitFor({ timeout: 15_000 });
  }

  // Bitmiş durumu doğrudan yaz (yönetici durumu yazabilir): 3 eser, ilk eşleşmede oylar 4-1, final 3-2.
  const kazananAd = await y.evaluate(async () => {
    const { db, doc, setDoc, getDocs, collection, serverTimestamp } = await import('/js/firebase.js');
    const { agacKur, siradaki, kapanisDurumu } = await import('/js/bracket.js');
    const q = await getDocs(collection(db, 'artists'));
    const sanatcilar = [];
    q.forEach((d) => {
      if (!d.id.startsWith('__')) sanatcilar.push({ id: d.id, ad: d.get('name') });
    });
    let durum = { runId: 'cikti-test', bracket: agacKur(sanatcilar.map((e) => e.id)) };
    for (const oy of [[4, 1], [3, 2]]) {
      durum.cur = siradaki(durum.bracket.eslesmeler);
      durum = { ...durum, ...kapanisDurumu(durum, oy[0], oy[1]) };
    }
    const es = durum.bracket.eslesmeler;
    const son = es[es.length - 1];
    const pid = son[son.w];
    await setDoc(doc(db, 'state', 'current'), {
      status: 'finished',
      runId: durum.runId,
      bracket: durum.bracket,
      cur: null,
      phase: null,
      matchKey: null,
      paused: false,
      winner: { pid, name: sanatcilar.find((e) => e.id === pid).ad },
      finishedAt: serverTimestamp(),
      phaseAt: serverTimestamp(),
      introMs: 3000,
      voteMs: 10000,
      resultMs: 4000,
    });
    return sanatcilar.find((e) => e.id === pid).ad;
  });

  await y.goto(`${KOK}/?hizli#/yonetim`);
  const buton = y.getByRole('button', { name: /Sonuçları indir \(ZIP\)/ });
  await buton.waitFor({ timeout: 20_000 });
  await y.getByText('Fotoğraflar, ağaç ve oy sonuçları. Sıfırlamadan önce indir.').waitFor();
  const [indirme] = await Promise.all([y.waitForEvent('download', { timeout: 60_000 }), buton.click()]);
  assert.match(indirme.suggestedFilename(), /^cenga-turnuva-\d{4}-\d{2}-\d{2}\.zip$/);
  const yol = join(mkdtempSync(join(tmpdir(), 'cikti-')), 'sonuc.zip');
  await indirme.saveAs(yol);
  await buton.waitFor();
  assert.equal(await buton.isEnabled(), true);

  const j = JSON.parse(
    execFileSync(
      'python3',
      ['-I', '-c', `import zipfile,sys,json
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps({'ad':z.namelist(),'csv':z.read('sonuclar.csv').decode('utf-8'),'html':z.read('rapor.html').decode('utf-8'),'json':json.loads(z.read('sonuclar.json').decode('utf-8')),'jpg':[z.read(n)[:3].hex() for n in z.namelist() if n.endswith('.jpg')]}))`, yol],
      { encoding: 'utf8', cwd: tmpdir() },
    ),
  );
  const jpgler = j.ad.filter((n) => n.endsWith('.jpg'));
  assert.equal(jpgler.length, 3);
  assert.ok(jpgler.every((n) => n.startsWith('fotograflar/')));
  assert.ok(j.jpg.every((b) => b === 'ffd8ff'));
  for (const n of ['rapor.html', 'sonuclar.csv', 'sonuclar.json']) assert.ok(j.ad.includes(n), n);
  assert.equal(j.ad.length, 6);
  assert.ok(j.csv.startsWith('﻿tur,'));
  for (const ad of ['Zeynep Şahin', 'Can Ö.']) assert.ok(j.csv.includes(ad), ad);
  assert.ok(j.csv.includes('"Mehmet ""Memo"" A."'));
  assert.ok(j.html.includes(kazananAd.replace(/"/g, '&quot;')));
  for (const n of jpgler) assert.ok(j.html.includes(`src="${n}"`), n);
  assert.equal(j.json.eserler.length, 3);
  assert.deepEqual(temizle(yon.hatalar), []);
  await yon.ctx.close();
});

const temizle = (l) => l.filter((h) => !/Failed to load resource/i.test(h));
