import { fixture } from './conf-map-cov45.mjs';
export { input } from './conf-map-cov45.mjs';

export function packageFreeFixture() {
  const s = fixture();
  s.set('Web/Web.csproj', s.get('Web/Web.csproj').replace('<PackageReference Include="Refit" Version="7.1.2"/>', '').replace('Version="7.1.2"', 'Version="7.0.0"'));
  s.set('Api/Api.csproj', s.get('Api/Api.csproj').replace('Version="8.1.0"', 'Version="6.4.1"'));
  s.set('Core/Core.csproj', s.get('Core/Core.csproj').replace('<FrameworkReference Include="Microsoft.AspNetCore.App"/>', ''));
  s.set('Core/Registration.cs', s.get('Core/Registration.cs').replace('  return services;', '  services.AddScoped<ProcedureService>();\n  return services;'));
  s.set('Core/ProcedureService.cs', 'public class ProcedureService {}');
  return s;
}
