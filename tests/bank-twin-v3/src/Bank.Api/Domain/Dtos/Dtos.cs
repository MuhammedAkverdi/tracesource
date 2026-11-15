namespace Bank.Api.Domain.Dtos;

public class UpdateAccountStatusDto
{
    public string Status { get; set; } = string.Empty;
}

public class UpdateCardLimitDto
{
    public decimal NewLimit { get; set; }
}

public class CreateTransferDto
{
    public int SourceAccountId { get; set; }
    public string TargetIban { get; set; } = string.Empty;
    public string TargetRecipient { get; set; } = string.Empty;
    public decimal Amount { get; set; }
    public string Description { get; set; } = string.Empty;
}
