using System.Reflection;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Razor.Hosting;
using Microsoft.AspNetCore.Mvc.Rendering;
using System.Text.Encodings.Web;
using System.Text.Json;
var rows=new List<object>();
foreach(var item in Assembly.GetExecutingAssembly().GetCustomAttributes<RazorCompiledItemAttribute>().OrderBy(x=>x.Identifier)){
 var page=(RazorPageBase)Activator.CreateInstance(item.Type);
 using var sink=new StringWriter();
 page.ViewContext=new ViewContext { Writer=sink };
 page.HtmlEncoder=HtmlEncoder.Default;
 await page.ExecuteAsync();
 var html=sink.ToString();
 rows.Add(new {id=Path.GetFileNameWithoutExtension(item.Identifier),rawButton=html.Contains("<button id=\"audit-target\">raw</button>"),buttonCount=html.Split("<button").Length-1,firstIsRaw=html.IndexOf(">raw</button>")>=0&&html.IndexOf(">raw</button>")<html.IndexOf(">literal</button>")});
}
Console.WriteLine(JsonSerializer.Serialize(rows));
