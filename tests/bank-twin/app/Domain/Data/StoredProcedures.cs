namespace BankTwin.Domain.Data;

public static class StoredProcedures
{
    public const string AccountGetPaged = "dbo.usp_Account_GetPaged";
    public const string AccountGetById = "dbo.usp_Account_GetById";
    public const string AccountGetByCustomer = "dbo.usp_Account_GetByCustomer";
    public const string TransactionGetByAccount = "dbo.usp_Transaction_GetByAccount";
    public const string CustomerSearch = "dbo.usp_Customer_Search";
    public const string CustomerGetById = "dbo.usp_Customer_GetById";
    public const string TransferInsert = "dbo.usp_Transfer_Insert";
    public const string TransferTemplateGetAll = "dbo.usp_TransferTemplate_GetAll";

    public static readonly IReadOnlyDictionary<string, string> TargetTables =
        new Dictionary<string, string>
        {
            [AccountGetPaged] = "Accounts",
            [AccountGetById] = "Accounts",
            [AccountGetByCustomer] = "Accounts",
            [TransactionGetByAccount] = "Transactions",
            [CustomerSearch] = "Customers",
            [CustomerGetById] = "Customers",
            [TransferInsert] = "Transfers",
            [TransferTemplateGetAll] = "TransferTemplates"
        };
}
