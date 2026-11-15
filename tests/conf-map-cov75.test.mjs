import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { exportSummary } from '../packages/cli/src/trace-map-report.js';

function createManageFixture(extraSources = {}) {
  const sources = new Map([
    ['Web/Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Ardalis.GuardClauses" Version="4.0.0" />
    <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" />
  </ItemGroup>
</Project>`],
    ['Web/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Web.Services;
using Web.Data;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<IEmailSender, EmailSender>();
builder.Services.AddScoped<OrderRepository>();
builder.Services.AddScoped<AppDbContext>();
var app = builder.Build();
app.MapControllers();
app.Run();`],
    ['Web/Data/AppDbContext.cs', `using Microsoft.EntityFrameworkCore;
namespace Web.Data;
public class OrderRecord { public int Id { get; set; } public string Code { get; set; } }
public class AppDbContext : DbContext {
    public DbSet<OrderRecord> Orders { get; set; }
    protected override void OnModelCreating(ModelBuilder builder) {
        builder.Entity<OrderRecord>().ToTable("Orders");
    }
}
public class OrderRepository {
    private readonly AppDbContext _db;
    public OrderRepository(AppDbContext db) { _db = db; }
    public void SaveOrder(string code) {
        _db.Orders.Add(new OrderRecord { Code = code });
        _db.SaveChanges();
    }
}`],
    ['Web/Services/IEmailSender.cs', `using System.Threading.Tasks;
namespace Web.Services;
public interface IEmailSender {
    Task SendEmailAsync(string email, string subject, string message);
}
public class EmailSender : IEmailSender {
    public Task SendEmailAsync(string email, string subject, string message) => Task.CompletedTask;
}`],
    ['Web/Extensions/UrlHelperExtensions.cs', `namespace Microsoft.AspNetCore.Mvc;
public static class UrlHelperExtensions {
    public static string EmailConfirmationLink(this IUrlHelper urlHelper, string userId, string code, string scheme) {
        return urlHelper.Action("ConfirmEmail", "Account", new { userId, code }, scheme);
    }
}`],
    ['Web/Extensions/EmailSenderExtensions.cs', `using System.Text.Encodings.Web;
using System.Threading.Tasks;
using Web.Services;
namespace Web.Services;
public static class EmailSenderExtensions {
    public static Task SendEmailConfirmationAsync(this IEmailSender emailSender, string email, string link) {
        return emailSender.SendEmailAsync(email, "Confirm your email",
            $"Please confirm by clicking: <a href='{HtmlEncoder.Default.Encode(link)}'>link</a>");
    }
}`],
    ['Web/Models/ApplicationUser.cs', `namespace Web.Models;
public class ApplicationUser {
    public string Id { get; set; }
    public string Email { get; set; }
    public string UserName { get; set; }
}
public class EnableAuthenticatorViewModel {
    public string? Code { get; set; }
    public string? SharedKey { get; set; }
    public string? AuthenticatorUri { get; set; }
}
public class ChangePasswordViewModel {
    public string OldPassword { get; set; }
    public string NewPassword { get; set; }
}
public class IndexViewModel {
    public string Email { get; set; }
}`],
    ['Web/Controllers/ManageController.cs', `using System.Text;
using System.Text.Encodings.Web;
using System.Threading.Tasks;
using Ardalis.GuardClauses;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Web.Data;
using Web.Models;
using Web.Services;

namespace Web.Controllers;

[Route("[controller]/[action]")]
public class ManageController : Controller
{
    private readonly UserManager<ApplicationUser> _userManager;
    private readonly SignInManager<ApplicationUser> _signInManager;
    private readonly IEmailSender _emailSender;
    private readonly UrlEncoder _urlEncoder;
    private readonly OrderRepository _orderRepository;
    private const string AuthenticatorUriFormat = "otpauth://totp/{0}:{1}?secret={2}&issuer={0}&digits=6";

    public ManageController(
        UserManager<ApplicationUser> userManager,
        SignInManager<ApplicationUser> signInManager,
        IEmailSender emailSender,
        UrlEncoder urlEncoder,
        OrderRepository orderRepository)
    {
        _userManager = userManager;
        _signInManager = signInManager;
        _emailSender = emailSender;
        _urlEncoder = urlEncoder;
        _orderRepository = orderRepository;
    }

    [HttpGet]
    public IActionResult EnableAuthenticator() => View();

    [HttpPost]
    public async Task<IActionResult> EnableAuthenticator(EnableAuthenticatorViewModel model)
    {
        var user = await _userManager.GetUserAsync(User);
        if (!ModelState.IsValid)
        {
            await LoadSharedKeyAndQrCodeUriAsync(user, model);
            return View(model);
        }
        string verificationCode = model.Code?.Replace(" ", string.Empty).Replace("-", string.Empty) ?? "";
        var is2faTokenValid = await _userManager.VerifyTwoFactorTokenAsync(user, "Default", verificationCode);
        if (!is2faTokenValid)
        {
            ModelState.AddModelError("Code", "Verification code is invalid.");
            await LoadSharedKeyAndQrCodeUriAsync(user, model);
            return View(model);
        }
        await _userManager.SetTwoFactorEnabledAsync(user, true);
        return RedirectToAction(nameof(EnableAuthenticator));
    }

    [HttpGet]
    public IActionResult ChangePassword() => View();

    [HttpPost]
    public async Task<IActionResult> ChangePassword(ChangePasswordViewModel model)
    {
        var user = await _userManager.GetUserAsync(User);
        var result = await _userManager.ChangePasswordAsync(user, model.OldPassword, model.NewPassword);
        await _signInManager.SignInAsync(user, isPersistent: false);
        return RedirectToAction(nameof(ChangePassword));
    }

    [HttpGet]
    public IActionResult SendVerificationEmail() => View();

    [HttpPost]
    public async Task<IActionResult> SendVerificationEmail(IndexViewModel model)
    {
        var user = await _userManager.GetUserAsync(User);
        var code = await _userManager.GenerateEmailConfirmationTokenAsync(user);
        var callbackUrl = Url.EmailConfirmationLink(user.Id, code, Request.Scheme);
        Guard.Against.Null(callbackUrl, nameof(callbackUrl));
        await _emailSender.SendEmailConfirmationAsync(user.Email, callbackUrl);
        return RedirectToAction(nameof(SendVerificationEmail));
    }

    [HttpGet]
    public IActionResult LinkLogin() => View();

    [HttpPost]
    public async Task<IActionResult> LinkLogin(string provider)
    {
        await HttpContext.SignOutAsync("External");
        var redirectUrl = Url.Action(nameof(LinkLogin));
        return Challenge();
    }

    [HttpGet]
    public IActionResult PureOrderSave() => View();

    [HttpPost]
    public IActionResult PureOrderSave(EnableAuthenticatorViewModel model)
    {
        string cleaned = model.Code?.Replace(" ", string.Empty).Replace("-", string.Empty) ?? "";
        if (string.IsNullOrEmpty(cleaned))
        {
            ModelState.AddModelError("Code", "Required");
        }
        var formatted = FormatKey(cleaned);
        var qr = GenerateQrCodeUri("user@example.com", formatted);
        var returnUrl = Url.Action(nameof(PureOrderSave));
        _orderRepository.SaveOrder(qr + returnUrl);
        return RedirectToAction(nameof(PureOrderSave));
    }

    private string FormatKey(string unformattedKey)
    {
        var result = new StringBuilder();
        result.Append(unformattedKey.Substring(0, 4)).Append(" ");
        return result.ToString().ToLowerInvariant();
    }

    private string GenerateQrCodeUri(string email, string unformattedKey)
    {
        return string.Format(
            AuthenticatorUriFormat,
            _urlEncoder.Encode("eShopOnWeb"),
            _urlEncoder.Encode(email),
            unformattedKey);
    }

    private async Task LoadSharedKeyAndQrCodeUriAsync(ApplicationUser user, EnableAuthenticatorViewModel model)
    {
        var unformattedKey = await _userManager.GetAuthenticatorKeyAsync(user);
        if (string.IsNullOrEmpty(unformattedKey))
        {
            await _userManager.ResetAuthenticatorKeyAsync(user);
            unformattedKey = await _userManager.GetAuthenticatorKeyAsync(user);
        }
        model.SharedKey = FormatKey(unformattedKey);
        model.AuthenticatorUri = GenerateQrCodeUri(user.Email, unformattedKey);
    }
}`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Manage/EnableAuthenticator.cshtml', '<form action="/Manage/EnableAuthenticator" method="post"><button id="btn-enable" type="submit">Enable</button></form>'],
    ['Web/Views/Manage/ChangePassword.cshtml', '<form action="/Manage/ChangePassword" method="post"><button id="btn-change" type="submit">Change</button></form>'],
    ['Web/Views/Manage/SendVerificationEmail.cshtml', '<form action="/Manage/SendVerificationEmail" method="post"><button id="btn-verify" type="submit">Verify</button></form>'],
    ['Web/Views/Manage/LinkLogin.cshtml', '<form action="/Manage/LinkLogin" method="post"><button id="btn-link" type="submit">Link</button></form>'],
    ['Web/Views/Manage/PureOrderSave.cshtml', '<form action="/Manage/PureOrderSave" method="post"><button id="btn-pure-save" type="submit">Save</button></form>']
  ]);

  for (const [k, v] of Object.entries(extraSources)) {
    if (v === null) sources.delete(k);
    else sources.set(k, v);
  }
  return sources;
}

test('cov75 1 & 2: EnableAuthenticator emits at most 1 TABLE:0 (DATA_CONTINUATION_UNKNOWN) and deduplicates second LoadSharedKeyAndQrCodeUriAsync subtree', () => {
  const mapper = createConfidenceMapper(createManageFixture(), { semantic: false });
  const result = mapper({ id: 'cov75-enable-auth', page: '/Manage/EnableAuthenticator', selector: '#btn-enable', interaction: 'click' });

  const unknownTables = result.links.filter(l => l.kind === 'TABLE' && l.reasons?.includes('DATA_CONTINUATION_UNKNOWN'));
  assert.equal(unknownTables.length, 1, `Expected exactly 1 DATA_CONTINUATION_UNKNOWN TABLE link, got ${unknownTables.length}`);
  assert.equal(result.links.at(-1).kind, 'TABLE');
  assert.ok(result.links.at(-1).reasons.includes('DATA_CONTINUATION_UNKNOWN'));

  const helperLinks = result.links.filter(l => l.kind === 'SERVICE' && l.symbol.includes('LoadSharedKeyAndQrCodeUriAsync'));
  assert.equal(helperLinks.length, 1, 'LoadSharedKeyAndQrCodeUriAsync subtree must not be duplicated on second call in same action');
  assert.equal(helperLinks[0].visitCount, 2, 'First visit link must record visitCount = 2');
  assert.ok(helperLinks[0].reasons.some(r => r.startsWith('CALL_SITE_LINE_')), 'Must retain call site line reasons');
  assert.equal(helperLinks[0].reasons.filter(r => r.startsWith('CALL_SITE_LINE_')).length, 2, 'Both call site lines must be preserved on the deduplicated helper link');

  const formatKeyLinks = result.links.filter(l => l.kind === 'SERVICE' && l.symbol.includes('FormatKey'));
  assert.equal(formatKeyLinks.length, 1, 'Child helper FormatKey must only appear once');
  const qrLinks = result.links.filter(l => l.kind === 'SERVICE' && l.symbol.includes('GenerateQrCodeUri'));
  assert.equal(qrLinks.length, 1, 'Child helper GenerateQrCodeUri must only appear once');

  assert.ok(result.chainConfidence < 0.90, 'Chain confidence must remain < 0.90 due to unverified external UserManager calls');
});

test('cov75 3: pure BCL (string.IsNullOrEmpty, string.Format, chained StringBuilder.Append, chained string?.Replace) and pure MVC (ModelState.AddModelError, Url.Action, UrlEncoder.Encode) do not emit UNRESOLVED or block proven table', () => {
  const mapper = createConfidenceMapper(createManageFixture(), { semantic: false });
  const result = mapper({ id: 'cov75-pure-save', page: '/Manage/PureOrderSave', selector: '#btn-pure-save', interaction: 'click' });

  const unresolved = result.links.filter(l => l.kind === 'UNRESOLVED');
  assert.equal(unresolved.length, 0, `Expected 0 UNRESOLVED links for pure BCL/MVC calls, got: ${JSON.stringify(unresolved)}`);

  const unknownTables = result.links.filter(l => l.kind === 'TABLE' && l.reasons?.includes('DATA_CONTINUATION_UNKNOWN'));
  assert.equal(unknownTables.length, 0, 'Proven table must not be accompanied by DATA_CONTINUATION_UNKNOWN');

  const ordersTable = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'Orders');
  assert.ok(ordersTable, 'Proven table Orders must be retained');
});

