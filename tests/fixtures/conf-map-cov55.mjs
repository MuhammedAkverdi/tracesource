// Synthetic Razor Pages portal: source-only, no package restore or application execution.
export function razorPortalFixture() {
  return new Map([
    ['Portal/Portal.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Other/Other.csproj" /><PackageReference Include="Unavailable.Portal.Package" Version="1.0.0" /></ItemGroup></Project>'],
    ['Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['Other/Program.cs', 'var builder = WebApplication.CreateBuilder(args); var app = builder.Build(); app.Run();'],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddRazorPages(); var app = builder.Build(); app.MapRazorPages(); app.Run();'],
    ['Portal/Pages/_ViewImports.cshtml', '@namespace Portal.Pages\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n'],
    ['Portal/Pages/X.cshtml', '@page\n@model XModel\n<!doctype html><html><body><partial name="_A" /><button type="button" id="btn">Liste</button><form method="post" asp-page="/X" asp-page-handler="Onay"><button id="onay" type="submit">Onay</button></form><script src="/_content/Portal.Library/jquery.min.js"></script><script src="/js/x.js"></script></body></html>'],
    ['Portal/Pages/_A.cshtml', '<span id="partial-marker">A</span>'],
    ['Portal/Pages/X.cshtml.cs', 'using Microsoft.AspNetCore.Mvc; using Microsoft.AspNetCore.Mvc.RazorPages; namespace Portal.Pages; public class XModel : PageModel { public void OnGet() { } public IActionResult OnGetListe() => Page(); public IActionResult OnPostOnay() => Page(); }'],
    ['Portal/wwwroot/js/x.js', "$('#btn').on('click', function () { location.href = '/X?handler=Liste'; });"],
  ]);
}
export const razorPortalInput = { id: 'cov55', page: '/X', selector: '#btn', interaction: 'click' };
