# Root contract review

These notes describe the current implementation. Task 02 must define the new contracts.

## Current bridge

- `server/src/controllers/organizer.controller.ts` exposes authenticated Organizer routes.
- `OrganizerService.session` requires an Immich session and rejects API keys and shared links.
- `OrganizerService.forward` forwards an owner identity to the private worker.
- The current bridge exposes cached assets, events, history, runs, settings, and Keeper sessions.
- The current bridge has no whole-library search, durable suggestions, or administrator provider routes.

## Current frontend contract

- `web/src/lib/components/organizer/api.ts` defines cached analysis, runs, events, and Keeper types.
- `keeperEnqueueMessage` currently sends only message content.
- Keeper runs already contain asset IDs, checkpoints, leases, counters, and quota wait fields.
- The new contextual shell must extend these contracts without losing existing session history.

## Review gates for task 02

- Keep native Immich access checks authoritative for search, albums, and photo context.
- Recheck access before returning persisted results after revocation.
- Keep private AI evidence owner-scoped even when native photo access permits another account.
- Define stable pagination before the frontend search work begins.
- Define suggestion revisions and mutation conflicts before the review interface begins.
- Define administrator authentication separately from the forwarded owner identity.
- Define registered card types with structured data. Model output must not supply executable UI code.
- Preserve the existing API routes for native clients and older web callers.

## Execution order

Task 04 implements the shell against task 02 contracts. Task 07 completes backend context persistence.
Task 11 integrates typed cards and reviews. Task 13 verifies the complete flows across these tasks.

## Publication baseline

Root inspected GitHub during task 01.

- Alpha.5 tag run `34004362841` completed successfully at `26f834265ea31cb2508e5ca18f427744c7cfc7ef`.
- Branch run `34004357669` completed successfully at the same revision.
- The release list currently contains only the alpha.2 prerelease.
- These results do not prove the deployed version or the preview repair.
- Use `--repo neomoto/immich-organizer` with `gh`. The implicit repository currently resolves to upstream Immich.

## Mac development runtime

The root started `./scripts/organizer-dev.sh --nas` after verifying that port 3000 was unused.
Vite reported ready at `http://127.0.0.1:3000/organize` in root process session `63558`.
The proxy target is `http://192.168.4.81:2283`. The NAS API ping succeeded.
This launcher did not change Organizer settings or start local Compose services.
Use existing NAS login for visual evaluation. Keep automated mutations on the synthetic stack.

## Synthetic browser runtime

The root started a second Vite process on `http://127.0.0.1:3001`, with `IMMICH_SERVER_URL=http://127.0.0.1:18283`.
Its root process session is `44809`. The Playwright CLI browser session is `family-review`, owned by the root.
The synthetic account signed in through the UI and completed onboarding. The Photos page showed the synthetic image.
A baseline screenshot is `output/playwright/navigation-baseline-desktop.png`.
Local browser artifacts are excluded through `.git/info/exclude`. They contain synthetic data only.

## Rebuild correction

Root found that the server Dockerfile copies compiled artifacts without compiling source.
The development launcher now compiles the SDKs, server, and web before its explicit backend rebuild.
Its default landing page is now `/photos`. Shell syntax and local Compose checks passed.
This edit did not restart either live frontend or rebuild a backend during task 05 implementation.
