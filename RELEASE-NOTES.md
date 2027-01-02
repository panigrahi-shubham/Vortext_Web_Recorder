# Unreleased

- **Connect Claude Code, Codex or Gemini CLI.** A new MCP server lets your AI program look at a website, act, compare pages, test offline or dark mode, ask you to record, write and run tests, and prove that a test is worth something. Vortex itself calls no AI through it. Risky actions wait for you, and private data is hidden. See [MCP](docs/MCP.md).
- **A calmer recorder.** Each step is one line, with its details a click away. One button is marked as the next thing to do, and the window says when steps are not saved yet.
- **New windows: Tests, Results and Help.** Find, open and run saved tests. See earlier runs with the reason for a failure. Read how things work without leaving the recorder.
- **Practice mode.** `npm run practice` records on a small shop that comes with Vortex. No website and no account are needed.
- **New guide.** The README is short, and [docs/GUIDE.md](docs/GUIDE.md) explains every feature.
- **Code and "Things to check" from the first step.** Before, the panel showed "Code generation failed" and an empty list until the test had a name. Saving without a name now takes you to the name field.
- The step list keeps the title of the newest step in view. Before, a step with many details scrolled its own title away.
- After a run that passed, the log stays closed and the title shows the time.
- The outline and locator on the website disappear after a click, instead of showing the element as it was before.
- **Playwright 1.66.1.** After updating, run `npm ci` and `npx playwright install chromium`.
- **Drop files on an upload area.** Dragging a file from the computer onto the page is now a step, and the saved test drops the file too.
- **Video if it fails.** Tick it beside **Run saved test**, or use `run --video`: a failed test keeps a video with the pointer and the clicks marked, ready for the bug report. Off by default. Playwright's captions are left out because they print typed passwords.
- Tests that upload several files at once can be saved. Before, saving stopped with a TypeScript error.
- **Fix this step.** After a failed run, one click opens the recorded step that failed.
- **Things to check** before saving: missing checks, popups, weak locators, clicks on a point and unknown passwords.
- **Undo** for a deleted step.
- **Run saved test** works for tests with a login: it uses the passwords typed in this session. Before, it typed the text `<password>`. Passwords are still never saved.
- **Skip if not shown.** Tick it on a click that closes a popup: the test waits up to 3 seconds for the element, then goes on without the step.
- **Suggest better locator.** Up to three locators for one step, each tested on the live page. The rules come first; AI help (Groq, Claude Code or Codex) is off by default and set in `.env`. `vortex-qa init` now adds `.env` to the project's `.gitignore`.
- **Why it failed.** After a failed run the panel and `vortex-qa run` say in plain words what went wrong, at which step, with the screenshot and the website's own errors. **Copy bug report** copies a ready report. Works for tests saved earlier. See [the guide](docs/GUIDE.md).
- **Suggested next steps.** While recording, the panel shows up to three likely next steps, learned from saved tests of the same site or module and read from the page. Choosing one performs and records it. It runs locally, never offers secrets, and marks steps that may delete, buy or sign out. See [the guide](docs/GUIDE.md).

# Vortex QA 3.0.0

V3 retains the result and evidence of each framework test execution, so a later passing run does not erase the earlier failure. Both the npm recorder and Locator Scout extension carry version `3.0.0`.

## Included

- Persistent run history with status, selection, timestamps, exit code, and console output.
- Per-run native HTML/JSON reports, screenshots, and traces with the supplied Playwright configuration.
- `vortex-qa history [--json]` and `vortex-qa report --run <run-id> [--path]`.
- Recorder-panel run IDs and compatibility copies under `reports/latest`.
- Shared locator inspection through the extension and npm `scout` command.
- `vortex-qa --version` and `vortex-recorder --version` for checking an installed package.
- Release guards that reject mismatched package, lockfile, or extension manifest versions.
- An extension integration check that exercises the real panel and content scripts with a temporary test identity, avoiding service-worker debugger timing differences on Windows.
- A recorder layout fix that keeps run controls reachable while the AI assistant and code editor are open, including smaller windows.

## Install from a local build

```sh
npm ci
npm ci --prefix extension
npx playwright install chromium
npm run release
```

The resulting files are `artifacts/vortex-web-recorder-3.0.0.tgz`, `artifacts/vortex-locator-scout-3.0.0.zip`, and `artifacts/SHA256SUMS`. Install the tarball in your test project or extract the ZIP and load it as an unpacked extension. Release building does not publish to npm or the Chrome Web Store.

Pushing a version tag runs the Linux and Windows checks. After both pass, GitHub Actions creates a GitHub release with the Linux-built archives and checksums attached. The npm and Chrome Web Store registries remain separate publication steps.

## Upgrade notes

Existing project configurations are preserved. Set report paths using `VORTEX_REPORT_DIR` as described in README.md to retain native evidence per run. Configurations that ignore it still retain run metadata and console output.

History is local with no automatic retention. A killed process can leave a `running` entry. Direct `npx playwright test` bypasses framework history. Draft recovery and datasets are proposed for V4; see V4-ROADMAP.md.

The older `v3.0.0` Git tag points to the beta baseline, and `v3.0.0-final` preserves the first finalization checkpoint. Both are preserved; the stable package version is `3.0.0` and its final release tag is `v3.0.0-final.2`.

See V3-VALIDATION.md for the checks executed for this release and their limits.
