# Ressources

Index personnel — skills, plugins Cursor, prompts à coller.
Une page statique, `index.html`, aucun build.

## Déploiement

GitHub Pages, branche `main`, dossier racine.
https://yohannf.github.io/resources/

## Compteur des prompts

- `node scripts/prompt-usage.mjs` relit les sessions Claude Code, Codex et Cursor et écrit `data/usage.json`.
- Chaque copie faite sur le site est comptée et rattachée à un projet. Elle se synchronise entre appareils via le Worker Cloudflare `worker/` (KV, `https://prompt-copies.yohannf.workers.dev`).
- Lecture publique, écriture avec la clé `SYNC_KEY`, à coller une fois par appareil (« Synchroniser cet appareil »). La clé est dans `~/.config/prompt-copies/sync-key`, jamais dans le dépôt.
- En local (`localhost:4817`), la page parle au Worker de test (`npx wrangler deploy --env test`), qui a son propre stockage.
- Déployer : `cd worker && npx wrangler deploy`.
