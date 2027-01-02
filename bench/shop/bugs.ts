// The 20 faults of the benchmark. They are put into the pages of the demo shop while the local server sends them;
// the files of the shop are never changed. Each one breaks a rule of the shop or the words on its own pages.
export type BugKind = 'validation' | 'calculation' | 'layout' | 'order' | 'loading' | 'blank' | 'crash' | 'state' | 'security' | 'images';
export interface Edit { file: string; find: string; put: string }
export interface Bug { id: string; kind: BugKind; what: string; edits: Edit[] }

const APP = '/app.js', CART = '/cart.html', CHECKOUT = '/checkout.html', ITEM = '/item.html', HELP = '/help.html', ACCOUNT = '/account.html';
export const BUGS: Bug[] = [
  { id: 'any-password', kind: 'validation', what: 'The login takes any password', edits: [{ file: '/index.html', find: "p === 'secret_sauce'", put: 'p.length > 0' }] },
  { id: 'sort-reversed', kind: 'order', what: '"Price (low to high)" starts with the highest price', edits: [{ file: APP, find: 'return a.price - b.price;', put: 'return b.price - a.price;' }] },
  { id: 'stays-in-cart', kind: 'state', what: '"Remove" in the product list leaves the product in the cart', edits: [{ file: APP, find: 'else { c.splice(i, 1); toast(', put: 'else { toast(' }] },
  { id: 'total-too-low', kind: 'calculation', what: 'The total leaves out the last product', edits: [{ file: APP, find: 'var total = c.reduce(', put: 'var total = c.slice(0, Math.max(1, c.length - 1)).reduce(' }] },
  { id: 'removes-the-first', kind: 'state', what: '"Remove" in the cart always removes the first product', edits: [{ file: APP, find: 'cc.splice(cc.indexOf(id), 1);', put: 'cc.splice(0, 1);' }] },
  { id: 'cart-after-order', kind: 'state', what: 'The cart is still full after the order', edits: [{ file: CHECKOUT, find: '      shop.saveCart([]);\n', put: '' }] },
  { id: 'endless-loading', kind: 'loading', what: '"Show orders" loads forever', edits: [{ file: ACCOUNT, find: `onclick="document.getElementById('orders').hidden=false"`, put: `onclick="document.getElementById('hello').insertAdjacentHTML('afterend','<p role=&quot;progressbar&quot; aria-label=&quot;Loading orders&quot;>Loading...</p>')"` }] },
  { id: 'blank-page', kind: 'blank', what: 'The page of the Red Hoodie is empty', edits: [{ file: ITEM, find: "  document.getElementById('item-title').textContent", put: "  if (id === 3) document.body.textContent = '';\n  else document.getElementById('item-title').textContent" }] },
  { id: 'support-crash', kind: 'crash', what: '"Contact support" ends in an error and does nothing', edits: [{ file: HELP, find: "document.getElementById('msg').hidden=false", put: "document.getElementById('message').hidden=false" }] },
  { id: 'link-overlap', kind: 'layout', what: '"Continue Shopping" and "Checkout" lie on top of each other in the cart', edits: [{ file: CART, find: '<a href="inventory.html">Continue', put: '<a style="position:relative;left:110px" href="inventory.html">Continue' }] },
  { id: 'text-cut-off', kind: 'layout', what: 'The product descriptions are cut off', edits: [{ file: APP, find: '<p class="item-desc">', put: '<p class="item-desc" style="white-space:nowrap;overflow:hidden;width:120px">' }] },
  { id: 'crooked-button', kind: 'layout', what: 'One "Add to cart" button stands lower than the others', edits: [{ file: APP, find: `'" type="button">' + (inCart`, put: `'" type="button"' + (p.id === 1 ? ' style="position:relative;top:9px"' : '') + '>' + (inCart` }] },
  { id: 'picture-missing', kind: 'images', what: 'The picture of the Fleece Jacket does not load', edits: [{ file: APP, find: `src="pictures/' + p.id`, put: `src="pictures/' + (p.id === 5 ? 'jacket' : p.id)` }] },
  { id: 'link-covered', kind: 'layout', what: 'A notice covers "Back to products"', edits: [{ file: ITEM, find: '<main>', put: '<div style="position:fixed;top:0;left:0;right:0;height:56px;background:#ffe9a8">Free delivery this week</div>\n<main>' }] },
  { id: 'page-jumps', kind: 'layout', what: 'A notice pushes the help page down after it was already shown', edits: [{ file: HELP, find: '<body><main>', put: `<body><script>setTimeout(function () { document.body.insertAdjacentHTML('afterbegin', '<div style="height:120px;background:#dfe7ff">Our support team is there on holidays too</div>'); }, 1200);</script><main>` }] },
  { id: 'other-price', kind: 'calculation', what: 'The page of the Fleece Jacket shows another price than the list', edits: [{ file: ITEM, find: 'shop.money(p.price)', put: 'shop.money(p.price + (p.id === 5 ? 10 : 0))' }] },
  { id: 'cart-forgotten', kind: 'state', what: 'The cart is empty when the shop is opened again', edits: [{ file: APP, find: "localStorage.getItem('cart')", put: "sessionStorage.getItem('cart')" }, { file: APP, find: "localStorage.setItem('cart',", put: "sessionStorage.setItem('cart'," }] },
  { id: 'open-account', kind: 'security', what: 'The account page opens without a sign-in', edits: [{ file: ACCOUNT, find: "if (!localStorage.getItem('user')) location.replace('index.html');", put: '' }] },
  { id: 'fields-swapped', kind: 'order', what: '"Last Name" comes before "First Name"', edits: [{ file: CHECKOUT, find: '    <label for="first">First Name</label><input id="first" name="firstName">\n    <label for="last">Last Name</label><input id="last" name="lastName">\n', put: '    <label for="last">Last Name</label><input id="last" name="lastName">\n    <label for="first">First Name</label><input id="first" name="firstName">\n' }] },
  { id: 'too-wide', kind: 'layout', what: 'The cart does not fit on a phone', edits: [{ file: CART, find: '<table>', put: '<table style="min-width:640px">' }] },
];

/** Puts the faults into one file of the shop. Throws when a place is not there exactly once. */
export function plant(file: string, body: string, bugs: Bug[] = BUGS): string {
  let out = body.replaceAll('\r\n', '\n');
  for (const b of bugs) for (const e of b.edits) {
    if (e.file !== file) continue;
    const parts = out.split(e.find);
    if (parts.length !== 2) throw new Error(`${b.id}: the place in ${e.file} was found ${parts.length - 1} times instead of once. The demo shop has changed.`);
    out = parts.join(e.put);
  }
  return out;
}