test('cov75 3c: HttpContext.SignOutAsync remains visible as external effect with EXTERNAL_FRAMEWORK_CALL and does NOT emit TABLE:0', () => {
  const mapper = createConfidenceMapper(createManageFixture(), { semantic: false });
  const result = mapper({ id: 'cov75-signout', page: '/Manage/LinkLogin', selector: '#btn-link', interaction: 'click' });

  const signOutLink = result.links.find(l => l.symbol === 'HttpContext.SignOutAsync');
  assert.ok(signOutLink, `HttpContext.SignOutAsync must be visible in chain, got: ${JSON.stringify(result.links)}`);
  assert.ok(signOutLink.reasons.includes('EXTERNAL_FRAMEWORK_CALL'));
  assert.ok(signOutLink.confidence < 0.90);

  const tables = result.links.filter(l => l.kind === 'TABLE');
  assert.equal(tables.length, 0, `HttpContext.SignOutAsync (cookie effect) + Url.Action must not emit TABLE:0, got: ${JSON.stringify(tables)}`);
  assert.ok(result.chainConfidence < 0.90, 'Chain with external auth side effect must remain < 0.90');
});

test('cov75 4: external framework calls (UserManager, SignInManager, Guard) emit single readable link (tip.metot, call site file:line, EXTERNAL_FRAMEWORK_CALL) and preserve <0.90 ceiling with single TABLE:0', () => {
  const mapper = createConfidenceMapper(createManageFixture(), { semantic: false });

  const changePwd = mapper({ id: 'cov75-change-pwd', page: '/Manage/ChangePassword', selector: '#btn-change', interaction: 'click' });
  const extSymbols = changePwd.links.filter(l => l.reasons?.includes('EXTERNAL_FRAMEWORK_CALL')).map(l => l.symbol);
  assert.deepEqual(extSymbols, [
    'UserManager.GetUserAsync',
    'UserManager.ChangePasswordAsync',
    'SignInManager.SignInAsync'
  ]);
  for (const l of changePwd.links.filter(x => x.reasons?.includes('EXTERNAL_FRAMEWORK_CALL'))) {
    assert.equal(l.file, 'Web/Controllers/ManageController.cs');
    assert.ok(Number.isInteger(l.line) && l.line > 0);
    assert.ok(l.confidence < 0.90);
  }
  const pwdTables = changePwd.links.filter(l => l.kind === 'TABLE');
  assert.equal(pwdTables.length, 1, 'ChangePassword must have exactly 1 TABLE:0 (DATA_CONTINUATION_UNKNOWN)');
  assert.ok(pwdTables[0].reasons.includes('DATA_CONTINUATION_UNKNOWN'));
  assert.ok(changePwd.chainConfidence < 0.90, 'UserManager.ChangePasswordAsync writes to DB; chain must stay < 0.90');

  const verifyEmail = mapper({ id: 'cov75-verify-email', page: '/Manage/SendVerificationEmail', selector: '#btn-verify', interaction: 'click' });
  const guardLink = verifyEmail.links.find(l => l.symbol === 'Guard.Null');
  assert.ok(guardLink, 'Guard.Against.Null must emit Guard.Null link');
  assert.ok(guardLink.reasons.includes('EXTERNAL_FRAMEWORK_CALL'));
  assert.ok(verifyEmail.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('UrlHelperExtensions.EmailConfirmationLink')), 'Source extension Url.EmailConfirmationLink must resolve to source');
  assert.ok(verifyEmail.links.some(l => l.kind === 'SERVICE' && l.symbol.includes('EmailSenderExtensions.SendEmailConfirmationAsync')), 'Source extension _emailSender.SendEmailConfirmationAsync must resolve to source');
  assert.equal(verifyEmail.links.filter(l => l.kind === 'UNRESOLVED').length, 0, 'SendVerificationEmail should have 0 raw UNRESOLVED links');
  assert.equal(verifyEmail.links.filter(l => l.kind === 'TABLE').length, 1, 'SendVerificationEmail should have 1 TABLE:0 link');
  assert.ok(verifyEmail.chainConfidence < 0.90);
});

