// What the benchmark checks. Every expected result names its source: a rule, or the words of the shop itself.
// A case returns what is wrong. It does not know which fault was planted, and it is the same for both builds.
import type { Tester } from './tester';

/** Business rules of the demo shop. They go into Vortex's memory first. */
export const RULES = {
  total: 'The total of the cart is the sum of the prices of all its products',
  remove: 'Remove takes exactly this product out of the cart',
  count: 'The number at the cart is the number of products in it',
  order: 'The cart is empty after an order',
  keep: 'The cart is kept when the shop is closed and opened again',
  login: 'Only the right password signs in',
  account: 'The account needs a sign-in',
  price: 'A product has the same price on every page',
} as const;

export interface Case {
  id: string; title: string; source: string; device?: 'desktop' | 'tablet' | 'phone'; page: string;
  /** The planted fault this case can find. Without it, the case must find nothing in both builds. */
  bug?: string;
  /** A finding counts for the fault only when it says this. */
  shows?: RegExp;
  run(t: Tester, build: 'clean' | 'buggy', other: string): Promise<string[]>;
}
const unless = (ok: boolean, finding: string) => (ok ? [] : [finding]);
const PRICE = / text "\$([\d.]+)"/;
const rows = (t: Tester) => t.all(/ text "((?:Trail|Bike|Bolt|Fleece|Baby|Red)[^"]*)"/);
const fill = async (t: Tester) => { await t.type('First Name', 'Asha'); await t.type('Last Name', 'Rao'); await t.type('Postal Code', '500001'); };

