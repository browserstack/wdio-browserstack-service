# @wdio/browserstack-service

## 9.46.6

### Patch Changes

- 485d6bd: - Fixed failing commands, such as a click or a script, being run a second time when accessibility testing is on.
- ced7fa1: - Fixed skipped Mocha tests triggering an accessibility scan, with results saved against a test that never ran, when using the CLI.

## 9.46.5

### Patch Changes

- c114530: - The service now records non-sensitive details about how your tests are run (Node version, WebdriverIO package versions, worker and retry settings, whether a debugger is attached) in its debug log and in the usage data it already sends to BrowserStack at the start and end of a run, to help BrowserStack support reproduce issues faster. Credentials, paths, URLs and environment values are never recorded; set `disableAutoCaptureLogs: true` in the service options to turn it off.

## 9.46.4

### Patch Changes

- ad0fbdc: - Fixed accessibility results being saved twice per test when running on a local chromedriver.

## 9.46.3

### Patch Changes

- d27ae15: - Upgraded the `tar` dependency from 7.x to 8.x (`^8.1.7`) to resolve security advisories affecting earlier versions.
  - If you install with Yarn 1 on Node.js 20, run `yarn install --ignore-engines` (or set `ignore-engines true` in `.yarnrc`). `tar` 8 declares Node.js 22 or newer, and Yarn 1 stops the install on that check; the service itself still runs on Node.js 18.20 and later. With npm, the same check only prints an `EBADENGINE` warning and the install succeeds.

## 9.46.2

### Patch Changes

- 78d13a7: - Fixed test runs losing all Test Reporting data when the reporting service briefly fails at build start: the build start is now retried on transient errors.

## 9.46.1

### Patch Changes

- 16df5e7: - Fixed tests not being reported when a Mocha root hook (`mochaOpts.rootHooks.beforeEach`) fails before the test starts.
- 2b9cc5b: - Fixed Accessibility Automation skipping desktop Safari sessions. Safari 18.4 and later is now scanned.

## 9.46.0

### Minor Changes

- ed20d70: - Tests that call `browser.reloadSession()` are now linked to every BrowserStack session they ran on in Test Reporting & Analytics, including sessions created in hooks.
  - Sessions created by `browser.reloadSession()` in a hook or between two reloads now carry the test's name and a pass/fail status on the Automate dashboard.

### Patch Changes

- d406235: - Bumped dev dependency vite 6.4.3 → 6.4.6 (via vitest) in package-lock.json to resolve a critical vite dev-server CVE (SDK-8437). No runtime or customer-facing change.

## 9.45.2

### Patch Changes

- 80c7121: - Fixed tests excluded by `mochaOpts.grep` being reported as skipped when a hook failed during the run.

## 9.45.1

### Patch Changes

- 478c449: - Fixed a test being reported as timed out in Test Reporting & Analytics when it reloads the session mid-test and the `afterTest` hook writes console output.

## 9.45.0

### Minor Changes

- cd33fe2: - Improved diagnostics when a test session fails to start.
  - Fixed SDK telemetry events (`SDKFeaturePerformance`, `DriverInitFailure`) being recorded with day and month swapped on days 1–12 of the month.

## 9.44.5

### Patch Changes

- c2f031b: - Accessibility: `includeTagsInTestingScope` and `excludeTagsInTestingScope` now also apply to Mocha `before`, `beforeEach`, `afterEach` and `after` hooks, so commands run in the hooks of an out-of-scope test are no longer scanned.

## 9.44.4

### Patch Changes

- 621b9ea: - Fixed the OS name and browser version showing as "Unknown" in Test Reporting & Analytics for sessions on older browsers such as Chrome 87.

## 9.44.3

### Patch Changes

- 03d847a: - Fixed tests outside `includeTagsInTestingScope` / `excludeTagsInTestingScope` being reported as accessibility tests when using the CLI.

## 9.44.2

### Patch Changes

- 5e21295: - Fixed accessibility results being attributed outside the test that produced them when using tag-scoped accessibility testing on the BrowserStack CLI flow.

## 9.44.1

### Patch Changes

- 2d9a423: - Fixed accessibility scans returning no results on Safari on iPhone with Jasmine or multiremote.
  - Accessibility is no longer started for a build where every platform is unsupported, so no empty report is created; a warning explains why.
  - Added warnings when advanced rules are requested on mobile browsers and when accessibility could not be started for a build.

## 9.44.0

### Minor Changes

