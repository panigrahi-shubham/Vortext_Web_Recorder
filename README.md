# Vortex QA v3.0.0

Two local development tools live in this repository:

- **Chrome extension:** Locator Scout, under `extension/`. Pick elements, inspect ranked locators, scan pages, verify expressions, and export Playwright or Selenium Page Objects.
- **npm software:** `vortex-web-recorder`. Record browser journeys, edit generated code, save tests, run them with Playwright, and inspect locators with the same engine used by the extension.

V3 adds persistent run history on top of the v2 packaging and reliability improvements. Draft recovery and datasets remain future work. The recorder's existing capture engine remains in place. The extension and the new `scout` command share the extension locator engine; the recorder's locator ranking has not been replaced.

## Build both products

Requires Node.js 20+ (Node 24 is used in CI).

```sh
npm ci
npm ci --prefix extension
npx playwright install chromium
npm run build
npm run release
```

`artifacts/` contains an npm `.tgz`, an extension `.zip`, and `SHA256SUMS`. Releases are built locally; these commands do not publish to npm or the Chrome Web Store. Both dependency lockfiles are retained; Playwright is pinned to 1.66.1 so the packaged software uses the verified browser build.

## Install the Chrome extension

Extract `artifacts/vortex-locator-scout-3.0.0.zip` into a folder. In Chrome or Edge, open `chrome://extensions`, enable Developer mode, select **Load unpacked**, and choose that extracted folder. Developers can load `extension/dist` directly after building. See [extension/README.md](extension/README.md) for usage and permissions.

## Install the npm software in your test project

```sh
npm install --save-dev /path/to/vortex-web-recorder-3.0.0.tgz
npx playwright install chromium
npx vortex-qa init
npx vortex-qa doctor --panel-port 0
npx vortex-qa record --url https://your-app.example --module my-product
npx vortex-qa run --module my-product
```

Commands use your current project directory. `init` creates a default configuration and `tests/my-product`, preserving existing files. Add authentication state and generated reports to your project's `.gitignore`. Existing JavaScript and TypeScript Playwright configurations are supported. Empty suites return a nonzero exit code.

Inspect one element using the extension engine, without installing the extension:

```sh
npx vortex-qa scout --url https://your-app.example --selector '[data-testid="submit"]'
```

`scout` prints JSON with ranked Playwright/Selenium candidates, scores, and rule notes. It uses the extension's default test-id settings, inspects one unique CSS selection in the main frame, and does not click or submit the page. This is a locator inspection command, not a business test.

## Validation

```sh
npm run typecheck
npm run typecheck:extension
npm run qa:check
npm run test:extension
npm run build
npm test
npm run release
npm run test:package
```

`test:package` installs the tarball into a separate temporary consumer project, initializes it, launches Chromium through doctor, inspects the local fixture using the packaged engine, and runs an actual Playwright browser test. It requires the Playwright browser installation above.

The real unpacked-extension integration test is opt-in: set `VORTEX_EXTENSION_TEST=1` on a machine allowing custom extensions before `npm test`. It is enabled in `.github/workflows/verify.yml` on Linux and Windows. Managed browsers that block extensions cannot run that check; the remaining engine tests and browser inspection still run. GitHub CI results are only established after the workflow executes.

The proposed reference site is https://vortex-qa.vercel.app/shop. Cloud network access to it was blocked during development, so no selectors or business journeys for that site are claimed as verified. To try it after access is available:

```sh
npx vortex-qa record --url https://vortex-qa.vercel.app/shop --module my-product
```


See [V3-VALIDATION.md](V3-VALIDATION.md) for executed checks and limits, [RELEASE-NOTES.md](RELEASE-NOTES.md) for the final V3 release, and [V4-ROADMAP.md](V4-ROADMAP.md) for the proposed next milestone.

## v3: run history

Every execution through `vortex-qa run` or the recorder panel saves its status, selection, timestamps, exit code, and console output under `reports/history/<run-id>/`. With the supplied configuration, the same directory retains the native HTML report, JSON results, screenshots, and traces. The most recent native report is also copied to `reports/latest` for compatibility.

```sh
npx vortex-qa history
npx vortex-qa history --json
npx vortex-qa report --run <run-id>
npx vortex-qa report --run <run-id> --path
```

`report` opens the saved native Playwright report on loopback; `--path` prints its folder without starting a server. Run IDs are also printed in the recorder panel after execution. History timestamps are ISO UTC. Failed runs remain available after a later passing run. Listing tests, empty suites, and discovery errors do not create history entries or replace the latest report. A process killed before finalization leaves a `running` entry, meaning no final outcome was recorded; it must not be counted as passed.

