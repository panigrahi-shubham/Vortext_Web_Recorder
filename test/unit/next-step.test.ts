import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { renderChain } from '../../src/locators/render';
import { guessNext, learn, signature, targetId } from '../../src/suggest/next-step';
import type { Assertion, ElementDescriptor, PageSnapshot, SnapElement, Step, TargetRef } from '../../src/types';

const SITE = 'https://shop.test';
let n = 0;

type El = Partial<SnapElement> & { d: ElementDescriptor };
function el(role: string, name: string, more: Partial<SnapElement> = {}, d: Partial<ElementDescriptor> = {}): El {
  const field = role === 'textbox';
  return {
    key: `main:1/${role}:${++n}`, value: field ? '' : null, selected: null, expanded: null, pressed: null, volatile: null, landmark: false, form: null, submit: false,
    d: { tag: { textbox: 'input', button: 'button', link: 'a', checkbox: 'input' }[role] ?? 'div', role, name, text: field ? '' : name, testId: null, testIdAttr: 'data-testid', id: null, label: null, placeholder: null, alt: null, title: null, inputType: field ? 'text' : null, nameAttr: null, classes: [], rect: { x: 0, y: n * 20, width: 100, height: 20 }, editable: field, checked: role === 'checkbox' ? false : null, disabled: false, inShadow: false, headingLevel: null, repeat: null, ...d },
    ...more,
  };
}
const snap = (url: string, elements: El[]): PageSnapshot => ({ url: SITE + url, title: '', elements: elements as SnapElement[], groups: [], focusedKey: null });

function ref(role: string, name: string, anchor: string | null = null): TargetRef {
  const chain = { frames: [], parts: [...(anchor ? [{ kind: 'role' as const, role: 'listitem' }, { kind: 'filter' as const, hasText: anchor }] : []), { kind: 'role' as const, role, name }] };
  const d = el(role, name).d;
  return { chain, code: renderChain(chain), score: 90, kind: anchor ? 'scoped' : 'role', warnings: [], role, name, tag: d.tag, text: d.text, inputType: d.inputType, label: null, placeholder: null, testId: null, nameAttr: null, anchor, describe: `${role} "${name}"` };
}
function step(kind: Step['kind'], url: string, target: TargetRef | null, more: Partial<Step> = {}): Step {
  return { id: `step-${++n}`, kind, target, page: { url: SITE + url, title: '', heading: null, tab: 0 }, preAssert: true, clickStyle: 'locator', suggestions: [], warnings: [], createdAt: 0, ...more };
}
const open = (url = '/login') => step('goto', url, null, { value: SITE + url });
const type = (url: string, name: string, value: string, more: Partial<Step> = {}) => step('fill', url, ref('textbox', name), { value, ...more });
const click = (url: string, name: string, anchor?: string) => step('click', url, ref('button', name, anchor));
const urlCheck = (path: string, accepted = true) => ({ id: `s${++n}`, assertion: { type: 'urlMatches', target: null, expected: path, regex: true } as Assertion, label: '', reason: 'navigated' as const, score: 95, accepted, pageUrl: SITE + path });
const names = (guesses: ReturnType<typeof guessNext>) => guesses.map((g) => `${g.kind} ${g.el?.d.name ?? g.value ?? ''}`.trim());

const loginPage = () => {
  const user = el('textbox', 'Username', { form: 'f' });
  const pass = el('textbox', 'Password', { form: 'f', value: null }, { inputType: 'password' });
  return { user, pass, page: snap('/login', [el('textbox', 'Search products'), user, pass, el('link', 'Forgot password'), el('button', 'Log in', { form: 'f', submit: true })]) };
};

