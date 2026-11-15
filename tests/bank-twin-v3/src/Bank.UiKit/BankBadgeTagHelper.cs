using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Bank.UiKit;

[HtmlTargetElement("bank-badge")]
public class BankBadgeTagHelper : TagHelper
{
    public string Variant { get; set; } = "primary";
    public string? Text { get; set; }

    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "span";
        output.Attributes.SetAttribute("class", $"badge badge-{Variant}");
        if (!string.IsNullOrWhiteSpace(Text))
        {
            output.Content.SetContent(Text);
        }
    }
}
