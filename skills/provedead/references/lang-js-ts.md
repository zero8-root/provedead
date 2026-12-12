# JS / TS / Node / Next.js Triage Reference

## Tool-First Order (Use Locally Installed Binaries Only)
1. **Package scripts first:** Inspect `package.json` for `knip`, `lint`, `typecheck`, `build`, `test`, and `verify`.
2. **File & export reachability (`knip`):**
   - Run `./node_modules/.bin/knip` (or `npm run knip`) in **read-only** mode—never run `knip --fix --allow-remove-files` blindly.
   - Cross-check every reported "Unused file" against `package.json` (`exports`, `main`, `bin`, `scripts`), `config/**`, dynamic `import(`, `new URL(`, and `Worker(`.
   - Cross-check every reported "Unused exported type" against `tsconfig.json` `"declaration": true`—removing `export` on a type referenced by an exported function breaks `.d.ts` emit (`TS4023`).
3. **Intra-file unused imports, locals, and unreachable code (`eslint` / `tsc`):**
   - Run local `eslint` (`npm run lint`) and `tsc --noEmit` (`npm run typecheck`).
   - For unused variables holding a function call (`const res = await fn()`), inspect `fn` for mutations, I/O, or logging before deleting anything. Usually keep `await fn();` and drop only the unused binding.
   - For unused parameters in middleware/callbacks, verify whether any caller inspects `fn.length`; prefer renaming `param` to `_param` (matching `argsIgnorePattern: '^_'`) rather than changing arity.

## Framework Convention Entrypoints (Keep Unless Route/Feature Is Intentionally Retired)
- **Next.js App / Pages Router:** `page.*`, `layout.*`, `template.*`, `loading.*`, `error.*`, `global-error.*`, `not-found.*`, `route.*`, `default.*`, `middleware.*`, `proxy.*`, `instrumentation.*`, `sitemap.*`, `robots.*`, `manifest.*`, `icon.*`, `apple-icon.*`, `opengraph-image.*`, `twitter-image.*`, plus reserved exports (`metadata`, `generateMetadata`, `viewport`, `generateViewport`, `generateStaticParams`, `generateImageMetadata`, `generateSitemaps`, `revalidate`, `dynamic`, `dynamicParams`, `fetchCache`, `runtime`, `preferredRegion`, `maxDuration`, `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`/`OPTIONS`, `register`, `onRequestError`, `middleware`, `proxy`, `config`, `getServerSideProps`, `getStaticProps`, `getStaticPaths`, `'use server'` actions).
- **Vite / Webpack / Node:** `vite.config.*`, `index.html` script targets, `import.meta.glob(...)`, `require.context(...)`, `scripts/*` invoked by `package.json` `scripts`.

## Build Cleanliness Check
Before `init`, verify that the `--verify` command removes stale compiled output (e.g., `dist/`, `build/`, `.next/`) prior to compiling and running tests. A deleted `.ts` file can falsely pass tests if a stale `.js` artifact remains in `dist/`.
