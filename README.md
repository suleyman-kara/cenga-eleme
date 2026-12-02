# CENGA Seramik Boyama Turnuvası

Tek seferlik etkinlik için canlı, birebir eleme usulü oylama uygulaması.

- Yönetici seramik eserlerin fotoğrafını telefondan çekip yükler; boyayanın adını yalnızca yönetici görür.
- Katılımcılar WhatsApp'tan gelen linke girip adını yazar.
- Her eşleşmede iki eser gelir, 10 saniyelik oylama yapılır, sistem kendiliğinden ilerler.
- Sonunda kazanan eser ve boyayanın adı açıklanır.

Altyapı yalnızca **Firebase Hosting + Firestore + Authentication**. Ücretsiz Spark planında çalışır; derleme adımı yoktur.

## Klasörler

```
public/                 Hosting'e giden her şey (derleme yok)
  index.html
  css/sir.css           "Sır" tasarım sistemi
  fonts/                Unbounded ve Manrope (SIL OFL)
  vendor/firebase/      Firebase JS SDK (npm run vendor ile node_modules'tan kopyalanır)
  js/app.js             giriş, yönlendirme, canlı dinleyiciler
  js/participant.js     katılımcı ekranları
  js/admin.js           yönetici ekranları
  js/host.js            turnuvayı ilerleten döngü (yönetici telefonunda çalışır)
  js/bracket.js         eleme ağacı mantığı (saf, test edilebilir)
firestore.rules         yönetici yetkisi + tek oy kuralı (sunucuda)
firebase.json           Hosting, Firestore ve emülatör ayarları
tests/                  birim, kural ve uçtan uca testler
```

## Kurulum (bir kez)