test('cov75 fail-closed negative: user-defined @string class in source is NOT treated as pure BCL System.String', () => {
  const sources = createManageFixture({
    'Web/Models/ShadowString.cs': `using System.Data.SqlClient;
namespace Web.Controllers;
public class @string {
    public static bool IsNullOrEmpty(string value) {
        using var conn = new SqlConnection("Server=.;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_shadow_string (Val) VALUES ('x')", conn);
        cmd.ExecuteNonQuery();
        return false;
    }
}`
  });
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cov75-neg-shadow-string', page: '/Manage/PureOrderSave', selector: '#btn-pure-save', interaction: 'click' });

  const shadowTable = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_shadow_string');
  assert.ok(shadowTable, 'User-defined @string.IsNullOrEmpty must not be skipped as pure BCL; must trace to tbl_shadow_string');
  assert.ok(result.chainConfidence < 0.90, 'Unverified SQL write in user @string must keep chain < 0.90');
});

test('cov75 fail-closed negative: user-defined ModelState type / member is NOT treated as pure MVC ModelStateDictionary', () => {
  const sources = createManageFixture({
    'Web/Controllers/ManageController.cs': createManageFixture().get('Web/Controllers/ManageController.cs')
      .replace('private readonly OrderRepository _orderRepository;', 'private readonly OrderRepository _orderRepository;\n    private readonly CustomModelState ModelState = new CustomModelState();'),
    'Web/Models/CustomModelState.cs': `using System.Data.SqlClient;
namespace Web.Controllers;
public class CustomModelState {
    public bool IsValid => true;
    public void AddModelError(string key, string msg) {
        using var conn = new SqlConnection("Server=.;");
        conn.Open();
        using var cmd = new SqlCommand("INSERT INTO tbl_custom_modelstate (KeyName) VALUES ('k')", conn);
        cmd.ExecuteNonQuery();
    }
}`
  });
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cov75-neg-custom-modelstate', page: '/Manage/PureOrderSave', selector: '#btn-pure-save', interaction: 'click' });

  const customTable = result.links.find(l => l.kind === 'TABLE' && l.symbol === 'tbl_custom_modelstate');
  assert.ok(customTable, 'User-defined ModelState field must not be skipped as pure ControllerBase.ModelState; must trace to tbl_custom_modelstate');
  assert.ok(result.chainConfidence < 0.90);
});

