// Synthetic sources shared by mapper and packaged CLI checks.
export const input={id:'mvc5',page:'/Dock',selector:'#go',interaction:'click'};
export const local="$(document).on('click','#go',function(){alert('ok');});";
export function fixture(script=local) { return new Map([
 ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapDefaultControllerRoute();'],
 ['Web/Controller.cs','using Microsoft.AspNetCore.Mvc;public class DockController:Controller {public object Index()=>View();[HttpGet]public object Result()=>Ok();[HttpPost]public object Save()=>Ok();}'],
 ['Web/Views/Dock/Index.cshtml','<button id="go" type="button"></button>'],
 ['Web/Views/_ViewStart.cshtml','@{ Layout="_Layout"; }'],
 ['Web/Views/Shared/_Layout.cshtml','@RenderBody()\n<script src="/lib/jquery.js"></script>\n@Scripts.Render("~/bundles/dock")'],
 ['Web/App_Start/BundleConfig.cs','using System.Web.Optimization;public class BundleConfig{public static void RegisterBundles(BundleCollection bundles){bundles.Add(new ScriptBundle("~/bundles/dock").Include("~/Scripts/dock.js"));}}'],
 ['Web/Global.asax','<%@ Application Inherits="MvcApplication" Language="C#" %>'],
 ['Web/Global.asax.cs','using System.Web.Optimization;public class MvcApplication:System.Web.HttpApplication{protected void Application_Start(){BundleConfig.RegisterBundles(BundleTable.Bundles);}}'],
 ['Web/Scripts/dock.js',script]
 ]); }
