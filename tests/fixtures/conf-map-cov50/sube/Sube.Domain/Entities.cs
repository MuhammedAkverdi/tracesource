namespace Sube.Domain;
public class KumbaraOrder
{
    public int Id { get; set; }
    public string Reference { get; set; } = "";
    public decimal Amount { get; set; }
    public string Status { get; set; } = "Open";
    public List<GiseEntry> Entries { get; set; } = new();
}
public class GiseEntry
{
    public int Id { get; set; }
    public int KumbaraOrderId { get; set; }
    public int GiseCodeId { get; set; }
    public GiseCode Code { get; set; } = null!;
}
public class GiseCode
{
    public int Id { get; set; }
    public string Label { get; set; } = "";
}