describe('guessing the next step: from the page alone', () => {
  it('walks through a form: first field, next field, then its button', () => {
    const { user, page } = loginPage();
    const steps = [open()];
    assert.equal(names(guessNext({ steps, snap: page }))[0], 'fill Username'); // not the search box above it
    user.value = 'asha';
    steps.push(type('/login', 'Username', 'asha'));
    const second = guessNext({ steps, snap: page });
    assert.equal(names(second)[0], 'fill Password');
    assert.equal(second[0].secret, true);
    assert.equal(second[0].value, undefined);
    steps.push(type('/login', 'Password', 'pw', { secret: true }));
    assert.equal(names(guessNext({ steps, snap: page }))[0], 'click Log in');
  });

  it('offers the terms checkbox before the button, and Enter for a search without a button', () => {
    const form = snap('/pay', [el('textbox', 'Zip', { form: 'f', value: '1' }), el('checkbox', 'I agree to the terms', { form: 'f' }), el('button', 'Continue', { form: 'f', submit: true })]);
    assert.deepEqual(names(guessNext({ steps: [open('/pay'), type('/pay', 'Zip', '1')], snap: form })), ['check I agree to the terms', 'click Continue']);
    const search = snap('/', [el('textbox', 'Search products', { value: 'lamp' })]);
    assert.deepEqual(guessNext({ steps: [open('/'), type('/', 'Search products', 'lamp')], snap: search }).map((g) => [g.kind, g.value]), [['press', 'Enter']]);
  });

  it('picks from a list that opened while typing', () => {
    const page = snap('/', [el('textbox', 'City', { value: 'ban' }), el('option', 'Mumbai'), el('option', 'Bangalore')]);
    assert.equal(names(guessNext({ steps: [open('/'), type('/', 'City', 'ban')], snap: page }))[0], 'click Bangalore');
  });

  it('never offers a risky or backwards button by itself', () => {
    for (const name of ['Place order', 'Pay now', 'Delete account', 'Log out', 'Cancel', 'Sign up']) {
      const page = snap('/pay', [el('textbox', 'Zip', { form: 'f', value: '1' }), el('button', name, { form: 'f', submit: true })]);
      assert.deepEqual(guessNext({ steps: [open('/pay'), type('/pay', 'Zip', '1')], snap: page }), [], name);
    }
  });

  it('answers an open message first, but not a warning', () => {
    const page = (text: string) => {
      const dialog = el('dialog', text, { key: 'main:1/dialog:1', volatile: 'dialog' });
      return snap('/', [el('textbox', 'Name', { form: 'f' }), el('textbox', 'Mail', { form: 'f' }), dialog, el('heading', text, { key: 'main:1/dialog:1/h2:1' }), el('button', 'OK', { key: 'main:1/dialog:1/button:1' })]);
    };
    assert.equal(names(guessNext({ steps: [open('/')], snap: page('Welcome') }))[0], 'click OK');
    assert.ok(!names(guessNext({ steps: [open('/')], snap: page('Delete this item?') })).includes('click OK'));
  });

  it('has no guess when the page has nothing to go on', () => {
    assert.deepEqual(guessNext({ steps: [open('/')], snap: snap('/', [el('link', 'About'), el('heading', 'Hi')]) }), []);
    assert.deepEqual(guessNext({ steps: [], snap: snap('/', [el('textbox', 'Name')]) }), []);
  });
});

