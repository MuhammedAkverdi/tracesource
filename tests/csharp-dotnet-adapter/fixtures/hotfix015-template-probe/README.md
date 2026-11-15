# HOTFIX-015 template semantics probe

Synthetic ASP.NET Core descriptor discovery only. No application host, server,
browser, database, network source or customer repository is used.

Copy this directory to an ignored scratch directory outside customer repositories,
then run `dotnet restore TemplateProbe.csproj --configfile NuGet.Config` and
`dotnet run --project TemplateProbe.csproj --no-restore -c Release` sequentially.
Requires the installed .NET 9 SDK and ASP.NET Core shared framework; no packages.

Measured on ASP.NET Core 9.0.20: parameterless HttpPost has no attribute route
template; explicit empty HttpPost has an empty attribute template (root). A class
template combines with either; an explicit empty class template is also a root
attribute route. Explicit null throws ArgumentNullException in HttpPost's string
constructor and is never modeled as a conventional action.

The permanent Node suite pins these cases through the producer and independent
source verifier. This probe independently measures the framework distinction.