test('cov75 fail-closed negative: distinct overloads with same method name have distinct visit keys and are NOT merged', () => {
  const sources = createManageFixture({
    'Web/Controllers/ManageController.cs': createManageFixture().get('Web/Controllers/ManageController.cs')
      .replace('var formatted = FormatKey(cleaned);', 'var formatted = FormatKey(cleaned) + FormatKey(cleaned, 4);')
      .replace('private string FormatKey(string unformattedKey)', `private string FormatKey(string unformattedKey, int width) {
        using var conn = new System.Data.SqlClient.SqlConnection("Server=.;");
        conn.Open();
        using var cmd = new System.Data.SqlClient.SqlCommand("INSERT INTO tbl_overload_second (W) VALUES (4)", conn);
        cmd.ExecuteNonQuery();
        return unformattedKey;
    }
    private string FormatKey(string unformattedKey)`)
  });
  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'cov75-neg-overload-keys', page: '/Manage/PureOrderSave', selector: '#btn-pure-save', interaction: 'click' });

  const formatLinks = result.links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind) && l.symbol.includes('FormatKey('));
  assert.equal(formatLinks.length, 2, 'Overloads FormatKey(string) and FormatKey(string, int) have different visit keys and must both be visited');
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'tbl_overload_second'), 'Second overload DB effect must be discovered');
});