- 2edd183: - Accessibility Automation now scans Chrome on Android and Safari on iPhone (iOS 18 or later) sessions, for accounts with mobile accessibility scanning enabled.
- 85b79fa: - Secured the local connection between the SDK and the BrowserStack CLI with a per-run token.

## 9.43.0

### Minor Changes

- b69abc7: - Accessibility Automation now scans Microsoft Edge (version 100 or later) on desktop.

## 9.42.3

### Patch Changes

- c903651: - Fixed a warning that could incorrectly tell users their BrowserStack session was not running on BrowserStack infrastructure.

## 9.42.2

### Patch Changes

- 319772c: - Fixed builds being reported as timed out on Test Reporting & Analytics when a Mocha `before` / `beforeEach` / `afterEach` hook is declared outside any `describe` block.

## 9.42.1

### Patch Changes

- 3ec281b: - Removed the deprecated client-side self-healing extension. Self-healing on BrowserStack continues to work unchanged via the `browserstack.selfHeal` capability.

## 9.42.0

### Minor Changes

- 481e05c: - Server-side configuration overrides from BrowserStack now take effect for WebdriverIO builds, for example `parallelsPerPlatform` (parallel sessions per capability). Your wdio.conf remains the fallback.

## 9.41.0

### Minor Changes

- e0009ae: - `testManagementOptions` set in the BrowserStack service options is now forwarded in full, so `issues` and `issueTracker` can link Jira issues to the build. The same JSON can be passed with the `BROWSERSTACK_TEST_MANAGEMENT_OPTIONS` environment variable or the `--browserstack.testManagementOptions` CLI argument (Mocha and Cucumber).

## 9.40.1

### Patch Changes

- 493a99f: - Fixed `BROWSERSTACK_PROJECT_NAME` and `BROWSERSTACK_BUILD_NAME` being ignored — the environment now takes precedence over the project and build names in your config file, matching the other BrowserStack SDKs.

## 9.40.0

### Minor Changes

- 366330e: - `browser.setCustomTags()` now works with WebdriverIO + CucumberJS: custom metadata set in steps or Cucumber `Before`/`After` hooks is reported on the scenario in Test Reporting & Analytics.

## 9.39.6

### Patch Changes

- 937350b: - Fixed mocha tests that fail by exceeding their timeout being marked "passed" on the Automate / App Automate dashboard, and their builds ending as "timeout" in Test Reporting about an hour after the run. Such tests are now reported as failed, with the timeout error as the reason.
  - Removed the `resolveInstance: unable to resolve/create instance ... LOG POST` error printed when a wdio `before` hook writes to the console.

## 9.39.5

### Patch Changes

- c6ccf90: - Fixed BrowserStack Automate and App Automate sessions being marked as passed when a Mocha hook (`before`, `beforeEach`, `after`, `afterEach`) failed.

## 9.39.4

### Patch Changes

- 7ed97bc: - Fixed `ETXTBSY: text file is busy, open '~/.browserstack/percy'` crashes on Linux when Percy is enabled.

## 9.39.3

### Patch Changes

- 817d036: - Added `browser.uploadAttachment(filePath)` (also available as `browser.uploadMedia`) so WebdriverIO tests can attach files to a test, hook, or build in Test Reporting — the same capability the Java, Python and Node SDKs already offer. Pass `{ buildAttachment: true }` to attach to the build instead of the current test.
  - Made BrowserStack session bootstrap tolerant of an incomplete configuration response. Previously an empty or partial response aborted the whole bootstrap, which silently disabled every BrowserStack feature for that run — including custom tags and Test Reporting — and could leave the build with no test results.
- 706da2a: - Raised the minimum `chalk` version to 5.6.2 so installs can never resolve the compromised `chalk@5.6.1` (GHSA-2v46-p5h4-248w).

## 9.39.2

### Patch Changes

- b3ed8ef: - Fixed a configured `buildIdentifier` being dropped from the build name when `BROWSERSTACK_BUILD_NAME` was set via environment variable.
  - `BROWSERSTACK_BUILD_RUN_IDENTIFIER` and `BROWSERSTACK_BUILD_IDENTIFIER` are now honoured as build-identifier overrides.
  - Placeholders such as `${CUSTOM_DATE}` in `buildIdentifier` are now substituted from the environment.

## 9.39.1

### Patch Changes

- 1a103aa: - Restored Percy visual snapshots on WebdriverIO by picking up the fixed `@percy/webdriverio@3.3.4`.
- a0d9e37: - Added a warning when `BROWSERSTACK_USERNAME`/`BROWSERSTACK_ACCESS_KEY` or `testObservabilityOptions.user` point to a different BrowserStack account than the WebdriverIO `user`/`key`. Such runs send test results to a different account than their sessions.

