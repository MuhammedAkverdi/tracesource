using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Bank.UiKit;

[HtmlTargetElement("bank-button")]
public class BankButtonTagHelper : TagHelper
{
    public string Variant { get; set; } = "primary";
    public string? Size { get; set; } = "md";
    public string? ButtonType { get; set; } = "button";
    public string? Icon { get; set; }
    public string? CustomId { get; set; }

    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "button";
        output.Attributes.SetAttribute("type", ButtonType);
        
        var existingClass = output.Attributes["class"]?.Value?.ToString() ?? "";
        var btnClass = $"btn btn-{Variant} btn-{Size} {existingClass}".Trim();
        output.Attributes.SetAttribute("class", btnClass);

        if (!string.IsNullOrWhiteSpace(CustomId))
        {
            output.Attributes.SetAttribute("id", CustomId);
        }

        if (!string.IsNullOrWhiteSpace(Icon))
        {
            output.PreContent.SetHtmlContent($"<i class=\"icon {System.Net.WebUtility.HtmlEncode(Icon)}\"></i> ");
        }
    }
}
