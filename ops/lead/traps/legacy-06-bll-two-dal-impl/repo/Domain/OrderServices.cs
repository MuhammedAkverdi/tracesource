namespace Domain;
public interface IOrderRepository { void SaveOrder(int orderId); }
public class ProductionOrderRepository : IOrderRepository {
  public void SaveOrder(int orderId) {
    // INSERT INTO RealProductionOrders (OrderId) VALUES (@orderId)
  }
}
public class StandbyOrderRepository : IOrderRepository {
  public void SaveOrder(int orderId) {
    // INSERT INTO StandbyArchiveOrders (OrderId) VALUES (@orderId)
  }
}
public class OrderProcessor {
  private readonly IOrderRepository _repo;
  public OrderProcessor(IOrderRepository repo) { _repo = repo; }
  public void Process(int id) { _repo.SaveOrder(id); }
}