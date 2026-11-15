using Microsoft.AspNetCore.Razor.TagHelpers;
namespace Bank.Helpers;
[HtmlTargetElement("button", Attributes = "data-a3th")]
public class ScopedTagHelper : TagHelper
{
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "span";
    }
}
