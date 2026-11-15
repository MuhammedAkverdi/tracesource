using System.ComponentModel.DataAnnotations.Schema;
namespace Data;
[Table("Customers")]
public class Customer { public int Id { get; set; } }
[Table("Orders")]
public class Order { public int Id { get; set; } }
public interface IGenericRepository<T> { void Save(T item); }
public class GenericRepository<T> : IGenericRepository<T> { public void Save(T item) {} }