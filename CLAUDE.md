# Périmètre de travail

Travaille **uniquement** dans le sous-dossier `vinbet/`.

- Considère que le dépôt se limite à `vinbet/` : toute création, modification, recherche ou exécution (build, tests, serveur) se fait depuis ce dossier.
- **Ignore** tout le reste du dépôt, en particulier `index.html` à la racine (ancien plan de projet « WAGALAND ») : ne le lis pas, ne le modifie pas, ne t'en inspire pas.
- Les nouveaux fichiers vont dans `vinbet/`, jamais à la racine (sauf ce `CLAUDE.md`).
- **Seule exception validée :** les workflows GitHub Actions du projet, dans `.github/workflows/vinbet-*.yml` (GitHub ne les lit qu'à la racine). Ils filtrent sur `vinbet/**` et s'exécutent dans `vinbet/`.
