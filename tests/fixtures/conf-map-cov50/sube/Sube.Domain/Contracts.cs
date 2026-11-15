namespace Sube.Domain;
public record GiseDto(int Id, string Reference, decimal Amount, string Status);
public record SaveRequest(string Reference, decimal Amount);
public record StatusRequest(string Status);
