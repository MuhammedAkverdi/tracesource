import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildHybridChainForCandidate,
  buildStaticRouteAndEfIndex,
  buildTraceBrowserEvidenceView,
  parseOtelSpans,
  parseSqlTables,
  runHybridObserveAnalysis
} from '../packages/cli/src/trace-map/observe-chain.js';

const WILD_SMARTSTORE_REPO = 'C:/Users/ALİ/Desktop/banka-worktrees/wild/Smartstore';

function makeSmartstoreOtlpSpansFixture() {
  const batch = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'Smartstore.Web' } }]
        },
        scopeSpans: [
          {
            scope: { name: 'Microsoft.AspNetCore' },
            spans: [
              {
                traceId: '10112233445566778899aabbccddeef1',
                spanId: '2011223344556601',
                parentSpanId: '3011223344556601',
                name: 'GET search',
                kind: 2,
                startTimeUnixNano: '1793660001000000000',
                endTimeUnixNano: '1793660001080000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'GET' } },
                  { key: 'http.route', value: { stringValue: 'search' } },
                  { key: 'url.path', value: { stringValue: '/search' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef2',
                spanId: '2011223344556602',
                parentSpanId: '3011223344556602',
                name: 'POST cart/addproductsimple/{productId:int}',
                kind: 2,
                startTimeUnixNano: '1793660002000000000',
                endTimeUnixNano: '1793660002090000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'cart/addproductsimple/{productId:int}' } },
                  { key: 'url.path', value: { stringValue: '/cart/addproductsimple/9/' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef3',
                spanId: '2011223344556603',
                parentSpanId: '3011223344556603',
                name: 'POST {controller=Home}/{action=Index}/{id?}',
                kind: 2,
                startTimeUnixNano: '1793660003000000000',
                endTimeUnixNano: '1793660003095000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: '{controller=Home}/{action=Index}/{id?}' } },
                  { key: 'url.path', value: { stringValue: '/shoppingcart/updatecartitem/' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef4',
                spanId: '2011223344556604',
                parentSpanId: '3011223344556604',
                name: 'POST login',
                kind: 2,
                startTimeUnixNano: '1793660004000000000',
                endTimeUnixNano: '1793660004120000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'login' } },
                  { key: 'url.path', value: { stringValue: '/login/' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef5',
                spanId: '2011223344556605',
                parentSpanId: '3011223344556605',
                name: 'POST {controller=Home}/{action=Index}/{id?}',
                kind: 2,
                startTimeUnixNano: '1793660005000000000',
                endTimeUnixNano: '1793660005110000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: '{controller=Home}/{action=Index}/{id?}' } },
                  { key: 'url.path', value: { stringValue: '/checkout/billingaddress/' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef6',
                spanId: '2011223344556606',
                parentSpanId: '3011223344556606',
                name: 'POST {area:exists}/{controller=Home}/{action=Index}/{id?}',
                kind: 2,
                startTimeUnixNano: '1793660006000000000',
                endTimeUnixNano: '1793660006140000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: '{area:exists}/{controller=Home}/{action=Index}/{id?}' } },
                  { key: 'url.path', value: { stringValue: '/admin/product/edit/1/' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef7',
                spanId: '2011223344556607',
                parentSpanId: '3011223344556607',
                name: 'POST {area:exists}/{controller=Home}/{action=Index}/{id?}',
                kind: 2,
                startTimeUnixNano: '1793660007000000000',
                endTimeUnixNano: '1793660007090000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: '{area:exists}/{controller=Home}/{action=Index}/{id?}' } },
                  { key: 'url.path', value: { stringValue: '/admin/product/productlist/' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef8',
                spanId: '2011223344556608',
                parentSpanId: '3011223344556608',
                name: 'POST {area:exists}/{controller=Home}/{action=Index}/{id?}',
                kind: 2,
                startTimeUnixNano: '1793660008000000000',
                endTimeUnixNano: '1793660008085000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: '{area:exists}/{controller=Home}/{action=Index}/{id?}' } },
                  { key: 'url.path', value: { stringValue: '/admin/devtools/configure/' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              }
            ]
          },
          {
            scope: { name: 'OpenTelemetry.Instrumentation.EntityFrameworkCore' },
            spans: [
              // Click 1: store-product-filter
              {
                traceId: '10112233445566778899aabbccddeef1',
                spanId: 'db40000000000101',
                parentSpanId: '2011223344556601',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660001010000000',
                endTimeUnixNano: '1793660001030000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "p"."Id", "p"."Name", "p"."Price" FROM "Product" AS "p" INNER JOIN "Product_Category_Mapping" AS "pcm" ON "p"."Id" = "pcm"."ProductId" INNER JOIN "Category" AS "c" ON "pcm"."CategoryId" = "c"."Id" WHERE NOT ("p"."Deleted") AND "p"."Price" <= @__p_0' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef1',
                spanId: 'db40000000000102',
                parentSpanId: '2011223344556601',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660001035000000',
                endTimeUnixNano: '1793660001050000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "l"."Id", "l"."LocaleKey", "l"."LocaleValue" FROM "LocalizedProperty" AS "l" WHERE "l"."LocaleKeyGroup" = @__group_0' } }
                ]
              },
              // Click 2: store-add-to-cart (jQuery $.ajax)
              {
                traceId: '10112233445566778899aabbccddeef2',
                spanId: 'db40000000000201',
                parentSpanId: '2011223344556602',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660002010000000',
                endTimeUnixNano: '1793660002030000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "p"."Id", "p"."Name", "p"."Price" FROM "Product" AS "p" WHERE "p"."Id" = @__p_0 LIMIT 1' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef2',
                spanId: 'db40000000000202',
                parentSpanId: '2011223344556602',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793660002040000000',
                endTimeUnixNano: '1793660002060000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "ShoppingCartItem" ("Active", "CreatedOnUtc", "CustomerId", "ProductId", "Quantity", "ShoppingCartTypeId", "StoreId", "UpdatedOnUtc") VALUES (@p0, @p1, @p2, @p3, @p4, @p5, @p6, @p7) RETURNING "Id";' } }
                ]
              },
              // Click 3: store-cart-update
              {
                traceId: '10112233445566778899aabbccddeef3',
                spanId: 'db40000000000301',
                parentSpanId: '2011223344556603',
                name: 'UPDATE',
                kind: 3,
                startTimeUnixNano: '1793660003015000000',
                endTimeUnixNano: '1793660003045000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'UPDATE "ShoppingCartItem" SET "Active" = @p0, "UpdatedOnUtc" = @p1 WHERE "Id" = @p2 RETURNING 1;' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef3',
                spanId: 'db40000000000302',
                parentSpanId: '2011223344556603',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660003050000000',
                endTimeUnixNano: '1793660003070000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "r"."RuleSetEntity_Id" FROM "CheckoutAttribute" AS "c" LEFT JOIN "RuleSet_CheckoutAttribute_Mapping" AS "r" ON "c"."Id" = "r"."CheckoutAttribute_Id"' } }
                ]
              },
              // Click 4: account-login
              {
                traceId: '10112233445566778899aabbccddeef4',
                spanId: 'db40000000000401',
                parentSpanId: '2011223344556604',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660004015000000',
                endTimeUnixNano: '1793660004045000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Email", "crm"."CustomerRoleId", "cr"."SystemName" FROM "Customer" AS "c" INNER JOIN "CustomerRoleMapping" AS "crm" ON "c"."Id" = "crm"."CustomerId" INNER JOIN "CustomerRole" AS "cr" ON "crm"."CustomerRoleId" = "cr"."Id" WHERE "c"."Email" = @__email_0' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef4',
                spanId: 'db40000000000402',
                parentSpanId: '2011223344556604',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660004050000000',
                endTimeUnixNano: '1793660004075000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "a"."Id", "a"."SystemKeyword" FROM "ActivityLogType" AS "a"' } }
                ]
              },
              // Click 5: store-checkout-step (includes quoted reserved word "Order")
              {
                traceId: '10112233445566778899aabbccddeef5',
                spanId: 'db40000000000501',
                parentSpanId: '2011223344556605',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793660005015000000',
                endTimeUnixNano: '1793660005045000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "Address" ("Address1", "City", "CountryId", "CreatedOnUtc", "Email", "FirstName", "LastName", "PhoneNumber", "ZipPostalCode") VALUES (@p0, @p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8) RETURNING "Id";' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef5',
                spanId: 'db40000000000502',
                parentSpanId: '2011223344556605',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793660005050000000',
                endTimeUnixNano: '1793660005065000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "CustomerAddresses" ("Address_Id", "Customer_Id") VALUES (@p0, @p1);' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef5',
                spanId: 'db40000000000503',
                parentSpanId: '2011223344556605',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660005070000000',
                endTimeUnixNano: '1793660005085000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "o"."Id", "o"."BillingAddressId" FROM "Order" AS "o" WHERE NOT ("o"."Deleted") AND "o"."BillingAddressId" = @addressIds1' } }
                ]
              },
              // Click 6: admin-product-edit-save
              {
                traceId: '10112233445566778899aabbccddeef6',
                spanId: 'db40000000000601',
                parentSpanId: '2011223344556606',
                name: 'UPDATE',
                kind: 3,
                startTimeUnixNano: '1793660006020000000',
                endTimeUnixNano: '1793660006050000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'UPDATE "Product" SET "Sku" = @p0, "UpdatedOnUtc" = @p1 WHERE "Id" = @p2 RETURNING 1;' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef6',
                spanId: 'db40000000000602',
                parentSpanId: '2011223344556606',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660006055000000',
                endTimeUnixNano: '1793660006080000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "u"."Id", "u"."Slug" FROM "UrlRecord" AS "u" WHERE "u"."EntityId" = @__entityId_0 AND "u"."EntityName" = @__entityName_1' } }
                ]
              },
              {
                traceId: '10112233445566778899aabbccddeef6',
                spanId: 'db40000000000603',
                parentSpanId: '2011223344556606',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793660006085000000',
                endTimeUnixNano: '1793660006110000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "ActivityLog" ("ActivityLogTypeId", "Comment", "CreatedOnUtc", "CustomerId") VALUES (@p0, @p1, @p2, @p3) RETURNING "Id";' } }
                ]
              },
              // Click 7: admin-grid-filter
              {
                traceId: '10112233445566778899aabbccddeef7',
                spanId: 'db40000000000701',
                parentSpanId: '2011223344556607',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660007015000000',
                endTimeUnixNano: '1793660007055000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "p"."Id", "p"."Name", "d"."Name" FROM "Product" AS "p" LEFT JOIN "DeliveryTime" AS "d" ON "p"."DeliveryTimeId" = "d"."Id" WHERE "p"."ProductTypeId" = @__productTypeId_0 LIMIT @__p_2 OFFSET @__p_1' } }
                ]
              },
              // Click 8: admin-module-setting
              {
                traceId: '10112233445566778899aabbccddeef8',
                spanId: 'db40000000000801',
                parentSpanId: '2011223344556608',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793660008015000000',
                endTimeUnixNano: '1793660008055000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "s"."Id", "s"."Name", "s"."Value" FROM "Setting" AS "s" WHERE "s"."Name" = @__key_0 AND "s"."StoreId" = @__storeId_1 LIMIT 1' } }
                ]
              }
            ]
          }
        ]
      }
    ]
  };
  return JSON.stringify(batch) + '\n';
}

