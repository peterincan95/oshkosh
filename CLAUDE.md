# Oshkosh AirVenture 2026

## Branches and releases

- `dev` is the default branch; `main` is production and deploys to GitHub Pages
  (https://peterincan95.github.io/oshkosh/) on every push. Releases are a
  `dev` → `main` PR. Never commit or push straight to `main`.
- Commit, push and open PRs only when the user asks.
- When the user asks for a release (or to publish to GitHub Pages), do all of it:
  1. Open a `dev` → `main` PR listing what's going live, and merge it with a
     merge commit, without deleting `dev`.
  2. Wait for the "Deploy to GitHub Pages" workflow run to finish, then check
     the live site (new code served, data loads, playback and camera work, no
     dev editor).
  3. Sync the release merge commit back with a `main` → `dev` PR, merged
     without deleting `main` (so no `--delete-branch`), then pull `dev`
     locally. This keeps the next release PR showing only new work.
- Everything in `public/` goes live on release, so don't put local-only tools
  or secrets there.

## Project notes

- Look and behaviour settings live in `src/config.js`; all UI text lives in
  `src/strings.js`.
- The dev editor (`../carto-dev-editor`, a linked local package) and
  `window.__viz` only exist on the dev server: `vite.config.js` loads the editor
  plugin only when serving, and the app imports it under `import.meta.env.DEV`.
  CI doesn't have the package (the deploy workflow removes it from
  `package.json` before installing), so builds must never import it.
- `data/` source files are gitignored; `public/data/` is the committed output of
  the scripts in `scripts/` (run order in the README).
