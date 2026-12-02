# Güvenlik

*English: please report vulnerabilities privately via GitHub's "Report a vulnerability" (private vulnerability reporting) on this repository; do not open a public issue for exploitable bugs.*

## Tehdit modeli (özet)

Uygulama tek seferlik, küçük bir etkinlik için tasarlanmıştır. Sunucu tarafı mantık yoktur; güvenlik **Firestore kurallarına** (`firestore.rules`) dayanır. İstemci kodu saldırgan tarafından değiştirilebilir kabul edilir.

- **Anonim kimlik doğrulama:** Katılımcılar Firebase anonim girişiyle girer. Kimlik tarayıcıya bağlıdır; biri yeni bir sekmeyle yeni bir kimlik alabilir.
- **Yönetici onayı:** Yeni katılımcı "onay bekliyor" durumundadır. Yönetici onaylamadan oy veremez; böylece sahte hesaplarla çoklu oy engellenir. Onay yalnızca yönetici tarafından, `approved` alanı üzerinden verilir.
- **Kişi başı tek oy:** Oy belgesinin kimliği oy verenin UID'sidir (`matches/{eşleşme}/votes/{uid}`). Kurallar yalnızca oluşturmaya izin verir; güncelleme ve silme yasaktır. Oy, o anki eşleşme ve oylama süresi içinde, onaylı bir katılımcıdan gelmelidir.
- **Yönetici kimliği:** Yönetici, `firestore.rules` içindeki `adminUid()` değeriyle (UID) tanınır. Durum, eser, boyayan adı ve onay yazma yetkisi yalnızca bu hesaptadır. UID bir sır değildir, ama yanlış UID yazılırsa yönetici yetkisi başkasına geçer: kurulumda `npm run ayarla` ile kendi UID'ni yaz.
- **Okuma sınırları:**
  - Boyayanların adları (`artists`) yalnızca yönetici tarafından okunabilir; kazananın adı turnuva bitince durum belgesine yazılır.
  - Eser fotoğrafları tek tek okunabilir (kimlik bilinmeden tahmin edilemez); toplu listeleme yalnızca yöneticiye açıktır.
  - Katılımcı listesini yönetici ve katılmış kişiler görebilir; oturumsuz kişi hiçbir şey okuyamaz.
- **Girdi doğrulama:** Katılımcı adları hem istemcide hem kurallarda denetlenir (2–24 karakter, izin verilen karakter kümesi; görünmez karakter ve HTML reddedilir). Arayüz, kullanıcı girdisini DOM API ile yazar (`innerHTML` kullanılmaz); Hosting `Content-Security-Policy` başlığı satır içi betiği engeller.
- **Kapsam dışı:** Firebase Web API anahtarı herkese açıktır (tasarım gereği); koruma kurallardadır. Yönetici hesabının e-posta/şifresi çalınırsa kurallar yardımcı olamaz. Telefonların yerel saatine güvenilmez; süreler sunucu saatine göre hesaplanır.

## Sorun bildirme

- Tercihen GitHub deposunun **Security** sekmesinden "Report a vulnerability" (özel güvenlik bildirimi) ile bildir.
- Sömürülemeyen, genel nitelikli sorunlar için normal bir **issue** açabilirsin; sömürü ayrıntılarını herkese açık yazma.
- Bu proje gönüllü olarak, en iyi çabayla sürdürülür; yanıt süresi garanti edilmez.
