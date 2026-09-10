# Root review findings

## Task 02 initial contract review

These findings came from the first draft. The agent must resolve them before task acceptance.

- Resolved in draft: `parseSearchRequest({query:'beach'})` throws `Invalid pagination`.
- Resolved in draft: `ownerOnlyEvidence(['synthetic evidence'])` returns evidence without either identity.
- Resolved in draft: `isVisibleNativeAsset({})` returns true without known visibility.
- Resolved in draft: `assertPublicProviderStatus({api_key:'synthetic'})` accepts an unexpected credential field.
- Resolved in draft: The date parser accepts impossible calendar dates through its format-only expression.
- Resolved in draft: Provider endpoint validation must parse URLs and reject embedded credentials.

The root reproduced the first four findings by calling the draft module with synthetic inputs.
The agent received all findings and must add focused regression tests.
No production endpoint currently uses these draft contracts.

The root reran six synthetic assertions against the revised module. All six passed.
Permanent regression tests and final type checks remain required before task acceptance.

Root type checks on the current draft both passed with exit code 0:

```sh
npx --yes pnpm@11.13.1 --filter immich check
npx --yes pnpm@11.13.1 --filter immich-web check:typescript
```

Open contract clarifications: library-task pause/resume, stable search continuation, and reviewed sharing/cleanup handoff.
Permanent contract regression tests remain open.

Final task 02 review: accepted for contract scope.
The document now specifies the three open semantics. Seven permanent worker contract tests pass.
The agent reports two server contract tests passed. Root inspected their scope and the final native route metadata.
Final server and web TypeScript checks passed. Targeted lint and `git diff --check` passed.
Actual worker endpoints and native permission rechecks remain implementation requirements for tasks 05–08.

## Task 03 rendered draft review

Root used the synthetic browser at port 3001.

- Passed in draft: Keeper opens from Photos without leaving the page.
- Passed in draft: Escape closes Keeper and restores focus to the Open Keeper link.
- Passed in draft: mobile navigation shows all five destinations with approximately 68-by-48-pixel targets.
- Open: page width is 420 pixels at a 390-pixel viewport. The header clips the avatar and causes horizontal scrolling.
- Open: mobile Keeper appears inline with the photo background and bottom navigation visible. It must occupy the full-screen sheet.
- Open: Keeper copy exposes worker and checkpoint details. Use plain family-facing text in the final shell.

Screenshots: `output/playwright/navigation-mobile-draft.png` and `output/playwright/keeper-mobile-draft.png`.
The agent received these findings. Final styles and behavior require another rendered review.

Final desktop task 03 review: accepted under the user's desktop-only visual scope.
Photos, Collections, Sharing, and Activity rendered at 1440 by 900 without horizontal overflow.
Collections and Activity use native/synthetic data, including truthful empty states.
The light theme and settled dark theme rendered correctly.
Keeper occupies a 608-by-900-pixel desktop side panel. Escape closes it and restores focus to Open Keeper.
The agent reports 35 relevant tests, type/Svelte checks, lint, formatting, and build passed.
Mobile visual work is deferred by user direction and is not a task acceptance gate.

Task 04 handoff: native Search uses a full-screen route without the global shell. Ensure Keeper remains available there and in photo context.
Replace the inherited KeeperPanel worker/checkpoint copy with plain user-facing conversation text.
Task 09 will complete the natural-language Search experience.

## Task 04 initial state review

- Open: scope persisted Keeper session IDs and drafts to the authenticated account, including account changes after session expiry.
- Open: clear in-memory photo context on account change and logout.
- Open: retry without context only after a confirmed legacy capability rejection. Do not retry uncertain submissions or provider failures.

The root sent these findings to the task 04 agent. Focused regression tests must cover these behaviors.

Root found and reproduced a Photos initialization loop: `updateContext` read the same reactive state it replaced inside a route effect.
The browser reported `effect_update_depth_exceeded` and rendered an empty main area.
Root fixed the shared-store read with `untrack` and reloaded the synthetic Photos page.
The timeline, synthetic photo, and highlight strip rendered with zero console errors after the fix.
A permanent regression remains required in task 04.

Root desktop continuity check passed in the synthetic browser:

