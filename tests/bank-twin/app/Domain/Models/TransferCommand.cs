using System.ComponentModel.DataAnnotations;

namespace BankTwin.Domain.Models;

public sealed class TransferCommand
{
    [Required(ErrorMessage = "Kaynak hesap seçilmelidir.")]
    [Range(1, int.MaxValue, ErrorMessage = "Kaynak hesap seçilmelidir.")]
    public int FromAccountId { get; set; }

    [Required(ErrorMessage = "Hedef hesap numarası girilmelidir.")]
    [RegularExpression("^[0-9]{10,16}$", ErrorMessage = "Hedef hesap numarası 10-16 haneli olmalıdır.")]
    public string TargetAccountNumber { get; set; } = string.Empty;

    [Required(ErrorMessage = "Tutar girilmelidir.")]
    [Range(0.01, 1000000, ErrorMessage = "Tutar 0'dan büyük olmalıdır.")]
    public decimal Amount { get; set; }

    [MaxLength(140)]
    public string Description { get; set; } = string.Empty;
}
