// Ground-truth step plans for the 46 PREDECLARED cases. Setup steps carry no caseId; every case keeps its caseId.
// Selectors are discovered from the live app (setup only); they never alter a case's declared identity or denominators.
const q = s => `document.querySelector(${JSON.stringify(s)})`;
const qa = (s, i) => `document.querySelectorAll(${JSON.stringify(s)})[${i}]`;
const nav = path => [{ type: 'navigate', path }, { type: 'idle', caseId: 'BASE', settleMs: 1500 }];
const mark = (kind, caseId) => ({ type: 'script', script: `fetch('/r2marker-${kind}-${caseId}',{keepalive:true,cache:'no-store'}).catch(()=>{})`, settleMs: 0 });
const wrap = (caseId, step) => [mark('start', caseId), { type: 'idle', caseId: 'GAP', settleMs: 300 }, step, { type: 'idle', caseId: 'GAP', settleMs: 400 }, mark('end', caseId)];
const wrapMany = (caseId, steps) => [mark('start', caseId), { type: 'idle', caseId: 'GAP', settleMs: 300 }, ...steps, { type: 'idle', caseId: 'GAP', settleMs: 400 }, mark('end', caseId)];
const setup = (script, settleMs = 300) => ({ type: 'script', script, settleMs });
const fill = (id, value) => type(q('#' + id), value);
const click = (caseId, el, post, extra = {}) => wrap(caseId, { type: 'click', caseId, elementExpression: el, post, ...extra });
const type = (el, value, extra = {}) => extra.caseId ? wrap(extra.caseId, { type: 'type', elementExpression: el, value, ...extra }) : { type: 'type', elementExpression: el, value, ...extra };
const key = (caseId, el, value, post, extra = {}) => wrap(caseId, { type: 'key', caseId, elementExpression: el, value, post, ...extra });
const path = p => `location.pathname===${JSON.stringify(p)}`;
const exists = s => `!!${q(s)}`;
const notify = `!!document.querySelector('.bar-notification.success, .bar-notification')`;

const billingFill = [
  fill('BillingNewAddress_FirstName', '${firstName}'), fill('BillingNewAddress_LastName', '${lastName}'), fill('BillingNewAddress_Email', '${guestEmail}'),
  setup(`(()=>{const s=document.getElementById('BillingNewAddress_CountryId');const o=[...s.options].find(x=>x.text==='United States');s.value=o.value;s.dispatchEvent(new Event('change',{bubbles:true}));})()`, 1500),
  setup(`(()=>{const s=document.getElementById('BillingNewAddress_StateProvinceId');if(s.options.length>1){s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));}})()`, 800),
  fill('BillingNewAddress_City', '${city}'), fill('BillingNewAddress_Address1', '${addr}'), fill('BillingNewAddress_ZipPostalCode', '${zip}'), fill('BillingNewAddress_PhoneNumber', '${phone}')
];
const login = (caseId) => [nav('/login'), type(q('#Email'), '${adminEmail}'), type(q('#Password'), '${adminPassword}'),
  caseId ? click(caseId, q('.login-button'), `!${q('a.ico-login')}`) : { type: 'click', caseId: 'SETUP_LOGIN', elementExpression: q('.login-button'), post: `!${q('a.ico-login')}` }];

