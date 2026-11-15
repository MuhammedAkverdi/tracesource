using Data;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped(typeof(IGenericRepository<>), typeof(GenericRepository<>));
  }
}