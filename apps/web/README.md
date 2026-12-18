# Crossbranch frontend

React, TypeScript, TanStack Start, and Tailwind CSS. Use npm and the committed
`package-lock.json` to reproduce dependencies.

```powershell
npm.cmd ci
npm.cmd run dev
```

## Relevant files

- `src/routes/index.tsx`: route entry; `src/routes/__root.tsx`: app shell.
- `src/components/qa/Workspace.tsx`: chat, graph, selection, and mode state.
- `src/components/qa/`: answer, graph, source evidence, tour, and history panels.
- `src/lib/qa.functions.ts`: server-side call to the local Python API.
- `src/lib/qa-adapter.ts`: converts backend results into frontend data.
- `src/lib/qa-types.ts`: shared frontend types.
- `src/lib/qa-mock-data.ts` and `claim-history-mock.ts`: explicit Demo responses.
- `src/lib/qa-browser.ts`: browser transport for a separately hosted static demo.
- `src/components/ui/`: the button and dialog primitives used by the tour.

Demo mode is scripted. Live mode calls `http://127.0.0.1:8000/app/qa` by default;
set the server environment variable `CROSSBRANCH_QA_API_URL` to override it.
Live failures are displayed, never replaced with mock answers. Groq keys belong
only in the Python backend environment, never in `VITE_*` variables.

```powershell
npm.cmd run typecheck
npm.cmd run check:demo
npm.cmd run lint
npm.cmd run build
```

`routeTree.gen.ts` is generated. Keep the existing TanStack/Vite server configuration
and error handling when editing UI code. The Python API is started separately;
see the [project guide](../../README.md).