- Created the `Desktop context review` session through the UI.
- Typed an unsent draft and moved from Photos to Search.
- Verified the final `/search` URL, unchanged draft, and same active session.
- Keeper remained available on Search with zero console errors. No message or model request was sent.

Final task 04 browser review found a legacy error-wrapper bug.
The native bridge returned HTTP 400 with `{"message":"{\"error\":\"Invalid keeper message\"}"}` for unsupported context.
The client showed a generic 400 error instead of the explicit send-without-context choice.
No message was enqueued. Root reopened task 04 with a `/goal` follow-up for bounded error normalization and regression tests.

Final task 04 desktop review: accepted.

- The wrapped-error regression is fixed. The real synthetic server now produces the explicit Send without context choice.
- Keep draft preserves the unsent message. The unscoped send action was not invoked.
- Opening focuses the panel. Escape closes Keeper, restores its trigger, and stays on the native Search route.
- Root fixed Escape capture so the underlying Search/viewer shortcut does not also run.
- The native photo viewer exposes Keeper and shows Current photo context.
- Root constrained fixed viewer/search controls beside the panel. At 1440 pixels, the viewer occupies 832 pixels and Keeper occupies 608 pixels.
- The full synthetic photo and native viewer controls remain visible, with zero console errors.
- Four focused files passed with 14 tests. Final Svelte check and targeted lint passed. Diff whitespace check passed.
- Account-scoped persistence was reviewed in code. Two-account runtime isolation and upload/playback remain task 13 requirements.

Final viewer screenshot: `output/playwright/keeper-viewer-desktop-fixed.png`.

## Task 05 initial search review

Root reproduced these issues in the first search draft with synthetic assets:

- Resolved in draft: owner-only cached captions can produce native-authorized matches.
- Resolved in draft: the interpreted year no longer admits unrelated metadata candidates by itself.
- Resolved in draft: winter no longer produces an invented December-only date range.

The agent received the reproduction cases and requests for regression tests.
Root also requested batch snapshot inserts and an accurate snapshot-retention bound for large libraries.

Additional task 05 review gates:

- Revoke partner access before fetching the page that contains the partner photo.
- Assert more than 200 total results, the known final fixture, and terminal pagination.
- Preserve native OCR matches even when OCR text is absent from the returned asset summary.
- Admit owner-cache matches under album/person/tag filters only after native facet verification.
- Preserve location filtering when native metadata requests omit EXIF fields.
- Keep temporal words as search terms unless query interpretation actually consumed them.

The initial worker HTTP test uses a native API mock. Real Immich HTTP and unavailable-worker checks remain required.

Root ran the eight search unit tests and repeated the three original synthetic probes. All passed.
This verifies the candidate-level fixes, not the unfinished native fallback or real permission integration.

Root ran `backend-search-http.test.mjs` against the synthetic PostgreSQL database at port 55439. It passed without skips.
The test uses a mock native API and a failing text provider, so real Immich integration remains unverified.

Native fallback draft review remains open:

- Handle the unconnected-worker response explicitly.
- Preserve stable pagination instead of returning a terminal cursor after truncating the first page.
- Exclude hidden companions and other ineligible assets explicitly.
- Permit explicitly authorized shared albums outside the partner set.
- Apply equivalent request validation to worker and native paths.
- Preserve structured Organizer errors without changing unrelated native error contracts.

Root added `organizer/test/search-runtime.test.mjs` for actual Immich HTTP verification.
It requires `SEARCH_RUNTIME_URL` on the direct isolated backend and verifies the Compose project before mutations.
The harness is syntax-checked but not yet executed against rebuilt images.
It covers 210 matching photos, wrong-year/hidden/locked/trash controls, two accounts, owner evidence, shared albums, guests, partner revocation, and worker outage/recovery.

Native runtime run on 2026-09-08 passed: six scenarios plus the parent test, seven tests total, zero skips, about 13 seconds.
Root compiled current server/web sources, rebuilt both test images, and recreated only the isolated server/worker containers before that run.
The synthetic worker was restored after the outage test. No NAS deployment occurred.

Root extended the harness afterward for three remaining review cases: impossible-date validation, foreign native-snapshot lookup without deletion, and fallback refinement after worker recovery.
These additions are syntax-checked and await the next compiled server revision.
