namespace Bank.Web.Models;

public class AccountViewModel
{
    public int Id { get; set; }
    public string AccountNumber { get; set; } = string.Empty;
    public string Iban { get; set; } = string.Empty;
    public int CustomerId { get; set; }
    public string AccountType { get; set; } = string.Empty;
    public decimal Balance { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Status { get; set; } = "Active";
    public DateTime CreatedAt { get; set; }

    public string FormattedBalance => $"{Balance:N2} {Currency}";
    public string FormattedStatusHtml => Status == "Active" 
        ? "<span class=\"status-pill status-active\">Aktif</span>" 
        : "<span class=\"status-pill status-inactive\">Pasif</span>";
}

public class AccountDetailViewModel
{
    public AccountViewModel Account { get; set; } = new();
    public List<TransactionViewModel> RecentTransactions { get; set; } = new();
}

public class UpdateAccountSettingsForm
{
    public string Status { get; set; } = "Active";
}

public class TransactionViewModel
{
    public int Id { get; set; }
    public int AccountId { get; set; }
    public string TransactionType { get; set; } = string.Empty;
    public decimal Amount { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Description { get; set; } = string.Empty;
    public string ReferenceNumber { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; }

    public string FormattedAmount => $"{(TransactionType == "TransferOut" || TransactionType == "Payment" ? "-" : "+")}{Amount:N2} {Currency}";
    public string FormattedBadgeHtml => TransactionType switch
    {
        "Deposit" => "<span class=\"badge bg-success\">Yatırma</span>",
        "TransferIn" => "<span class=\"badge bg-primary\">Gelen Transfer</span>",
        "TransferOut" => "<span class=\"badge bg-warning\">Giden Transfer</span>",
        "Payment" => "<span class=\"badge bg-info\">Ödeme</span>",
        _ => "<span class=\"badge bg-secondary\">İşlem</span>"
    };
}

public class CardViewModel
{
    public int Id { get; set; }
    public int CustomerId { get; set; }
    public string CardNumber { get; set; } = string.Empty;
    public string CardType { get; set; } = string.Empty;
    public decimal CardLimit { get; set; }
    public decimal AvailableLimit { get; set; }
    public string ExpiryDate { get; set; } = string.Empty;
    public string Status { get; set; } = "Active";

    public string FormattedLimit => $"{CardLimit:N2} TRY";
    public string FormattedAvailable => $"{AvailableLimit:N2} TRY";
    public string FormattedStatusHtml => Status == "Active" 
        ? "<span class=\"status-pill status-active\">Aktif</span>" 
        : "<span class=\"status-pill status-frozen\">Donduruldu</span>";
}

public class TransferTemplateViewModel
{
    public int Id { get; set; }
    public int CustomerId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal DefaultAmount { get; set; }
}

public class TransferPageViewModel
{
    public List<AccountViewModel> Accounts { get; set; } = new();
    public List<TransferTemplateViewModel> Templates { get; set; } = new();
    public int? SelectedTemplateId { get; set; }
    public string? TargetIban { get; set; }
    public string? TargetRecipient { get; set; }
    public decimal? Amount { get; set; }
    public string? Message { get; set; }
    public bool? Success { get; set; }
}

public class TransferSubmitModel
{
    public int SourceAccountId { get; set; }
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal Amount { get; set; }
    public string Description { get; set; } = string.Empty;
}

public class QuickTransferSubmitModel
{
    public int SourceAccountId { get; set; }
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal Amount { get; set; }
}

public class DashboardViewModel
{
    public List<AccountViewModel> Accounts { get; set; } = new();
    public List<CardViewModel> Cards { get; set; } = new();
    public List<TransactionViewModel> RecentTransactions { get; set; } = new();
}

public class MenuItemViewModel
{
    public string Title { get; set; } = string.Empty;
    public string Controller { get; set; } = string.Empty;
    public string Action { get; set; } = string.Empty;
    public string RouteUrl { get; set; } = string.Empty;
    public string Icon { get; set; } = string.Empty;
    public bool IsActive { get; set; }
}

public class NotificationItemViewModel
{
    public int Id { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public string Variant { get; set; } = "info";
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;
}