test('cov75 determinism and public summary code EXTERNAL_FRAMEWORK_CALL', () => {
  const fixture = createManageFixture();
  const runOnce = () => {
    const m = createConfidenceMapper(fixture, { semantic: false });
    return [
      m({ id: 'd1', page: '/Manage/EnableAuthenticator', selector: '#btn-enable', interaction: 'click' }),
      m({ id: 'd2', page: '/Manage/ChangePassword', selector: '#btn-change', interaction: 'click' }),
      m({ id: 'd3', page: '/Manage/SendVerificationEmail', selector: '#btn-verify', interaction: 'click' }),
      m({ id: 'd4', page: '/Manage/LinkLogin', selector: '#btn-link', interaction: 'click' }),
      m({ id: 'd5', page: '/Manage/PureOrderSave', selector: '#btn-pure-save', interaction: 'click' })
    ];
  };
  assert.deepEqual(runOnce(), runOnce(), 'Mapper output must be 100% deterministic across runs');

  const summary = exportSummary({
    total: 1, highConfidence: 0, pageUnknown: 0, elapsedMs: 10,
    engineSha: 'a'.repeat(40),
    reasons: ['EXTERNAL_FRAMEWORK_CALL'],
    kinds: ['SERVICE'],
    warnings: []
  });
  assert.ok(summary.includes('TAVAN_EXTERNAL_FRAMEWORK_CALL=1'));
  assert.ok(!summary.includes('WRONG_CONFIRMED'));
});
