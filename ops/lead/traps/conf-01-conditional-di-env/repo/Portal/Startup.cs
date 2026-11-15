using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
namespace Portal;
public interface ITaxService { void Calculate(); }
public class DevTaxService : ITaxService { public void Calculate() {} }
public class Startup {
  public void ConfigureServices(IServiceCollection services, IWebHostEnvironment env) {
    if (env.IsDevelopment()) {
      services.AddScoped<ITaxService, DevTaxService>();
    }
  }
}