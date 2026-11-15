// Gozlem modu TEST / DEMO fikstürleri. Proje sabitleri (ObserveBank, eShopOnWeb, tiklama listeleri, sqlite yolu vb.)
// URUN KODUNDA DEGIL, yalniz burada yasar. Urun launcher'i bu bilgileri `--clicks`, `--app-args`, `--env` ile alir.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const OBSERVE_BANK_CLICKS = [
  { selector: '#btn-balance', interaction: 'click' },
  { selector: '#btn-transfer', interaction: 'click' },
  { selector: '#form-statement', interaction: 'submit' },
  { selector: '#btn-audit', interaction: 'click' }
];

export function writeObserveBankClicks(dir, clicks = OBSERVE_BANK_CLICKS) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'observe-bank-clicks.json');
  writeFileSync(file, JSON.stringify(clicks, null, 2) + '\n');
  return file;
}

/** Test uygulamasi (ObserveBank) icin hedef bagimli uygulama argumanlari. */
export function observeBankApiArgs(sqliteFile) {
  return [`--BankDb:SqlitePath=${sqliteFile}`];
}

export function observeBankWebArgs(apiUrl) {
  return [`--BankApi:BaseUrl=${apiUrl}`];
}

/** Betikli modda form gonderiminin dugme kaydini da uretir (eski yardimci davranis, yalniz test/demo). */
export function addStatementSubmitClick(capturedClicks) {
  const statementClick = capturedClicks.find(c => c.selector === '#form-statement');
  if (statementClick && !capturedClicks.some(c => c.selector === '#btn-statement-submit')) {
    return [...capturedClicks, { ...statementClick, selector: '#btn-statement-submit', interaction: 'click' }];
  }
  return capturedClicks;
}

export function buildEshopClicks(baseUrlInput = 'http://127.0.0.1:15291') {
  const baseUrl = String(baseUrlInput).replace(/\/+$/, '');
  return [
    {
      id: 'catalog-filter',
      prepareScript: "(() => { const s = document.querySelector('#CatalogModel_BrandFilterApplied'); if (s) s.value = '2'; })()",
      selector: 'input.esh-catalog-send',
      interaction: 'click'
    },
    { id: 'add-to-basket', selector: 'input.esh-catalog-button', interaction: 'click' },
    {
      id: 'basket-update',
      prepareScript: "(() => { const q = document.querySelector('input.esh-basket-input'); if (q) q.value = '2'; })()",
      selector: 'button.btn.esh-basket-checkout',
      interaction: 'click'
    },
    {
      id: 'identity-login',
      navigateUrl: `${baseUrl}/Identity/Account/Login?ReturnUrl=%2FBasket%2FCheckout`,
      prepareScript: "(() => { const bTags = Array.from(document.querySelectorAll('p b')).map(el => el.textContent.trim()); const adminEmail = bTags.find(t => t.startsWith('admin@')) || bTags[0]; const demoPass = bTags[bTags.length - 1]; const em = document.querySelector('#Input_Email'); const pw = document.querySelector('#Input_Password'); if (em) em.value = adminEmail; if (pw) pw.value = demoPass; })()",
      selector: 'button.btn.btn-default',
      interaction: 'click'
    },
    { id: 'basket-checkout', selector: 'input.btn.esh-basket-checkout', interaction: 'click' },
    { id: 'my-orders-detail', navigateUrl: `${baseUrl}/order/my-orders`, selector: 'a.esh-orders-link', interaction: 'click' },
    {
      id: 'admin-edit-save',
      navigateUrl: `${baseUrl}/Admin/EditCatalogItem?Id=1&Name=.NET+Bot+Black+Sweatshirt&Price=19.50&PictureUri=/images/products/1.png`,
      prepareScript: "(() => { const p = document.querySelector('#CatalogModel_Price'); if (p) p.value = '21.50'; })()",
      selector: 'input.esh-catalog-button',
      interaction: 'click'
    }
  ];
}

export function writeEshopClicks(dir, baseUrl) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'eshop-clicks.json');
  writeFileSync(file, JSON.stringify(buildEshopClicks(baseUrl), null, 2) + '\n');
  return file;
}

/** eShopOnWeb cocuk surec ortam degiskenleri (yalniz test/demo). */
export function eshopEnv({ catalogDb, identityDb, apiUrl, webUrl }) {
  return {
    ASPNETCORE_ENVIRONMENT: 'Development',
    ConnectionStrings__CatalogConnection: `Data Source=${catalogDb}`,
    ConnectionStrings__IdentityConnection: `Data Source=${identityDb}`,
    ...(apiUrl ? { baseUrls__apiBase: `${apiUrl.replace(/\/+$/, '')}/api/` } : {}),
    ...(webUrl ? { baseUrls__webBase: `${webUrl.replace(/\/+$/, '')}/` } : {})
  };
}