History is local and has no automatic retention limit. Reports and logs can contain application data. Keep `reports/` ignored and delete old run folders when no longer needed. Direct `npx playwright test` commands do not create framework history.

### Existing Playwright configurations

`vortex-qa init` preserves existing files. To retain native reports from an existing configuration, use the run directory supplied by the runner:

```ts
import path from 'node:path';
const reportDir = process.env.VORTEX_REPORT_DIR || 'reports/latest';
// In your defineConfig options:
// reporter: [
//   ['list'],
//   ['html', { outputFolder: path.join(reportDir, 'html'), open: 'never' }],
//   ['json', { outputFile: path.join(reportDir, 'results.json') }],
// ],
// outputDir: path.join(reportDir, 'artifacts'),
```

Configurations that ignore this variable retain status and console output in history, but native evidence follows their own configured paths. The history CLI does not claim an HTML report exists for such runs. Their last framework-generated report remains unchanged.

The Chrome extension is included in the coordinated V3 release; this milestone changes the npm recorder's reporting workflow, with the extension's locator behavior preserved.


### Why it failed

After a failed run, the panel shows the most likely reason, the step, expected and actual values, a screenshot, and what to do next. `vortex-qa run` prints the same. The full Playwright output stays under **Technical details**.

- **The website's fault:** a server error, a missing page or a JavaScript error is named as the reason only if it came from the tested site itself and happened after the last action before the failure. Other errors, such as from adverts or earlier in the test, are listed but not blamed.
- **The test's fault:** for example, the element is not there, several elements match, a popup covers it, the button is disabled, or a value differs.
- If the cause is not clear, it says so and shows the original error.

**Fix this step** opens the recorded step that failed and marks it red. Change it, save, and run the test again. The button is missing when the test was edited by hand or another test was opened, because then the step is not certain.

**Copy bug report** copies the title, steps up to the failure, expected and actual result, website errors and details of the run. The same text is saved as `bug-report-1.txt` (one file per failed test) in `reports/history/<run-id>/`, next to `why.json`.

Web addresses are written without their query part. Values of environment variables that look like passwords or tokens, and passwords typed while recording, are replaced. Still read a report before sending it: page text and the screenshot can show private data. The report does not mention `trace.zip`, because a trace can hold cookies and everything that was typed.

Website errors come from the Playwright trace, which the supplied configuration keeps for failed tests. With `trace: 'off'` the reason comes from the test error alone.

### Video of a failed test

Tick **Video if it fails** beside **Run saved test**, or add `--video` to the run command:

```powershell
npm run qa:run -- --module my-product --video
```

When a test fails, the panel shows **Watch the video** and **Save the video**, and the bug report names the file to attach. The video shows the pointer and marks each click. Passed tests keep no video. A run with video is slower, about half a second for each action.

The video shows the page as a person sees it: a password field shows dots, but other typed text is readable. Look at it before you send it outside your team.

A `playwright.config.ts` made by an earlier version cannot record videos. Vortex then says so and tells you which lines to copy.

## Earlier recorder documentation

The following documentation came with the v1.2 input archive and describes its existing workflows. Historical validation results are not v2 release evidence.

# Web QA Framework v1.2 — Optional AI assistance

A separate copy of the TPHub custom Playwright recorder, extended with module selection, safe saving, and native Playwright execution. It contains no company regression tests; AI integration is optional and uses native HTTP without an AI SDK dependency.

## New in v1.2: optional AI for free-tier API accounts

Expand **Optional AI assistant** in the side panel. Choose Gemini, Groq or a custom compatible endpoint, enter your key locally, enable AI and save settings. Then prepare a text preview and explicitly approve/send it. Recording, authoring, saving, running and reporting still work without AI.

Features: **Improve selected script**, **Suggest assertions**, **Explain failure**. Proposals are never applied or executed automatically. A code proposal can be loaded into the existing editor for review, validation, saving and an explicit run.

Defaults conserve quota: one request at a time, 15-second pacing, 20 requests per session, 12,000 input characters, 1,024 output tokens (adjustable up to 2,048), exact-request memory caching, no automatic retries or provider fallback. This cannot enforce a free billing plan; your provider account/model controls eligibility and charges.

See [AI-GUIDE.md](AI-GUIDE.md) for setup, privacy, provider details and limitations. AI is disabled by default. API keys are never written into source files, generated tests, recordings, reports or browser storage. No screenshots, DOM, traces or authentication state are automatically attached.