function makeSmartstoreStaticIndexFixture() {
  const catalog = {
    types: [
      {
        name: 'SearchController',
        file: 'src/Smartstore.Web/Controllers/SearchController.cs',
        line: 14,
        bases: ['PublicController'],
        attributes: [],
        methods: [
          {
            name: 'Search',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 104,
            attributes: [{ name: 'Route', value: '/search', rawName: 'LocalizedRoute' }],
            calls: [
              { name: 'SearchAsync', receiver: '_catalogSearchService', receiverType: 'ICatalogSearchService', line: 143 },
              { name: 'MapProductSummaryModelAsync', receiver: '_catalogHelper', receiverType: 'CatalogHelper', line: 162 }
            ]
          }
        ]
      },
      {
        name: 'ShoppingCartController',
        file: 'src/Smartstore.Web/Controllers/ShoppingCartController.cs',
        line: 31,
        bases: ['PublicController'],
        attributes: [],
        methods: [
          {
            name: 'UpdateCartItem',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 277,
            attributes: [{ name: 'HttpPost', value: null }],
            calls: [{ name: 'UpdateCartItemInternal', receiver: '', receiverType: null, line: 279 }]
          },
          {
            name: 'UpdateCartItemInternal',
            visibility: 'private',
            returnType: 'Task<IActionResult>',
            line: 292,
            attributes: [],
            calls: [
              { name: 'UpdateCartItemAsync', receiver: '_shoppingCartService', receiverType: 'IShoppingCartService', line: 349 },
              { name: 'GetCartAsync', receiver: '_shoppingCartService', receiverType: 'IShoppingCartService', line: 354 },
              { name: 'GetShoppingCartSubtotalAsync', receiver: '_orderCalculationService', receiverType: 'IOrderCalculationService', line: 393 }
            ]
          },
          {
            name: 'AddProductSimple',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 428,
            attributes: [
              { name: 'HttpPost', value: null },
              { name: 'Route', value: '/cart/addproductsimple/{productId:int}', rawName: 'LocalizedRoute' }
            ],
            calls: [
              { name: 'AddToCartAsync', receiver: '_shoppingCartService', receiverType: 'IShoppingCartService', line: 464 },
              { name: 'LogActivity', receiver: '_activityLogger', receiverType: 'IActivityLogger', line: 471 }
            ]
          }
        ]
      },
      {
        name: 'IdentityController',
        file: 'src/Smartstore.Web/Controllers/IdentityController.cs',
        line: 25,
        bases: ['PublicController'],
        attributes: [],
        methods: [
          {
            name: 'Login',
            visibility: 'public',
            returnType: 'IActionResult',
            line: 89,
            attributes: [
              { name: 'HttpGet', value: null },
              { name: 'Route', value: '/login', rawName: 'LocalizedRoute' }
            ],
            calls: []
          },
          {
            name: 'Login',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 108,
            attributes: [
              { name: 'HttpPost', value: null },
              { name: 'Route', value: '/login', rawName: 'LocalizedRoute' }
            ],
            calls: [
              { name: 'MigrateCartAsync', receiver: '_shoppingCartService', receiverType: 'IShoppingCartService', line: 142 },
              { name: 'LogActivity', receiver: 'Services.ActivityLogger', receiverType: 'IActivityLogger', line: 144 }
            ]
          }
        ]
      },
      {
        name: 'CheckoutController',
        file: 'src/Smartstore.Web/Controllers/CheckoutController.cs',
        line: 12,
        bases: ['PublicController'],
        attributes: [],
        methods: [
          {
            name: 'BillingAddress',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 54,
            attributes: [],
            calls: []
          },
          {
            name: 'NewBillingAddress',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 78,
            attributes: [
              { name: 'HttpPost', value: null },
              { name: 'ActionName', value: 'BillingAddress' },
              { name: 'FormValueRequired', value: 'nextstep' }
            ],
            calls: [
              { name: 'CreateCheckoutContext', receiver: '', receiverType: null, line: 80 },
              { name: 'AddAddress', receiver: '', receiverType: null, line: 81 }
            ]
          },
          {
            name: 'AddAddress',
            visibility: 'private',
            returnType: 'Task<CheckoutResult>',
            line: 110,
            attributes: [],
            calls: [
              { name: 'AdvanceAsync', receiver: '_checkoutWorkflow', receiverType: 'ICheckoutWorkflow', line: 163 }
            ]
          },
          {
            name: 'CreateCheckoutContext',
            visibility: 'private',
            returnType: 'Task<CheckoutContext>',
            line: 350,
            attributes: [],
            calls: [
              { name: 'GetCartAsync', receiver: '_shoppingCartService', receiverType: 'IShoppingCartService', line: 352 }
            ]
          }
        ]
      },
      {
        name: 'ProductController',
        file: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.cs',
        line: 39,
        bases: ['AdminController'],
        attributes: [],
        methods: [
          {
            name: 'Edit',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 257,
            attributes: [],
            calls: []
          },
          {
            name: 'Edit',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 297,
            attributes: [{ name: 'HttpPost', value: null }],
            calls: [
              { name: 'UpdateDataOfExistingProductAsync', receiver: '', receiverType: null, line: 322 },
              { name: 'LogActivity', receiver: 'Services.ActivityLogger', receiverType: 'IActivityLogger', line: 324 }
            ]
          },
          {
            name: 'UpdateDataOfExistingProductAsync',
            visibility: 'private',
            returnType: 'Task',
            line: 2341,
            attributes: [],
            calls: [
              { name: 'SaveSlugAsync', receiver: '_urlService', receiverType: 'IUrlService', line: 2349 },
              { name: 'ApplyLocalizedValueAsync', receiver: '_localizedEntityService', receiverType: 'ILocalizedEntityService', line: 2360 },
              { name: 'ApplyStoreMappingsAsync', receiver: '_storeMappingService', receiverType: 'IStoreMappingService', line: 2367 },
              { name: 'ApplyAclMappingsAsync', receiver: '_aclService', receiverType: 'IAclService', line: 2368 },
              { name: 'UpdateProductTagsAsync', receiver: '_productTagService', receiverType: 'IProductTagService', line: 2372 }
            ]
          }
        ]
      },
      {
        name: 'ProductController',
        file: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.Grid.cs',
        line: 12,
        bases: ['AdminController'],
        attributes: [],
        methods: [
          {
            name: 'ProductList',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 16,
            attributes: [{ name: 'HttpPost', value: null }],
            calls: [
              { name: 'SearchAsync', receiver: '_catalogSearchService', receiverType: 'ICatalogSearchService', line: 23 },
              { name: 'PrepareQuery', receiver: '_catalogSearchService', receiverType: 'ICatalogSearchService', line: 29 }
            ]
          }
        ]
      },
      {
        name: 'DevToolsController',
        file: 'src/Smartstore.Modules/Smartstore.DevTools/Controllers/DevToolsController.cs',
        line: 15,
        bases: ['ModuleController'],
        attributes: [{ name: 'Area', value: 'Admin' }],
        methods: [
          {
            name: 'Configure',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 19,
            attributes: [],
            calls: []
          },
          {
            name: 'Configure',
            visibility: 'public',
            returnType: 'Task<IActionResult>',
            line: 83,
            attributes: [
              { name: 'HttpPost', value: null },
              { name: 'SaveSetting', value: null }
            ],
            calls: []
          }
        ]
      },
      {
        name: 'CatalogSearchService',
        file: 'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs',
        line: 14,
        bases: ['SearchServiceBase', 'ICatalogSearchService'],
        methods: [
          { name: 'PrepareQuery', line: 38, calls: [] },
          { name: 'SearchAsync', line: 44, calls: [] }
        ]
      },
      {
        name: 'LinqCatalogSearchService',
        file: 'src/Smartstore.Core/Catalog/Search/LinqCatalogSearchService.cs',
        line: 20,
        bases: ['SearchServiceBase', 'ICatalogSearchService'],
        methods: [
          { name: 'PrepareQuery', line: 42, calls: [] },
          { name: 'SearchAsync', line: 80, calls: [] }
        ]
      },
      {
        name: 'CatalogHelper',
        file: 'src/Smartstore.Web/Controllers/CatalogHelper.ProductSummary.cs',
        line: 23,
        bases: [],
        methods: [
          { name: 'MapProductSummaryModelAsync', line: 138, calls: [] }
        ]
      },
      {
        name: 'ShoppingCartService',
        file: 'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs',
        line: 27,
        bases: ['IShoppingCartService'],
        methods: [
          { name: 'AddToCartAsync', line: 101, calls: [] },
          { name: 'GetCartAsync', line: 388, calls: [] },
          { name: 'MigrateCartAsync', line: 451, calls: [] },
          { name: 'UpdateCartItemAsync', line: 506, calls: [] }
        ]
      },
      {
        name: 'OrderCalculationService',
        file: 'src/Smartstore.Core/Checkout/Orders/Services/OrderCalculationService.cs',
        line: 25,
        bases: ['IOrderCalculationService'],
        methods: [
          { name: 'GetShoppingCartSubtotalAsync', line: 326, calls: [] }
        ]
      },
      {
        name: 'CheckoutWorkflow',
        file: 'src/Smartstore.Core/Checkout/Orders/Services/CheckoutWorkflow.cs',
        line: 21,
        bases: ['ICheckoutWorkflow'],
        methods: [
          { name: 'AdvanceAsync', line: 227, calls: [] }
        ]
      },
      {
        name: 'ActivityLogger',
        file: 'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs',
        line: 14,
        bases: ['IActivityLogger'],
        methods: [
          { name: 'LogActivity', line: 56, calls: [] }
        ]
      },
      {
        name: 'IUrlServiceExtensions',
        file: 'src/Smartstore.Core/Platform/Seo/Extensions/IUrlServiceExtensions.cs',
        line: 6,
        isStatic: true,
        bases: [],
        methods: [
          { name: 'SaveSlugAsync', isStatic: true, isExtension: true, firstParamType: 'IUrlService', line: 46, calls: [] }
        ]
      },
      {
        name: 'LocalizedEntityService',
        file: 'src/Smartstore.Core/Platform/Localization/Services/LocalizedEntityService.cs',
        line: 19,
        bases: ['ILocalizedEntityService'],
        methods: [
          { name: 'ApplyLocalizedValueAsync', line: 254, calls: [] }
        ]
      },
      {
        name: 'StoreMappingService',
        file: 'src/Smartstore.Core/Platform/Stores/Services/StoreMappingService.cs',
        line: 15,
        bases: ['IStoreMappingService'],
        methods: [
          { name: 'ApplyStoreMappingsAsync', line: 54, calls: [] }
        ]
      },
      {
        name: 'AclService',
        file: 'src/Smartstore.Core/Platform/Security/Services/AclService.cs',
        line: 15,
        bases: ['IAclService'],
        methods: [
          { name: 'ApplyAclMappingsAsync', line: 76, calls: [] }
        ]
      },
      {
        name: 'ProductTagService',
        file: 'src/Smartstore.Core/Catalog/Products/Services/ProductTagService.cs',
        line: 12,
        bases: ['IProductTagService'],
        methods: [
          { name: 'UpdateProductTagsAsync', line: 38, calls: [] }
        ]
      },
      {
        name: 'SaveSettingFilter',
        file: 'src/Smartstore.Web.Common/Modelling/Settings/SaveSettingAttribute.cs',
        line: 26,
        bases: ['LoadSettingFilter'],
        methods: [
          { name: 'OnActionExecutionAsync', line: 35, calls: [] }
        ]
      },
      {
        name: 'MultiStoreSettingHelper',
        file: 'src/Smartstore.Web.Common/Modelling/Settings/MultiStoreSettingHelper.cs',
        line: 21,
        bases: [],
        methods: [
          { name: 'UpdateSettingsAsync', line: 369, calls: [] }
        ]
      },
      {
        name: 'SettingService',
        file: 'src/Smartstore.Core/Platform/Configuration/Services/SettingService.cs',
        line: 19,
        bases: ['ISettingService'],
        methods: [
          { name: 'ApplySettingAsync', line: 182, calls: [] }
        ]
      },
      {
        name: 'SmartDbContext',
        file: 'src/Smartstore.Core/Data/SmartDbContext.cs',
        line: 21,
        bases: ['HookingDbContext'],
        properties: [
          { name: 'Products', type: 'DbSet<Product>', line: 12 },
          { name: 'Categories', type: 'DbSet<Category>', line: 13 },
          { name: 'ShoppingCartItems', type: 'DbSet<ShoppingCartItem>', line: 23 },
          { name: 'CheckoutAttributes', type: 'DbSet<CheckoutAttribute>', line: 21 },
          { name: 'Customers', type: 'DbSet<Customer>', line: 8 },
          { name: 'CustomerRoleMappings', type: 'DbSet<CustomerRoleMapping>', line: 9 },
          { name: 'CustomerRoles', type: 'DbSet<CustomerRole>', line: 10 },
          { name: 'ActivityLogTypes', type: 'DbSet<ActivityLogType>', line: 9 },
          { name: 'ActivityLogs', type: 'DbSet<ActivityLog>', line: 8 },
          { name: 'Addresses', type: 'DbSet<Address>', line: 10 },
          { name: 'Orders', type: 'DbSet<Order>', line: 14 },
          { name: 'UrlRecords', type: 'DbSet<UrlRecord>', line: 8 },
          { name: 'StoreMappings', type: 'DbSet<StoreMapping>', line: 8 },
          { name: 'DeliveryTimes', type: 'DbSet<DeliveryTime>', line: 11 },
          { name: 'Settings', type: 'DbSet<Setting>', line: 8 },
          { name: 'LocalizedProperties', type: 'DbSet<LocalizedProperty>', line: 8 }
        ],
        methods: []
      }
    ]
  };

  const sources = new Map([
    ['src/Smartstore.Core/Catalog/Categories/Domain/ProductCategory.cs', '[Table("Product_Category_Mapping")]\npublic class ProductCategory {}'],
    ['src/Smartstore.Core/Checkout/Attributes/Domain/CheckoutAttribute.cs', 'builder.UsingEntity<Dictionary<string, object>>(\n  "RuleSet_CheckoutAttribute_Mapping",\n  c => c);'],
    ['src/Smartstore.Core/Platform/Identity/Domain/Customer.cs', 'builder.UsingEntity<Dictionary<string, object>>(\n  "CustomerAddresses",\n  c => c);']
  ]);

  return buildStaticRouteAndEfIndex({ catalog, efModel: { mappings: [] }, sources });
}

