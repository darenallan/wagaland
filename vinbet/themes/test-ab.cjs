// Tests de ab-theme.js sans navigateur : répartition 50/50, persistance, QA, consentement, serveur.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const code = fs.readFileSync(path.join(__dirname, 'ab-theme.js'), 'utf8');
function visit({ cookie = '', search = '', consent = false, serverTheme = null, requireConsent } = {}) {
  const attrs = {}; if (serverTheme) { attrs['data-theme'] = serverTheme; attrs['data-theme-server'] = ''; }
  const doc = { cookie, documentElement: { getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: (k, v) => { attrs[k] = v; }, hasAttribute: (k) => k in attrs },
    dispatchEvent() {} };
  const win = { document: doc, location: { search, protocol: 'https:' }, crypto: crypto.webcrypto, VB_AB_CONSENT: consent, VB_AB_CONFIG: requireConsent === undefined ? {} : { requireConsent }, CustomEvent: function () {} };
  Object.defineProperty(doc, 'cookie', { get() { return this._c || cookie; }, set(v) { this._c = (this._c ? this._c + '; ' : (cookie ? cookie + '; ' : '')) + v.split(';')[0]; } });
  new Function('window', 'document', 'CustomEvent', code)(win, doc, function () {});
  return { ab: win.VB_AB, attr: attrs['data-theme'], cookie: doc._c || '' };
}
let fail = 0; const ok = (c, m) => { console.log((c ? 'OK   ' : 'ÉCHEC'), m); if (!c) fail++; };
// 1. répartition
const N = 100000; let indigo = 0;
for (let i = 0; i < N; i++) if (visit({ consent: true }).ab.theme === 'indigo') indigo++;
const p = indigo / N, z = (indigo - N / 2) / Math.sqrt(N / 4);
ok(Math.abs(z) < 3.5, `répartition ${(100 * p).toFixed(2)} % indigo sur ${N} visites (z = ${z.toFixed(2)}, seuil 3,5)`);
// 2. persistance
const first = visit({ consent: true });
const again = visit({ cookie: first.cookie.split(';')[0].trim(), consent: false });
ok(again.ab.theme === first.ab.theme && again.ab.source === 'cookie', `un visiteur déjà attribué garde ${first.ab.theme} (source ${again.ab.source})`);
// 3. QA
const qa = visit({ search: '?vb_theme=indigo', consent: true });
ok(qa.ab.theme === 'indigo' && qa.ab.forced && !qa.cookie.includes('vb_theme'), 'le paramètre ?vb_theme= force le thème sans le persister');
// 4. consentement
const nc = visit({ consent: false });
ok(nc.ab.theme === 'encre' && nc.ab.source === 'no-consent' && nc.cookie === '' && !nc.ab.inExperiment(), 'sans consentement : thème actuel, aucun cookie, hors expérience');
// 5. serveur
const sv = visit({ serverTheme: 'indigo', consent: true });
ok(sv.ab.theme === 'indigo' && sv.ab.source === 'server', "l'attribution serveur est respectée");
// 6. valeur de cookie invalide
const bad = visit({ cookie: 'vb_theme=rose', consent: true });
ok(['encre', 'indigo'].includes(bad.ab.theme) && bad.ab.source === 'assigned', 'un cookie invalide est ignoré (nouveau tirage)');
process.exit(fail ? 1 : 0);
