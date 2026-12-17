# NAI Blue Agent Contract

- To generate or edit images with NAI Blue, use its MCP tools rather than Computer Use, CDP or browser automation; those stay available for developing, debugging and QA of the app itself. Never use private APIs or token extraction, and preserve human approval boundaries.
- MCP generation uses `generation.run` with an idempotent `requestId`; resume with the same `requestId` rather than creating duplicates. V5 uses `standard`, V4.5 verbatim uses `verbatim`.
- Keep one canonical Windows installation (`scripts/inspect-agent-runtime.ps1`), never create binary rollback copies, stop the existing process safely before replacing binaries, preserve credentials/app data/pending requests, verify installed hash & MCP response, and reconnect MCP after source changes. Do not use legacy C-drive or OneDrive checkouts, do not restore the retired review remote, and preserve `1.0.0` migration compatibility.
- Visual & interaction rules: see `DESIGN.md`.

## Verification
Run `npm run lint`, `npm run test:architecture`, `npm run test:design-contract`, `npx tsc --noEmit`, and `npx vitest run <your-test>`.
