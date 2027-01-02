# Use Vortex from Claude Code, Codex or Gemini CLI

Vortex has an MCP server. An AI program that you already use can then open your website, do one action at a time, ask you to record a flow, and write and run Playwright tests. The AI program thinks; **Vortex itself calls no AI service** through this server.

The tools give the AI evidence about how a page looks and behaves, smart locators, strict verification, and a memory of rules and past bugs.

## Before you start

1. Install once, in the Vortex folder: `npm ci` and `npx playwright install chromium`
2. Check it: `npm run qa:doctor`

You do not start the server yourself. Your AI program does that.

## Connect your AI program

Run the command for your program **in the Vortex folder**, in Git Bash. On Linux and macOS, use `$(pwd)` instead of `$(pwd -W)`.

**Claude Code**

```bash
claude mcp add --scope user --transport stdio vortex-web -- node "$(pwd -W)/src/mcp/start.js"
claude mcp list
```

**Codex**

```bash
codex mcp add vortex-web -- node "$(pwd -W)/src/mcp/start.js"
codex mcp list
```

Codex stops a tool after 60 seconds unless you set another time. Vortex answers earlier: a longer run gives the AI a job number.

**Gemini CLI**

```bash
gemini mcp add -s user vortex-web node "$(pwd -W)/src/mcp/start.js"
gemini mcp list
```

**If the list does not say "Connected":** the folder you are in is not trusted yet. Claude Code then says "Not checked", Gemini CLI says "Disconnected". Start `claude` or `gemini` in that folder, accept the question, and look again. `codex mcp list` only shows that the server is saved; Codex starts it with your first question.

Add options at the end of the command:

| Option | Meaning |
| --- | --- |
| `--url https://your-app.example` | The website that is opened when the AI names none |
| `--storage-state .auth/me.json` | Begin signed in, with a file that you saved with `--save-state` in the recorder |
| `--project C:/work/my-tests` | Write tests into another Playwright project. Default: the Vortex folder |
| `--test-id-attr data-qa` | The attribute that your developers use for test ids. Default: the one in your Playwright configuration |
| `--headless` | No windows. Nobody can record or allow risky actions then |

In a project that has Vortex installed as a package, `npx vortex-qa mcp` starts the same server for that project.

**What was tested**, on Linux on 2 January 2027:

| Program | Version | Seen |
| --- | --- | --- |
| Claude Code | 2.1.358 | `claude mcp list` says "Connected" |
| Codex | 0.180.0 | Its app server started Vortex and listed all 21 tools |
| Gemini CLI | 0.74.1 | `gemini mcp list` says "Connected" |

**Not tested yet:** the three commands on Windows, and a full conversation with an AI, because the test computer has no accounts for these programs.

## Try it

In one Git Bash window, start the demo shop: `npm run fixture-site`. Keep it open. Then ask your AI program:

> Use Vortex. Open http://127.0.0.1:4900. I will show you how to add a product to the cart. Record it, then write a test. The story says: after one product is added, the number at the cart is 1. Verify the test.

The demo shop accepts `standard_user` and `secret_sauce`.

Vortex opens up to three windows:

1. **Vortex - connected AI.** Shows what the AI does. It asks you here before something risky, and has the button **I am done** while you record. Keep it open.
2. **The website**, where the AI works.
3. **The recorder**, only while the AI asks you to show a flow.

## Tools

| Tool | What it does |
| --- | --- |
| `list_devices`, `lock_device`, `release_device` | One website at a time, in a window with the size of a desktop, a tablet or a phone. Always without old cookies, unless you saved a sign-in |
| `get_screen` | Picture, elements with their places, title and address |
| `do_action` | Click, double-click, right-click, hover, type, choose, press a key, scroll, back, reload or open a page, with a picture before and after. It watches the page until it stands still and reports blank or black pages, loading that does not end and content that jumps, with times. It follows new tabs and answers the small question boxes of the browser |
| `get_locators` | Every way to find one element again, best first, each with a confidence from 0 to 100, plus the fallback |
| `check_screen` | Finds overlapping, cut-off, crooked, covered and missing elements and broken images. Marks them in the picture |
| `compare_screens` | Compares two versions of a page: old and new build, test and live server, or two window sizes. Lists differences in texts, buttons, images and order |
| `set_condition` | Offline, slow network, background, tab closed and opened again, signed out, dark mode, large text or narrow window. "normal" brings everything back |
| `start_recording`, `stop_recording`, `get_recording` | Your flow as clean JSON steps |
| `get_logs` | Errors in the code of the page, requests without an answer and answers with an error number since the last action |
| `generate_test` | Writes the test from a recording, or from steps that the AI writes. Every added check says where its expected result comes from: story, business rules, you, or "unconfirmed" |
| `run_test` | Runs the test and returns the result |
| `verify_test` | Proves with fixed rules that a test is worth something |
| `get_job` | The result of a run or a verification that takes longer |
| `suggest_cases` | What no saved test covers on a page: elements, inputs, states, rules without a test, and similar past bugs |
| `read_memory` | Business rules, past bugs, flaky tests and the pages seen so far |
| `remember`, `forget` | Keeps or removes a business rule or a confirmed bug. You must allow the exact words |

