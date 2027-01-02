# Vortex Web Recorder

**Use your website, and Vortex writes the test.** Click and type as usual. Vortex records each step in plain words and writes a TypeScript test that runs with [Playwright](https://playwright.dev). You need no code for this, and it works without an account.

[![Watch the complete tutorial on YouTube](docs/images/tutorial.jpg)](https://youtu.be/p43ybmsz8aM)

**[Watch the complete tutorial](https://youtu.be/p43ybmsz8aM)**: 28 minutes, every feature, with chapters.

![The recorder: steps on the left, the finished test on the right](docs/images/recorder.png)

Version 3.0.0, with Playwright 1.66.1. What is new: [release notes](RELEASE-NOTES.md).

## Try it

You need [Node.js](https://nodejs.org) 20 or newer and Git. Run these one at a time; on Windows, use Git Bash.

```bash
git clone https://github.com/panigrahi-shubham/vortext_web_recorder.git
```
```bash
cd vortext_web_recorder
```
```bash
npm ci
```
```bash
npx playwright install chromium
```
```bash
npm run practice
```

A small practice shop opens, with the recorder beside it. Sign in with `standard_user` and `secret_sauce`.

To stop, press `Ctrl+C` in the terminal.

## Use your own website

```bash
npm run qa:record -- --url https://your-app.example --module my-product
```

`my-product` is the folder for the test, in `tests`. On Windows you can also double-click `Setup.bat` once, and then `Start-Recorder.bat --url https://your-app.example` in a terminal.

## Your first test

1. Use the website. Every click and every text becomes a step.
2. Choose **Assert**, then click a text that proves the website did the right thing. A test without a check proves very little.
3. Type a **test name** and press **Save files**.
4. Press **Run saved test**. A clean browser opens and does everything again.

If it fails, Vortex says why in plain words, at which step, and with a screenshot. **Fix this step** takes you there. **Copy bug report** gives you a text for your bug tracker.

![A failed test: the reason first, with the screenshot and what to do](docs/images/why-failed.png)

## What it can do

| | |
| --- | --- |
| **Suggest the next step** | learned from your saved tests and read from the page. One click does it and records it |
| **Suggest checks** | what changed on the page after each step |
| **Popups** | **Skip if not shown**: the test goes on when the popup does not come |
| **Steady locators** | rated from 0 to 100, with others to choose from, each tried on the live page |
| **Everything on a page** | uploads, dropped files, drag, hover, new tabs, frames, dialogs, dropdowns, keys |
| **Tests** and **Results** | run one test, a module or all, and look at any earlier result |
| **Change a test later** | open it, change steps, or go on recording at its end |
| **Video** of a test that failed | with the pointer and every click |
| **Connect your AI** | Claude Code, Codex or Gemini CLI can look at pages, write cases and prove that a test is worth something. See [MCP](docs/MCP.md) |

Each one is explained in the [Guide](docs/GUIDE.md).

## Let an AI program use your website

Do you already use Claude Code, Codex or Gemini CLI? It can look at your website through Vortex, do one action at a time, ask you to record something, and write and check tests. Risky actions, such as paying, deleting or sending a message, wait for your click. Vortex itself calls no AI service for this.

Run the two lines for your program in the Vortex folder, in Git Bash. On Linux and macOS, write `$(pwd)` instead of `$(pwd -W)`.

**Claude Code**

```bash
claude mcp add --scope user --transport stdio vortex-web -- node "$(pwd -W)/src/mcp/start.js"
```
```bash
claude mcp list
```

**Codex**

```bash
codex mcp add vortex-web -- node "$(pwd -W)/src/mcp/start.js"
```
```bash
codex mcp list
```

**Gemini CLI**

```bash
gemini mcp add -s user vortex-web node "$(pwd -W)/src/mcp/start.js"
```
```bash
gemini mcp list
```

Then start the program and ask, for example: *"Use Vortex. Open https://your-app.example and tell me what is on the page."*

If the list says "Not checked" or "Disconnected", start `claude` or `gemini` once in that folder and accept the question about trust. The tools, the safety rules, what was not tested yet, and a benchmark with 20 planted bugs are in [docs/MCP.md](docs/MCP.md).

## If something does not work

| You see | Do this |
| --- | --- |
| The recorder does not start | `npm run qa:doctor` says what is missing |
| "Executable doesn't exist" | `npx playwright install chromium` |
| The port is in use | another recorder is still open. Close it, or add `--panel-port 4801` |
| The test does not find an element | open the step and press **Suggest better locator** |
| The password is missing when you run from a terminal | set the `TEST_...` variable named at the top of the test. See [Passwords](docs/GUIDE.md#passwords) |

## Your data

- Everything runs on your computer. Vortex sends nothing away, unless you turn on AI help or connect an AI program.
- An AI program that you connect sees the pages of your website, and sends them to its own provider. Vortex hides phone numbers, codes, e-mail addresses and tokens that it recognises, but not the names of people.
- Passwords and codes that Vortex recognises are not written into files. Use test accounts only.
- Screenshots, videos and reports show what was on the page. Look at them before you send them.

## More

- [Guide](docs/GUIDE.md): every feature with its limits, and all options
- [MCP](docs/MCP.md): connect Claude Code, Codex or Gemini CLI
- [Locator Scout](extension/README.md): a Chrome extension that shows the best locator for any element
- [Work on Vortex itself](docs/DEVELOPMENT.md)
- [Vortex Android Recorder](https://github.com/panigrahi-shubham/Vortex-Android-CodeGen): the same idea for Android apps

## Licence

[MIT](LICENSE): free to use, change and share, also at work. It comes without a warranty. The packages that Vortex installs have their own licences.
