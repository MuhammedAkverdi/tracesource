using Microsoft.Extensions.DependencyInjection;
using System;
namespace Portal;
public interface IAuthService { void Authorize(); }
public class ProdAuthService : IAuthService { public void Authorize() {} }
public class MockAuthService : IAuthService { public void Authorize() {} }
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    if (Environment.GetEnvironmentVariable("ENV") == "PROD") {
      services.AddScoped<IAuthService, ProdAuthService>();
    } else {
      services.AddScoped<IAuthService, MockAuthService>();
    }
  }
}