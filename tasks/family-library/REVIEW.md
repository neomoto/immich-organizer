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
