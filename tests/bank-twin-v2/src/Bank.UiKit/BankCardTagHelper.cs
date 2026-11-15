using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Bank.UiKit;

[HtmlTargetElement("bank-card")]
public class BankCardTagHelper : TagHelper
{
    public string? Title { get; set; }
    public string? Variant { get; set; } = "default";
    public string? CardId { get; set; }

    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "div";
        var existingClass = output.Attributes["class"]?.Value?.ToString() ?? "";
        var cardClass = string.IsNullOrWhiteSpace(existingClass) 
            ? $"bank-card bank-card-{Variant}" 
            : $"bank-card bank-card-{Variant} {existingClass}";
        output.Attributes.SetAttribute("class", cardClass);

        if (!string.IsNullOrWhiteSpace(CardId))
        {
            output.Attributes.SetAttribute("id", CardId);
        }

        if (!string.IsNullOrWhiteSpace(Title))
        {
            var headerHtml = $"<div class=\"bank-card-header\"><h5 class=\"bank-card-title\">{System.Net.WebUtility.HtmlEncode(Title)}</h5></div>";
            output.PreContent.SetHtmlContent(headerHtml + "<div class=\"bank-card-body\">");
            output.PostContent.SetHtmlContent("</div>");
        }
    }
}
