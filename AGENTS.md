<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Release rules

- On every commit, bump the app version in `package.json` and keep the version labels in `src/app/page.tsx` and `src/components/shell.tsx` in sync.
- Version scheme: increment the last digit per commit (`1.0.1` → `1.0.2` … `1.0.9` → `1.2.0`).
