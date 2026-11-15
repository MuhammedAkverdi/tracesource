// Source-selected candidates before either application observations or TRACE scoring.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
const authority = 'C:/Users/ALİ/Desktop/trace-external/nopCommerce-4.90.8-source/src/Presentation/Nop.Web';
const rows = [
  ['G01','/','submit header search','#small-search-box-form .search-box-button','search;form;POST','Views/Shared/Components/SearchBox/Default.cshtml'],
  ['G02','/','choose search autocomplete suggestion','#small-searchterms autocomplete menu','jQuery;AJAX;dynamic DOM','Views/Shared/Components/SearchBox/Default.cshtml'],
  ['G03','/login','submit empty login','.login-button','validation failure;form','Views/Customer/Login.cshtml'],
  ['G04','/login','login with synthetic local account','.login-button','login;form;POST','Views/Customer/Login.cshtml'],
  ['G05','/','logout authenticated local account','a.ico-logout','logout;navigation','Views/Shared/Components/HeaderLinks/Default.cshtml'],
  ['G06','/register','submit registration with synthetic account','.register-next-step-button','form;POST','Views/Customer/Register.cshtml'],
  ['G07','/passwordrecovery','submit empty recovery form','.password-recovery-button','validation failure;form','Views/Customer/PasswordRecovery.cshtml'],
  ['G08','/contactus','submit empty contact form','.contact-us-button','validation failure;form','Views/Common/ContactUs.cshtml'],
  ['G09','/','open first catalog product','.product-title a','product navigation;loop-rendered;GET','Views/Shared/_ProductBox.cshtml'],
  ['G10','/','open second distinct catalog product','.product-item with distinct data-productid','product navigation;loop identity;GET','Views/Shared/_ProductBox.cshtml'],
  ['G11','/','navigate category','category menu link','category navigation;GET','Views/Shared/Components/MainMenu/Default.cshtml'],
  ['G12','/search','submit full catalog search','.search-button','search;form','Views/Catalog/Search.cshtml'],
  ['G13','/search','toggle advanced search','#advanced-search','local UI;dynamic attributes','Views/Catalog/Search.cshtml'],
  ['G14','category','change sort order','#products-orderby','sort;jQuery;AJAX','Views/Catalog/_CatalogSelectors.cshtml'],
  ['G15','category','change catalog page size','#products-pagesize','pagination;jQuery;AJAX','Views/Catalog/_CatalogSelectors.cshtml'],
  ['G16','category','select specification filter','specification filter input','filter;delegated event;AJAX','Views/Catalog/_FilterSpecsBox.cshtml'],
  ['G17','category','advance catalog page','.pager next page link','pagination;delegated event','Views/Catalog/CategoryTemplate.ProductsInGridOrLines.cshtml'],
  ['G18','product','change product attribute','product_attribute_* control','dynamic attributes;loop;AJAX','Views/Product/_ProductAttributes.cshtml'],
  ['G19','product','edit quantity','.qty-input or .qty-dropdown','quantity;local UI','Views/Product/_AddToCart.cshtml'],
  ['G20','product','add first simple product to cart','.add-to-cart-button','cart;jQuery;AJAX;POST','Views/Product/_AddToCart.cshtml'],
  ['G21','/','add second product from loop-rendered catalog','.product-item .product-box-add-to-cart-button','cart;loop-rendered;inline handler;POST','Views/Shared/_ProductBox.cshtml'],
  ['G22','product','add product to wishlist','add-to-wishlist-button-*','wishlist;jQuery;AJAX;POST','Views/Product/_AddToWishlist.cshtml'],
  ['G23','product','add product to comparison','.add-to-compare-list-button','compare;jQuery;AJAX','Views/Product/_CompareProductsButton.cshtml'],
  ['G24','/compareproducts','remove compared product','remove comparison button','compare;GET','Views/Product/CompareProducts.cshtml'],
  ['G25','product','select gallery thumbnail','.thumb-item a','popup;local UI;dynamic DOM','Views/Product/_ProductDetailsPictures.cshtml'],
  ['G26','product','open nested picture zoom target','nested image inside gallery link','nested target;popup;local UI','Views/Product/_ProductDetailsPictures.cshtml'],
  ['G27','/cart','update cart quantity','.qty-input and updatecart','cart;quantity;form;POST','Views/ShoppingCart/Cart.cshtml'],
  ['G28','/cart','remove cart item','.remove-btn','cart;delegated event;POST','Views/ShoppingCart/Cart.cshtml'],
  ['G29','/cart','submit invalid discount code','applydiscountcouponcode','cart;validation failure;form','Views/Shared/_DiscountBox.cshtml'],
  ['G30','/cart','submit invalid gift-card code','#applygiftcardcouponcode','cart;validation failure;form','Views/ShoppingCart/_GiftCardBox.cshtml'],
  ['G31','/wishlist','delete wishlist item','.delete-wishlist-button','wishlist;form;POST','Views/ShoppingCart/Wishlist.cshtml'],
  ['G32','/cart','open estimate shipping dialog','estimate-shipping-button','modal;dynamic DOM','Views/Shared/Components/ShoppingCartEstimateShipping/Default.cshtml'],
  ['G33','/cart','request shipping estimate','shipping estimate submit control','AJAX;jQuery;POST','Views/Shared/Components/ShoppingCartEstimateShipping/Default.cshtml'],
  ['G34','/cart','continue to checkout','#checkout','form;navigation;POST','Views/ShoppingCart/Cart.cshtml'],
  ['G35','/login/checkoutasguest','continue checkout as guest','.checkout-as-guest-button','navigation;GET','Views/Customer/Login.cshtml'],
  ['G36','/onepagecheckout','continue billing step','#save-billing-address-button','form;jQuery;AJAX;POST','Views/Checkout/OnePageCheckout.cshtml'],
  ['G37','/onepagecheckout','choose shipping method','shipping-method-next-step-button','form;AJAX;POST','Views/Checkout/OnePageCheckout.cshtml'],
  ['G38','/onepagecheckout','choose payment method','.payment-method-next-step-button','form;AJAX;POST','Views/Checkout/OnePageCheckout.cshtml'],
  ['G39','/','submit newsletter registration','newsletter-subscribe-button','jQuery;AJAX;POST','Views/Shared/Components/NewsletterBox/Default.cshtml'],
  ['A01','/Admin/Product/List','filter product grid','#search-products','admin;search;AJAX;POST','Areas/Admin/Views/Product/List.cshtml'],
  ['A02','/Admin/Product/List','search product by SKU','#go-to-product-by-sku','admin;search;navigation','Areas/Admin/Views/Product/List.cshtml'],
  ['A03','/Admin/Product/Create','submit empty product form','button[name=save]','admin;validation failure;form;POST','Areas/Admin/Views/Product/Create.cshtml'],
  ['A04','/Admin/Category/List','filter category grid','#search-categories','admin;search;AJAX;POST','Areas/Admin/Views/Category/List.cshtml'],
  ['A05','/Admin/Category/Create','submit empty category form','button[name=save]','admin;validation failure;form;POST','Areas/Admin/Views/Category/Create.cshtml'],
  ['A06','/Admin/Customer/List','filter customer grid','#search-customers','admin;search;AJAX;POST','Areas/Admin/Views/Customer/List.cshtml'],
  ['A07','/Admin/Order/List','filter order grid','#search-orders','admin;search;AJAX;POST','Areas/Admin/Views/Order/List.cshtml']
];
const cases = rows.map(([caseId,page,action,selectorDescription,categories,sourcePath]) => {
  if (!existsSync(join(authority,sourcePath))) throw new Error('CORPUS_SOURCE_MISSING:' + sourcePath);
  return { caseId,page,action,selectorDescription,interactionCategory:categories.split(';'),actor:caseId.startsWith('A')?'admin':'guest/customer',sourcePath,
    expectedBackendEffect:null,groundTruthMethod:null,groundTruthPathSanitized:null,
    notes:'Source-selected candidate. Independent runtime observation pending; actual applicability and limitations must be recorded. No TRACE outcome assigned.' };
});
const corpus = { schema:'trace.external.nopcommerce.corpus/1', sourceRepoSha:'918444773367deb734b93d3ad80e17325d6c147a',
  declarationStage:'BEFORE_RUNTIME_GROUND_TRUTH_AND_TRACE_OUTCOMES',count:cases.length,targetMinimum:40,backendObservedTargetMinimum:25,cases };
const bytes = JSON.stringify(corpus,null,2)+'\n';
writeFileSync('docs/evidence/nopcommerce-4.90.8-corpus.json',bytes);
console.log(JSON.stringify({count:cases.length,sha256:createHash('sha256').update(bytes).digest('hex')}));
