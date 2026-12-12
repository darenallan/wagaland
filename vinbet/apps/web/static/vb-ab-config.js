/* VinBet : test A/B des thèmes ouvert à TOUS les visiteurs, sans consentement préalable (décision du
   porteur du projet, 6/12/2026). Doit être chargé AVANT ab-theme.js. En production, le Worker pose déjà
   <html data-theme data-theme-server> ; ce réglage couvre le développement (Vite) et les pages sans serveur. */
window.VB_AB_CONFIG = { requireConsent: false };