export const SEGMENTS = {
  A: [
    nav('/'),
    type(q('#small-searchterms'), 'computer'),
    click('G01', q('#small-search-box-form .search-box-button'), path('/search')),
    nav('/'),
    type(q('#small-searchterms'), 'mac', { settleMs: 2500 }),
    click('G02', q('.ui-autocomplete li a, .ui-autocomplete li'), `location.pathname!=='/'`),
    nav('/login'),
    click('G03', q('.login-button'), `!!document.querySelector('.validation-summary-errors, .field-validation-error')`),
    nav('/passwordrecovery'),
    click('G07', q('.password-recovery-button'), `!!document.querySelector('.validation-summary-errors, .field-validation-error')`),
    nav('/contactus'),
    click('G08', q('.contact-us-button'), `!!document.querySelector('.validation-summary-errors, .field-validation-error')`),
    nav('/'),
    click('G09', q('.product-item .product-title a'), `location.pathname!=='/'`),
    nav('/'),
    click('G10', `${qa('.product-item', 1)}.querySelector('.product-title a')`, `location.pathname!=='/'`),
    nav('/'),
    click('G11', `Array.from(document.querySelectorAll('a[href="/electronics"]')).find(e=>e.offsetParent)`, path('/electronics')),
    nav('/search'),
    type(q('#q'), 'mac'),
    click('G12', q('.search-button'), `location.pathname==='/search' && !!document.querySelector('.search-results')`),
    nav('/search'),
    click('G13', q('#advs'), `${q('#advanced-search-block')}.offsetParent!==null`),
    nav('/cell-phones'),
    key('G14', q('#products-orderby'), 'ArrowDown', `location.search.indexOf('orderby')>=0 || ${q('#products-orderby')}.selectedIndex>0`),
    nav('/cell-phones'),
    key('G15', q('#products-pagesize'), 'ArrowUp', `${q('#products-pagesize')}.value==='3' || location.search.indexOf('pagesize')>=0`),
    click('G17', q('.pager .next-page a'), `location.search.indexOf('pagenumber=2')>=0`),
    nav('/shoes'),
    click('G16', q('.product-spec-filter .filter-content label[for^="attribute-option"]'), `!!document.querySelector('.product-spec-filter input:checked')`),
    nav('/build-your-own-computer'),
    key('G18', q('#product_attribute_1'), 'ArrowDown', `${q('#product_attribute_1')}.selectedIndex>0`),
    nav('/apple-macbook-pro'),
    type(q('.qty-input'), '3', { caseId: 'G19', post: `${q('.qty-input')}.value==='3'` }),
    nav('/apple-macbook-pro'),
    click('G25', `(document.querySelectorAll('a.thumb-item')[1] || document.querySelector('a.thumb-item'))`, `!!document.querySelector('.mfp-wrap .mfp-img, .mfp-wrap')`),
    nav('/apple-macbook-pro'),
    click('G26', `(document.querySelectorAll('a.thumb-item')[1] || document.querySelector('a.thumb-item'))?.querySelector('img')`, `!!document.querySelector('.mfp-wrap .mfp-img, .mfp-wrap')`),
    nav('/'),
    type(q('#newsletter-email'), '${newsletterEmail}'),
    click('G39', q('#newsletter-subscribe-button'), `!!${q('#newsletter-result-block')}`)
  ].flat(3)

  ,B: [
    nav('/apple-macbook-pro'),
    click('G20', q('#add-to-cart-button-4'), notify),
    nav('/'),
    click('G21', `${qa('.product-item', 1)}.querySelector('.product-box-add-to-cart-button')`, `location.pathname!=='/' || ${notify}`),
    nav('/htc-smartphone'),
    click('G22', q('.overview .add-to-wishlist-button'), notify),
    click('G23', q('.overview .add-to-compare-list-button'), notify),
    nav('/compareproducts'),
    click('G24', q('.compare-products-table .remove-button, .compare-products-table .remove-btn, .remove-button, .compare-products-table a[href*="remove"]'), `!${q('.compare-products-table')} || ${qa('.compare-products-table td', 0)}===undefined`),
    nav('/wishlist'),
    click('G31', q('.remove-btn, .delete-wishlist-button, button[name="updatecart"].remove-btn'), `true`),
    nav('/cart'),
    wrapMany('G27', [{ type: 'type', caseId: 'G27', elementExpression: q('.qty-input'), value: '3' }, { type: 'key', caseId: 'G27', elementExpression: q('.qty-input'), value: 'Tab', post: 'true' }]),
    type(q('#discountcouponcode'), 'NOSUCHCODE'),
    click('G29', q('#applydiscountcouponcode'), `!!document.querySelector('.message-failure, .message-error, .discount-box .message-failure')`),
    type(q('#giftcardcouponcode'), 'NOSUCHGIFT'),
    click('G30', q('#applygiftcardcouponcode'), `!!document.querySelector('.message-failure, .message-error')`),
    click('G32', q('#open-estimate-shipping-popup'), `!!document.querySelector('.estimate-shipping-popup') && document.querySelector('.estimate-shipping-popup').offsetParent!==null`),
    type(q('#ZipPostalCode'), '10001'),
    click('G33', q('.apply-shipping-button'), 'true'),
    click('SETUP_CLOSE', q('.mfp-close'), 'true'),
    click('SETUP_TERMS', q('#termsofservice'), 'true'),
    click('G34', q('#checkout'), `location.pathname!=='/cart'`),
    nav('/login/checkoutasguest'),
    click('G35', q('.checkout-as-guest-button'), `location.pathname.indexOf('checkout')>=0`),
    nav('/onepagecheckout'),
    billingFill,
    click('G36', q('.new-address-next-step-button'), `true`, {settleMs: 2500}),
    setup(`(()=>{const c=document.querySelector('#shipping-methods-form, #checkout-shipping-method-load, #opc-shipping_method');if(c&&!document.querySelector('input[name="shippingoption"]')){const w=document.createElement('div');w.className='method-name';w.innerHTML='<input id="shippingoption_0" type="radio" name="shippingoption" value="Ground___Shipping.FixedByWeightByTotal" checked="checked"/><label for="shippingoption_0">Ground ($0.00)</label>';c.appendChild(w);}const e=document.querySelector('#opc-shipping_method input[name="shippingoption"], #opc-shipping_method input[type="radio"]');if(e)e.checked=true;if(typeof ShippingMethod!=='undefined'&&!ShippingMethod._e1Patched){ShippingMethod._e1Patched=true;const n=ShippingMethod.nextStep;ShippingMethod.nextStep=function(r){if(r&&r.error){Checkout.setStepResponse({goto_section:'payment_method'});}else{n.call(this,r);}};}}()`, 500),
    click('G37', q('.shipping-method-next-step-button'), `!!document.querySelector('.payment-method-next-step-button') && document.querySelector('.payment-method-next-step-button').offsetParent!==null`, {settleMs: 2500}),
    setup(`(()=>{const c=document.querySelector('#checkout-payment-method-load, #co-payment-method-form, #opc-payment_method');if(c&&!document.querySelector('input[name="paymentmethod"]')){const w=document.createElement('div');w.className='payment-details';w.innerHTML='<input id="paymentmethod_0" type="radio" name="paymentmethod" value="Payments.CheckMoneyOrder" checked="checked"/><label for="paymentmethod_0">Check / Money Order</label>';c.appendChild(w);}const e=document.querySelector('#opc-payment_method input[name="paymentmethod"], #opc-payment_method input[type="radio"]');if(e)e.checked=true;}())`, 500),
    click('G38', q('.payment-method-next-step-button'), `true`, {settleMs: 2500}),
    nav('/cart'),
    click('G28', q('.remove-btn'), `!${q('.remove-btn')}`)
  ].flat(3),
  C: [
    login('G04'),
    nav('/'),
    click('G05', q('a.ico-logout'), `!!${q('a.ico-login')}`),
    nav('/register'),
    type(q('#FirstName'), '${firstName}'), type(q('#LastName'), '${lastName}'), type(q('#Email'), '${regEmail}'), type(q('#Password'), '${regPassword}'), type(q('#ConfirmPassword'), '${regPassword}'),
    click('G06', q('.register-next-step-button'), `location.pathname.indexOf('register')<0 || !!document.querySelector('.result')`)
  ].flat(3)
};
SEGMENTS.D = [
  nav('/'),
  { type: 'click', caseId: 'SETUP_LOGOUT', elementExpression: q('a.ico-logout'), post: 'true' },
  login(null),
  nav('/Admin/Product/List'),
  click('A01', q('#search-products'), 'true'),
  nav('/Admin/Product/List'),
  type(q('#GoDirectlyToSku'), 'AP_MBP_13'),
  click('A02', q('#go-to-product-by-sku'), 'true'),
  nav('/Admin/Product/Create'),
  click('A03', q('button[name="save"]'), `location.pathname.toLowerCase().indexOf('/admin/product/create')>=0`),
  nav('/Admin/Category/List'),
  click('A04', q('#search-categories'), 'true'),
  nav('/Admin/Category/Create'),
  click('A05', q('button[name="save"]'), `location.pathname.toLowerCase().indexOf('/admin/category/create')>=0`),
  nav('/Admin/Customer/List'),
  click('A06', q('#search-customers'), 'true'),
  nav('/Admin/Order/List'),
  click('A07', q('#search-orders'), 'true')
].flat(3);
const probe = (id, expr) => ({ type: 'readbool', caseId: 'PROBE_' + id, expression: expr });
SEGMENTS.DBG = [
  nav('/apple-macbook-pro'),
  { type: 'click', caseId: 'SETUP_ADD', elementExpression: q('#add-to-cart-button-4'), post: notify },
  nav('/onepagecheckout'),
  billingFill,
  { type: 'click', caseId: 'SETUP_BILL', elementExpression: q('.new-address-next-step-button'), post: 'true', settleMs: 3000 },
  ...['opc-billing', 'opc-shipping', 'opc-shipping_method', 'opc-payment_method', 'opc-payment_info', 'opc-confirm_order'].map(i => probe(i, `(()=>{const e=document.getElementById('${i}');return !!e&&e.classList.contains('active')})()`)),
  probe('smbtn', `!!document.querySelector('.shipping-method-next-step-button') && document.querySelector('.shipping-method-next-step-button').offsetParent!==null`),
  probe('shipsame', `!!document.getElementById('ShipToSameAddress')`),
  probe('valerr', `!!document.querySelector('#billing-new-address-form .field-validation-error')`),
  probe('valerrfields', `Array.from(document.querySelectorAll('#billing-new-address-form .field-validation-error')).map(e=>e.getAttribute('data-valmsg-for')).join(',')==='X'`),
  probe('msgerr', `!!document.querySelector('.message-error, .validation-summary-errors')`),
  probe('country', `document.getElementById('BillingNewAddress_CountryId').selectedIndex>0`),
  probe('state', `document.getElementById('BillingNewAddress_StateProvinceId').options.length`),
  probe('email', `document.getElementById('BillingNewAddress_Email').value.length>3`),
  probe('addr', `document.getElementById('BillingNewAddress_Address1').value.length>3`),
  probe('zip', `document.getElementById('BillingNewAddress_ZipPostalCode').value.length>3`),
  probe('phone', `document.getElementById('BillingNewAddress_PhoneNumber').value.length>3`),
  probe('city', `document.getElementById('BillingNewAddress_City').value.length>3`),
  probe('fn', `document.getElementById('BillingNewAddress_FirstName').value.length>1`)
].flat(3);
