namespace Web.Models;

public struct Money
{
    public decimal Amount { get; set; }
}

public static class MoneyExtensions
{
    public static string Trim(this Money m)
    {
        return "money_trimmed";
    }
}
