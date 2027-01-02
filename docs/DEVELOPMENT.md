# Work on Vortex itself

You need Node.js 20 or newer; the checks on GitHub use 24.

```bash
npm ci
```
```bash
npm ci --prefix extension
```
```bash
npx playwright install chromium
```

## Run the checks

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | types of the recorder |
| `npm run test:unit` | rules, code generation, saving. Seconds |
| `npm run test:integration` | the recorder, its window and real test runs in a browser, on the practice shop. Minutes |
| `npm run typecheck:extension`, `npm run test:extension` | the Chrome extension |
| `npm run build` | builds both |
| `npm run release`, then `npm run test:package` | makes the packages in `artifacts/`, installs the npm one in an empty project and uses it there |

Set `TPHUB_HEADLESS=1` when no browser window can open. Set `VORTEX_EXTENSION_TEST=1` to also test the extension in a real browser. Without it that check is skipped, not passed. GitHub runs everything on Linux and Windows.

`test/` holds the checks of Vortex. `tests/` is for the tests that you record.

`npm run release` does not publish anything.

## Where things are

| Folder | What |
| --- | --- |
| `src/recorder` | the browser session, and the part inside the website |
| `src/locators` | finds and rates locators |
| `src/codegen` | turns steps into a test |
| `src/suggest` | suggested checks and next steps |
| `src/server` | the recorder window |
| `src/framework` | modules, saving, running, results, reasons for a failure |
| `src/agent`, `src/mcp` | the connection for AI programs, see [MCP](MCP.md) |
| `bench/shop` | the benchmark: 20 planted bugs in the practice shop, `npm run bench` |
| `fixtures/site` | the practice shop |
| `extension` | Locator Scout |

`vortex-recorder` (`npm run record:legacy`) is the first recorder, without modules. See [RECORDER-README](../RECORDER-README.md).

## Older notes

[AUTHORING-GUIDE](../AUTHORING-GUIDE.md), [FEATURE-RESEARCH](../FEATURE-RESEARCH.md), [V4-ROADMAP](../V4-ROADMAP.md), and the results of earlier checks: [V3](../V3-VALIDATION.md), [V2](../V2-VALIDATION.md), [v1.2](../VALIDATION.md), [v1.1](../VALIDATION-v1.1.md), [milestone 1](../VALIDATION-MILESTONE-1.md).
