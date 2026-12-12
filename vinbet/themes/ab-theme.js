/*! VinBet : attribution A/B du thème (50 / 50). Sans dépendance. À charger en <script> synchrone dans le <head>,
    après themes.css, pour appliquer le thème avant le premier affichage (pas de flash).
    Ordre de priorité : 1) ?vb_theme= (QA, non persistant, exclu de l'expérience)
                        2) <html data-theme> déjà posé par le serveur (attribution côté serveur, ex. par identifiant de compte)
                        3) cookie vb_theme existant (attribution persistante)
                        4) tirage aléatoire 50 / 50, persisté uniquement si le consentement est donné.
    Sans consentement : thème actuel ("encre"), le visiteur est exclu de l'expérience (pas de stockage). */
(function (w, d) {
  'use strict';
  var EXPERIMENT = 'theme-2026-12';
  var THEMES = ['encre', 'indigo'];          // index 0 = contrôle (thème actuel)
  var KEY = 'vb_theme', MAX_AGE = 60 * 60 * 24 * 90;
  var cfg = w.VB_AB_CONFIG || {};
  var requireConsent = cfg.requireConsent !== false;   // vrai par défaut : décision à valider avec votre conseil juridique

  function getCookie(name) {
    var m = d.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function setCookie(name, value) {
    var secure = w.location.protocol === 'https:' ? '; Secure' : '';
    d.cookie = name + '=' + encodeURIComponent(value) + '; Max-Age=' + MAX_AGE + '; Path=/; SameSite=Lax' + secure;
  }
  function valid(t) { return THEMES.indexOf(t) !== -1; }
  function randomBucket() {                  // 0 ou 1, uniforme, sans biais de modulo (2 divise 2^32)
    var a = new Uint32Array(1);
    (w.crypto || w.msCrypto).getRandomValues(a);
    return a[0] & 1;
  }
  function apply(theme) { d.documentElement.setAttribute('data-theme', theme); }

  var state = { experiment: EXPERIMENT, theme: THEMES[0], source: 'default', forced: false };
  var forced = (w.location.search.match(/[?&]vb_theme=([a-z]+)/) || [])[1];
  var server = d.documentElement.getAttribute('data-theme');
  var stored = getCookie(KEY);

  if (valid(forced)) {
    state.theme = forced; state.source = 'forced'; state.forced = true;
  } else if (valid(server) && d.documentElement.hasAttribute('data-theme-server')) {
    state.theme = server; state.source = 'server';
  } else if (valid(stored)) {
    state.theme = stored; state.source = 'cookie';
  } else if (requireConsent && !w.VB_AB_CONSENT) {
    state.source = 'no-consent';             // thème actuel, hors expérience
  } else {
    state.theme = THEMES[randomBucket()]; state.source = 'assigned';
    setCookie(KEY, state.theme);
  }
  apply(state.theme);

  /* À appeler après le choix de consentement de l'utilisateur (la prochaine page chargera le tirage). */
  state.grantConsent = function () {
    w.VB_AB_CONSENT = true;
    if (!valid(getCookie(KEY)) && state.source === 'no-consent') {
      state.theme = THEMES[randomBucket()]; state.source = 'assigned';
      setCookie(KEY, state.theme); apply(state.theme);
    }
  };
  /* Exposition : à relier à votre outil de mesure. Toujours joindre `theme` et `experiment` aux événements. */
  state.inExperiment = function () { return state.source === 'assigned' || state.source === 'cookie' || state.source === 'server'; };
  w.VB_AB = state;
  try { d.dispatchEvent(new CustomEvent('vb:theme', { detail: state })); } catch (e) {}
})(window, document);
