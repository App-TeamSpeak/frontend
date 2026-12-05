# Route splitting measurement

Build comparison for `origin/main` (`2355c4b22cfbe036011d26af9a69bec62866cca0`) and `perf/frontend-code-splitting` (`02e95418a472d039a346da456ae1ebbc80f291af`). Both builds used Node 24.22.3, pnpm 12.26.0, the checked-in lockfile, and `pnpm build`; the final manifest was generated with `pnpm exec vite build --manifest`.

| Metric | Before | After |
| --- | ---: | ---: |
| Entry JavaScript | 769.17 kB / 227.36 kB gzip | 469.94 kB / 146.40 kB gzip |
| CSS | 86.09 kB / 16.78 kB gzip | 86.22 kB / 16.82 kB gzip |
| JavaScript chunks | 1 | 14 |
| Transformed modules | 133 | 136 |
| Deployment artifacts (all files, manifest excluded) | 1,238,894 bytes | 1,244,720 bytes |
| Vite >500 kB chunk warning | Present | None |

The pre-change measurements above are a fresh build from the fixed `origin/main` commit, not the earlier 769.31 kB / 227.45 kB reference measurement. That earlier value is retained for context; builds in this comparison differed by 0.14 kB minified and 0.09 kB gzip.

The route totals below are JavaScript only. They sum the entry chunk, the route's lazy chunk, and its transitive static imports from the Vite manifest. They do not count the route's deferred media-provider chunk until that provider is selected.

| First route | JavaScript required | gzip |
| --- | ---: | ---: |
| Entry only | 469.94 kB | 146.40 kB |
| Login / register | 485.00 kB | 151.47 kB |
| Dashboard | 491.58 kB | 152.93 kB |
| Profile | 495.78 kB | 154.54 kB |
| Room create / join | 471.83 kB | 147.45 kB |
| Public placeholder pages | 486.11 kB | 151.38 kB |
| Room page, before selected provider | 585.32 kB | 182.52 kB |
| Room + legacy provider | 607.65 kB | 188.77 kB |
| Room + MeteredPeer provider | 647.94 kB | 199.28 kB |

`roomMedia` and `mediaSignalQueue` are emitted as deferred legacy chunks; `meteredRoomMedia` is emitted separately and deferred. The provider loader imports only the selected provider. To reproduce: build `origin/main` and the feature branch with the same lockfile; enable Vite's manifest; for each route, add its manifest entry to `index.html`, recursively follow `imports` (not `dynamicImports`), and sum emitted `.js` byte sizes and `gzipSync` sizes. For provider totals, also include the selected provider module and its static imports. Count deployment artifacts under `dist` while excluding `.vite/manifest.json`.

These are build-time transfer-size estimates. Browser cache behavior, request scheduling, startup time, and real-world route responsiveness have not been measured.
