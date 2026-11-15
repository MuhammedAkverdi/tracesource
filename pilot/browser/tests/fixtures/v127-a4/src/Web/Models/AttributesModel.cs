using System.Collections.Generic;
namespace Bank.Web.Models;

public sealed class AccountRow
{
    public string Id { get; init; } = "";
}

public sealed class AttributesModel
{
    public string Section { get; init; } = "accounts";
    public string State { get; init; } = "blocked";
    public string AccountId { get; init; } = "TR330006100519786457841326";
    public string ActionId { get; init; } = "acct-action-4711";
    public string RestoreId { get; init; } = "restore-4711";
    public string Mode { get; init; } = "view";
    public string ExpandedText { get; init; } = "true";
    public bool IsExpanded { get; init; } = true;
    public string Tone { get; init; } = "warm";
    public string Size { get; init; } = "wide";
    public bool Flag { get; init; } = true;
    public string? NullTitle { get; init; }
    public string Empty { get; init; } = "";
    public string EmptyTitle { get; init; } = "";
    public bool ReadOnly { get; init; } = true;
    public bool Disabled { get; init; }
    public bool Checked { get; init; } = true;
    public string Label { get; init; } = "a&b<c>\"d'e";
    public string X { get; init; } = "two";
    public string Value { get; init; } = "CUST-SECRET-9921";
    public string Badge { get; init; } = "gold";
    public string Depth { get; init; } = "2";
    public string MarkTitle { get; init; } = "x class=mark-literal";
    public AccountRow[] Accounts { get; init; } = [];
    public string ExtraAttributes { get; init; } = "";
    public IDictionary<string, object> AttributeDictionary { get; init; } = new Dictionary<string, object>();
}
