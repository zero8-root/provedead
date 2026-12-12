# provedead accuracy benchmark

- provedead: `provedead 0.6.1` · node `v24.21.0` · win32-x64
- Safety gate (HIGH ⊆ verified dead, no live label HIGH): **PASS**
- Recall gate (vs. baseline.json): **FAIL**

| Corpus | Mode | Pinned commit | False HIGH | Dead found (any) | Dead found at HIGH | Live traps kept from HIGH | Findings H/M/L/U | Scan |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | ---: |
| fixture | fallback | `bundled` | **0** | 5/7 (71.4%) | 3/7 | 16/16 | 3/4/4/0 | 0.6s |
| fixture | knip | `bundled` | **0** | 7/7 (100%) | 6/7 | 16/16 | 6/1/8/0 | 6.2s |
| umami | fallback | `71b7be5` | **0** | 23/23 (100%) | 20/23 | 10/10 | 20/40/3/0 | 13.0s |
| uptime-kuma | fallback | `345293f` | **0** | 5/5 (100%) | 0/5 | 8/8 | 0/34/0/10 | 2.0s |
| express | fallback | `43fca52` | **0** | 3/3 (100%) | 3/3 | 6/6 | 3/4/0/0 | 0.7s |
| fastify | fallback | `237b5e7` | **0** | 3/3 (100%) | 3/3 | 14/14 | 3/10/2/0 | 1.2s |
| excalidraw | fallback | `0d9da45` | **0** | 4/4 (100%) | 3/4 | 65/65 | 3/8/54/0 | 8.9s |

## Problems

- **excalidraw/fallback** recall regression: dead found 4 < baseline 17 (missed: none)

Dead/live labels include synthetic targets injected into each real repository (`provedead-bench-inject/`): a plain orphan, an isolated dead cycle, and live cycles reachable only through `cd dir && node file`, JSON config dispatch, a `plugins/` path, or `new Worker(new URL(...))`.
