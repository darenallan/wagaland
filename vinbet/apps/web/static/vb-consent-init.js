/* VinBet : lit le cookie de consentement et le signale à ab-theme.js. Doit être chargé AVANT ab-theme.js.
   Sans consentement (cas par défaut), ab-theme.js laisse le thème « encre » et ne pose aucun cookie. */
(function (w, d) {
  'use strict';
  var m = d.cookie.match(/(?:^|; )vb_consent=([^;]*)/);
  w.VB_AB_CONSENT = !!m && m[1] === 'granted';
})(window, document);
