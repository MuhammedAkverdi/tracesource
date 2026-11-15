using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using System;
using System.Net.Http;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHttpClient("ExternalGateway", c => {
  c.BaseAddress = new Uri("https://api.external-cloud.com/v1/");
});