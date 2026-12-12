# Never-Touch Paths & Runtime Blind Spots

## 1. Paths Mechanically Locked by `scripts/provedead.mjs`
The harness blocks and reverts any cut that modifies or deletes:
- **Harness config:** `.provedead.json`
- **Tests & snapshots:** `tests/**`, `test/**`, `__tests__/**`, `__snapshots__/**`, `*.test.*`, `*.spec.*`, `*.snap`, `test_*.py`, `*_test.py`, `conftest.py`, `*_test.go`
- **Package manifests & lockfiles:** `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock*`, `pyproject.toml`, `requirements*.txt`, `poetry.lock`, `uv.lock`, `go.mod`, `go.sum`, `Cargo.toml`, `Cargo.lock`
- **Build, lint, framework & analyzer configs:** `tsconfig*.json`, `eslint.config.*`, `.eslintrc*`, `.eslintignore`, `biome.json*`, `prettier.config.*`, `.prettierrc*`, `.prettierignore`, `babel.config.*`, `.babelrc*`, `vitest.config.*`, `jest.config.*`, `playwright.config.*`, `cypress.config.*`, `knip.*`, `knip.config.*`, `.knip.json*`, `next.config.*`, `vite.config.*`, `webpack.config.*`, `rollup.config.*`, `astro.config.*`, `nuxt.config.*`, `svelte.config.*`, `remix.config.*`, `tailwind.config.*`, `postcss.config.*`, `drizzle.config.*`, `tsup.config.*`, `esbuild.config.*`, `turbo.json`, `pytest.ini`, `mypy.ini`, `ruff.toml`, `.ruff.toml`, `wrangler.toml`, `wrangler.json*`, `prisma/schema.prisma`, `scripts/clean-dist.*`
- **CI, infra, secrets & schema migrations:** `.github/workflows/**`, `Dockerfile*`, `*.Dockerfile`, `docker-compose*`, `Makefile`, `.env*`, `.envrc`, `migrations/**`, `migration/**`, `*_migrations/**`, `alembic/**`, `prisma/migrations/**`
- **Custom paths:** Any additional directories or files passed via `init --protect "<path>"`.

## 2. Runtime Blind Spots Static Analyzers Frequently Miss
Treat any candidate matching these patterns as **Keep (False Positive)** unless proven otherwise:

1. **Dynamic module paths:** `import(\`./plugins/${name}.js\`)`, `require(dynamicPath)`, `import.meta.glob(...)`, `require.context(...)`.
2. **Worker & URL asset loaders:** `new Worker(new URL('./worker.js', import.meta.url))`, `child_process.fork(...)`.
3. **Config/data-driven dispatch:** Module or function names loaded from JSON/YAML/TOML/env configs or mapped via `registry[\`prefix${key}\`]`.
4. **Side-effect-only imports:** `import './register-hooks.js'`, polyfills, CSS/style imports, instrumentation bootstrap files.
5. **Public package entrypoints:** Files referenced by `package.json` `main`, `module`, `exports`, `bin`, `types`, or workspace/monorepo barrel exports.
6. **External runtime callers:** HTTP route handlers, webhook endpoints, scheduled cron jobs, queue consumers, RPC methods, and DI/decorator-registered classes.
7. **Unused-looking code with runtime semantics:**
   - **Arity-sensitive functions:** Express/Connect 4-argument error handlers `(err, req, res, next)` where `fn.length === 4` matters—prefix with `_next` if linting warns; **never delete the 4th parameter**.
   - **Side-effectful unused bindings:** `const created = await persistUser(email);` — dropping the whole statement removes the side effect. Remove only the unused binding (`await persistUser(email);`).
8. **Dependencies referenced outside `src/`:** Packages used only by `scripts/`, config files, CI workflows, Dockerfiles, or declared as `peerDependencies`. Report unused dependencies as **Advisory Only** (never auto-cut).
9. **Meaningful comments:** Never auto-strip comments (`@ts-expect-error`, `@ts-ignore`, `eslint-disable*`, `/*#__PURE__*/`, `webpackChunkName`, JSDoc `@type`/`@param`, copyright/license headers).
