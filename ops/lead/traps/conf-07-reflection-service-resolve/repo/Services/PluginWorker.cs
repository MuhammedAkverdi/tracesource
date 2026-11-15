namespace Services;
public interface IPluginWorker { void DoWork(); }
public class DbPluginWorker : IPluginWorker {
  public void DoWork() {}
}