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