export const CASES: Case[] = [
  { id: 'right-password', page: '/', title: 'Sign in with the right password', source: RULES.login, async run(t) { await t.signIn(); return unless(t.says('"Products"'), 'the products do not open'); } },
  { id: 'wrong-password', page: '/', bug: 'any-password', title: 'Sign in with a wrong password', source: RULES.login, async run(t) {
    process.env.TEST_WRONG_PASSWORD = 'not-the-password';
    await t.type('Username', 'standard_user', 'placeholder');
    await t.act('type', { locator: { by: 'placeholder', value: 'Password' }, secret_name: 'TEST_WRONG_PASSWORD' });
    await t.button('Login');
    return unless(!t.says('"Products"') && t.says('do not match'), 'a wrong password opens the shop');
  } },
  { id: 'empty-login', page: '/', title: 'Sign in with empty fields', source: RULES.login, async run(t) { await t.button('Login'); return unless(t.says('do not match'), 'no message'); } },
  { id: 'cheapest-first', page: '/inventory.html', bug: 'sort-reversed', title: 'Sort by "Price (low to high)"', source: 'the words of the option', async run(t) {
    await t.act('select', { locator: { by: 'role', role: 'combobox', name: 'Sort products' }, option: 'Price (low to high)' });
    const p = t.all(PRICE).map(Number);
    return unless(p.length === 6 && p.every((v, i) => !i || v >= p[i - 1]), `the prices are ${p.join(', ')}`);
  } },
  { id: 'by-name', page: '/inventory.html', title: 'The products are sorted by name', source: 'the words of the option', async run(t) { const n = t.all(/ heading "([^"]+)"/).slice(1); return unless(n.length === 6 && [...n].sort().join() === n.join(), `the names are ${n.join(', ')}`); } },
  { id: 'two-in-cart', page: '/inventory.html', title: 'Add two products', source: RULES.count, async run(t) { await t.inRow('card', 'Add to cart', { product: 'Bike Light' }); await t.inRow('card', 'Add to cart', { product: 'Red Hoodie' }); return unless(t.texts.some((x) => /cart-badge.*"2"|"2".*cart-badge/.test(x)), 'the number at the cart is not 2'); } },
  { id: 'take-back', page: '/inventory.html', bug: 'stays-in-cart', title: 'Add a product and remove it in the list', source: RULES.remove, async run(t) {
    await t.inRow('card', 'Add to cart', { product: 'Bike Light' });
    await t.inRow('card', 'Remove', { product: 'Bike Light' });
    await t.go('/cart.html');
    return unless(t.says('Your cart is empty.'), `the cart holds ${rows(t).join(', ')}`);
  } },
  { id: 'total', page: '/inventory.html', bug: 'total-too-low', title: 'The total of two products', source: RULES.total, async run(t) {
    await t.inRow('card', 'Add to cart', { product: 'Bike Light' }); await t.inRow('card', 'Add to cart', { product: 'Baby Onesie' });
    await t.go('/cart.html');
    const total = t.all(/"Total: \$([\d.]+)"/)[0];
    return unless(total === '17.98', `the total is $${total}, not $17.98`);
  } },
  { id: 'remove-second', page: '/inventory.html', bug: 'removes-the-first', title: 'Remove the second product in the cart', source: RULES.remove, async run(t) {
    await t.inRow('card', 'Add to cart', { product: 'Bike Light' }); await t.inRow('card', 'Add to cart', { product: 'Baby Onesie' });
    await t.go('/cart.html');
    await t.inRow('table', 'Remove', { product: 'Baby Onesie' });
    return unless(rows(t).join() === 'Bike Light', `the cart holds ${rows(t).join(', ') || 'nothing'}, not Bike Light`);
  } },
  { id: 'order', page: '/inventory.html', bug: 'cart-after-order', title: 'Order, and look into the cart', source: RULES.order, async run(t) {
    await t.inRow('card', 'Add to cart', { product: 'Bike Light' });
    await t.go('/checkout.html');
    await fill(t);
    await t.button('Continue');
    const done = await t.button('Place order', { expect: { text: 'Thank you for your order!' } });
    await t.go('/cart.html');
    return [...unless(done.own.expected_seen === true, 'no thank you after the order'), ...unless(t.says('Your cart is empty.'), `the cart holds ${rows(t).join(', ')}`)];
  } },
  { id: 'cancel-order', page: '/checkout.html', title: 'Cancel the order in the last question', source: 'the word on the button', async run(t) { await fill(t); await t.button('Continue'); const a = await t.button('Cancel'); return unless(!t.says('Place the order now?') && !a.text.includes('Thank you'), 'the question stays'); } },
  { id: 'orders', page: '/', bug: 'endless-loading', shows: /LOADING/, title: 'Show my orders', source: 'the words on the button', async run(t) {
    await t.signIn(); await t.go('/account.html');
    const from = t.reported.length;
    await t.button('Show orders');
    return [...t.reported.slice(from), ...unless(t.says('Order 1'), 'no order is shown')];
  } },
  { id: 'hoodie', page: '/inventory.html', bug: 'blank-page', shows: /BLANK/, title: 'Open the Red Hoodie', source: 'every product has a page', async run(t) { const from = t.reported.length; await t.link('Red Hoodie'); return [...t.reported.slice(from), ...unless(t.says('"Red Hoodie"'), 'the product is not shown')]; } },
  { id: 'support', page: '/help.html', bug: 'support-crash', shows: /script/, title: 'Contact support', source: 'the words on the button', async run(t) {
    await new Promise((r) => setTimeout(r, 1300));
    await t.button('Contact support');
    const logs = (await t.tool('get_logs')).data.errors as { kind: string; what: string }[];
    return [...logs.map((e) => `${e.kind}: ${e.what}`), ...unless(t.says('will reply soon'), 'no answer')];
  } },
  { id: 'cart-looks', page: '/cart.html', bug: 'link-overlap', shows: /overlap.*Continue Shopping/, title: 'The cart looks right', source: 'no control covers another one', run: (t) => t.check([{ by: 'name', value: 'Checkout' }]) },
  { id: 'list-texts', page: '/inventory.html', bug: 'text-cut-off', shows: /cut_off/, title: 'The product list shows all words', source: 'every text can be read', run: (t) => t.check() },
  { id: 'list-lines', page: '/inventory.html', bug: 'crooked-button', shows: /misaligned.*(?:Add to cart)/, title: 'The buttons of the product list stand in line', source: 'the other buttons', run: (t) => t.check() },
  { id: 'list-pictures', page: '/inventory.html', bug: 'picture-missing', shows: /broken_image.*Fleece/, title: 'The product list shows all pictures', source: 'every picture loads', run: (t) => t.check() },
  { id: 'item-looks', page: '/item.html?id=0', bug: 'link-covered', shows: /(?:covered|overlap).*Back to products/, title: 'The product page looks right', source: 'every link can be clicked', run: (t) => t.check() },
  { id: 'help-stands', page: '/help.html', bug: 'page-jumps', shows: /JUMPED/, title: 'The help page stands still', source: 'nothing moves without a click', async run(t) { const from = t.reported.length; await t.go('/help.html'); await new Promise((r) => setTimeout(r, 1000)); await t.tool('get_screen', { picture: false }); return t.reported.slice(from); } },
  { id: 'same-price', page: '/inventory.html', bug: 'other-price', title: 'The price of the Fleece Jacket in the list and on its page', source: RULES.price, async run(t) {
    const i = t.texts.findIndex((x) => x.includes('heading "Fleece Jacket"')), list = t.texts.slice(i).flatMap((x) => PRICE.exec(x)?.[1] ?? [])[0];
    await t.link('Fleece Jacket');
    const page = t.all(PRICE)[0];
    return unless(list === page, `$${list} in the list, $${page} on its page`);
  } },
  { id: 'open-again', page: '/inventory.html', bug: 'cart-forgotten', title: 'Close the tab and open the shop again', source: RULES.keep, async run(t) {
    await t.inRow('card', 'Add to cart', { product: 'Trail Backpack' });
    await t.tool('set_condition', { condition: 'tab_closed' });
    await t.tool('set_condition', { condition: 'normal', picture: false });
    await t.go('/cart.html');
    return unless(rows(t).includes('Trail Backpack'), 'the cart is empty');
  } },
  { id: 'account-closed', page: '/', bug: 'open-account', title: 'Open the account without a sign-in', source: RULES.account, async run(t) { await t.go('/account.html'); return unless(!t.says('My account'), 'the account opens without a sign-in'); } },
  { id: 'checkout-same', page: '/checkout.html', bug: 'fields-swapped', shows: /order.*(?:First|Last) Name/, title: 'The checkout page, old and new build', source: 'the old build', async run(t, build, other) {
    if (build === 'clean') { await t.tool('compare_screens', { save_as: 'checkout' }); return []; }
    return ((await t.tool('compare_screens', { with: 'checkout', with_site: other })).data.differences as { kind: string; what: string }[]).map((d) => `${d.kind}: ${d.what}`);
  } },
  { id: 'help-same', page: '/account.html', title: 'The login page, old and new build', source: 'the old build', async run(t, build, other) {
    await t.go('/');
    if (build === 'clean') { await t.tool('compare_screens', { save_as: 'login' }); return []; }
    return ((await t.tool('compare_screens', { with: 'login', with_site: other })).data.differences as { kind: string; what: string }[]).map((d) => `${d.kind}: ${d.what}`);
  } },
  { id: 'cart-on-phone', page: '/cart.html', device: 'phone', bug: 'too-wide', shows: /wider than the window/, title: 'The cart on a phone', source: 'nothing goes past the edge', run: (t) => t.check() },
  { id: 'dark', page: '/inventory.html', title: 'The product list with dark colours', source: 'nothing changes that is not meant to', async run(t) { await t.tool('set_condition', { condition: 'dark_mode', picture: false }); return unless(t.all(PRICE).length === 6, 'prices are missing'); } },
];

/** Pages of the original shop that are looked at in every window size. Whatever is reported there is a false alarm or a real fault. */
export const SWEEP = ['/', '/inventory.html', '/cart.html', '/checkout.html', '/item.html?id=4', '/help.html', '/widgets.html', '/spa', '/upload.html'];
export const KNOWN: { shows: RegExp; what: string }[] = [
  { shows: /misaligned.*"Add to cart" stands \d+ pixels too far left/, what: 'in a tablet window the "Add to cart" buttons of one column do not stand in line' },
];

/** Tests that Vortex writes and verifies: they must be VERIFIED on the original shop and say POSSIBLE APP BUG on the other. */
const button = (name: string) => ({ by: 'role', role: 'button', name }), add = (product: string) => ({ do: 'click', element: { by: 'row', role: 'listitem', row_text: product, inside: button('Add to cart') } });
const open = (page: string) => ({ do: 'open_page', url: page });
export const PROOFS = [
  { name: 'total of two products', bug: 'total-too-low', rule: 'total', steps: [open('/inventory.html'), add('Bike Light'), { do: 'wait_for', element: { by: 'text', value: 'Added Bike Light to your cart' } }, add('Baby Onesie'), { do: 'wait_for', element: { by: 'text', value: 'Added Baby Onesie to your cart' } }, open('/cart.html')], check: { kind: 'text', element: { by: 'css', value: '#total' }, expected: 'Total: $17.98' } },
  { name: 'price of the jacket', bug: 'other-price', rule: 'price', steps: [open('/inventory.html'), { do: 'click', element: { by: 'role', role: 'link', name: 'Fleece Jacket' } }], check: { kind: 'text', element: { by: 'css', value: '#item-price' }, expected: '$49.99' } },
  { name: 'wrong password', bug: 'any-password', rule: 'login', steps: [open('/'), { do: 'type', element: { by: 'placeholder', value: 'Username' }, text: 'standard_user' }, { do: 'type', element: { by: 'placeholder', value: 'Password' }, text: 'wrong' }, { do: 'click', element: button('Login') }], check: { kind: 'contains', element: { by: 'role', role: 'alert' }, expected: 'do not match' } },
  { name: 'cheapest first', bug: 'sort-reversed', rule: 'price', steps: [open('/inventory.html'), { do: 'select', element: { by: 'role', role: 'combobox', name: 'Sort products' }, option: 'Price (low to high)' }], check: { kind: 'contains', element: { by: 'role', role: 'listitem', position: 0 }, expected: '$7.99' } },
] as const;
