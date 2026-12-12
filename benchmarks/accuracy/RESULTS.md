# provedead accuracy benchmark

- provedead: `provedead 0.6.0` · node `v24.21.0` · win32-x64
- Safety gate (HIGH ⊆ verified dead, no live label HIGH): **PASS**
- Recall gate (vs. baseline.json): **PASS**

| Corpus | Mode | Pinned commit | False HIGH | Dead found (any) | Dead found at HIGH | Live traps kept from HIGH | Findings H/M/L/U | Scan |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | ---: |
| fixture | fallback | `bundled` | **0** | 5/7 (71.4%) | 2/7 | 16/16 | 2/5/4/0 | 0.5s |
| fixture | knip | `bundled` | **0** | 7/7 (100%) | 6/7 | 16/16 | 6/1/8/0 | 3.3s |
| umami | fallback | `71b7be5` | **0** | 23/23 (100%) | 2/23 | 10/10 | 2/58/3/0 | 8.7s |
| uptime-kuma | fallback | `345293f` | **0** | 5/5 (100%) | 0/5 | 8/8 | 0/34/0/10 | 1.9s |
| express | fallback | `43fca52` | **0** | 3/3 (100%) | 2/3 | 6/6 | 2/5/0/0 | 0.7s |
| fastify | fallback | `237b5e7` | **0** | 3/3 (100%) | 2/3 | 14/14 | 2/11/2/0 | 1.1s |
| excalidraw | fallback | `0d9da45` | **0** | 17/17 (100%) | 2/17 | 52/52 | 2/63/2/0 | 6.4s |

Dead/live labels include synthetic targets injected into each real repository (`provedead-bench-inject/`): a plain orphan, an isolated dead cycle, and live cycles reachable only through `cd dir && node file`, JSON config dispatch, a `plugins/` path, or `new Worker(new URL(...))`.
