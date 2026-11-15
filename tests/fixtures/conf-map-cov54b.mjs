import { partialPackageFixture } from './conf-map-cov54.mjs';

// Three independent applications share a source framework with unrelated EF errors.
export function enterprisePartialFixture({ bodyErrors = false, duplicateNames = false } = {}) {
  const sources = new Map([
    ['Kurum.Framework/Kurum.Framework.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="99.0.0" /></ItemGroup></Project>'],
    ['Kurum.Framework/Controllers.cs', 'using Microsoft.AspNetCore.Mvc; namespace Kurum.Framework; public abstract class KurumController : Controller { } public abstract class KurumApiController : ControllerBase { }'],
    ['Kurum.Framework/UnrelatedEf.cs', 'using Microsoft.EntityFrameworkCore; namespace Kurum.Framework; public class UnrelatedContext : DbContext { public DbSet<UnrelatedRow> Rows { get; set; } } public class UnrelatedRow { public int Id { get; set; } }'],
  ]);
  for (const [i, tfm] of ['net6.0', 'net7.0', 'net8.0'].entries()) {
    for (const [file, text] of partialPackageFixture(tfm)) {
      let source = text.replaceAll('namespace Web;', `namespace App${i}.Web;`).replaceAll('using Web;', `using App${i}.Web;`)
        .replaceAll('namespace Api;', `namespace App${i}.Api;`).replaceAll('using Api;', `using App${i}.Api;`);
      if (file.endsWith('.csproj')) source = source.replace('</ItemGroup>', '<ProjectReference Include="../../Kurum.Framework/Kurum.Framework.csproj" /></ItemGroup>');
      if (file === 'Web/SearchController.cs') source = 'using Kurum.Framework;\n' + source.replace('SearchController : Controller', 'SearchController : KurumController');
      if (file === 'Api/ReadController.cs') source = 'using Kurum.Framework;\n' + source.replace('ReadController : ControllerBase', 'ReadController : KurumApiController');
      if (file === 'Web/Program.cs') source += '\nbuilder.Services.AddRefitClient<IMissingClient>();';
      if (file === 'Api/Program.cs') source += '\nbuilder.Services.AddAutoMapper(typeof(Program)); builder.Services.AddValidatorsFromAssemblyContaining<Program>();';
      if (file === 'Api/Api.csproj') source = source.replace('Microsoft.EntityFrameworkCore.Relational', 'Asp.Versioning.Mvc');
      if (file === 'Web/Views/_ViewImports.cshtml') source = '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n';
      source = source.replaceAll('"search"', `"search${i}"`).replaceAll('/search/read', `/search${i}/read`).replaceAll('"api/read"', `"api/read${i}"`);
      if (bodyErrors && file.endsWith('Controller.cs')) source = source
        .replace('=> View();', '{ MissingPackageHelper(); return View(); }')
        .replace('=> Json(_service.Read());', '{ MissingPackageHelper(); return Json(_service.Read()); }')
        .replace('=> Ok(_service.Read());', '{ MissingPackageHelper(); return Ok(_service.Read()); }');
      sources.set(`App${i}/${file}`, source);
    }
    if (duplicateNames) {
      sources.set(`App${i}/Web/Internal/Names.cs`, `namespace App${i}.Web.Internal; public class SearchController { }`);
      sources.set(`App${i}/Api/Internal/Names.cs`, `namespace App${i}.Api.Internal; public class ReadController { }`);
    }
  }
  return sources;
}