## 9.39.0

### Minor Changes

- 4d39f2a: - End-of-build messages from BrowserStack — such as a notice that your SDK version is outdated or has a known issue — are now shown at the end of your test run, highlighted in yellow for a warning and red for an error, and written to the SDK log without colour so they stay searchable.

## 9.38.0

### Minor Changes

- 6844406: - WebdriverIO + CucumberJS now runs on the BrowserStack CLI flow, the same path Mocha already uses. Reporting, accessibility, Percy and session naming behave as before — no config change is needed.
  - Fixed: sessions were left unmarked pass/fail when setSessionName: false was set. Naming and status are independent options again.
  - Fixed: the accessibility extension was not applied on non-BrowserStack infrastructure, leaving scans empty on otherwise green runs.

### Patch Changes

- e016e7d: - Fixed Percy capture on WebdriverIO. Runs with `percy: true` logged "Unsupported driver for percy" and produced no screenshots, while the tests themselves continued to pass.
  - Fixed Percy web snapshots, which previously captured nothing on WebdriverIO.
  - Percy errors are now logged instead of failing the test. Set `PERCY_RAISE_ERROR=true` to fail the build on Percy errors instead.
  - Added Percy documentation to the README, including how to use a Percy web project alongside this service.
- 4bc51b5: - Fixed test tags not being reported to Test Observability for Mocha and Jasmine. Tags written as `@tag` tokens in suite or test titles are now sent with each test.

## 9.37.0

### Minor Changes

- 6844406: - WebdriverIO + CucumberJS now runs on the BrowserStack CLI flow, the same path Mocha already uses. Reporting, accessibility, Percy and session naming behave as before — no config change is needed.
  - Fixed: sessions were left unmarked pass/fail when setSessionName: false was set. Naming and status are independent options again.
  - Fixed: the accessibility extension was not applied on non-BrowserStack infrastructure, leaving scans empty on otherwise green runs.

### Patch Changes

- 4bc51b5: - Fixed test tags not being reported to Test Observability for Mocha and Jasmine. Tags written as `@tag` tokens in suite or test titles are now sent with each test.
- e9cfe6e: - Fixed Percy capture on WebdriverIO. Runs with `percy: true` logged "Unsupported driver for percy" and produced no screenshots, while the tests themselves continued to pass.
  - Fixed Percy web snapshots, which previously captured nothing on WebdriverIO.
  - Percy errors are now logged instead of failing the test. Set `PERCY_RAISE_ERROR=true` to fail the build on Percy errors instead.
  - Added Percy documentation to the README, including how to use a Percy web project alongside this service.

## 9.36.2

### Patch Changes

- 93cde24: - Fixed screenshots taken during a Mocha test not appearing in Test Reporting's consolidated logs.
- 13b5f31: - N/A — CI/workflow-only change; no customer-facing or package impact.

## 9.36.1

### Patch Changes

- 8923993: - Fixed a skipped test staying stuck on "In Progress" in Test Hub when it sits between two running tests — for example a `it.skip()` in the middle of a spec. Completes the fix shipped in 9.35.3, which only covered skips at the end of a spec. Skipped tests are now reported when the run finishes, so they appear grouped at the end of the build rather than in source order.

## 9.36.0

### Minor Changes

- 2ab9eb0: - Accessibility scans now run for driver commands issued from your WDIO config's hooks — `before()` and `beforeSuite` before the run starts, and `afterSuite`/`after` during teardown — so screens visited outside your tests are covered.
  - `browser.performScan()` called from a config hook is no longer attributed to a test that has not started.

## 9.35.3

### Patch Changes

- a3f15f3: - Fixed skipped tests staying stuck on "In Progress" in Test Hub — and their build later being marked as timed out — when a spec ends with skipped tests, such as `describe.skip()` or a trailing `it.skip()`.

## 9.35.2

### Patch Changes