## Recording and script authoring (v1.1 features retained)

Use **Actions** in the webpage toolbar or side panel, then click a field on the website. You can now type/paste text, type characters, append, clear, copy and paste values between elements, press keys, choose dropdown options, and check/uncheck controls.

The side panel now includes editable recorded text, entry method/delay settings, **Duplicate step**, **Copy locator**, and **Edit code** with a plain TypeScript/JSON editor. Text pasted into the editor is compiled with imports before saving.

`npm run record -- --url https://your-app.example --module my-product` now opens the framework by default. The previous raw recorder command is available as `npm run record:legacy -- --url https://your-app.example --out ./legacy-tests`. The custom capture engine remains the primary recorder.

Read [AUTHORING-GUIDE.md](AUTHORING-GUIDE.md) for step-by-step instructions and [FEATURE-RESEARCH.md](FEATURE-RESEARCH.md) for feature choices and official documentation.

## Windows launchers (corrected package)

Extract the whole ZIP, open `Web-QA-Framework`, and double-click `Setup.bat`. After setup finishes, double-click `Start-Recorder.bat`. Use `Run-All-Tests.bat` after recording and saving tests. Node.js 20 or newer with npm is required. The launchers keep their console open to show errors and preserve exit codes. Optional CLI arguments can be passed from a terminal, for example `Start-Recorder.bat --url https://example.com`. Set `WEB_QA_NO_PAUSE=1` when invoking from automation.

## Install

Use Node.js 20 or newer (validated here with Node 24.15.0). Open PowerShell in this extracted folder:

```powershell
npm ci
npx playwright install chromium
npm run typecheck
```

The lockfile pins Playwright 1.66.1. After an update, run `npm ci` and `npx playwright install chromium` again. Browser binaries and node_modules are not included in the source archive. This project is independent of the Android framework.

## Record, review, save and run

```powershell
$env:BASE_URL = 'https://your-staging-app.example'
npm run qa:record -- --url "$env:BASE_URL" --module my-product
```

1. Use the website in the recording browser. The existing toolbar modes, locator alternatives, assertions, comments and code previews are preserved.
2. Choose a module in the existing side panel. Use **Refresh modules** after adding, renaming or removing a directory.
3. Enter a test case name and review the code and warnings. Remove or correct unsupported steps.
4. Click **Save files**. Saving flushes pending typing/clicks and compiles the generated TypeScript, including imports, at its destination before writing.
5. Click **Run saved test** to execute that saved file with the official Playwright runner. Read the runner output and exit code in the panel. The saved path is shown for opening/editing in your editor.

Framework mode saves only on an explicit Save action. Closing the recording browser does not save unfinished work automatically. The original recorder CLI remains available through `npm run record:legacy` with its original save behaviour.

Each flow owns its generated Page Objects, data, assets and raw recording:

```text
tests/
  my-product/
    verify-add-product/
      specs/verify-add-product.spec.ts
      pages/...
      fixtures/...
      recordings/verify-add-product.recording.json
```

This nested layout preserves the recorder's working relative imports and prevents Page Object collisions between recordings. Two flows in different modules may have the same name. Saving a new recording under an existing name is refused. To change a saved test, reopen it (next section). Files you edited by hand are never silently overwritten. Preview updates automatically; saving remains explicit.

To edit a saved spec, open its path in your editor, for example:

```powershell
notepad tests/my-product/verify-add-product/specs/verify-add-product.spec.ts
```

**Run saved test** executes the last saved file, including manual edits. It uses the passwords you typed while recording. They stay in memory and are never written to a file, so set the TEST_* variables to run the test anywhere else, or after you restart the recorder. **Run saved test** does not execute later unsaved recording changes. Saving again under the same name updates the test; choose a new test name to keep both versions.

## Reopen and change a saved test

1. Choose the module, pick the test under **Saved test** and click **Open**. Its steps, name and options load, and recording is paused. From the command line: `npm run qa:record -- --module my-product --open verify-add-product`.
2. Edit, reorder, duplicate or delete steps as usual. If that is all you need, go to step 5.
3. To add steps, click **Replay steps in browser**. The recorder opens a clean browser session and performs every saved action again, for real: a step that places an order places another one. Then it switches to Record, and new actions are added at the end.
4. If the replay stops, the panel says at which step and why. Fix that step and click **Continue replay**, or do it yourself in the browser and click **I did this step by hand**. Passwords and other secrets are not saved, so enter them under **Replace secret** (or set the TEST_* variable before starting the recorder).
5. Click **Save files**. The same test is updated. If you edited any of its files by hand, the panel names them and asks before replacing them.