describe('guessing the next step: from saved tests', () => {
  const home = () => snap('/home', [el('link', 'Cart'), el('button', 'Profile'), el('button', 'Orders'), el('button', 'Log out')]);
  const login = (user = 'asha') => [open(), type('/login', 'Username', user), type('/login', 'Password', '', { secret: true }), step('click', '/login', ref('button', 'Log in'), { suggestions: [urlCheck('/home')] })];

  it('offers what came next after the same steps, the most common first', () => {
    const model = learn([1, 2, 3].map((i) => ({ name: `t${i}`, steps: [...login(), click('/home', i < 3 ? 'Orders' : 'Profile')] })));
    const guesses = guessNext({ steps: login('other user'), snap: home(), model });
    assert.deepEqual(names(guesses).slice(0, 2), ['click Orders', 'click Profile']);
    assert.equal(guesses[0].reason, 'Came next in 2 of 3 saved tests');
  });

  it('fills in the usual text, but never a secret', () => {
    const { user, page } = loginPage();
    const model = learn([{ name: 'a', steps: login('asha') }, { name: 'b', steps: login('ravi') }, { name: 'c', steps: login('ravi') }]);
    const first = guessNext({ steps: [open()], snap: page, model })[0];
    assert.deepEqual([first.kind, first.el, first.value], ['fill', user, 'ravi']);
    user.value = 'ravi';
    const second = guessNext({ steps: [open(), type('/login', 'Username', 'ravi')], snap: page, model })[0];
    assert.deepEqual([second.el!.d.name, second.secret, second.value], ['Password', true, undefined]);
    // a secret typed earlier in this very test stays private too
    const own = guessNext({ steps: [...login().map((s) => (s.secret ? { ...s, value: 'hunter2' } : s)), ...login()].slice(0, -2), snap: page });
    assert.ok(!JSON.stringify(own.map(({ saved: _s, ...g }) => g)).includes('hunter2'));
  });

  it('flags a learned risky step and one that is behind a dialog', () => {
    const model = learn([{ name: 'a', steps: [...login(), click('/home', 'Log out')] }]);
    const guess = guessNext({ steps: login(), snap: home(), model }).find((g) => g.el?.d.name === 'Log out')!;
    assert.equal(guess.risky, true);
    const covered = home();
    covered.elements.push(el('dialog', 'News', { key: 'body:1/dialog:9', volatile: 'dialog' }) as SnapElement);
    const behind = guessNext({ steps: login(), snap: covered, model }).find((g) => g.el?.d.name === 'Log out');
    assert.ok(!behind || behind.score < guess.score / 3);
  });

  it('tells repeated buttons apart by the row they are in', () => {
    const row = (item: string) => el('button', 'Add to cart', {}, { repeat: { containerRole: 'listitem', containerTag: 'li', containerClasses: [], containerTestId: null, siblings: 3, anchorText: item, index: 0 } });
    const [lamp, bag] = [row('Lamp'), row('Bag')];
    const model = learn([{ name: 'a', steps: [open('/shop'), click('/shop', 'Add to cart', 'Bag')] }]);
    assert.equal(guessNext({ steps: [open('/shop')], snap: snap('/shop', [lamp, bag]), model })[0].el, bag);
  });

  it('offers a check that other tests use, by switching on the one already suggested', () => {
    const steps = (accepted: boolean) => [open('/shop'), { ...click('/shop', 'Next'), suggestions: [urlCheck('/two', accepted)] }];
    const current = steps(false);
    const guess = guessNext({ steps: current, snap: snap('/two', []), model: learn([{ name: 'a', steps: steps(true) }]) })[0];
    assert.equal(guess.assertion!.type, 'urlMatches');
    assert.deepEqual(guess.tick, { stepId: current[1].id, suggestionId: current[1].suggestions[0].id });
    // already on: nothing to add
    assert.deepEqual(guessNext({ steps: steps(true), snap: snap('/two', []), model: learn([{ name: 'a', steps: steps(true) }]) }), []);
  });

  it('falls back to what other tests do on this page, and skips what is done or disabled', () => {
    const model = learn([{ name: 'a', steps: [open('/home'), click('/home', 'Orders'), click('/home', 'Profile')] }]);
    const here = [open('/other'), step('click', '/other', ref('link', 'Home')), click('/home', 'Orders')];
    assert.equal(names(guessNext({ steps: here, snap: home(), model }))[0], 'click Profile');
    const page = home();
    page.elements.find((e) => e.d.name === 'Profile')!.d.disabled = true;
    assert.deepEqual(guessNext({ steps: here, snap: page, model }), []);
  });

  it('knows an element again whatever locator was chosen for it, and ignores numbers that change', () => {
    const t = ref('button', 'Order 482913');
    assert.equal(targetId(t), targetId(ref('button', 'Order 777123')));
    assert.equal(signature(click('/a', 'Save')), signature({ ...click('/b', 'Save'), target: { ...ref('button', 'Save'), code: 'page.locator("x")', kind: 'text' } }));
    assert.notEqual(signature(click('/a', 'Add', 'Lamp')), signature(click('/a', 'Add', 'Bag')));
  });

  it('learns from a real recording of the demo shop', () => {
    const file = path.join(__dirname, '../../examples/demo-shop/tests/recordings/standard-user-buys-a-backpack.recording.json');
    const { steps } = JSON.parse(fs.readFileSync(file, 'utf8')) as { steps: Step[] };
    const model = learn([{ name: 'shop', steps }]);
    // without the page there are no elements, but every action is still recognised as "came next"
    let hits = 0;
    for (let i = 1; i < steps.length; i++) {
      const guesses = guessNext({ steps: steps.slice(0, i), snap: { url: steps[i].page.url, title: '', elements: [], groups: [], focusedKey: null }, model });
      if (guesses.slice(0, 3).some((g) => g.saved === steps[i])) hits++;
    }
    assert.equal(hits, steps.length - 1);
  });
});
