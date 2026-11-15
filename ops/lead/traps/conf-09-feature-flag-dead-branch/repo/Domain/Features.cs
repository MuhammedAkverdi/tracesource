namespace Domain;
public interface IFeatureChecker { bool IsFeatureEnabled(string name); }
public class ConfigFeatureChecker : IFeatureChecker {
  public bool IsFeatureEnabled(string name) => false;
}
public class FastCheckoutService {
  public void Execute() {}
}
public class LegacyCheckoutService {
  public void Execute() {}
}