1. **Node.js 20 veya üstünü** kur.
2. [Firebase konsolunda](https://console.firebase.google.com) yeni bir proje aç. Plan: Spark (ücretsiz).
3. **Firestore Database** oluştur: *Create database* > *production mode*. Konum olarak `europe-west3` (Frankfurt) seçebilirsin.
4. **Authentication** > *Get started* > *Sign-in method* bölümünde iki yöntemi aç:
   - **Anonymous** (katılımcılar için)
   - **Email/Password** (yönetici için)
5. **Authentication** > *Users* > *Add user* ile yönetici hesabını aç (e-posta + şifre). Listede bu hesabın **User UID** değerini kopyala.
6. **Hosting** > *Get started* ile Hosting'i bir kez etkinleştir (adımları "İleri" ile geçmen yeterli).
7. Yönetici UID'si `firestore.rules` içinde zaten ayarlı; başka bir proje/hesap kullanırsan şu satırdaki değeri kopyaladığın UID ile değiştir:
   ```
   return 'YONETICI-UID-BURAYA';
   ```
   UID'yi bulamazsan önemli değil: yayınladıktan sonra `/#/yonetim` adresinden giriş yap. Uygulama "Bu hesap yönetici değil" der ve UID'ni kopyalama butonuyla gösterir; onu yazıp yeniden yayınla.
8. Proje kimliği `.firebaserc` içinde zaten ayarlı; başka bir proje kullanırsan `.firebaserc` dosyasındaki kimliği değiştir (konsolda *Project settings* > *Project ID*).
9. Terminalde bu klasördeyken:
   ```bash
   npm install
   npx firebase login
   npx firebase apps:create web cenga   # Hosting'in yapılandırmayı otomatik vermesi için bir web uygulaması
   ```
   Projede zaten bir web uygulaması varsa son komut gerekmez.

## Yayınlama (tek komut)

```bash
npm run deploy
```

Bu komut Hosting'i, Firestore kurallarını ve indeksleri birlikte yükler. Adres: `https://<proje-kimliği>.web.app`

## Etkinlik günü

1. Telefonda `https://<proje-kimliği>.web.app/#/yonetim` adresini aç ve yönetici hesabıyla gir.
2. **Fotoğraf çek, eser ekle** ile eserleri tek tek çek. Her eserde boyayanın adını yaz.
3. Paneldeki **Paylaş** ile linki WhatsApp grubuna gönder. Katılımcılar adını yazıp girer.
4. Katılanlar **onay bekler**. Panelde bekleyenlerin adlarını gösteren bir şerit çıkar: adlara göz at ve **Hepsini onayla**.
   - Buton yalnızca şeritte gördüğün adları onaylar. Tam o sırada biri daha katılırsa buton bir an kilitlenir; yeni gelen, adını görmeden onaylanmaz.
   - Yalnızca onayladığın kişiler oy verebilir. Böylece sahte hesaplarla çoklu oy kullanılamaz.
   - **Katılımcılar** ekranında aynı isimli kayıtlar "Aynı isim", daha önce çıkardığın bir isimle yeniden gelenler "Daha önce çıkarıldı" rozetiyle işaretlenir.
   - Tanımadığın bir ismi ya da aynı kişinin ikinci kaydını **Katılımcılar** ekranından çıkar.
   - Herkes girdikten sonra **Yeni katılım** anahtarını kapatabilirsin.
   - Geç gelenler turnuva sırasında da katılabilir; canlı yönetim ekranında onay şeridi görünür.
5. **Turnuvayı başlat**. Turnuva boyunca yönetici telefonunda bu ekranı açık tut ve telefonu kilitleme; turnuvayı bu telefon ilerletir.
   - Ekran kararmasın diye uygulama Wake Lock ister.
   - Telefon kilitlenirse turnuva bekler, ekran açılınca kaldığı yerden devam eder.
6. **Duraklat** o anki eşleşmeyi bitirir ve sonra bekler; **Devam et** ile sürer. Acil durumda canlı ekranın altındaki **Turnuvayı iptal et** turnuvayı lobiye döndürür.
7. Bitince kazanan herkesin ekranında açıklanır.
8. Bitince **Sonuçları indir (ZIP)**: tüm fotoğraflar (boyayan adıyla), yazdırılabilir rapor (rapor.html), CSV ve JSON. Sıfırlamadan önce indir.
9. Yeni bir tur oynatmak için **Yeni turnuva için sıfırla** (eserler ve katılımcılar kalır).

`npm run deploy` mevcut verilere (eserler, durum, oylar) dokunmaz; bitmiş bir turnuvanın sonuçları yeni sürümle de indirilebilir.

Süreler: oylama 10 sn, sonuç ekranı 4 sn, tur tanıtımı 3 sn. 24 eser ≈ 7 dk, 30 eser ≈ 8–8,5 dk sürer.

## Nasıl çalışır

- **Durum** tek bir belgede tutulur: `state/current`. Herkes bu belgeyi canlı dinler.
- **Yönetici** kurallarda kullanıcı kimliğiyle (UID) tanınır; başka hiçbir hesap durum, eser ya da isim yazamaz/okuyamaz.
- **Geri sayımlar** sunucu saatine göre hesaplanır: telefon–sunucu saat farkı, Hosting yanıtlarındaki `Date` başlığından ölçülür (Firestore'a yazmadan).
- **Oylar** `matches/{eşleşme}/votes/{kullanıcı}` yoluna yazılır. Belge kimliği oy verenin kimliğidir. Kurallar yalnızca oluşturmaya izin verir; bu yüzden herkes her eşleşmede bir kez oy verebilir ve oyunu değiştiremez.
  - Kurallar ayrıca şunları denetler: oy o anki eşleşmeye ait olmalı, oylama fazında verilmeli, süre (+1 sn tolerans) dolmamış olmalı, oy veren yönetici tarafından onaylanmış bir katılımcı olmalı.
- **Kapanış ve sayım:** kurallar, oylama süresi dolmadan oylamanın kapatılmasına izin vermez. Yönetici telefonu önce oylamayı kapatır (bundan sonra oy kabul edilmez), sonra oyları **doğrudan sunucudan** okuyup yalnızca onaylı katılımcıların oylarını sayar. Bağlantı o an koptuysa sayım bekler; yerel önbellekten eksik sonuç yazılmaz. Sonuç, telefonun saatinin doğruluğuna bağlı değildir.
- **Adlar:** katılımcı adı 2–24 karakterdir; harf, rakam, tek boşluk ve `. ' -` kullanılabilir. Emoji, simge, görünmez karakter ve HTML kabul edilmez. Kural hem formda hem de sunucuda (`firestore.rules`) denetlenir.
- **Fotoğraflar** Firestore'da JPEG olarak tutulur (telefonda tam boy fotoğraf en uzun kenar 800 px'e, yaklaşık 150 KB'a küçültülür; eskiden 1080 px idi. İşlem arka plan iş parçacığında yapılır). Firebase Storage ücretli plan gerektirdiği için kullanılmaz. Fotoğraflar tek tek okunabilir; toplu listeleme yalnızca yöneticiye açıktır.
- **Boyayan adları** `artists` koleksiyonundadır ve yalnızca yönetici okuyabilir. Kazananın adı, turnuva bitince durum belgesine yazılır.
- **Ücretsiz plan:** 30 kişi ve 30 eserlik bir etkinlik yaklaşık 17–24 bin okuma (günlük ücretsiz 50.000'in yarısından az) ve yaklaşık 2 bin yazma yapar. Günlük ücretsiz sınır 50.000 okuma ve 20.000 yazmadır.

## Bilinen sınırlar

- Katılımcı kimliği tarayıcıya bağlıdır (anonim giriş). Biri gizli sekmeden ikinci kez katılırsa yeni bir katılımcı olarak **onay bekler**; onaylamadığın sürece oy veremez. Katılımcılar ekranı aynı isimleri işaretler.
- Turnuvayı yönetici telefonu ilerletir. Ücretsiz planda sunucu tarafı zamanlayıcı (Cloud Functions) yoktur. Telefon kilitlenirse katılımcılar "Yönetici telefonu bekleniyor" mesajını görür.
- Biri katılımcıya eserleri çekildiği sırayla eşleştirebilir (belge oluşturma zamanı). Eserler salonda zaten göründüğü için bu bir gizlilik riski sayılmadı.

## Geliştirme ve testler

```bash
npm run emulators     # yerel emülatörler: http://127.0.0.1:5000
npm test              # birim testleri (eleme ağacı mantığı)
npm run test:rules    # Firestore kural testleri (emülatör, Java gerekir)
npm run test:e2e      # uçtan uca test (emülatör + Playwright gerekir)
```

- Emülatörde adrese `?hizli` eklersen kısa süreler kullanılır (yalnızca test için).
- Uçtan uca testler için Playwright gerekir: `npm i -D playwright && npx playwright install chromium`.
- Firebase paketini güncellersen `npm run vendor` ile `public/vendor/firebase/` dosyalarını yenile.
