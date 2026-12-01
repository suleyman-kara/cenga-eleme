// Uygulama modülü (ör. ağ yavaş olduğu için) 12 saniyede açılmazsa kullanıcıyı bilgilendirir.
(function () {
  setTimeout(function () {
    if (window.__cengaHazir) return;
    var el = document.getElementById('yavas');
    if (el) el.hidden = false;
  }, 12000);
})();
