namespace ModuleA;
public class UserCard { public int Id { get; set; } }
public static class CardExtensions {
  public static void RefreshCard(this UserCard card) {}
}