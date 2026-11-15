using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Mvc.ActionConstraints;
using Microsoft.Extensions.DependencyInjection;
using System.Reflection;
using System.Text.Json;
// Descriptor discovery only: no WebApplication, host, server, database or browser.
var services = new ServiceCollection();
services.AddLogging();
services.AddControllers().ConfigureApplicationPartManager(parts => {
    parts.ApplicationParts.Clear();
    parts.ApplicationParts.Add(new AssemblyPart(Assembly.GetExecutingAssembly()));
});
using var provider = services.BuildServiceProvider();
var descriptors = provider.GetRequiredService<IActionDescriptorCollectionProvider>().ActionDescriptors.Items
    .OfType<ControllerActionDescriptor>().OrderBy(a=>a.ControllerName).ThenBy(a=>a.ActionName)
    .Select(a=>new { controller=a.ControllerName, action=a.ActionName,
        template=a.AttributeRouteInfo?.Template,
        methods=a.ActionConstraints?.OfType<HttpMethodActionConstraint>().SelectMany(c=>c.HttpMethods).ToArray() });
string nullArgument;
try { _ = new HttpPostAttribute(null); nullArgument="ACCEPTED"; }
catch(ArgumentNullException) { nullArgument="ArgumentNullException:template"; }
Console.WriteLine(JsonSerializer.Serialize(new {
    aspNetCoreVersion=typeof(Controller).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>().InformationalVersion,
    nullArgument,
    descriptors
}));
public class AbsentController : Controller { [HttpPost] public IActionResult A()=>Ok(); }
public class EmptyController : Controller { [HttpPost("")] public IActionResult A()=>Ok(); }
[Route("api/home")]
public class ClassController : Controller {
    [HttpPost] public IActionResult A()=>Ok();
    [HttpPost("")] public IActionResult B()=>Ok();
}
[Route("")]
public class ClassEmptyController : Controller { [HttpPost] public IActionResult A()=>Ok(); }
