# Third-party notices

qt-chat uses the software in this file. Each item keeps its own license. The license texts are in the package folders under `node_modules/` after `npm ci`, or at the project links.

The versions are the versions in `package-lock.json` when this file was written. To see the current list, run `npm ls --omit=dev --all`.

## Runtime packages

The server uses these packages, or the build puts them in the app.

| Package | Version | License | Project |
| --- | --- | --- | --- |
| better-auth | 1.7.18 | MIT | https://github.com/better-auth/better-auth |
| @better-auth/passkey | 1.7.18 | MIT | https://github.com/better-auth/better-auth |
| better-sqlite3 | 12.11.1 | MIT | https://github.com/WiseLibs/better-sqlite3 |
| drizzle-orm | 0.45.4 | Apache-2.0 | https://github.com/drizzle-team/drizzle-orm |
| hono | 4.13.16 | MIT | https://github.com/honojs/hono |
| @hono/node-server | 2.1.6 | MIT | https://github.com/honojs/node-server |
| @mozilla/readability | 0.6.0 | Apache-2.0 | https://github.com/mozilla/readability |
| linkedom | 0.18.15 | ISC | https://github.com/WebReflection/linkedom |
| react | 19.3.1 | MIT | https://github.com/react/react |
| react-dom | 19.3.1 | MIT | https://github.com/react/react |
| react-markdown | 10.1.0 | MIT | https://github.com/remarkjs/react-markdown |
| remark-gfm | 4.0.1 | MIT | https://github.com/remarkjs/remark-gfm |
| remark-math | 6.0.0 | MIT | https://github.com/remarkjs/remark-math |
| rehype-katex | 7.0.1 | MIT | https://github.com/remarkjs/remark-math |
| katex | 0.19.1 | MIT | https://github.com/KaTeX/KaTeX |
| highlight.js | 11.12.0 | BSD-3-Clause | https://github.com/highlightjs/highlight.js |
| pdfjs-dist (PDF.js) | 6.4.299 | Apache-2.0 | https://github.com/mozilla/pdf.js |
| mammoth | 1.13.0 | BSD-2-Clause | https://github.com/mwilliamson/mammoth.js |
| idb-keyval | 6.3.0 | Apache-2.0 | https://github.com/jakearchibald/idb-keyval |
| @fontsource/barlow | 5.3.0 | OFL-1.1 | https://github.com/fontsource/font-files |
| @fontsource/barlow-condensed | 5.3.0 | OFL-1.1 | https://github.com/fontsource/font-files |
| @fontsource/jetbrains-mono | 5.3.0 | OFL-1.1 | https://github.com/fontsource/font-files |

`npm start` runs the server with tsx (MIT, https://github.com/privatenumber/tsx). The production dependency tree has only permissive licenses (MIT, ISC, BSD, Apache-2.0, 0BSD, Zlib) and OFL-1.1 for fonts. jszip, which mammoth uses, has the license "MIT OR GPL-3.0-or-later". qt-chat uses it under MIT.

## Build tools

These packages build the app. The build does not put them in the app.

| Package | Version | License | Project |
| --- | --- | --- | --- |
| vite | 8.3.5 | MIT | https://github.com/vitejs/vite |
| @vitejs/plugin-react | 6.1.2 | MIT | https://github.com/vitejs/vite-plugin-react |
| tailwindcss, @tailwindcss/vite | 4.3.3 | MIT | https://github.com/tailwindlabs/tailwindcss |
| typescript | 7.0.2 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| tsx | 4.23.15 | MIT | https://github.com/privatenumber/tsx |
| drizzle-kit | 0.31.11 | MIT | https://github.com/drizzle-team/drizzle-orm |
| concurrently | 9.2.5 | MIT | https://github.com/open-cli-tools/concurrently |
| @types/* | various | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |

## Software that qt-chat downloads or connects to

This repository does not contain the software in this section.

### Pyodide

- License: MPL-2.0. The Python packages in the Pyodide distribution have their own licenses.
- Project: https://github.com/pyodide/pyodide
- Use: the browser downloads Pyodide from `cdn.jsdelivr.net` the first time that a person runs Python.

### SearXNG

- License: AGPL-3.0.
- Project: https://github.com/searxng/searxng
- Use: `npm run search:setup` (`scripts/setup-searxng.sh`) clones the SearXNG repository into `./searxng/src`. It installs SearXNG and its Python dependencies into `./searxng/.venv` with uv. qt-chat starts SearXNG as a separate process on 127.0.0.1 and uses its JSON API over HTTP. qt-chat does not change the SearXNG code. git does not track the `searxng/` folder.
- If you change SearXNG and make it available to other people over a network, the AGPL-3.0 applies to your changes.

### uv

- License: MIT or Apache-2.0.
- Project: https://github.com/astral-sh/uv
- Use: the SearXNG setup script uses uv to make a Python environment.

### Model servers

qt-chat connects to a model server through an OpenAI-compatible API. The documentation uses these servers as examples:

- llama.cpp, MIT license, https://github.com/ggml-org/llama.cpp
- vLLM, Apache-2.0 license, https://github.com/vllm-project/vllm

Each model has its own license. The person who runs the model server must obey it.

### qt-code

- qt-code is a fork of Qwen Code by the Qwen team (Apache-2.0, https://github.com/QwenLM/qwen-code). Qwen Code started as a fork of Gemini CLI by Google (Apache-2.0, https://github.com/google-gemini/gemini-cli).
- The fork is in the qwentucky-code repository: https://github.com/pratyushkjena/qwentucky-code
- This repository does not contain qt-code. The qt-chat server can give out qt-code packages from `QT_CODE_RELEASES_DIR` (see `server/routes/downloads.ts`). Each package must contain the `LICENSE` and `NOTICE` files of Qwen Code, as the Apache-2.0 license requires.

## Images

The photos in `public/space/` are from NASA. NASA images are generally not subject to copyright in the United States. The app shows a credit line with each photo (see `src/lib/space.ts`). Do not use the NASA insignia or suggest that NASA endorses this project. For more information, see the media usage guidelines on nasa.gov.

The banner in `docs/assets/banner.svg` and the screenshots in `docs/assets/` are part of this project.
