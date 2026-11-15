using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;

// V12.7-A4 evidence probe (not a product component, not in the implementation
// identity). Drives the exact calls the Razor compiler emits for attributes
// (SDK 9.0.318 Legacy/MVC codegen: BeginWriteAttribute/WriteAttributeValue/
// EndWriteAttribute for ordinary attributes, WriteLiteral + Write for data-*) on
// the real ASP.NET Core RazorPage runtime and prints what reaches the response.
// Run offline: dotnet run --source %USERPROFILE%\.nuget\packages
// Recorded output (Microsoft.AspNetCore.App 9.0.20): expected-output.txt.
sealed class Page : RazorPage<object>
{
    public Action<Page> Body = _ => { };
    public override Task ExecuteAsync() { Body(this); return Task.CompletedTask; }
    public void Attr(string name, object value) { BeginWriteAttribute(name, " " + name + "=\"", 0, "\"", 0, 1); WriteAttributeValue("", 0, value, 0, 0, false); EndWriteAttribute(); }
    public void Mixed(string name, string literal, object value) { BeginWriteAttribute(name, " " + name + "=\"", 0, "\"", 0, 2); WriteAttributeValue("", 0, literal, 0, 0, true); WriteAttributeValue(" ", 0, value, 0, 0, false); EndWriteAttribute(); }
    public void Unquoted(string name, object value) { BeginWriteAttribute(name, " " + name + "=", 0, "", 0, 1); WriteAttributeValue("", 0, value, 0, 0, false); EndWriteAttribute(); }
    public void Data(string name, object value) { WriteLiteral(" " + name + "=\""); Write(value); WriteLiteral("\""); }
}
static class Program
{
    static string Run(Action<Page> body)
    {
        var writer = new StringWriter();
        var page = new Page { Body = body, HtmlEncoder = HtmlEncoder.Default, ViewContext = new ViewContext { Writer = writer } };
        page.ExecuteAsync().GetAwaiter().GetResult();
        return "<a" + writer + ">";
    }
    static void Main()
    {
        Console.WriteLine("string      " + Run(p => p.Attr("id", "acct-4711")));
        Console.WriteLine("null        " + Run(p => p.Attr("title", null)));
        Console.WriteLine("empty       " + Run(p => p.Attr("title", "")));
        Console.WriteLine("bool true   " + Run(p => p.Attr("aria-expanded", true)));
        Console.WriteLine("bool false  " + Run(p => p.Attr("aria-expanded", false)));
        Console.WriteLine("str true    " + Run(p => p.Attr("aria-expanded", "true")));
        Console.WriteLine("checked t   " + Run(p => p.Attr("checked", true)));
        Console.WriteLine("encoded     " + Run(p => p.Attr("title", "a&b<c>\"d'e")));
        Console.WriteLine("mixed null  " + Run(p => p.Mixed("class", "history-action", null)));
        Console.WriteLine("mixed str   " + Run(p => p.Mixed("class", "history-action", "blocked")));
        Console.WriteLine("mixed bool  " + Run(p => p.Mixed("class", "history-action", true)));
        Console.WriteLine("unquoted    " + Run(p => p.Unquoted("title", "x class=mark-literal")));
        Console.WriteLine("data str    " + Run(p => p.Data("data-account-id", "4711")));
        Console.WriteLine("data null   " + Run(p => p.Data("data-account-id", null)));
        Console.WriteLine("data true   " + Run(p => p.Data("data-flag", true)));
        Console.WriteLine("data enc    " + Run(p => p.Data("data-label", "a&b<c>\"d'e")));
        Console.WriteLine("html raw    " + Run(p => p.Attr("title", new Microsoft.AspNetCore.Html.HtmlString("x\" class=\"evil"))));
    }
}
