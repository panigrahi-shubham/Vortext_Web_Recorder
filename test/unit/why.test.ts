import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { explain, plainTarget, readError, stepsUntil } from '../../src/framework/why';
import { plainUrl, type SiteProblem } from '../../src/framework/trace';

const problem = (p: Partial<SiteProblem>): SiteProblem => ({ kind: 'server', text: 'POST https://shop.test/pay answered 500', status: 500, own: true, near: true, ...p });
const MISSING = "Error: expect(locator).toBeVisible() failed\n\nLocator: getByText('Paid')\nExpected: visible\nTimeout: 1500ms\nError: element(s) not found";

describe('why it failed', () => {
  it('blames the website only for its own errors just before the failure', () => {
    assert.equal(explain(MISSING, [problem({})]).kind, 'server-error');
    assert.equal(explain(MISSING, [problem({})]).symptom, 'Text "Paid" was not on the page');
    assert.equal(explain(MISSING, [problem({ kind: 'script' })]).kind, 'page-error');
    assert.equal(explain(MISSING, [problem({ near: false })]).kind, 'not-found');
    assert.equal(explain(MISSING, [problem({ own: false })]).kind, 'not-found');
    assert.equal(explain(MISSING, [problem({ kind: 'request', status: 404 })]).kind, 'not-found');
    assert.equal(explain(MISSING, [problem({ kind: 'refused', status: 401 })]).kind, 'not-found');
    // a mistake in the test stays a mistake in the test
    assert.equal(explain("Error: locator.click: Error: strict mode violation: getByText('Pay') resolved to 2 elements", [problem({})]).kind, 'ambiguous');
  });

  it('does not take words shown on the page for its own errors', () => {
    const text = (received: string) => `Error: expect(locator).toHaveText(expected) failed\n\nLocator: getByRole('alert')\nExpected: "Saved"\nReceived: "${received}"\nTimeout: 100ms\n\nCall log:\n  - locator resolved to <p>x</p>`;
    for (const word of ['SyntaxError: Unexpected token', 'net::ERR_FAILED', "ENOENT: 'a.txt'"]) assert.equal(readError(text(word)).kind, 'different', word);
  });

  it('says so when it does not know', () => {
    assert.equal(readError('Error: something nobody has seen before').kind, 'unknown');
  });

  it('names elements the way a tester would', () => {
    assert.equal(plainTarget("getByRole('button', { name: 'Pay', exact: true })"), 'button "Pay"');
    assert.equal(plainTarget("locator('main').getByLabel('Card number')"), 'field "Card number"');
    assert.equal(plainTarget("getByRole('link', { name: /home/i }).first()"), 'link "/home/i"');
    assert.equal(plainTarget("locator('#total')"), "locator('#total')");
  });

  it('lists the steps of the failing test only', () => {
    const source = "test('a', async () => {\n  // 1. Open /\n  await x();\n});\ntest('b', async () => {\n  // 1. Open /b\n  // note: slow\n  // 2-3. Fill the form\n  await y();\n  // 4. Click\n});";
    assert.deepEqual(stepsUntil(source, 9), ['1. Open /b', '2-3. Fill the form']);
  });

  it('drops the parts of an address that can hold secrets', () => {
    assert.equal(plainUrl('https://me:pw@shop.test/pay?token=abc#x'), 'https://shop.test/pay');
  });
});

it('the code around the failure does not change the cause', () => {
  const raw = `Error: expect(locator).toHaveText(expected) failed

Locator:  getByTestId('cart-badge')
Expected: "2"
Received: "1"
Timeout:  10000ms

  26 |   await expect(inventory.addToCart).toBeVisible(); // pre-assertion
  27 |   await inventory.addToCart.click();
> 28 |   await expect(page.getByTestId('cart-badge')).toHaveText('2');
     |                                                ^
  29 |   await expect(page.getByText('a')).not.toBeVisible();
    at /x/a.spec.ts:28:48`;
  const c = readError(raw);
  assert.deepEqual([c.kind, c.expected, c.actual], ['different', '"2"', '"1"']);
});
