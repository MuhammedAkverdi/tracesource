using System.Collections.Generic;
namespace Bank.Web.Models;

public sealed class AccountDetailModel
{
    public bool CanApprove { get; init; }
    public bool UseBranchA { get; init; }
    public string LinkCss { get; init; } = "accent";
    public string DynamicLinkId { get; init; } = "account-link";
    public string[] Transactions { get; init; } = [];
}
