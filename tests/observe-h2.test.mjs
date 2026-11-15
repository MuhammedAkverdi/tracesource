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

const WILD_ESHOP_REPO = 'C:/Users/ALİ/Desktop/banka-worktrees/wild/eShopOnWeb';
const WILD_ESHOP_INT7 = 'C:/Users/ALİ/Desktop/banka-worktrees/orchestrator/wild-out/eshop-int7';

function makeEshopOtlpSpansFixture() {
  const batch = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'eShopOnWeb.Web' } }]
        },
        scopeSpans: [
          {
            scope: { name: 'Microsoft.AspNetCore' },
            spans: [
              {
                traceId: 'bfe9db353da57df6b9cf7fb271a3582b',
                spanId: '1111222233334401',
                parentSpanId: 'ae6d38216bc167a3',
                name: 'GET /Index',
                kind: 2,
                startTimeUnixNano: '1793651953495000000',
                endTimeUnixNano: '1793651953540000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'GET' } },
                  { key: 'http.route', value: { stringValue: '/Index' } },
                  { key: 'url.path', value: { stringValue: '/' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: 'c8a50c5b22ff701ce12f7126c4ff2caa',
                spanId: '1111222233334402',
                parentSpanId: 'de2487cbcb572438',
                name: 'POST Basket/{handler?}',
                kind: 2,
                startTimeUnixNano: '1793651954115000000',
                endTimeUnixNano: '1793651954300000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Basket/{handler?}' } },
                  { key: 'url.path', value: { stringValue: '/Basket' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '0c243395a3afa76abdc3a966f5d252ea',
                spanId: '1111222233334403',
                parentSpanId: '60564e61ab08b993',
                name: 'POST Basket/{handler?}',
                kind: 2,
                startTimeUnixNano: '1793651954926000000',
                endTimeUnixNano: '1793651954990000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Basket/{handler?}' } },
                  { key: 'url.path', value: { stringValue: '/Basket/Update' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: 'd21be5460a42fe9a4e61904b4f0daf77',
                spanId: '1111222233334404',
                parentSpanId: 'a7c2e23d3b9b8293',
                name: 'POST Identity/Account/Login',
                kind: 2,
                startTimeUnixNano: '1793651956025000000',
                endTimeUnixNano: '1793651956185000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Identity/Account/Login' } },
                  { key: 'url.path', value: { stringValue: '/Identity/Account/Login' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: '1111222233334405',
                parentSpanId: '648737722606eaab',
                name: 'POST Basket/Checkout',
                kind: 2,
                startTimeUnixNano: '1793651956620000000',
                endTimeUnixNano: '1793651956690000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Basket/Checkout' } },
                  { key: 'url.path', value: { stringValue: '/Basket/Checkout' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              },
              {
                traceId: '8e23585e4856cfad22fc4c3e8d98954c',
                spanId: '1111222233334406',
                parentSpanId: 'a816c44aba0fb7a9',
                name: 'GET order/detail/{orderId}',
                kind: 2,
                startTimeUnixNano: '1793651957605000000',
                endTimeUnixNano: '1793651957650000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'GET' } },
                  { key: 'http.route', value: { stringValue: 'order/detail/{orderId}' } },
                  { key: 'url.path', value: { stringValue: '/order/detail/1' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } }
                ]
              },
              {
                traceId: '8c5fa9358cf809255026fd8af636b90f',
                spanId: '1111222233334407',
                parentSpanId: 'b2a1c6e9d9cc88df',
                name: 'POST Admin/EditCatalogItem',
                kind: 2,
                startTimeUnixNano: '1793651958665000000',
                endTimeUnixNano: '1793651958678000000',
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'http.route', value: { stringValue: 'Admin/EditCatalogItem' } },
                  { key: 'url.path', value: { stringValue: '/Admin/EditCatalogItem' } },
                  { key: 'http.response.status_code', value: { intValue: 302 } }
                ]
              }
            ]
          },
          {
            scope: { name: 'OpenTelemetry.Instrumentation.EntityFrameworkCore' },
            spans: [
              // Click 1: catalog-filter
              {
                traceId: 'bfe9db353da57df6b9cf7fb271a3582b',
                spanId: 'db00000000000101',
                parentSpanId: '1111222233334401',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651953500000000',
                endTimeUnixNano: '1793651953510000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."CatalogBrandId", "c"."CatalogTypeId", "c"."Description", "c"."Name", "c"."PictureUri", "c"."Price" FROM "Catalog" AS "c" WHERE "c"."CatalogBrandId" = @__brandId_0 LIMIT @__p_2 OFFSET @__p_1' } }
                ]
              },
              {
                traceId: 'bfe9db353da57df6b9cf7fb271a3582b',
                spanId: 'db00000000000102',
                parentSpanId: '1111222233334401',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651953512000000',
                endTimeUnixNano: '1793651953516000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Brand" FROM "CatalogBrands" AS "c"' } }
                ]
              },
              {
                traceId: 'bfe9db353da57df6b9cf7fb271a3582b',
                spanId: 'db00000000000103',
                parentSpanId: '1111222233334401',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651953517000000',
                endTimeUnixNano: '1793651953520000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Type" FROM "CatalogTypes" AS "c"' } }
                ]
              },
              // Click 2: add-to-basket (includes EF Core 8 FROM json_each TVF)
              {
                traceId: 'c8a50c5b22ff701ce12f7126c4ff2caa',
                spanId: 'db00000000000201',
                parentSpanId: '1111222233334402',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651954120000000',
                endTimeUnixNano: '1793651954130000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Name", "c"."Price" FROM "Catalog" AS "c" WHERE "c"."Id" IN (SELECT "i"."value" FROM json_each(@__ids_0) AS "i")' } }
                ]
              },
              {
                traceId: 'c8a50c5b22ff701ce12f7126c4ff2caa',
                spanId: 'db00000000000202',
                parentSpanId: '1111222233334402',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793651954135000000',
                endTimeUnixNano: '1793651954145000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "Baskets" ("BuyerId") VALUES (@p0) RETURNING "Id";' } }
                ]
              },
              {
                traceId: 'c8a50c5b22ff701ce12f7126c4ff2caa',
                spanId: 'db00000000000203',
                parentSpanId: '1111222233334402',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793651954150000000',
                endTimeUnixNano: '1793651954160000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "BasketItems" ("BasketId", "CatalogItemId", "Quantity", "UnitPrice") VALUES (@p0, @p1, @p2, @p3) RETURNING "Id";' } }
                ]
              },
              // Click 3: basket-update
              {
                traceId: '0c243395a3afa76abdc3a966f5d252ea',
                spanId: 'db00000000000301',
                parentSpanId: '1111222233334403',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651954930000000',
                endTimeUnixNano: '1793651954940000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "t"."Id", "t"."BuyerId", "b0"."Id", "b0"."Quantity" FROM (SELECT "b"."Id", "b"."BuyerId" FROM "Baskets" AS "b" WHERE "b"."BuyerId" = @__buyerId_0 LIMIT 1) AS "t" LEFT JOIN "BasketItems" AS "b0" ON "t"."Id" = "b0"."BasketId"' } }
                ]
              },
              {
                traceId: '0c243395a3afa76abdc3a966f5d252ea',
                spanId: 'db00000000000302',
                parentSpanId: '1111222233334403',
                name: 'UPDATE',
                kind: 3,
                startTimeUnixNano: '1793651954945000000',
                endTimeUnixNano: '1793651954955000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'UPDATE "BasketItems" SET "Quantity" = @p0 WHERE "Id" = @p1 RETURNING 1;' } }
                ]
              },
              {
                traceId: '0c243395a3afa76abdc3a966f5d252ea',
                spanId: 'db00000000000303',
                parentSpanId: '1111222233334403',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651954960000000',
                endTimeUnixNano: '1793651954970000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Name" FROM "Catalog" AS "c" WHERE "c"."Id" IN (SELECT "i"."value" FROM json_each(@__ids_0) AS "i")' } }
                ]
              },
              // Click 4: identity-login
              {
                traceId: 'd21be5460a42fe9a4e61904b4f0daf77',
                spanId: 'db00000000000401',
                parentSpanId: '1111222233334404',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651956030000000',
                endTimeUnixNano: '1793651956040000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "a"."Id", "a"."Email", "a"."PasswordHash" FROM "AspNetUsers" AS "a" WHERE "a"."NormalizedUserName" = @__normalizedUserName_0 LIMIT 1' } }
                ]
              },
              {
                traceId: 'd21be5460a42fe9a4e61904b4f0daf77',
                spanId: 'db00000000000402',
                parentSpanId: '1111222233334404',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651956045000000',
                endTimeUnixNano: '1793651956055000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "a0"."Name" FROM "AspNetUserRoles" AS "a" INNER JOIN "AspNetRoles" AS "a0" ON "a"."RoleId" = "a0"."Id" WHERE "a"."UserId" = @__userId_0' } }
                ]
              },
              {
                traceId: 'd21be5460a42fe9a4e61904b4f0daf77',
                spanId: 'db00000000000403',
                parentSpanId: '1111222233334404',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793651956060000000',
                endTimeUnixNano: '1793651956070000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "Baskets" ("BuyerId") VALUES (@p0) RETURNING "Id";' } }
                ]
              },
              {
                traceId: 'd21be5460a42fe9a4e61904b4f0daf77',
                spanId: 'db00000000000404',
                parentSpanId: '1111222233334404',
                name: 'DELETE',
                kind: 3,
                startTimeUnixNano: '1793651956075000000',
                endTimeUnixNano: '1793651956085000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'DELETE FROM "BasketItems" WHERE "Id" = @p0 RETURNING 1;' } }
                ]
              },
              // Click 5: basket-checkout
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: 'db00000000000501',
                parentSpanId: '1111222233334405',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651956625000000',
                endTimeUnixNano: '1793651956635000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Name", "c"."Price" FROM "Catalog" AS "c" WHERE "c"."Id" IN (SELECT "i"."value" FROM json_each(@__ids_0) AS "i")' } }
                ]
              },
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: 'db00000000000502',
                parentSpanId: '1111222233334405',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793651956640000000',
                endTimeUnixNano: '1793651956650000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "Orders" ("BuyerId", "OrderDate", "ShipToAddress_City") VALUES (@p0, @p1, @p2) RETURNING "Id";' } }
                ]
              },
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: 'db00000000000503',
                parentSpanId: '1111222233334405',
                name: 'INSERT',
                kind: 3,
                startTimeUnixNano: '1793651956652000000',
                endTimeUnixNano: '1793651956660000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'INSERT INTO "OrderItems" ("OrderId", "UnitPrice", "Units") VALUES (@p0, @p1, @p2) RETURNING "Id";' } }
                ]
              },
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: 'db00000000000504',
                parentSpanId: '1111222233334405',
                name: 'DELETE',
                kind: 3,
                startTimeUnixNano: '1793651956662000000',
                endTimeUnixNano: '1793651956670000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'DELETE FROM "BasketItems" WHERE "Id" = @p0 RETURNING 1;' } }
                ]
              },
              {
                traceId: '80c094fd33e01a82fbd245efd6257702',
                spanId: 'db00000000000505',
                parentSpanId: '1111222233334405',
                name: 'DELETE',
                kind: 3,
                startTimeUnixNano: '1793651956672000000',
                endTimeUnixNano: '1793651956680000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'DELETE FROM "Baskets" WHERE "Id" = @p0 RETURNING 1;' } }
                ]
              },
              // Click 6: my-orders-detail (MVC + MediatR)
              {
                traceId: '8e23585e4856cfad22fc4c3e8d98954c',
                spanId: 'db00000000000601',
                parentSpanId: '1111222233334406',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651957610000000',
                endTimeUnixNano: '1793651957625000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "t"."Id", "t"."BuyerId", "o0"."Id", "o0"."OrderId", "o0"."UnitPrice" FROM (SELECT "o"."Id", "o"."BuyerId" FROM "Orders" AS "o" WHERE "o"."Id" = @__orderId_0 LIMIT 1) AS "t" LEFT JOIN "OrderItems" AS "o0" ON "t"."Id" = "o0"."OrderId"' } }
                ]
              },
              {
                traceId: '8e23585e4856cfad22fc4c3e8d98954c',
                spanId: 'db00000000000602',
                parentSpanId: '1111222233334406',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651957630000000',
                endTimeUnixNano: '1793651957640000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT COALESCE(SUM("b0"."Quantity"), 0) FROM "Baskets" AS "b" INNER JOIN "BasketItems" AS "b0" ON "b"."Id" = "b0"."BasketId" WHERE "b"."BuyerId" = @__username_0' } }
                ]
              },
              // Click 7: admin-edit-save
              {
                traceId: '8c5fa9358cf809255026fd8af636b90f',
                spanId: 'db00000000000701',
                parentSpanId: '1111222233334407',
                name: 'SELECT',
                kind: 3,
                startTimeUnixNano: '1793651958668000000',
                endTimeUnixNano: '1793651958671000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'SELECT "c"."Id", "c"."Name", "c"."Price" FROM "Catalog" AS "c" WHERE "c"."Id" = @__p_0 LIMIT 1' } }
                ]
              },
              {
                traceId: '8c5fa9358cf809255026fd8af636b90f',
                spanId: 'db00000000000702',
                parentSpanId: '1111222233334407',
                name: 'UPDATE',
                kind: 3,
                startTimeUnixNano: '1793651958672000000',
                endTimeUnixNano: '1793651958676000000',
                attributes: [
                  { key: 'db.system', value: { stringValue: 'sqlite' } },
                  { key: 'db.statement', value: { stringValue: 'UPDATE "Catalog" SET "CatalogBrandId" = @p0, "CatalogTypeId" = @p1, "Description" = @p2, "Name" = @p3, "PictureUri" = @p4, "Price" = @p5 WHERE "Id" = @p6 RETURNING 1;' } }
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

function makeEshopCatalogMetadataFixture() {
  const catalog = {
    types: [
      {
        name: 'IndexModel',
        file: 'src/Web/Pages/Index.cshtml.cs',
        line: 7,
        bases: ['PageModel'],
        methods: [
          {
            name: 'OnGet',
            line: 18,
            calls: [{ name: 'GetCatalogItems', receiver: '_catalogViewModelService', receiverType: 'ICatalogViewModelService', line: 20 }]
          }
        ]
      },
      {
        name: 'CachedCatalogViewModelService',
        file: 'src/Web/Services/CachedCatalogViewModelService.cs',
        line: 10,
        bases: ['ICatalogViewModelService'],
        methods: [
          {
            name: 'GetCatalogItems',
            line: 31,
            calls: [{ name: 'GetCatalogItems', receiver: '_catalogViewModelService', receiverType: 'CatalogViewModelService', line: 38 }]
          }
        ]
      },
      {
        name: 'CatalogViewModelService',
        file: 'src/Web/Services/CatalogViewModelService.cs',
        line: 18,
        bases: ['ICatalogViewModelService'],
        methods: [
          {
            name: 'GetCatalogItems',
            line: 40,
            calls: [
              { name: 'ListAsync', receiver: '_itemRepository', receiverType: 'IRepository<CatalogItem>', line: 49 },
              { name: 'CountAsync', receiver: '_itemRepository', receiverType: 'IRepository<CatalogItem>', line: 50 }
            ]
          }
        ]
      },
      {
        name: 'IndexModel',
        file: 'src/Web/Pages/Basket/Index.cshtml.cs',
        line: 11,
        bases: ['PageModel'],
        methods: [
          {
            name: 'OnPost',
            line: 33,
            calls: [
              { name: 'GetByIdAsync', receiver: '_itemRepository', receiverType: 'IRepository<CatalogItem>', line: 40 },
              { name: 'AddItemToBasket', receiver: '_basketService', receiverType: 'IBasketService', line: 47 },
              { name: 'Map', receiver: '_basketViewModelService', receiverType: 'IBasketViewModelService', line: 50 }
            ]
          },
          {
            name: 'OnPostUpdate',
            line: 55,
            calls: [
              { name: 'GetOrCreateBasketForUser', receiver: '_basketViewModelService', receiverType: 'IBasketViewModelService', line: 62 },
              { name: 'SetQuantities', receiver: '_basketService', receiverType: 'IBasketService', line: 64 },
              { name: 'Map', receiver: '_basketViewModelService', receiverType: 'IBasketViewModelService', line: 65 }
            ]
          }
        ]
      },
      {
        name: 'LoginModel',
        file: 'src/Web/Areas/Identity/Pages/Account/Login.cshtml.cs',
        line: 14,
        bases: ['PageModel'],
        methods: [
          {
            name: 'OnPostAsync',
            line: 68,
            calls: [
              { name: 'PasswordSignInAsync', receiver: '_signInManager', receiverType: 'SignInManager<ApplicationUser>', line: 77 },
              { name: 'TransferAnonymousBasketToUserAsync', receiver: '', receiverType: null, line: 83 }
            ]
          },
          {
            name: 'TransferAnonymousBasketToUserAsync',
            line: 106,
            calls: [
              { name: 'TransferBasketAsync', receiver: '_basketService', receiverType: 'IBasketService', line: 114 }
            ]
          }
        ]
      },
      {
        name: 'CheckoutModel',
        file: 'src/Web/Pages/Basket/Checkout.cshtml.cs',
        line: 15,
        bases: ['PageModel'],
        methods: [
          {
            name: 'OnPost',
            line: 44,
            calls: [
              { name: 'SetBasketModelAsync', receiver: '', receiverType: null, line: 48 },
              { name: 'SetQuantities', receiver: '_basketService', receiverType: 'IBasketService', line: 56 },
              { name: 'CreateOrderAsync', receiver: '_orderService', receiverType: 'IOrderService', line: 57 },
              { name: 'DeleteBasketAsync', receiver: '_basketService', receiverType: 'IBasketService', line: 58 }
            ]
          },
          {
            name: 'SetBasketModelAsync',
            line: 70,
            calls: [
              { name: 'GetOrCreateBasketForUser', receiver: '_basketViewModelService', receiverType: 'IBasketViewModelService', line: 75 }
            ]
          }
        ]
      },
      {
        name: 'EditCatalogItemModel',
        file: 'src/Web/Pages/Admin/EditCatalogItem.cshtml.cs',
        line: 12,
        bases: ['PageModel'],
        methods: [
          {
            name: 'OnPostAsync',
            line: 29,
            calls: [
              { name: 'UpdateCatalogItem', receiver: '_catalogItemViewModelService', receiverType: 'ICatalogItemViewModelService', line: 33 }
            ]
          }
        ]
      },
      {
        name: 'OrderController',
        file: 'src/Web/Controllers/OrderController.cs',
        line: 13,
        bases: ['Controller'],
        attributes: [{ name: 'Route', value: '[controller]/[action]' }],
        methods: [
          {
            name: 'Detail',
            line: 32,
            attributes: [{ name: 'HttpGet', value: '{orderId}' }],
            calls: [
              { name: 'Send', receiver: '_mediator', receiverType: 'IMediator', argumentTypes: ['GetOrderDetails'], line: 35 }
            ]
          }
        ]
      },
      {
        name: 'GetOrderDetailsHandler',
        file: 'src/Web/Features/OrderDetails/GetOrderDetailsHandler.cs',
        line: 9,
        bases: ['IRequestHandler<GetOrderDetails,OrderDetailViewModel?>'],
        methods: [
          {
            name: 'Handle',
            line: 18,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_orderRepository', receiverType: 'IReadRepository<Order>', line: 22 }
            ]
          }
        ]
      },
      {
        name: 'BasketService',
        file: 'src/ApplicationCore/Services/BasketService.cs',
        line: 11,
        bases: ['IBasketService'],
        methods: [
          {
            name: 'AddItemToBasket',
            line: 23,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 26 },
              { name: 'AddAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 31 },
              { name: 'UpdateAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 36 }
            ]
          },
          {
            name: 'DeleteBasketAsync',
            line: 40,
            calls: [
              { name: 'GetByIdAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 42 },
              { name: 'DeleteAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 44 }
            ]
          },
          {
            name: 'SetQuantities',
            line: 47,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 50 },
              { name: 'UpdateAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 62 }
            ]
          },
          {
            name: 'TransferBasketAsync',
            line: 66,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 69 },
              { name: 'AddAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 76 },
              { name: 'UpdateAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 82 },
              { name: 'DeleteAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 83 }
            ]
          }
        ]
      },
      {
        name: 'OrderService',
        file: 'src/ApplicationCore/Services/OrderService.cs',
        line: 12,
        bases: ['IOrderService'],
        methods: [
          {
            name: 'CreateOrderAsync',
            line: 30,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 33 },
              { name: 'ListAsync', receiver: '_itemRepository', receiverType: 'IRepository<CatalogItem>', line: 39 },
              { name: 'AddAsync', receiver: '_orderRepository', receiverType: 'IRepository<Order>', line: 51 }
            ]
          }
        ]
      },
      {
        name: 'BasketViewModelService',
        file: 'src/Web/Services/BasketViewModelService.cs',
        line: 10,
        bases: ['IBasketViewModelService'],
        methods: [
          {
            name: 'GetOrCreateBasketForUser',
            line: 28,
            calls: [
              { name: 'FirstOrDefaultAsync', receiver: '_basketRepository', receiverType: 'IRepository<Basket>', line: 31 }
            ]
          },
          {
            name: 'Map',
            line: 77,
            calls: [
              { name: 'GetBasketItems', receiver: '', receiverType: null, line: 83 }
            ]
          },
          {
            name: 'GetBasketItems',
            line: 53,
            calls: [
              { name: 'ListAsync', receiver: '_itemRepository', receiverType: 'IRepository<CatalogItem>', line: 56 }
            ]
          }
        ]
      },
      {
        name: 'CatalogItemViewModelService',
        file: 'src/Web/Services/CatalogItemViewModelService.cs',
        line: 9,
        bases: ['ICatalogItemViewModelService'],
        methods: [
          {
            name: 'UpdateCatalogItem',
            line: 18,
            calls: [
              { name: 'GetByIdAsync', receiver: '_catalogItemRepository', receiverType: 'IRepository<CatalogItem>', line: 20 },
              { name: 'UpdateAsync', receiver: '_catalogItemRepository', receiverType: 'IRepository<CatalogItem>', line: 26 }
            ]
          }
        ]
      },
      {
        name: 'EfRepository',
        file: 'src/Infrastructure/Data/EfRepository.cs',
        line: 8,
        bases: ['RepositoryBase<T>', 'IReadRepository<T>', 'IRepository<T>'],
        methods: []
      },
      {
        name: 'CatalogContext',
        file: 'src/Infrastructure/Data/CatalogContext.cs',
        line: 9,
        bases: ['DbContext'],
        properties: [
          { name: 'Baskets', type: 'DbSet<Basket>', line: 14 },
          { name: 'CatalogItems', type: 'DbSet<CatalogItem>', line: 15 },
          { name: 'CatalogBrands', type: 'DbSet<CatalogBrand>', line: 16 },
          { name: 'CatalogTypes', type: 'DbSet<CatalogType>', line: 17 },
          { name: 'Orders', type: 'DbSet<Order>', line: 18 },
          { name: 'OrderItems', type: 'DbSet<OrderItem>', line: 19 },
          { name: 'BasketItems', type: 'DbSet<BasketItem>', line: 20 }
        ],
        methods: []
      },
      {
        name: 'AppIdentityDbContext',
        file: 'src/Infrastructure/Identity/AppIdentityDbContext.cs',
        line: 7,
        bases: ['IdentityDbContext<ApplicationUser>'],
        methods: []
      }
    ]
  };

  const efModel = {
    mappings: [
      {
        status: 'UNVERIFIED',
        strategy: 'DEFAULT',
        table: 'Catalog',
        entity: 'Microsoft.eShopWeb.ApplicationCore.Entities.CatalogItem',
        context: 'Microsoft.eShopWeb.Infrastructure.Data.CatalogContext',
        confidence: 0.45,
        reasons: ['EF_FLUENT_TABLE'],
        evidence: [{ file: 'src/Infrastructure/Data/Config/CatalogItemConfiguration.cs', line: 11 }]
      }
    ]
  };

  return buildStaticRouteAndEfIndex({ catalog, efModel, sources: new Map() });
}

test('H2-1: eShopOnWeb 7 gercek etkilesim span fiksturunden Razor Pages, Decorator servis, MediatR, EfRepository ve EF tablolarini uctan uca baglar', () => {
  const spans = parseOtelSpans(makeEshopOtlpSpansFixture());
  const staticIndex = makeEshopCatalogMetadataFixture();

  const casesSpec = [
    {
      candidate: {
        id: 'tm_0e2700268ca8a6b9420daaf1',
        page: '',
        selector: 'input.esh-catalog-send',
        interaction: 'click',
        source: { file: 'src/Web/Pages/Index.cshtml', line: 20 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'input.esh-catalog-send',
        interaction: 'click',
        method: 'GET',
        url: 'http://127.0.0.1:15291/?CatalogModel.BrandFilterApplied=2&CatalogModel.TypesFilterApplied=All',
        traceparent: '00-bfe9db353da57df6b9cf7fb271a3582b-ae6d38216bc167a3-01'
      },
      expectedWebAction: 'src/Web/Pages/Index.cshtml.cs:18',
      expectedService: 'src/Web/Services/CatalogViewModelService.cs:40',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Catalog', 'CatalogBrands', 'CatalogTypes']
    },
    {
      candidate: {
        id: 'tm_e736d2be017a9b0a9f78776f',
        page: '',
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        source: { file: 'src/Web/Pages/Shared/_product.cshtml', line: 5 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket',
        traceparent: '00-c8a50c5b22ff701ce12f7126c4ff2caa-de2487cbcb572438-01'
      },
      expectedWebAction: 'src/Web/Pages/Basket/Index.cshtml.cs:33',
      expectedService: 'src/ApplicationCore/Services/BasketService.cs:23',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Catalog', 'Baskets', 'BasketItems']
    },
    {
      candidate: {
        id: 'tm_72364aaf4dd527017792bf7e',
        page: '',
        selector: 'button.btn.esh-basket-checkout',
        interaction: 'click',
        source: { file: 'src/Web/Pages/Basket/Index.cshtml', line: 70 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'button.btn.esh-basket-checkout',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket/Update',
        traceparent: '00-0c243395a3afa76abdc3a966f5d252ea-60564e61ab08b993-01'
      },
      expectedWebAction: 'src/Web/Pages/Basket/Index.cshtml.cs:55',
      expectedService: 'src/ApplicationCore/Services/BasketService.cs:47',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Baskets', 'BasketItems', 'Catalog']
    },
    {
      candidate: {
        id: 'tm_ef879806f4d7a5617ef780d8',
        page: '',
        selector: 'button.btn.btn-default',
        interaction: 'click',
        source: { file: 'src/Web/Areas/Identity/Pages/Account/Login.cshtml', line: 36 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'button.btn.btn-default',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Identity/Account/Login?ReturnUrl=%2FBasket%2FCheckout',
        traceparent: '00-d21be5460a42fe9a4e61904b4f0daf77-a7c2e23d3b9b8293-01'
      },
      expectedWebAction: 'src/Web/Areas/Identity/Pages/Account/Login.cshtml.cs:68',
      expectedService: 'src/ApplicationCore/Services/BasketService.cs:66',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['AspNetUsers', 'AspNetUserRoles', 'AspNetRoles', 'Baskets', 'BasketItems']
    },
    {
      candidate: {
        id: 'tm_1b7524c03c5c83dabd6d61f0',
        page: '',
        selector: 'input.btn.esh-basket-checkout',
        interaction: 'click',
        source: { file: 'src/Web/Pages/Basket/Checkout.cshtml', line: 70 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'input.btn.esh-basket-checkout',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket/Checkout',
        traceparent: '00-80c094fd33e01a82fbd245efd6257702-648737722606eaab-01'
      },
      expectedWebAction: 'src/Web/Pages/Basket/Checkout.cshtml.cs:44',
      expectedService: 'src/ApplicationCore/Services/OrderService.cs:30',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Catalog', 'Orders', 'OrderItems', 'BasketItems', 'Baskets']
    },
    {
      candidate: {
        id: 'tm_21107d6f15208f9c29e8fc4e',
        page: '/Order/MyOrders',
        selector: 'a.esh-orders-link',
        interaction: 'click',
        source: { file: 'src/Web/Views/Order/MyOrders.cshtml', line: 26 },
        flags: ['SELECTOR_NON_UNIQUE', 'DYNAMIC_MARKUP']
      },
      click: {
        selector: 'a.esh-orders-link',
        interaction: 'click',
        method: 'GET',
        url: 'http://127.0.0.1:15291/order/detail/1',
        traceparent: '00-8e23585e4856cfad22fc4c3e8d98954c-a816c44aba0fb7a9-01'
      },
      expectedWebAction: 'src/Web/Controllers/OrderController.cs:32',
      expectedService: 'src/Web/Features/OrderDetails/GetOrderDetailsHandler.cs:18',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Orders', 'OrderItems', 'Baskets', 'BasketItems']
    },
    {
      candidate: {
        id: 'tm_34997e1eaa45c12709163a0f',
        page: '',
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        source: { file: 'src/Web/Pages/Admin/EditCatalogItem.cshtml', line: 28 },
        flags: ['PAGE_UNKNOWN']
      },
      click: {
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Admin/EditCatalogItem',
        traceparent: '00-8c5fa9358cf809255026fd8af636b90f-b2a1c6e9d9cc88df-01'
      },
      expectedWebAction: 'src/Web/Pages/Admin/EditCatalogItem.cshtml.cs:29',
      expectedService: 'src/Web/Services/CatalogItemViewModelService.cs:18',
      expectedRepo: 'src/Infrastructure/Data/EfRepository.cs:8',
      expectedTables: ['Catalog']
    }
  ];

  for (const item of casesSpec) {
    const hybrid = buildHybridChainForCandidate({
      candidate: item.candidate,
      staticResult: { id: item.candidate.id, chainConfidence: 0, links: [{ kind: 'UNRESOLVED', file: item.candidate.source.file, line: item.candidate.source.line, confidence: 0, reasons: ['PAGE_UNKNOWN'] }] },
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
    assert.ok(svcLinks.includes(item.expectedService), `Expected service ${item.expectedService} in ${svcLinks.join(', ')}`);

    const repoLink = hybrid.links.find(l => l.kind === 'REPOSITORY');
    assert.equal(`${repoLink.file}:${repoLink.line}`, item.expectedRepo);

    const tableLinks = hybrid.links.filter(l => l.kind === 'TABLE');
    assert.ok(tableLinks.every(tl => Boolean(tl.file && tl.line)), `All table links must resolve static file:line for ${item.candidate.id}`);

    const view = buildTraceBrowserEvidenceView(hybrid, '88c0d74c');
    assert.equal(view.statusLevel, 'GOZLENDI');
    assert.ok(view.cards.some(c => c.type === 'REPOSITORY' && c.content.includes('EfRepository.cs:8')));
  }
});

test('H2-2: EF Core 8 SQLite json_each / OPENJSON TVF sorgularinda sahte tablo uretilmez', () => {
  const sql = 'SELECT "c"."Id", "c"."Name" FROM "Catalog" AS "c" WHERE "c"."Id" IN (SELECT "i"."value" FROM json_each(@__ids_0) AS "i")';
  const parsed = parseSqlTables(sql);
  assert.equal(parsed.status, 'RESOLVED');
  assert.deepEqual(parsed.tables, ['Catalog']);
  assert.ok(!parsed.tables.includes('json_each'));
});

test('H2-3 (Negatif / Fail-Closed): Blazor es zamanli coklu istek, ayristirilamayan SQL ve eslesmeyen span reddedilir', () => {
  const spans = parseOtelSpans(makeEshopOtlpSpansFixture());
  const staticIndex = makeEshopCatalogMetadataFixture();
  const candidate = {
    id: 'tm_34997e1eaa45c12709163a0f',
    page: '',
    selector: 'input.esh-catalog-button',
    interaction: 'click',
    source: { file: 'src/Web/Pages/Admin/EditCatalogItem.cshtml', line: 28 },
    flags: ['PAGE_UNKNOWN']
  };
  const staticFallback = {
    id: candidate.id,
    chainConfidence: 0,
    links: [{ kind: 'UNRESOLVED', file: candidate.source.file, line: candidate.source.line, confidence: 0, reasons: ['PAGE_UNKNOWN'] }]
  };

  // 1. Eş zamanlı iki istek (ör. Blazor SaveClick PUT /api/catalog-items + GET /api/catalog-items)
  const concurrentRes = buildHybridChainForCandidate({
    candidate,
    staticResult: staticFallback,
    clickEvent: {
      selector: 'input.esh-catalog-button',
      interaction: 'click',
      networkCandidates: [
        { method: 'PUT', url: 'http://127.0.0.1:15292/api/catalog-items', requestTimestampUnixNano: 1793651958665000000 },
        { method: 'GET', url: 'http://127.0.0.1:15292/api/catalog-items?pageSize=10', requestTimestampUnixNano: 1793651958670000000 }
      ]
    },
    spans,
    staticIndex
  });
  assert.equal(concurrentRes.observedBound, false);
  assert.equal(concurrentRes.observationStatus, 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS');
  assert.deepEqual(concurrentRes.observedTables, []);

  // 2. Ayrıştırılamayan SQL (EXEC sp_UpdateCatalogItem) -> TABLE_AMBIGUOUS, confidence 0
  const opaqueSpans = spans.map(s =>
    s.spanId === 'db00000000000701'
      ? { ...s, dbStatement: 'EXEC sp_UpdateCatalogItem @p0', dbQueryText: 'EXEC sp_UpdateCatalogItem @p0' }
      : s
  ).filter(s => s.spanId !== 'db00000000000702');

  const ambiguousSqlRes = buildHybridChainForCandidate({
    candidate,
    staticResult: staticFallback,
    clickEvent: {
      selector: 'input.esh-catalog-button',
      interaction: 'click',
      method: 'POST',
      url: 'http://127.0.0.1:15291/Admin/EditCatalogItem',
      traceparent: '00-8c5fa9358cf809255026fd8af636b90f-b2a1c6e9d9cc88df-01'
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

test('H2-4: wild/eShopOnWeb uzerinde sayfa-duyarli tiklama eslemesi ve TRACE-MAP-OZET gizliligi', { skip: !existsSync(WILD_ESHOP_REPO) }, () => {
  const tmpOut = mkdtempSync(join(tmpdir(), 'observe-h2-eshop-'));
  try {
    const clicks = [
      {
        selector: 'input.esh-catalog-send',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/',
        method: 'GET',
        url: 'http://127.0.0.1:15291/?CatalogModel.BrandFilterApplied=2&CatalogModel.TypesFilterApplied=All',
        traceparent: '00-bfe9db353da57df6b9cf7fb271a3582b-ae6d38216bc167a3-01'
      },
      {
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket',
        traceparent: '00-c8a50c5b22ff701ce12f7126c4ff2caa-de2487cbcb572438-01'
      },
      {
        selector: 'button.btn.esh-basket-checkout',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/Basket',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket/Update',
        traceparent: '00-0c243395a3afa76abdc3a966f5d252ea-60564e61ab08b993-01'
      },
      {
        selector: 'button.btn.btn-default',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/Identity/Account/Login?ReturnUrl=%2FBasket%2FCheckout',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Identity/Account/Login?ReturnUrl=%2FBasket%2FCheckout',
        traceparent: '00-d21be5460a42fe9a4e61904b4f0daf77-a7c2e23d3b9b8293-01'
      },
      {
        selector: 'input.btn.esh-basket-checkout',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/Basket/Checkout',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Basket/Checkout',
        traceparent: '00-80c094fd33e01a82fbd245efd6257702-648737722606eaab-01'
      },
      {
        selector: 'a.esh-orders-link',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/order/my-orders',
        method: 'GET',
        url: 'http://127.0.0.1:15291/order/detail/1',
        traceparent: '00-8e23585e4856cfad22fc4c3e8d98954c-a816c44aba0fb7a9-01'
      },
      {
        selector: 'input.esh-catalog-button',
        interaction: 'click',
        pageUrl: 'http://127.0.0.1:15291/Admin/EditCatalogItem?Id=1',
        method: 'POST',
        url: 'http://127.0.0.1:15291/Admin/EditCatalogItem?Id=1',
        traceparent: '00-8c5fa9358cf809255026fd8af636b90f-b2a1c6e9d9cc88df-01'
      }
    ];

    const summary = runHybridObserveAnalysis({
      repo: WILD_ESHOP_REPO,
      out: tmpOut,
      spansInput: makeEshopOtlpSpansFixture(),
      clicksInput: clicks
    });

    assert.equal(summary.total, 58);
    assert.equal(summary.observedCount, 7);
    assert.equal(summary.unclickedCount, 51);

    // _editCatalog.cshtml içindeki input.esh-catalog-button tıklanmadı, statik kalmalı
    const unclickedEditPartial = summary.cases.find(c => c.id === 'tm_8fc35914f85d2fe2ba0fb171');
    assert.equal(unclickedEditPartial.observedBound, false);
    assert.equal(unclickedEditPartial.observationStatus, 'UNCLICKED_STATIC_PRESERVED');

    // Register.cshtml içindeki button.btn.btn-default tıklanmadı, int7 (cov72 Razor Pages) statik zincirini korumalı
    const unclickedRegisterBtn = summary.cases.find(c => c.id === 'tm_5f65570581cf9cc4868c0c88');
    assert.equal(unclickedRegisterBtn.observedBound, false);
    assert.equal(unclickedRegisterBtn.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
    assert.equal(unclickedRegisterBtn.page, '/Identity/Account/Register');
    assert.ok(unclickedRegisterBtn.links.some(l => l.kind === 'WEB_ACTION' && l.file === 'src/Web/Areas/Identity/Pages/Account/Register.cshtml.cs' && l.line === 66));

    // Manage/ChangePassword.cshtml tıklanmadı, int7 (cov75 temiz zincir: tek TABLE:0 halka sonunda) statik zincirini korumalı
    const unclickedManageBtn = summary.cases.find(c => c.id === 'tm_23cefafb6f92db473c9207a4');
    assert.equal(unclickedManageBtn.observedBound, false);
    assert.equal(unclickedManageBtn.observationStatus, 'UNCLICKED_STATIC_PRESERVED');
    assert.equal(unclickedManageBtn.links.filter(l => l.kind === 'TABLE').length, 1);
    assert.equal(unclickedManageBtn.links.at(-1)?.kind, 'TABLE');

    // TRACE-MAP-OZET.txt gizlilik kontrolü: tablo veya SQL sızmaz
    const ozet = readFileSync(join(tmpOut, 'TRACE-MAP-OZET.txt'), 'utf8');
    assert.match(ozet, /ADAY_SAYISI=58/);
    assert.match(ozet, /CONFIRMED=0/);
    assert.doesNotMatch(ozet, /WRONG_CONFIRMED/);
    assert.doesNotMatch(ozet, /\b(?:Baskets|BasketItems|CatalogBrands|OrderItems|AspNetUsers|SELECT|INSERT|UPDATE|DELETE)\b/i);
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});