- 75da58d: - Add repo-root .npmrc with supply-chain hardening directives (strict-ssl, save-exact,

## 9.35.1

### Patch Changes

- 2354ae4: - Fixed accessibility scanning stopping for the remainder of a test after `browser.reloadSession()`.
  - Fixed App Automate and Automate session names staying on the static `sessionName` capability when a test reloads the session part-way through for example a deep-link or app-relaunch step. Such sessions now show the test title, and also carry their own pass/fail result.

## 9.35.0

### Minor Changes

- 67c3d11: - Tests that never run because Mocha's `bail` halted a spec are now reported as `skipped`, instead of being left out of the report entirely — so a Test Run accounts for every test in that spec.

### Patch Changes

- f3a3a0a: - Updated `@grpc/grpc-js` to `^1.13.5`, resolving two high-severity advisories (CVE-2026-48068, CVE-2026-48069) reported by dependency scanners against earlier releases.

## 9.34.1

### Patch Changes

- b9bb4eb: - Fixed `browserstack_executor` commands issued through `browser.execute()` or `browser.executeAsync()` being ignored in WebDriver BiDi sessions.

## 9.34.0

### Minor Changes

- aa16aa1: - The debug logs the service uploads at the end of a run now include a copy of your `wdio.conf` file (and the local config files it imports) plus your `package.json`, with values under known credential keys removed on a best-effort basis, so BrowserStack support can investigate configuration issues without asking you to reproduce them.
  - Set `disableAutoCaptureLogs: true` in the service options, or `BROWSERSTACK_DISABLE_AUTO_CAPTURE_LOGS=true`, to turn this upload off entirely.

### Patch Changes

- 69ede2a: - Fixed inflated build durations on the Test Observability dashboard for WebdriverIO + Cucumber runs: hooks interrupted mid-run are now closed instead of staying "in progress" until the hook timeout.
- f75b180: - Fixed WebdriverIO (Mocha) builds occasionally being reported as timed out even though the test run finished successfully.
- 0986e13: - Fixed App Automate and Automate session names staying on the static `sessionName` capability instead of the test title, for suites that reload the session between tests or whose run ends before the WebdriverIO `after` hook.
- 941b677: - Made the Test Reporting build-completion signal more resilient on restricted corporate networks, so builds are less likely to be left showing as "running" after a run ends.
  - Each delivery attempt is now individually time-bounded, so a hung connection can no longer stall the end of a run.
  - When the signal still cannot be delivered, the log now records the underlying network reason (for example a DNS or proxy failure) instead of a generic `fetch failed`.
- 52f0cf4: - Fixed test results not appearing in Test Reporting for WebdriverIO + Mocha when the project is not a git repository.
  - Fixed the BrowserStack binary not updating once a copy was already present, which could leave a machine on an old binary indefinitely.

## 9.33.2

### Patch Changes

- b688f05: - Fixed Accessibility Automation producing no report for WebdriverIO suites running on the jasmine framework. Accessibility scans now run for jasmine specs, as they already did for mocha.

## 9.33.1

### Patch Changes

- 4b19d7a: - Fixed App Automate session names not updating to the test title when the app is provided via the `appium:app` capability.
- 929b1f5: - Fixed WebdriverIO test results sometimes not appearing (builds staying "in progress") when the build-completion signal failed or the test runner was interrupted.

## 9.33.0

### Minor Changes

- e99828d: - Fixed SDK logs not being uploaded when a test run is interrupted (Ctrl-C or CI job cancellation); interrupted runs are now correctly reported with their termination reason.

### Patch Changes

- 74c2682: - Read the `apis` service-URL map from the binary's new `config.sessionData` bucket (SDK-6821 session.config split), with the flat `config.apis` as backward-compat fallback. Single-point change in `setConfig`; verified `npm run build` clean and the vitest suite shows zero new failures vs main (68 pre-existing environmental failures identical on both).

## 9.32.1

### Patch Changes

- aefd604: - Fixed a statically-skipped test (`it.skip`) being left orphaned as "in progress" on the Test Observability dashboard in the CLI flow. Such tests are reported from the un-awaited `onTestSkip` reporter hook, so their `TestRunFinished` event could still be pending when the worker tore down; the `after()` hook now drains these skip reports before the session closes so the test is correctly reported as skipped.
- 1a973e9: - fix: Accessibility command wrapping.
- a24973b: - Fixed Test Observability not being fully disabled for a run when the build could not be started (e.g. an unsupported framework) — such sessions no longer emit observability events or get linked to a non-existent build.
- 8539e5f: fix(a11y): restore per-command auto-scanning for App Automate accessibility sessions

  App Automate accessibility sessions were skipped by the per-command `overwriteCommand`
  wrapping in `onBeforeExecute` (guarded to `!isAppAccessibility`), so app a11y scans only
  fired via an explicit `performScan()` or the end-of-test lifecycle scan — per-command
  auto-scanning that web sessions get was effectively disabled for app. Command wrapping now
  applies to app sessions too, with each `overwriteCommand` call individually guarded so a
  command the appium driver does not register is skipped (logged at debug) instead of aborting
  `onBeforeExecute`. Commands appium does register (`click`, `setValue`, ...) now auto-scan on
  App Automate, matching the web flow.

## 9.32.0

### Minor Changes

- 9b80e47: Add a `skipAppOverride` service option for App Automate (Appium) runs. With `skipAppOverride: true` the service classifies the session as App Automate even when no `app` option is set, does not upload an app, and does not inject an `appium:app` capability — the user supplies the app reference themselves (e.g. a pre-uploaded `bs://` hash as a driver capability or via `BROWSERSTACK_APP_ID`). Setting it together with an `app` option logs a conflict warning and ignores the `app` option; `skipAppOverride: false` with no `app` fails fast with a configuration error before any session starts. Unset keeps existing behaviour unchanged.

## 9.31.0

### Minor Changes

- bebf0f1: - App Accessibility scans triggered inside test hooks (`before`/`after`, `beforeEach`/`afterEach`) are now correctly attributed to the wrapping test instead of being dropped.
- 517d64d: - Custom tags (`browser.setCustomTags`) set inside Mocha `beforeEach` / `afterEach` hooks now reliably land on the intended test's custom metadata, unioning and deduping with tags set in the test body (parity with Java `@Before` / `@After`).
- 05fe529: Custom tags (`browser.setCustomTags`) set inside Mocha `beforeEach` / `afterEach` hooks now reliably land on the intended test's custom metadata. WDIO's Mocha runner fires user hooks outside the SDK's per-test tracking span — `beforeEach` runs before the test instance is tracked and `afterEach` runs after it is finished — so tags set in those hooks previously either attached to the wrong test or were dropped from the payload.

  Tags set in `beforeEach` are now buffered and flushed onto the test at its start, and the test-finished event is deferred past the `afterEach` window so late tags still make the payload. Values set across `beforeEach`, the test body, and `afterEach` union and dedupe onto the test (parity with Java `@Before` / `@After`).

## 9.30.2

### Patch Changes

- a43e534: - Fixed skipped tests (`it.skip`, `this.skip()` in before/beforeEach hooks) and suites aborted by a failed before hook not being reported to Test Observability when using the CLI.
  - Fixed Automate sessions from skipped/aborted spec files not being linked to the Test Observability build.

## 9.30.1

### Patch Changes

- de1684b: Refresh the framework session id on `reloadSession` so Test Observability keeps linking to the correct session after a reload (#54), and declare `browser.setCustomTags` on the `WebdriverIO.Browser` type so it type-checks in consumer projects (SDK-6882, #53).

## 9.30.0

### Minor Changes

- e4cf295: Publish from the standalone `browserstack/wdio-browserstack-service` repo, at parity with the WebdriverIO monorepo. Includes Load Testing Service (LTS) support, one-to-many Test-Case-ID tagging (`setCustomTestCaseId`), correct test/hook finish on mocha timeouts, per-batch failure isolation in the request queue, accessibility Browser type augmentations, and `yauzl` upgraded to `^3.4.0`. No user-facing API change.
- 46ee119: BrowserStack now publishes `@wdio/browserstack-service` from its own repository
  (`browserstack/wdio-browserstack-service`) on an independent release cadence, using npm OIDC
  trusted publishing. No change for end users — same package name and the same
  `services: ['browserstack']` configuration continue to work unchanged.

### Patch Changes

- 7306121: Declare `webdriverio` as a dependency instead of a peerDependency, matching the package published from the WebdriverIO monorepo. The extraction had moved `webdriverio` into `peerDependencies` (`^9.0.0`); npm then forced the consumer's `webdriverio` to `^9`, which conflicts with any project that also depends on a package peering `webdriverio@"^7 || ^8"` (e.g. `wdio-chromedriver-service@^8`) and surfaced as an `npm ERESOLVE` on install — a failure the monorepo-published package never had. Restores install parity with the upstream package; no user-facing API change.
- 7d6f822: Port the 2026-07-10 monorepo accessibility/CLI fixes to keep the standalone at parity (webdriverio/webdriverio#15380, #15383, #15382, #15381, #15376): skip the accessibility scan for BiDi `window`/`context` commands, route WDIO CLI-flow App Automate sessions to app-accessibility, finalize orphaned test runs on an interrupted exit, coerce stringified boolean accessibility options, and report mocha hooks in the CLI/testHub flow. No user-facing API change.
