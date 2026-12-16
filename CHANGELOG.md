# Changelog

## 0.1.2

- Runs on **DSH 0.3.x** (verified with **0.2.2-rc.5** and **0.3.0-rc.2**):
  DSH 0.3.0 replaced the step's `ResolvedToolSet` in prompt assembly with a
  captured `ToolStep`. The plugin feature-detects which step input is present
  (`context.toolSet` on 0.2.x, `context.toolStep.declarations` on 0.3.x)
  instead of checking a DSH version, so one build serves both branches.
- No DSH version is required or pinned: `engines.dsh: "*"` in the manifest
  and in the plugin-market entry.
- Dependencies are ranges, not exact pins: `@deepseek-ai/schemastery ^3.19.0`.
- Tests: added 0.3.x `ToolStep` coverage, a packaging contract test (bare
  imports declared, dependency ranges, `engines.dsh`), and a `DSH_MODULES`
  resolution shim so the suite can run against another DSH installation's
  packages.

## 0.1.1

- `@deepseek-ai/schemastery` is now a declared dependency: a clean profile and
  a fresh clone failed to import `index.js` with `ERR_MODULE_NOT_FOUND`
  because the dependency was undeclared.
- README: run `npm install` before `npm test` on a fresh clone.

## 0.1.0

- First release: injects a system-reminder into the model step whose tool
  declarations changed, naming the tools added to and removed from the chat's
  tool set.
