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
5. **Authentication** > *Users* > *Add user* ile yönetici hesabını aç (e-posta + şifre).
6. **Hosting** > *Get started* ile Hosting'i bir kez etkinleştir (adımları "İleri" ile geçmen yeterli).
7. `firestore.rules` dosyasında şu satırı kendi yönetici e-postanla değiştir:
   ```
   return 'yonetici@ornek.com';
   ```
8. `.firebaserc` dosyasında `firebase-proje-kimligin` yazan yere proje kimliğini yaz (konsolda *Project settings* > *Project ID*).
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
   - Aynı kişi iki kez girdiyse **Katılımcılar** ekranından fazlasını çıkar.
   - Herkes girdikten sonra **Yeni katılım** anahtarını kapatabilirsin.
4. **Turnuvayı başlat**. Turnuva boyunca yönetici telefonunda bu ekranı açık tut ve telefonu kilitleme; turnuvayı bu telefon ilerletir.
   - Ekran kararmasın diye uygulama Wake Lock ister.
   - Telefon kilitlenirse turnuva bekler, ekran açılınca kaldığı yerden devam eder.
5. **Duraklat** o anki eşleşmeyi bitirir ve sonra bekler; **Devam et** ile sürer.
6. Bitince kazanan herkesin ekranında açıklanır. Yeni bir tur oynatmak için **Yeni turnuva için sıfırla** (eserler ve katılımcılar kalır).

Süreler: oylama 10 sn, sonuç ekranı 4 sn, tur tanıtımı 3 sn. 24 eser yaklaşık 7 dakika sürer.

## Nasıl çalışır

- **Durum** tek bir belgede tutulur: `state/current`. Herkes bu belgeyi canlı dinler.
- **Geri sayımlar** sunucu saatine göre hesaplanır (`clocks/{uid}` ile telefon–sunucu saat farkı ölçülür).
- **Oylar** `matches/{eşleşme}/votes/{kullanıcı}` yoluna yazılır. Belge kimliği oy verenin kimliğidir. Kurallar yalnızca oluşturmaya izin verir; bu yüzden herkes her eşleşmede bir kez oy verebilir ve oyunu değiştiremez.
  - Kurallar ayrıca şunları denetler: oyun o anki eşleşmeye ait olmalı, oylama fazında verilmeli, süre (+1 sn tolerans) dolmamış olmalı, oy veren katılımcı olmalı ve çıkarılmamış olmalı.
- **Oy sayımı** yalnızca yöneticiye açıktır. Sayım bitince sonuç durum belgesine yazılır.
- **Fotoğraflar** Firestore'da JPEG olarak tutulur (telefonda ~1280 px'e küçültülür). Firebase Storage ücretli plan gerektirdiği için kullanılmaz.
- **Boyayan adları** `artists` koleksiyonundadır ve yalnızca yönetici okuyabilir. Kazananın adı, turnuva bitince durum belgesine yazılır.
- **Ücretsiz plan:** 30 kişi ve 30 eserlik bir turnuva birkaç bin okuma/yazma yapar. Günlük ücretsiz sınır 50.000 okuma ve 20.000 yazmadır.

## Bilinen sınırlar

- Katılımcı kimliği tarayıcıya bağlıdır (anonim giriş). Biri gizli sekmeden ikinci kez katılırsa yeni bir katılımcı olur. Bu yüzden Katılımcılar ekranı aynı isimleri işaretler ve yeni katılım kapatılabilir.
- Turnuvayı yönetici telefonu ilerletir. Ücretsiz planda sunucu tarafı zamanlayıcı (Cloud Functions) yoktur.
- Yazı tipleri Google Fonts'tan, Firebase SDK'sı Google CDN'inden yüklenir.

## Geliştirme ve testler

```bash
npm run emulators     # yerel emülatörler: http://127.0.0.1:5000
npm test              # birim testleri (eleme ağacı mantığı)
npm run test:rules    # Firestore kural testleri (emülatör, Java gerekir)
npm run test:e2e      # uçtan uca test (emülatör + Playwright gerekir)
```

- Emülatörde adrese `?hizli` eklersen kısa süreler kullanılır (yalnızca test için).
- Uçtan uca testler için Playwright gerekir: `npm i -D playwright && npx playwright install chromium`.
