namespace Domain;
public class ShellRunner {
  public void Execute(string scriptText) {}
}
public class MaintenanceService {
  private readonly ShellRunner _runner;
  public MaintenanceService(ShellRunner runner) { _runner = runner; }
  public void PurgeCache() {
    _runner.Execute("DELETE FROM CachedTokens");
  }
}