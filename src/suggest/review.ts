// "Things to check": problems of a recording that are easy to miss. Pure: unit-tested without a browser.
// Advice only. Nothing here changes a step or stops a save.
import { canBeOptional, isOptional } from '../codegen/model';
import type { Step } from '../types';

export interface Issue {
  code: 'NO_CHECKS' | 'END_UNCHECKED' | 'POPUP' | 'WEAK_LOCATOR' | 'POINT_ONLY' | 'SECRET';
  /** The step to open. */
  stepId: string;
  message: string;
  /** A change the panel can make with one click, sent to /api/step/<id>. */
  fix?: { label: string; patch: { optional: true } };
}

const CHECKS = new Set(['assert', 'waitVisible', 'waitHidden']);
/** Below this, the panel shows the locator as weak. */
const WEAK = 45;
/** Buttons that answer a cookie banner, an offer or a tip. "Close" and "Accept" alone are left out: they are often part of the test. */
const POPUP = /^(?:(?:accept|allow|reject|decline|deny)(?: all)?(?: the)? cookies|(?:accept|allow|reject|decline) all|(?:accept|allow|use) (?:only )?(?:necessary|essential)(?: cookies)?(?: only)?|got it|no,? thanks|no,? thank you|not now|maybe later|remind me later|ask me later|skip for now|dismiss)[.!]?$/i;

const checks = (s: Step) => CHECKS.has(s.kind) || s.suggestions.some((g) => g.accepted);

/** `missing` are the passwords the next run has no value for, with the step that types them. */
export function reviewSteps(steps: Step[], missing: { name: string; stepId: string }[] = []): Issue[] {
  const issues: Issue[] = [];
  const last = steps[steps.length - 1];
  const actions = steps.filter((s) => s.kind !== 'goto' && !CHECKS.has(s.kind));
  if (actions.length && !steps.some(checks)) {
    issues.push({ code: 'NO_CHECKS', stepId: last.id, message: 'This test has no checks yet. It clicks through the website, but does not notice a wrong result. Tick a suggested check, or choose Assert and click what should be there.' });
  } else if (actions.length && !checks(last)) {
    issues.push({ code: 'END_UNCHECKED', stepId: last.id, message: 'Nothing is checked after the last step, so the test does not notice if that step had no effect.' });
  }
  for (const s of steps) {
    const t = s.target;
    if (!t) continue;
    if (canBeOptional(s) && !isOptional(s) && POPUP.test((t.name || t.text).trim())) {
      issues.push({ code: 'POPUP', stepId: s.id, message: 'This looks like a popup that may not appear every time. Then the test would fail here.', fix: { label: 'Skip if not shown', patch: { optional: true } } });
    }
    if (t.kind === 'coords' || (s.clickStyle === 'coords' && !!s.coords)) {
      issues.push({ code: 'POINT_ONLY', stepId: s.id, message: 'This step clicks a point on the page, not an element. It can miss when the page or the window looks different.' });
    } else if (t.score < WEAK) {
      issues.push({ code: 'WEAK_LOCATOR', stepId: s.id, message: `The locator is weak (${t.score} of 100) and may stop working when the page changes. Try Suggest better locator.` });
    }
  }
  for (const m of missing) issues.push({ code: 'SECRET', stepId: m.stepId, message: `The password for this step is not known here. Type it under Replace secret, or set ${m.name} before you start the recorder.` });
  const at = new Map(steps.map((s, i) => [s.id, i]));
  return issues.sort((a, b) => at.get(a.stepId)! - at.get(b.stepId)!);
}
