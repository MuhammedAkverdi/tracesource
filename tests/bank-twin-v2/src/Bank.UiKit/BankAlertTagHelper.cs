using Microsoft.AspNetCore.Razor.TagHelpers;

namespace Bank.UiKit;

[HtmlTargetElement("bank-alert")]
public class BankAlertTagHelper : TagHelper
{
    public string Variant { get; set; } = "info";
    public bool Dismissible { get; set; } = true;
    public string? AlertId { get; set; }

    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.TagName = "div";
        output.Attributes.SetAttribute("role", "alert");

        var existingClass = output.Attributes["class"]?.Value?.ToString() ?? "";
        var alertClass = $"bank-alert bank-alert-{Variant} {(Dismissible ? "alert-dismissible" : "")} {existingClass}".Trim();
        output.Attributes.SetAttribute("class", alertClass);

        if (!string.IsNullOrWhiteSpace(AlertId))
        {
            output.Attributes.SetAttribute("id", AlertId);
        }

        if (Dismissible)
        {
            output.PostContent.AppendHtml("<button type=\"button\" class=\"alert-dismiss-btn\" aria-label=\"Kapat\">&times;</button>");
        }
    }
}