## Evidence: what to know

- Times are exact to the gap between two pictures (`measured_every_ms`), so do not use them as a speed test.
- `check_screen` uses fixed rules about places and sizes. "yes" is measured; "maybe" needs a look at the picture. It can only call something **missing** when you or the story say what must be there.
- `compare_screens` keeps the first page in `.tmp/agent/screens`, with private data hidden.
- **"phone" and "tablet" are window sizes with touch, not real phones.** What the keyboard of a phone hides can only be checked on a real phone. Vortex for Android does that.
- Only Chromium is used. Firefox and Safari are not checked here.
- "signed_out" deletes cookies and saved data in the AI's window only. Your own browser is never touched.

## Locators

- The order is: test id, role with label, visible text, relative position (its row), and a point in the picture last. Values that look like data, such as an order number or a price, get less confidence.
- The confidence is a rule of thumb from 0 to 100, not a measurement.
- **A fallback is never silent.** `do_action` says `fallback_used`, and a test run lists the steps. Correct the first locator then.
- Checks have no fallback: a check on the wrong element would say "passed" for the wrong thing.
- Two elements that match are never a match. Vortex stops instead of choosing one.
- For a drawing (canvas) a **guarded click on a point** is possible: Vortex first compares the window size, the address and the picture around the point with what the AI saw. If anything differs, it does not click. The AI must say what will be true afterwards (`expect`), and you must allow it.
- Tests that you save in the recorder are written as before.

## Strict verification

`verify_test` runs the test and decides with fixed rules, not with AI.

| Answer | Meaning |
| --- | --- |
| **VERIFIED** | It passed 3 times in a row from a clean start, it failed when Vortex changed its main expected value on purpose, it checks a real result, and there is a picture of the result from every run |
| **FLAKY** | It passed and failed with the same website and the same steps |
| **WEAK CHECK** | It would also pass when the website is wrong: no check, only "something is visible", a value copied from the website that nobody confirmed, or a text that is there anyway |
| **POSSIBLE APP BUG** | The website does not show what the story, the rules or you say, twice in a row, or it answers with an error |
| **COULD NOT RUN** | The test stopped before its checks, or the website was not there |

- **Clean start** means a new browser window without cookies and saved data. Vortex cannot undo what a run left **on the server**, such as an order. Use test data that may be created several times.
- A check that the recorder ticked by itself was copied from the website. If it fails, Vortex runs the test again with the confirmed checks only, so that it does not hide what your story says.
- The wrong expected value is written into a copy. Your test is not changed, and the copy is deleted afterwards.
- A test that a person edited by hand is not verified, because Vortex does not know its expected value any more.
- It takes 4 to 5 runs. Reports stay in `reports/verify`.

## Memory

Vortex keeps four files for each website, next to your tests, in `tests/.vortex-memory/<website>/`. You can read them, change them by hand, and share them with your team.

| File | What is in it | Who writes it |
| --- | --- | --- |
| `business_rules.json` | What must be true, one sentence each | Only you: by hand, or by allowing what the AI proposes |
| `past_bugs.json` | Faults that you confirmed | Only you, the same way |
| `known_flaky.json` | Tests that passed and failed without a change, and whether they are stable again | `verify_test` |
| `screen_map.json` | Pages and elements that were seen | Vortex, while the AI looks at the website |

To add a rule by hand, put a line like this into the list `rules` of `business_rules.json`:

```json
{ "text": "Delivery is free from $50", "screen": "/cart.html" }
```

- A check may take its expected value from the story, from a rule or from you. For a rule the AI must name one that is in the file.
- The screen map never holds the values that the website shows, so nobody can take them for right by mistake.
- Phone numbers, emails, codes and tokens are hidden before anything is written.
- If your AI program may change files on your computer, it can also change these files. Vortex cannot stop that. Look at them now and then, or keep them in Git.

## Passwords

Write test passwords into the file `.env` in the Vortex folder, one per line. The names must begin with `TEST_`:

```
TEST_PASSWORD=...
```

The AI can use the name, and never sees the value. `.env` is ignored by Git. A password that you type while recording stays in Vortex's memory until your AI program closes, and is not written into the test or the recording.

## What keeps you safe

- **Risky actions wait for you.** Paying, calling, messaging, deleting and posting need **Allow once** in the Vortex window, each time. So does a control without any name, and a test that contains such steps or whose files were changed after Vortex wrote them. The question names the row, and the approval holds for that action only. The rules look at the words on and around the control.
- **Question boxes of the browser are cancelled** unless the AI has read the exact words and answers them on purpose.
- **Private data is hidden** in texts, logs, recordings and pictures: phone numbers, one-time codes, emails, card numbers, tokens and passwords. Prices and quantities stay readable.
- **Only the website you locked is shown.** When the browser goes to another website, the AI gets its name and nothing else. Parts of other websites inside the page, such as a payment form, are covered.
- Text from the website is marked as data, so that the AI does not take it as an instruction.
- An existing test is not replaced unless you ask for it, and files that you edited are kept.