test('H4-1: Smartstore 8 gercek etkilesim span fiksturunden magaza, sepet $.ajax, giris, checkout, admin urun kaydet, datagrid ve modul SaveSetting zincirlerini uctan uca baglar', () => {
  const spans = parseOtelSpans(makeSmartstoreOtlpSpansFixture());
  const staticIndex = makeSmartstoreStaticIndexFixture();

  const casesSpec = [
    {
      candidate: {
        id: 'tm_de303474796078629d61b866',
        page: '',
        selector: '#btn-custom-price-range',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Views/Shared/Components/FacetGroup/Price.cshtml', line: 53 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: '#btn-custom-price-range',
        interaction: 'click',
        method: 'GET',
        url: 'http://127.0.0.1:15491/search?q=olive&p=%7E500',
        traceparent: '00-10112233445566778899aabbccddeef1-3011223344556601-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Controllers/SearchController.cs:104',
      expectedServices: [
        'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:44',
        'src/Smartstore.Web/Controllers/CatalogHelper.ProductSummary.cs:138'
      ],
      expectedTables: ['Product', 'Product_Category_Mapping', 'Category', 'LocalizedProperty']
    },
    {
      candidate: {
        id: 'tm_18962800560cc226ddd83f07',
        page: '',
        selector: 'button.add-to-cart-button.ajax-cart-link.btn.btn-primary.px-sm-2',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Views/Shared/Partials/Product.List.Item.Buttons.cshtml', line: 25 },
        flags: ['PAGE_UNKNOWN', 'DYNAMIC_MARKUP']
      },
      click: {
        selector: 'button.add-to-cart-button.ajax-cart-link.btn.btn-primary.px-sm-2',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/cart/addproductsimple/9/?forceredirection=False',
        traceparent: '00-10112233445566778899aabbccddeef2-3011223344556602-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Controllers/ShoppingCartController.cs:428',
      expectedServices: [
        'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:101',
        'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
      ],
      expectedTables: ['Product', 'ShoppingCartItem']
    },
    {
      candidate: {
        id: 'tm_89612d52096d8a5f0f67c5db',
        page: '',
        selector: 'input.form-check-input.select-cart-item-checkbox',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Views/Shared/Partials/CartItems.cshtml', line: 26 },
        flags: ['PAGE_UNKNOWN', 'DYNAMIC_MARKUP']
      },
      click: {
        selector: 'input.form-check-input.select-cart-item-checkbox',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/shoppingcart/updatecartitem/?origin=0',
        traceparent: '00-10112233445566778899aabbccddeef3-3011223344556603-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Controllers/ShoppingCartController.cs:277',
      expectedServices: [
        'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:506',
        'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:388',
        'src/Smartstore.Core/Checkout/Orders/Services/OrderCalculationService.cs:326'
      ],
      expectedTables: ['ShoppingCartItem', 'CheckoutAttribute', 'RuleSet_CheckoutAttribute_Mapping']
    },
    {
      candidate: {
        id: 'tm_25eebbc6fd0ec0b15cf1c8df',
        page: '/',
        selector: 'button.btn.btn-block.btn-lg.btn-login.btn-prevent-multiclick.btn-primary',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Views/Identity/Login.cshtml', line: 75 },
        flags: []
      },
      click: {
        selector: 'button.btn.btn-block.btn-lg.btn-login.btn-prevent-multiclick.btn-primary',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/login/',
        traceparent: '00-10112233445566778899aabbccddeef4-3011223344556604-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Controllers/IdentityController.cs:108',
      expectedServices: [
        'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:451',
        'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
      ],
      expectedTables: ['Customer', 'CustomerRoleMapping', 'CustomerRole', 'ActivityLogType']
    },
    {
      candidate: {
        id: 'tm_89a179b36ad5ced2d1125134',
        page: '',
        selector: 'button.btn.btn-lg.btn-primary.new-address-next-step-button',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Views/Checkout/BillingAddress.cshtml', line: 108 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'button.btn.btn-lg.btn-primary.new-address-next-step-button',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/checkout/billingaddress/',
        traceparent: '00-10112233445566778899aabbccddeef5-3011223344556605-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Controllers/CheckoutController.cs:78',
      expectedServices: [
        'src/Smartstore.Core/Checkout/Cart/Services/ShoppingCartService.cs:388',
        'src/Smartstore.Core/Checkout/Orders/Services/CheckoutWorkflow.cs:227'
      ],
      expectedTables: ['Address', 'CustomerAddresses', 'Order']
    },
    {
      candidate: {
        id: 'tm_81ff8f41005df519afcfe19e',
        page: '',
        selector: 'button.btn.btn-primary.entity-commit-trigger',
        interaction: 'click',
        source: { file: 'src/Smartstore.Web/Areas/Admin/Views/Product/Edit.cshtml', line: 31 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'button.btn.btn-primary.entity-commit-trigger',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/product/edit/1/',
        traceparent: '00-10112233445566778899aabbccddeef6-3011223344556606-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.cs:297',
      expectedServices: [
        'src/Smartstore.Core/Platform/Seo/Extensions/IUrlServiceExtensions.cs:46',
        'src/Smartstore.Core/Platform/Localization/Services/LocalizedEntityService.cs:254',
        'src/Smartstore.Core/Platform/Stores/Services/StoreMappingService.cs:54',
        'src/Smartstore.Core/Platform/Security/Services/AclService.cs:76',
        'src/Smartstore.Core/Catalog/Products/Services/ProductTagService.cs:38',
        'src/Smartstore.Core/Platform/Logging/Services/ActivityLogger.cs:56'
      ],
      expectedTables: ['Product', 'UrlRecord', 'ActivityLog']
    },
    {
      candidate: {
        id: 'tm_5c4d7c52a85d4f0f8a0b54fb',
        page: '',
        selector: 'select',
        interaction: 'change',
        source: { file: 'src/Smartstore.Web/Areas/Admin/Views/Product/Grids/_Grid.Products.Search.cshtml', line: 12 },
        flags: ['PAGE_UNKNOWN', 'SELECTOR_NON_UNIQUE']
      },
      click: {
        selector: 'select',
        interaction: 'change',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/product/productlist/',
        traceparent: '00-10112233445566778899aabbccddeef7-3011223344556607-01'
      },
      expectedWebAction: 'src/Smartstore.Web/Areas/Admin/Controllers/ProductController.Grid.cs:16',
      expectedServices: [
        'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:44',
        'src/Smartstore.Core/Catalog/Search/CatalogSearchService.cs:38'
      ],
      expectedTables: ['Product', 'DeliveryTime']
    },
    {
      candidate: {
        id: 'tm_d661e5dad63344ca2377c673',
        page: '',
        selector: '#SaveConfigButton',
        interaction: 'click',
        source: { file: 'src/Smartstore.Modules/Smartstore.DevTools/Views/DevTools/Configure.cshtml', line: 12 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: '#SaveConfigButton',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/devtools/configure/',
        traceparent: '00-10112233445566778899aabbccddeef8-3011223344556608-01'
      },
      expectedWebAction: 'src/Smartstore.Modules/Smartstore.DevTools/Controllers/DevToolsController.cs:83',
      expectedServices: [],
      expectedTables: ['Setting']
    }
  ];

  for (const item of casesSpec) {
    const hybrid = buildHybridChainForCandidate({
      candidate: item.candidate,
      staticResult: { id: item.candidate.id, chainConfidence: 0, links: [] },
      clickEvent: item.click,
      spans,
      staticIndex
    });

    assert.equal(hybrid.observedBound, true, `Failed bound for ${item.candidate.id}`);
    assert.equal(hybrid.observationStatus, 'OBSERVED_COMPLETE');
    assert.equal(hybrid.observedNote, 'bu çalıştırmada gözlendi');
    assert.deepEqual(hybrid.observedTables, item.expectedTables);

    const webLink = hybrid.links.find(l => l.kind === 'WEB_ACTION');
    assert.equal(`${webLink.file}:${webLink.line}`, item.expectedWebAction);

    const svcLinks = hybrid.links.filter(l => l.kind === 'SERVICE').map(l => `${l.file}:${l.line}`);
    for (const expSvc of item.expectedServices) {
      assert.ok(svcLinks.includes(expSvc), `Expected service ${expSvc} in ${svcLinks.join(', ')} for ${item.candidate.id}`);
    }

    const tableLinks = hybrid.links.filter(l => l.kind === 'TABLE');
    assert.ok(tableLinks.every(tl => Boolean(tl.file && tl.line)), `All table links must resolve static file:line for ${item.candidate.id}`);

    const view = buildTraceBrowserEvidenceView(hybrid, 'ac702a7e');
    assert.equal(view.statusLevel, 'GOZLENDI');
  }
});

test('H4-2: Smartstore SQLite cift tirnakli "Order" ve "Rule" ayrilmis kelimelerini tablo adi olarak ayristirir; tirnaksiz ORDER BY reddedilir', () => {
  const orderSql = 'SELECT "o"."Id", "o"."BillingAddressId" FROM "Order" AS "o" WHERE NOT ("o"."Deleted") ORDER BY "o"."Id"';
  const parsedOrder = parseSqlTables(orderSql);
  assert.equal(parsedOrder.status, 'RESOLVED');
  assert.deepEqual(parsedOrder.tables, ['Order']);

  const ruleSql = 'SELECT "r"."Id" FROM "Rule" AS "r" INNER JOIN "RuleSet" AS "rs" ON "r"."RuleSetId" = "rs"."Id"';
  const parsedRule = parseSqlTables(ruleSql);
  assert.equal(parsedRule.status, 'RESOLVED');
  assert.deepEqual(parsedRule.tables, ['Rule', 'RuleSet']);

  // Unquoted reserved word after FROM must still fail closed
  const invalidSql = 'SELECT 1 FROM ORDER BY 1';
  const parsedInvalid = parseSqlTables(invalidSql);
  assert.equal(parsedInvalid.status, 'UNRESOLVED');
  assert.deepEqual(parsedInvalid.tables, []);
});

test('H4-3 (Negatif / Fail-Closed): Es zamanli coklu AJAX istegi, ayristirilamayan SQL ve tiklanmayan aday kurallari korunur', () => {
  const spans = parseOtelSpans(makeSmartstoreOtlpSpansFixture());
  const staticIndex = makeSmartstoreStaticIndexFixture();
  const candidate = {
    id: 'tm_81ff8f41005df519afcfe19e',
    page: '',
    selector: 'button.btn.btn-primary.entity-commit-trigger',
    interaction: 'click',
    source: { file: 'src/Smartstore.Web/Areas/Admin/Views/Product/Edit.cshtml', line: 31 },
    flags: ['PAGE_UNKNOWN']
  };
  const staticFallback = { id: candidate.id, chainConfidence: 0, links: [] };

  // 1. Eş zamanlı iki AJAX isteği -> OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS
  const concurrentRes = buildHybridChainForCandidate({
    candidate,
    staticResult: staticFallback,
    clickEvent: {
      selector: candidate.selector,
      interaction: 'click',
      networkCandidates: [
        { method: 'POST', url: 'http://127.0.0.1:15491/admin/product/edit/1/', requestTimestampUnixNano: 1793660006000000000 },
        { method: 'POST', url: 'http://127.0.0.1:15491/admin/product/loadeditab/1', requestTimestampUnixNano: 1793660006005000000 }
      ]
    },
    spans,
    staticIndex
  });
  assert.equal(concurrentRes.observedBound, false);
  assert.equal(concurrentRes.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');
  assert.deepEqual(concurrentRes.observedTables, []);

  // 2. Ayrıştırılamayan dinamik/SP SQL -> OBSERVED_WITH_AMBIGUOUS_SQL, confidence 0
  const opaqueSpans = spans.map(s =>
    s.spanId === 'db40000000000801'
      ? { ...s, dbStatement: 'EXEC sp_UpdateModuleSetting @p0', dbQueryText: 'EXEC sp_UpdateModuleSetting @p0' }
      : s
  );
  const ambiguousSqlRes = buildHybridChainForCandidate({
    candidate: {
      id: 'tm_d661e5dad63344ca2377c673',
      page: '',
      selector: '#SaveConfigButton',
      interaction: 'click',
      source: { file: 'src/Smartstore.Modules/Smartstore.DevTools/Views/DevTools/Configure.cshtml', line: 12 },
      flags: ['PAGE_UNKNOWN']
    },
    staticResult: staticFallback,
    clickEvent: {
      selector: '#SaveConfigButton',
      interaction: 'click',
      method: 'POST',
      url: 'http://127.0.0.1:15491/admin/devtools/configure/',
      traceparent: '00-10112233445566778899aabbccddeef8-3011223344556608-01'
    },
    spans: opaqueSpans,
    staticIndex
  });
  assert.equal(ambiguousSqlRes.observationStatus, 'OBSERVED_WITH_AMBIGUOUS_SQL');
  assert.equal(ambiguousSqlRes.chainConfidence, 0);
  assert.deepEqual(ambiguousSqlRes.observedTables, []);

  // 3. Tıklanmamış aday -> UNCLICKED_STATIC_PRESERVED
  const unclickedRes = buildHybridChainForCandidate({
    candidate,
    staticResult: staticFallback,
    clickEvent: null,
    spans,
    staticIndex
  });
  assert.equal(unclickedRes.observedBound, false);
  assert.equal(unclickedRes.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
});

test('H4-4: wild/Smartstore uzerinde 8 etkilesim sayfa-duyarli eslemesi, 3061 tiklanmayan adayin korunmasi ve TRACE-MAP-OZET gizliligi', { skip: !existsSync(WILD_SMARTSTORE_REPO) }, () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'observe-h4-smartstore-'));
  try {
    const clicks = [
      {
        selector: '#btn-custom-price-range',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/search?q=olive',
        method: 'GET',
        url: 'http://127.0.0.1:15491/search?q=olive&p=%7E500',
        traceparent: '00-10112233445566778899aabbccddeef1-3011223344556601-01'
      },
      {
        selector: 'button.add-to-cart-button.ajax-cart-link.btn.btn-primary.px-sm-2',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/search?q=olive&p=%7E500',
        method: 'POST',
        url: 'http://127.0.0.1:15491/cart/addproductsimple/9/?forceredirection=False',
        traceparent: '00-10112233445566778899aabbccddeef2-3011223344556602-01'
      },
      {
        selector: 'input.form-check-input.select-cart-item-checkbox',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/cart',
        method: 'POST',
        url: 'http://127.0.0.1:15491/shoppingcart/updatecartitem/?origin=0',
        traceparent: '00-10112233445566778899aabbccddeef3-3011223344556603-01'
      },
      {
        selector: 'button.btn.btn-block.btn-lg.btn-login.btn-prevent-multiclick.btn-primary',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/login',
        method: 'POST',
        url: 'http://127.0.0.1:15491/login/',
        traceparent: '00-10112233445566778899aabbccddeef4-3011223344556604-01'
      },
      {
        selector: 'button.btn.btn-lg.btn-primary.new-address-next-step-button',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/checkout/billingaddress',
        method: 'POST',
        url: 'http://127.0.0.1:15491/checkout/billingaddress/',
        traceparent: '00-10112233445566778899aabbccddeef5-3011223344556605-01'
      },
      {
        selector: 'button.btn.btn-primary.entity-commit-trigger',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/admin/product/edit/1',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/product/edit/1/',
        traceparent: '00-10112233445566778899aabbccddeef6-3011223344556606-01'
      },
      {
        selector: 'select',
        interaction: 'change',
        pageUrl: 'http://127.0.0.1:15491/admin/product/list',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/product/productlist/',
        traceparent: '00-10112233445566778899aabbccddeef7-3011223344556607-01'
      },
      {
        selector: '#SaveConfigButton',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15491/admin/devtools/configure',
        method: 'POST',
        url: 'http://127.0.0.1:15491/admin/devtools/configure/',
        traceparent: '00-10112233445566778899aabbccddeef8-3011223344556608-01'
      }
    ];

    const summary = runHybridObserveAnalysis({
      repo: WILD_SMARTSTORE_REPO,
      out: tmpOut,
      spansInput: makeSmartstoreOtlpSpansFixture(),
      clicksInput: clicks
    });

    assert.equal(summary.total, 3069);
    assert.equal(summary.observedCount, 8);
    assert.equal(summary.unclickedCount, 3061);
    assert.equal(summary.staticStatus, 'statik: analiz tamamlanamadı');

    // Aynı seçiciyi paylaşan diğer modül/sayfa adayları tıklanmadı, statik korunmalı:
    // 1. OfflinePayment GenericConfigure.cshtml içindeki #SaveConfigButton
    // Discovery IDs can change with route discovery. Assert the exact source element,
    // and require uniqueness so another module cannot satisfy the negative check.
    const sourceCases = (file, selector, expectedCount = 1) => {
      const matches = summary.cases.filter(c => c.source?.file === file && c.selector === selector);
      assert.equal(matches.length, expectedCount, `Kaynak aday sayisi: ${file} ${selector}`);
      return matches;
    };
    const sourceCase = (file, selector) => sourceCases(file, selector)[0];
    const unclickedOfflinePaymentSave = sourceCase('src/Smartstore.Modules/Smartstore.OfflinePayment/Views/OfflinePayment/GenericConfigure.cshtml', '#SaveConfigButton');
    assert.equal(unclickedOfflinePaymentSave.observedBound, false);
    assert.equal(unclickedOfflinePaymentSave.observationStatus, 'UNCLICKED_STATIC_PRESERVED');

    // 2. Product/Create.cshtml içindeki button.btn.btn-primary.entity-commit-trigger
    const unclickedCreateSave = sourceCase('src/Smartstore.Web/Areas/Admin/Views/Product/Create.cshtml', 'button.btn.btn-primary.entity-commit-trigger');
    assert.equal(unclickedCreateSave.observedBound, false);
    assert.equal(unclickedCreateSave.observationStatus, 'UNCLICKED_STATIC_PRESERVED');

    // 3. Checkout/ShippingAddress.cshtml içindeki button.btn.btn-lg.btn-primary.new-address-next-step-button
    const unclickedShippingNext = sourceCase('src/Smartstore.Web/Views/Checkout/ShippingAddress.cshtml', 'button.btn.btn-lg.btn-primary.new-address-next-step-button');
    assert.equal(unclickedShippingNext.observedBound, false);
    assert.equal(unclickedShippingNext.observationStatus, 'UNCLICKED_STATIC_PRESERVED');

    // 4. CartItem.BundleItems.cshtml içindeki input.form-check-input.select-cart-item-checkbox
    // Four conditional source elements share this selector; all must stay unclicked.
    for (const unclickedBundleCheckbox of sourceCases('src/Smartstore.Web/Views/Shared/Partials/CartItem.BundleItems.cshtml', 'input.form-check-input.select-cart-item-checkbox', 4)) {
      assert.equal(unclickedBundleCheckbox.observedBound, false);
      assert.equal(unclickedBundleCheckbox.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
    }

    // Gizlilik: TRACE-MAP-OZET.txt içinde SQL metni veya tablo adı sızmaz
    const ozet = readFileSync(join(tmpOut, 'TRACE-MAP-OZET.txt'), 'utf8');
    assert.match(ozet, /ADAY_SAYISI=3069/);
    assert.match(ozet, /CONFIRMED=0/);
    assert.doesNotMatch(ozet, /WRONG_CONFIRMED/);
    assert.doesNotMatch(ozet, /\b(?:ShoppingCartItem|CustomerRoleMapping|LocalizedProperty|UrlRecord|ActivityLog|SELECT|INSERT|UPDATE|DELETE)\b/i);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