The replay does not evaluate assertions; use **Run saved test** for that. Every update first copies the previous version to `.tmp/recording-backups/<module>/<test>/`. Those copies are not removed automatically.

## Suggested next steps

While you record, **Probably next** at the bottom of the step list shows up to three likely next steps. Click one, or press **1**, **2** or **3** while the panel is in front. The recorder does the step in the browser and records it like any other step, with its locator and suggested checks. Point at a suggestion to see the element outlined in the website.

Each suggestion says why it is there:

- **Came next in 2 of 3 saved tests**: your saved tests did this after the same steps. The recorder reads saved tests of the same site, and all tests of the module you chose.
- **Used on this page in 2 saved tests**, **You did this earlier in this test**.
- **The next empty field**, **The button after the field**, **Fits what you typed**, **Answers the message on the page**: read from the page, so this works before you have any saved test.

What it does not do:

- Nothing happens until you choose a suggestion. Going on by hand is always fine.
- It offers only elements that are on the page now, and only checks that are true now.
- Passwords and other secrets are never suggested. You type them again, or leave the box empty if the TEST_* variable is set.
- Buttons that delete, pay, order or sign out are offered only if a saved test used them. They carry a warning and need a click, not a number key.
- Uploads and drags are not suggested.

Everything runs on your computer, without AI and without a network request. Clear **Suggest next steps** to turn it off until you restart the recorder. More saved tests give better suggestions.

## Things to check before saving

When a recording has a weak spot, **things to check** appears next to **Save files**. It names the step and what can go wrong: no checks, nothing checked after the last step, a button that looks like a popup, a weak locator, a click on a point, or a password that is not known. **Go to step** opens the step. It is advice only, and you can always save.

A deleted step can be brought back: press **Undo** in the message that appears.

## Drop files on an upload area

Drag a file from your computer onto the upload area of the website while recording. The step reads **Drop plan.txt on ...**, and the test drops the file the same way. Choosing a file with the **Browse** button works as before.

The recorder only sees the name of the file. Saving creates a placeholder in the `assets` folder of the test: replace it with your real file. Saving again keeps your file.

If the page does not accept the drop, nothing is recorded.

## Skip if not shown

For a popup, a permission question or an offer that does not always appear. On the click that closes it, tick **Skip if not shown**. The test waits up to 3 seconds for the control. If it appears, the step runs; if not, the test goes on without it. It works for steps that use a locator, not for a position on the page. Do not use it for a control that must be there, because the test would no longer notice that it is missing.

## Suggest better locator

Press **Suggest better locator** on a step. Vortex shows up to three locators, best first, with a reason for each. Nothing changes until you choose **Use this**; the old locator stays under **Other locators**.

1. Vortex tries its own rules first. If one gives a steady locator, that is the answer and no AI is asked.
2. If not, and AI help is on, it asks Groq, then Claude Code, then Codex, and skips any that is not set up.
3. It tests every suggestion on the live page. A suggestion counts only if it matches exactly one element, the one you recorded. Generated names and long position chains are refused. **What was tried** lists what was refused and why.
4. If nothing better is found, your locator stays and Vortex says so.

The recorder's browser must show the page of that step. If it has changed so much that Vortex cannot be certain which one you recorded, it asks you to go back or record the step again.

**Turn on AI help.** It is off by default. Create a file named `.env` in your test project (see `.env.example`) and set `VORTEX_LOCATOR_AI=on`.

| Setting | Meaning |
| --- | --- |
| `VORTEX_LOCATOR_AI` | `on` or `off` (default) |
| `VORTEX_LOCATOR_AI_ORDER` | who is asked, in order; default `groq,claude,codex` |
| `GROQ_API_KEY`, `GROQ_MODEL` | needed for Groq only |

Claude Code and Codex use the login you already have on this computer.

**What is sent.** Only the recorded element, its parent and up to six neighbours, at most 6,000 characters. Phone numbers, emails, codes, tokens, web address queries and everything you typed while recording (from 3 characters) are hidden first. What a field contains is never read. Other text near the element, such as a name or a price, is sent, so keep AI help off for confidential apps. The programs run in an empty folder without tools, and stop after 60 seconds or when you press **Cancel**.

## Modules

```powershell
npm run qa:modules
New-Item -ItemType Directory tests/future-module
npm run qa:modules
```

