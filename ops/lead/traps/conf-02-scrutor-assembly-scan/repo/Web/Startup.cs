using Core;
using Plugins;
using Microsoft.Extensions.DependencyInjection;
namespace Web;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddScoped<IAuditSink, LocalAuditSink>();
    // Scrutor assembly scan registers secondary implementation from Plugins assembly
    services.Scan(scan => scan
      .FromAssemblyOf<RemoteAuditSink>()
      .AddClasses(classes => classes.AssignableTo<IAuditSink>())
      .AsImplementedInterfaces()
      .WithScopedLifetime());
  }
}