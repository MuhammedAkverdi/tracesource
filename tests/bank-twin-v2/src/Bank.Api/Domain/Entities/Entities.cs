namespace Bank.Api.Domain.Entities;

public class Customer
{
    public int Id { get; set; }
    public string FullName { get; set; } = string.Empty;
    public string IdentityNumber { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string PhoneNumber { get; set; } = string.Empty;
    public string CustomerType { get; set; } = "Bireysel";
    public string RiskTier { get; set; } = "Standard";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class Account
{
    public int Id { get; set; }
    public string AccountNumber { get; set; } = string.Empty;
    public string Iban { get; set; } = string.Empty;
    public int CustomerId { get; set; }
    public string AccountType { get; set; } = "Vadesiz";
    public decimal Balance { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Status { get; set; } = "Active";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class Transaction
{
    public int Id { get; set; }
    public int AccountId { get; set; }
    public string TransactionType { get; set; } = "TransferOut";
    public decimal Amount { get; set; }
    public string Currency { get; set; } = "TRY";
    public string Description { get; set; } = string.Empty;
    public string ReferenceNumber { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class Card
{
    public int Id { get; set; }
    public int CustomerId { get; set; }
    public string CardNumber { get; set; } = string.Empty;
    public string CardType { get; set; } = "Credit";
    public decimal CardLimit { get; set; }
    public decimal AvailableLimit { get; set; }
    public string ExpiryDate { get; set; } = "12/28";
    public string Status { get; set; } = "Active";
}

public class TransferTemplate
{
    public int Id { get; set; }
    public int CustomerId { get; set; }
    public string Title { get; set; } = string.Empty;
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal DefaultAmount { get; set; }
}