The four initial folders are my-profile, my-product, hamburger-menu and my-drive. Module discovery reads immediate subdirectories of tests/; no runner edits are required. Empty folders are supported. Rename/remove folders using Explorer or normal filesystem commands; refresh the panel afterward. Directory symlinks/junctions are excluded from discovery.

## Execution

```powershell
# All application tests
npm run qa:run

# One module
npm run qa:run -- --module my-product

# One saved spec (quote paths containing spaces)
npm run qa:run -- --file tests/my-product/verify-add-product/specs/verify-add-product.spec.ts

# Select by literal title text within one file
npm run qa:run -- --file tests/my-product/verify-add-product/specs/verify-add-product.spec.ts --title "Verify Add Product Journey"

# Discover without executing; use --headed for visible execution
npm run qa:run -- --module my-product --list
npm run qa:run -- --module my-product --headed

# Compile existing application tests
npm run qa:check
```

The wrapper uses Playwright's actual discovery and exits nonzero for empty selections, discovery errors and failures. With zero tests it prints:

> No Playwright test cases found. Record and save your first test.

Title selection matches literal text as a substring of Playwright's full test title; use a file selection and a distinctive title when several names overlap. Tests default to one worker, zero retries and Chromium only. Framework CLI/panel runs share an exclusive run lock. Direct `npx playwright test` commands bypass that lock; avoid overlapping account/state usage. A lock left behind by a crashed run is detected and removed automatically.

Normal runner exit codes are propagated. A child terminated by a signal returns a nonzero code (130 if no numeric exit code is provided).

## Configuration and session reuse

Set environment variables in PowerShell. A `.env` file is read only for [Suggest better locator](#suggest-better-locator):

```powershell
$env:BASE_URL = 'https://your-staging-app.example'
$env:TEST_ID_ATTRIBUTE = 'data-test'
npm run qa:record -- --url "$env:BASE_URL/login" --module my-profile --save-state .auth/session.json
npm run qa:record -- --url "$env:BASE_URL/dashboard" --module my-profile --storage-state .auth/session.json
```

Create the .auth directory first if supplying an existing state file. Treat saved authentication state as a credential and keep it out of distribution. Relative goto URLs require BASE_URL during execution. Set TEST_ID_ATTRIBUTE or pass --test-id-attr when recording custom test IDs; each generated spec also preserves its recorded attribute via test.use().

Password, token, OTP/PIN, card number, CVV and similar identity values detected by the recorder are masked in saved recordings and fixtures. Set the generated TEST_* environment variables shown in the spec before execution. Always review recorded URLs, comments, assertions, upload names and debug captures for sensitive information; masking is heuristic.

## Native reports

The milestone includes a minimal native configuration so execution produces actual results:

- HTML: reports/latest/html/index.html
- JSON: reports/latest/results.json
- Failure screenshots/traces: reports/latest/artifacts/
- Video disabled; traces retained on failure; no retries by default.

```powershell
npm run qa:history
npm run qa:report -- --run <run-id>
npx playwright show-trace "reports/latest/artifacts/<test-folder>/trace.zip"
```

The latest report is replaced on the next executed run that produces a native HTML report. Earlier runs remain in `reports/history/`. Empty/discovery-only selections do not replace the latest report; consult the terminal/panel result for the current command. Draft recovery, datasets, and email delivery remain future work.

## Recorder compatibility and generation safeguards

The original recorder source layout and capture engine are retained. `npm run record:legacy`, `npm run demo`, `npm run check`, `npm run generate` and `npm run audit` are still available; see RECORDER-README.md.

- Unsupported actions generate an explicit error instead of an empty action method. Repair/delete the step before using the test.
- If recording a click requires coordinates after locator replay fails, the saved click explicitly uses coordinates.
- Coordinate clicks, positional locators and broad CSS still require review; they are not evidence of resilience.
- Suggestions describe observed changes, not the application's requirements. Review every accepted assertion.
- Generated validation checks types/imports, not business correctness or successful execution.
- Existing typing, settle detection, URL-based Page Object grouping and closed-shadow-root limitations remain.
- The supported initial run target is Chromium. Do not infer Firefox/WebKit coverage from API compatibility.

## Framework verification

```powershell
npm run test:unit
npm run test:integration
npm test
# If visible browsers cannot start in your environment:
$env:TPHUB_HEADLESS = '1'
npm test
```

`test/` contains framework/recorder verification, while `tests/` contains your future application tests. Verification uses synthetic local fixtures, including deliberate failure checks, in .tmp/ and never seeds the application modules with fictional regression tests. A successful verification suite does not mean your application regression suite exists or has passed. See VALIDATION.md for this milestone's actual results and blockers.
