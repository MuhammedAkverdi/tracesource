namespace BankTwin.Domain.Models;

public sealed class TransferReceipt
{
    public TransferReceipt(int transferId, string reference)
    {
        TransferId = transferId;
        Reference = reference;
    }

    public int TransferId { get; }

    public string Reference { get; }
}

public sealed class TransferResult
{
    public bool Succeeded { get; init; }

    public int TransferId { get; init; }

    public string Reference { get; init; } = string.Empty;

    public string Message { get; init; } = string.Empty;
}