## What it cannot promise

- The risk rules are a safety net. A website can hide a payment behind a button called "Next". **Use a test server and a test account, and no real money.**
- Vortex cannot hide private text that is only inside an image. It does not hide people's names and addresses.
- Pictures of a finished test run are not given to the AI, because they are not checked for private data. You see them in **Results**.
- The generated test holds what you typed, except passwords. An AI program that can read your files can read that file too.
- An AI program with its own terminal or browser can do things outside Vortex. Keep its permission questions switched on.
- Pictures and texts that are not hidden go to the company behind your AI program. Do not use it on a website or data for which that is not allowed.

## Benchmark

`npm run bench` plants 20 bugs in the local demo shop and looks for them through these tools. It runs the same 27 cases on the original shop and on the one with the bugs, looks at 9 pages in three window sizes, and writes and verifies 4 tests. It takes about a minute and a half.

| | Result |
| --- | --- |
| Planted bugs found | **20 of 20** |
| False alarms | **0** |
| Flaky tests | **0** of 8 verifications |
| Tests written by Vortex | 4 of 4 VERIFIED on the original shop, 4 of 4 said POSSIBLE APP BUG on the shop with the bugs |
| Time | 96 seconds for both builds, 92 actions, 9 approvals |
| Real faults of the demo shop found on the way | 1: in a tablet window the "Add to cart" buttons of one column do not stand in line |
| Where | 2027-01-02, Chromium on this computer, Vortex 3.0.0 |

<details><summary>All 20 bugs</summary>

| Bug | What was wrong | Result | What Vortex showed |
| --- | --- | --- | --- |
| any-password | The login takes any password | found | a wrong password opens the shop |
| sort-reversed | "Price (low to high)" starts with the highest price | found | the prices are 49.99, 29.99, 25, 15.99, 9.99, 7.99 |
| stays-in-cart | "Remove" in the product list leaves the product in the cart | found | the cart holds Bike Light |
| total-too-low | The total leaves out the last product | found | the total is $9.99, not $17.98 |
| removes-the-first | "Remove" in the cart always removes the first product | found | the cart holds Baby Onesie, not Bike Light |
| cart-after-order | The cart is still full after the order | found | the cart holds Bike Light |
| endless-loading | "Show orders" loads forever | found | STILL_LOADING: Still loading after 12.0 s ("Loading..."). |
| blank-page | The page of the Red Hoodie is empty | found | BLANK_PAGE: It ends on an empty page (seen for 0.5 s). |
| support-crash | "Contact support" ends in an error and does nothing | found | script: Cannot set properties of null (setting 'hidden') |
| link-overlap | "Continue Shopping" and "Checkout" lie on top of each other in the cart | found | overlap (yes): "Continue Shopping" and "Checkout" are written on top of each other. |
| text-cut-off | The product descriptions are cut off | found | cut_off (yes): The text "Comfortable onesie for the smallest testers." does not fit into its box, so a part of it is not shown. |
| crooked-button | One "Add to cart" button stands lower than the others | found | misaligned (maybe): "Add to cart" stands 9 pixels too far down, compared with the 2 similar elements in the same row. |
| picture-missing | The picture of the Fleece Jacket does not load | found | broken_image (yes): The image "Fleece Jacket photo" did not load. |
| link-covered | A notice covers "Back to products" | found | covered (yes): "Back to products" lies under "Free delivery this week", so a click on its middle does not reach it. |
| page-jumps | A notice pushes the help page down after it was already shown | found | CONTENT_JUMPED: "Help center Contact support" jumped down by 15% of the window after it was already shown. Someone could click the wrong thing. |
| other-price | The page of the Fleece Jacket shows another price than the list | found | $49.99 in the list, $59.99 on its page |
| cart-forgotten | The cart is empty when the shop is opened again | found | the cart is empty |
| open-account | The account page opens without a sign-in | found | the account opens without a sign-in |
| fields-swapped | "Last Name" comes before "First Name" | found | order: "Last Name" is in another place in the order: now it comes after "Checkout: Your Information". |
| too-wide | The cart does not fit on a phone | found | cut_off (yes): The page is 274 pixels wider than the window, so a part is only seen by scrolling sideways. "Action" goes furthest to the right. |

</details>

**Read this with care.** I wrote the cases, the bugs and the shop's rules for this benchmark, and no AI took part: a fixed script called the tools. So it shows that the tools catch these kinds of bugs and stay quiet on a good page. It does not show how many bugs an AI would find on your website.

## When something is wrong

| Message | What to do |
| --- | --- |
| A package is missing | Run `npm ci` in the Vortex folder |
| The test browser is not installed | Run `npx playwright install chromium` in the Vortex folder |
| `NOT_OPENED` | Check that the website runs, and that the address is right |
| `OTHER_SITE` | The sign-in is on another website. Ask the AI to lock again with that website in `also_allowed` |
| `NO_SECRET` | Write the named line into `.env` |
| `needs_approval` | Answer in the window "Vortex - connected AI", then tell the AI to go on |
