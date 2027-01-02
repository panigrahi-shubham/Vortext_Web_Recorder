# Guide

Every feature of the web recorder, how to use it and where it stops. New here? Start with the [README](../README.md).

- [The recorder window](#the-recorder-window)
- [Record](#record): [what a click does](#what-a-click-in-the-website-does), [steps](#steps), [next steps](#suggested-next-steps), [popups](#skip-if-not-shown), [files](#drop-files-on-an-upload-area), [better locators](#suggest-better-locator)
- [Save](#save): [things to check](#things-to-check-before-saving), [files](#which-files-are-written), [edit the code](#edit-the-code), [change a saved test](#change-a-saved-test)
- [Run](#run): [results](#tests-and-results), [why it failed](#why-it-failed), [video](#video-of-a-failed-test), [from the terminal](#run-from-the-terminal)
- [Settings](#settings): [start options](#start-options), [stay signed in](#stay-signed-in), [passwords](#passwords), [your own Playwright configuration](#your-own-playwright-configuration)
- [AI help](#ai-help)
- [Use it in another project](#use-it-in-another-project) and [Locator Scout](#locator-scout)

## The recorder window

![The recorder: steps on the left, the finished test on the right](images/recorder.png)

Two windows open: the **website** that you test, with a small toolbar at the bottom, and the **recorder**. What you do in the website becomes a step in the recorder, and the test on the right is written at the same time.

| Where | What |
| --- | --- |
| **Tests** | all saved tests with their last result. Open one, or run one, a module or all |
| **Results** | every earlier run, with the reason for a failure and a screenshot |
| **More** | how new clicks find their element, and a debug snapshot |
| **Help** | a short reminder of all this. The key `?` opens it |
| bottom row | says whether your changes are saved. The dark button is the next thing to do |

In a narrow window, **Steps** and **Test and code** become two tabs.

## Record

### What a click in the website does

Choose it in the recorder or in the toolbar on the website.

| Mode | A click |
| --- | --- |
| **Record** | works normally and becomes a step. Typing too |
| **Actions** | opens a menu for this element: type or paste text, clear, copy a value, press keys, choose an option, tick a box |
| **Assert** | adds a check: text, value, number of items, visible, enabled and more |
| **Wait for** | waits until the element is there, or gone |
| **Inspect** | shows all locators of the element. Nothing is recorded |
| **Hover**, **Scroll** | records pointing at the element, or scrolling to it |
| **Drag** | click the element to drag, then the place to drop it |
| **Pause** | the website works, and nothing is recorded |

Right click, double click, new tabs, dialogs, frames, downloads and uploads are recorded too. A closed shadow root cannot be read.

Copying a value with **Actions** and pasting it into another field repeats the copy in the test. So it works for a number that is new every time.

### Steps

The newest step is open. Click any step to open it. In it you can:

- change the text that was typed
- tick **Suggested checks**: what changed on the page after this step. A suggestion says what the page did, not what is right. You decide.
- add a note, which becomes a comment in the code
- duplicate the step, drag it by its number, or delete it with **✕**. **Undo** brings it back.

The number beside a step, from 0 to 100, says how well the test will find this element again. Under **How the test finds it** you can choose another locator or ask for a better one. It opens by itself when the locator is weak or the step has failed.

Changing a step changes the test. It does not repeat the step in the website.

### Suggested next steps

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

### Skip if not shown

For a popup, a permission question or an offer that does not always appear. On the click that closes it, tick **Skip if not shown**. The test waits up to 3 seconds for the control. If it appears, the step runs; if not, the test goes on without it. It works for steps that use a locator, not for a position on the page. Do not use it for a control that must be there, because the test would no longer notice that it is missing.

### Drop files on an upload area

Drag a file from your computer onto the upload area of the website while recording. The step reads **Drop plan.txt on ...**, and the test drops the file the same way. Choosing a file with the **Browse** button works as before.

The recorder only sees the name of the file. Saving creates a placeholder in the `assets` folder of the test: replace it with your real file. Saving again keeps your file.

If the page does not accept the drop, nothing is recorded.

### Suggest better locator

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

## Save

Type a test name, choose a module and press **Save files**. A module is a folder in `tests`, for example one part of your website. Make a new folder there and press **Refresh modules** to add one. Nothing is saved before you press the button, and closing the browser does not save.

### Things to check before saving

When a recording has a weak spot, **things to check** appears next to **Save files**. It names the step and what can go wrong: no checks, nothing checked after the last step, a button that looks like a popup, a weak locator, a click on a point, or a password that is not known. **Go to step** opens the step. It is advice only, and you can always save.

### Which files are written

```text
tests/
  my-product/                       the module
    buy-a-backpack/                 the test
      specs/buy-a-backpack.spec.ts  the test itself
      pages/...                     what can be done on each page (Page Objects)
      fixtures/...                  the texts that are typed
      recordings/...                the steps, used to open the test again
```

Under **Output options** you can choose one single file instead of Page Objects. Vortex checks the code before it writes, and does not save code that cannot run. Files that you have edited by hand are never replaced without a question.

### Edit the code

Choose a file tab, press **Edit code**, change it, then press **Apply code edit**. The code is checked when you save. Your changes stay when you record more steps. **Reset code edits** removes them, and so does another test name, module or output style.

You can also edit the saved files in any editor. Do not write passwords into them.

### Change a saved test

1. Press **Tests**, then **Open**. The steps are loaded and recording is paused.
2. Change, move, duplicate or delete steps. If that is all, go to step 5.
3. To add steps, press **Replay steps in browser**. Vortex does every saved step again, for real: a step that places an order places another one. Then you go on recording at the end.
4. If the replay stops, the recorder says at which step and why. Fix the step and press **Continue replay**, or do it yourself in the website and press **I did this step by hand**. Passwords are not saved, so enter them under **Replace secret**.
5. Press **Save files**. The same test is updated.

The replay does not look at the checks. Use **Run saved test** for that. Before every update the old version is copied to `.tmp/recording-backups/`. These copies are not removed by themselves.

## Run

**Run saved test** runs the saved file, with the passwords that you typed while recording. Changes that are not saved are not in it. The bottom row tells you when that is the case.

Tests run one after the other in Chromium, and nothing is repeated to make it pass.

### Tests and Results

![The Results window: earlier runs on the left, the reason for a failure on the right](images/results.png)

**Tests** shows each saved test with its last result. "Before the last change" means that the test was saved again after this run. **Why?** opens the result of a test that failed.

**Results** keeps every run, also when a later one passes. Nothing is deleted by itself: remove old folders in `reports/history` when you do not need them. Running `npx playwright test` directly is not listed here.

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

```bash
npm run qa:run -- --module my-product --video
```

When a test fails, the panel shows **Watch the video** and **Save the video**, and the bug report names the file to attach. The video shows the pointer and marks each click. Passed tests keep no video. A run with video is slower, about half a second for each action.

The video shows the page as a person sees it: a password field shows dots, but other typed text is readable. Look at it before you send it outside your team.

A `playwright.config.ts` made by an earlier version cannot record videos. Vortex then says so and tells you which lines to copy.

### Run from the terminal

All tests:

```bash
npm run qa:run
```

One module:

```bash
npm run qa:run -- --module my-product
```

One test:

```bash
npm run qa:run -- --file tests/my-product/buy-a-backpack/specs/buy-a-backpack.spec.ts
```

| Option | Meaning |
| --- | --- |
| `--title "words"` | only tests with these words in their title |
| `--headed` | show the browser |
| `--video` | keep a video of a test that fails |
| `--list` | list the tests, do not run them |

The command ends with an error code when a test fails, or when there is no test. So it can be used in a build. Set the passwords as `TEST_...` variables there. Only one Vortex run can be active in a project.

Earlier runs, and the full Playwright report of one:

```bash
npm run qa:history
```
```bash
npm run qa:report -- --run RUN_ID
```

## Settings

### Start options

```bash
npm run qa:record -- --url https://your-app.example --module my-product
```

| Option | Meaning |
| --- | --- |
| `--url` | the page to open |
| `--module` | the folder for the test |
| `--open buy-a-backpack` | open a saved test of the module |
| `--name "Buy a backpack"` | the test name |
| `--viewport 1280x720` | size of the website. It is also written into the test |
| `--test-id-attr data-test` | the attribute your developers use for test IDs. Default `data-testid` |
| `--base-url` | write short addresses, so that the test runs on another server with `BASE_URL` |
| `--storage-state`, `--save-state` | [stay signed in](#stay-signed-in) |
| `--screenshots` | offer "looks like this picture" as a check |
| `--panel-port 4801` | another port for the recorder window. Default 4800 |

### Stay signed in

Sign in once and keep it:

```bash
npm run qa:record -- --url https://your-app.example/login --module my-product --save-state .auth/session.json
```

Press `Ctrl+C` in the terminal when you are signed in. Then start from there:

```bash
npm run qa:record -- --url https://your-app.example --module my-product --storage-state .auth/session.json
```

This file works like a password. Do not share it, and do not commit it.

### Passwords

Vortex recognises fields for passwords, tokens, codes and card numbers. What you type there is not written into any file. The test reads it from a variable, whose name is shown at the top of the test, for example `TEST_PASSWORD`.

In the recorder you need to do nothing. In a terminal, set the variable first. In Git Bash:

```bash
export TEST_PASSWORD='your test password'
```

In PowerShell:

```powershell
$env:TEST_PASSWORD = 'your test password'
```

Vortex recognises most of these fields, but not every one. Look at the files before you share them, and use test accounts only.

### Your own Playwright configuration

Vortex does not change an existing configuration. To keep native reports from an existing configuration, use the run directory supplied by the runner:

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

## AI help

Everything above works without AI. Three things can use it, and all are off until you set them up:

- **Suggest better locator** asks an AI only when its own rules find nothing. See [above](#suggest-better-locator).
- **Optional AI assistant**, under the code: improve the script, suggest checks, or explain a failure. It uses your own Gemini, Groq or other key. You see the exact text before it is sent, and nothing is applied by itself. See [AI-GUIDE](../AI-GUIDE.md).
- **Connect Claude Code, Codex or Gemini CLI** to the recorder. See [MCP](MCP.md).

## Use it in another project

Build the package once, in this folder:

```bash
npm ci --prefix extension
```
```bash
npm run release
```

Then, in your own project:

```bash
npm install --save-dev /path/to/vortex-web-recorder-3.0.0.tgz
```
```bash
npx playwright install chromium
```
```bash
npx vortex-qa init
```
```bash
npx vortex-qa record --url https://your-app.example --module my-product
```

`init` adds a configuration and `tests/my-product`, and keeps what is already there. The other commands are the same with `npx vortex-qa`: `run`, `history`, `report`, `doctor`, `modules`.

If something does not start, `npx vortex-qa doctor` says what is missing. In this folder it is `npm run qa:doctor`.

## Locator Scout

A Chrome extension in the folder `extension`. Point at an element and it shows the best locators for Playwright and Selenium, without AI. See its [README](../extension/README.md). The same engine in the terminal:

```bash
npx vortex-qa scout --url https://your-app.example --selector '#submit'
```
