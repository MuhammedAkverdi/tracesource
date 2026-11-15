namespace Core;
public interface IOrderProcessor { void ProcessOrder(); }
public class DirectDbOrderProcessor : IOrderProcessor {
  public void ProcessOrder() {}
}
public interface IRemoteOrderForwarder { void Forward(); }
public class RemoteOrderForwarder : IRemoteOrderForwarder {
  public void Forward() {}
}
public class DecoratorOrderProxy : IOrderProcessor {
  private readonly IRemoteOrderForwarder _remote;
  public DecoratorOrderProxy(IRemoteOrderForwarder remote) { _remote = remote; }
  public void ProcessOrder() {
    _remote.Forward();
  }
}