using System;using System.Net.Http;using System.Net.Http.Json;using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.Configuration;using Microsoft.Extensions.DependencyInjection;using Web;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
var cfg = b.Configuration.GetSection("Partner");
b.Services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(cfg["RemoteApi:BaseUrl"]));
var app = b.Build();
app.MapControllers();
app.Run();