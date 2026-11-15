param([Parameter(Mandatory=$true)][string]$PackageDirectory, [string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $repo '.trace\bank-pack-3c\smoke' }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$appRoot = Join-Path $OutputDirectory 'app'
$utf8 = New-Object Text.UTF8Encoding($false)
try {
    New-Item -ItemType Directory -Force -Path $appRoot | Out-Null
    $project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>BankSmoke</AssemblyName><NuGetAudit>false</NuGetAudit><EnableNETAnalyzers>false</EnableNETAnalyzers></PropertyGroup></Project>'
    [IO.File]::WriteAllText((Join-Path $appRoot 'BankSmoke.csproj'), $project, $utf8)
    [IO.File]::WriteAllText((Join-Path $appRoot 'NuGet.Config'), '<configuration><packageSources><clear/></packageSources><auditSources><clear/></auditSources></configuration>', $utf8)
    
    $propsDir = Join-Path $appRoot 'Properties'
    New-Item -ItemType Directory -Force -Path $propsDir | Out-Null
    $launchSettings = @'
{
  "profiles": {
    "SmokeProfile": {
      "commandName": "Project",
      "applicationUrl": "http://127.0.0.1:0",
      "environmentVariables": {
        "ASPNETCORE_ENVIRONMENT": "Staging",
        "ConnectionStrings__Default": "Server=bank-db;Database=BankTest;User=sa;Password=Secret123;",
        "Section__Key": "CustomValueXYZ",
        "TRACE_SMOKE_KEY": "TRACE_SMOKE_VAL",
        "TRACE_SMOKE_SECRET": "SECRET_PASSWORD_123"
      }
    }
  }
}
'@
    [IO.File]::WriteAllText((Join-Path $propsDir 'launchSettings.json'), $launchSettings, $utf8)

    $code = @'
using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

class Program {
    static string Hash(string? s) {
        if (s == null) return "";
        using var sha = SHA256.Create();
        return Convert.ToHexString(sha.ComputeHash(Encoding.UTF8.GetBytes(s))).ToLowerInvariant();
    }

    public static void Main(string[] args) {
        bool argument = args.Contains("SYNTHETIC quote \" and trailing \\");
        Console.WriteLine("SYNTHETIC_PRIVATE_STDOUT"); Console.Error.WriteLine("SYNTHETIC_PRIVATE_STDERR");
        Host.CreateDefaultBuilder(args).ConfigureLogging(x => x.ClearProviders())
          .ConfigureWebHostDefaults(web => web.Configure((context, app) => {
            var env = context.HostingEnvironment;
            var cfg = context.Configuration;

            // Yalniz SAYI ve HASH (degerler asla yazilmaz)
            string outDir = AppContext.BaseDirectory;
            string hashesFile = Path.Combine(outDir, "config-hashes.json");
            var hashes = new {
                environmentLength = env.EnvironmentName.Length,
                environmentHash = Hash(env.EnvironmentName),
                connectionStringLength = (cfg["ConnectionStrings:Default"] ?? "").Length,
                connectionStringHash = Hash(cfg["ConnectionStrings:Default"]),
                sectionKeyLength = (cfg["Section:Key"] ?? "").Length,
                sectionKeyHash = Hash(cfg["Section:Key"])
            };
            File.WriteAllText(hashesFile, System.Text.Json.JsonSerializer.Serialize(hashes), new UTF8Encoding(false));

            app.Run(async ctx => {
              bool profileEnv = (cfg["TRACE_SMOKE_KEY"] == "TRACE_SMOKE_VAL") || (Environment.GetEnvironmentVariable("TRACE_SMOKE_KEY") == "TRACE_SMOKE_VAL");
              await ctx.Response.WriteAsJsonAsync(new {
                hook = !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("DOTNET_STARTUP_HOOKS")),
                role = Environment.GetEnvironmentVariable("TRACE_RW_ROLE") == "WEB",
                cleared = Environment.GetEnvironmentVariable("TRACE_RW_TOKEN") == null,
                argument,
                profileEnv,
                environmentHash = Hash(env.EnvironmentName),
                connectionStringHash = Hash(cfg["ConnectionStrings:Default"]),
                sectionKeyHash = Hash(cfg["Section:Key"])
              });
            });
          })).Build().Run();
    }
}
'@
    [IO.File]::WriteAllText((Join-Path $appRoot 'Program.cs'), $code, $utf8)
    $dotnet = if ($env:TRACE_RW_DOTNET_EXE) { $env:TRACE_RW_DOTNET_EXE } else { 'dotnet' }
    $oldEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $dotnet build (Join-Path $appRoot 'BankSmoke.csproj') -c Release --configfile (Join-Path $appRoot 'NuGet.Config') -p:UseSharedCompilation=false *> (Join-Path $OutputDirectory 'build.log')
    $buildExit = $LASTEXITCODE
    if ($buildExit -ne 0) { throw 'build' }
    $summary = Join-Path $OutputDirectory 'summary.json'
    & node (Join-Path $PSScriptRoot 'launcher-smoke.mjs') $PackageDirectory (Join-Path $appRoot 'BankSmoke.csproj') $summary *> (Join-Path $OutputDirectory 'smoke.log')
    $exitCode = $LASTEXITCODE
    $ErrorActionPreference = $oldEap
    [IO.File]::WriteAllText((Join-Path $OutputDirectory 'smoke.exit'), [string]$exitCode, $utf8)
    Write-Output ('smoke_exit=' + $exitCode)
    exit $exitCode
} catch {
    [IO.File]::WriteAllText((Join-Path $OutputDirectory 'smoke.exit'), '1', $utf8)
    Write-Output 'BANK_TRACE_LAUNCHER_SMOKE_FAILED'; exit 1
}
