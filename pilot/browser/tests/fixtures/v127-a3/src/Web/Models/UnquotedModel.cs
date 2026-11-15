namespace Bank.Web.Models;

// V12.7 A3-F1 (HOTFIX-013): values rendered into UNQUOTED Razor attribute values.
// HtmlEncoder leaves spaces and '=' unencoded, so the browser tokenizer splits them
// into further attributes (or, when empty, lets the next attribute become the value).
public sealed class UnquotedModel
{
    public string UnquotedTitle { get; init; } = "x class=mark-literal";
    public string UnquotedId { get; init; } = "kbd-a class=kbd-literal";
    public string UnquotedEmpty { get; init; } = "";
    public string UnquotedData { get; init; } = "d aria-hidden=true";
}
