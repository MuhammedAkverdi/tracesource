using Persistence;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddDbContext<PrimaryDbContext>();
    services.AddDbContext<ArchiveDbContext>();
  }
}