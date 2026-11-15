using Microsoft.Extensions.DependencyInjection;
using System;
namespace Portal;
public class Startup {
  public void ConfigureServices(IServiceCollection services) {
    services.AddHttpClient("ReportService", c => {
      c.BaseAddress = new Uri("http://localhost:5000/api/reports");
    });
    services.AddHttpClient("ReportService", c => {
      c.BaseAddress = new Uri("https://external-cloud-reports.com/v2");
    });
  }
}