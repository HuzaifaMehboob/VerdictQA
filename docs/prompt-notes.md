# Prompt notes

Rule: when a generated test is wrong, change the prompt and regenerate. Never
edit the test by hand. Each round below lists what failed, why, and what
changed in the prompt.

Prompts live in [`packages/engine/src/parse.ts`](../packages/engine/src/parse.ts)
(parse, `models.parse`) and [`packages/engine/src/plan.ts`](../packages/engine/src/plan.ts)
(test writing, `models.plan`).

## Round 1: criterion, URL and title only

The first prompt followed the week-2 plan exactly. **13 of 19 tests passed.**

| Test       | What went wrong                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| PD-2 AC2   | `getByText(name)` also matched the name inside the closed confirmation dialog (strict-mode violation).                                     |
| PD-2 AC4   | `expect(getByText(name)).toHaveCount(0)` counted the same hidden dialog text.                                                              |
| PD-3 AC2/3 | `toHaveCount(0)` on the empty-state message, which is `hidden` but still in the DOM.                                                       |
| PD-4 AC2   | Exact `toHaveText` on the whole list item, which also contains the Delete button's text.                                                   |
| PD-4 AC4   | The model guessed how to cause an error: it typed spaces, which only disables Add. Clicking the disabled button waited 30 s and timed out. |

None of these were app bugs. There were two causes. The model **could not see
the page**, and it **did not know that hidden elements still match locators**.

Prompt changes:

- Added **the whole ticket description** as context, because other criteria explain how to reach a state (PD-4 AC1 says duplicates cause the error).
- Added **a cleaned HTML snapshot of the start page**: no head, scripts, styles or comments, at most 12,000 characters. It is fetched once per run from the base URL and left out if the app is down.
- New rules: scope locators to a region, use `toBeHidden()` instead of `toHaveCount(0)`, use `toContainText` for list items, don't click disabled buttons, and base names on the HTML instead of guessing with broad regexes.

## Round 2: with ticket context and page HTML

**18 of 19 passed.**

| Test     | What went wrong                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| PD-4 AC2 | `getByText('Bread   rolls')` matched "Bread rolls", because Playwright normalises whitespace, so the "spaces gone" check could never pass. |

Prompt change: a rule that `getByText`, `toHaveText` and `toContainText`
normalise whitespace, and that tests must compare `textContent()` when exact
spacing matters.

## Round 3

**19 of 19 passed.** To check the tests catch real bugs, I broke the app on
purpose twice and reverted it after each run:

- New items appended instead of prepended: PD-1 AC1 and AC4 failed.
- Cancel and Escape also deleted the item: PD-2 AC2 and AC3 failed.

## Parse step

Haiku parsed all 19 criteria correctly on the first try, with no retries and
none wrongly marked vague. A made-up ticket with "should load fast" and "should
feel intuitive" got both flagged as vague, with reasons. No parse prompt
changes were needed.

## Cost and time (one full run, 5 tickets)

- About 1 min 55 s wall clock: 5 parse calls of about 6 s each (Haiku), and 19 plan calls of about 7–8 s each (Opus), 3 at a time.
- Claude Code reported about $0.32 at list price per full run. On a subscription this counts against the plan's usage limits; it isn't billed per call.

## Round 4 (week 3): no test ids

After the page snapshot was added, the PD-2 and PD-5 tests started using
`getByTestId`, because the HTML shows `data-testid` attributes. The week-2
rule is to use `getByRole` / `getByText`, but the prompt only forbade CSS and
XPath selectors. It now says: "Do not use getByTestId, CSS or XPath selectors,
even when the HTML has data-testid attributes." After
`qa run PD-2 PD-5 --regenerate`, neither file uses test ids, all 8 pass, and
PD-2 still catches the planted delete bug.

Also from week 3: the engine sets each test's title to a `[KEY#ID] summary`
tag itself, so the prompt only asks for a plain string summary.

Then lint caught an unused variable in the regenerated PD-5 spec. Generated
code is linted like any other code, so the prompt now also says "The code is
linted: declare only variables you use." PD-5 was regenerated: 4 of 4 pass,
and lint is clean.
