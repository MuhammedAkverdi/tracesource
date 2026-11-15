using System;
namespace Domain;
public interface ICustomerDal { void UpdateCustomerRating(int id, int rating); }
public class SqlServerCustomerDal : ICustomerDal {
  public void UpdateCustomerRating(int id, int rating) {
    // UPDATE SqlServerCustomers SET Rating = @rating
  }
}
public class OracleCustomerDal : ICustomerDal {
  public void UpdateCustomerRating(int id, int rating) {
    // UPDATE OraCustomers SET Rating = @rating
  }
}
public static class CustomerDalFactory {
  public static ICustomerDal Create() {
    string prov = Environment.GetEnvironmentVariable("DB_PROVIDER") ?? "SqlServer";
    if (prov == "Oracle") return new OracleCustomerDal();
    return new SqlServerCustomerDal();
  }
}