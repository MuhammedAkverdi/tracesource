using Refit;
namespace Sikayet.Web;

public sealed record TalepView(int Id, string Reference, string Status);
public interface ITaleplerClient
{
    [Get("/api/v1/talepler/{id}")]
    Task<List<TalepView>> Detail(int id);
    [Get("/api/v1/talepler/active")]
    Task<List<TalepView>> Active();
    [Post("/api/v1/talepler/{id}/create")]
    Task<int> Create(int id);
    [Post("/api/v1/talepler/{id}/approve")]
    Task<int> Approve(int id);
    [Post("/api/v1/talepler/{id}/reject")]
    Task<int> Reject(int id);
    [Post("/api/v1/talepler/{id}/escalate")]
    Task<int> Escalate(int id);
}
public sealed class AttachmentClient(IHttpClientFactory factory)
{
    public Task<string> Read(int id)
        => factory.CreateClient("sikayet").GetStringAsync($"/api/v1/talepler/{id}/attachments");
}
public interface IRegistrationClient { Task<int> Register(int id); }
public sealed class StandardRegistration(ITaleplerClient client) : IRegistrationClient
{
    public Task<int> Register(int id) => client.Create(id);
}
public sealed class PriorityRegistration(ITaleplerClient client) : IRegistrationClient
{
    public Task<int> Register(int id) => client.Escalate(id);
}
public sealed class RegistrationOptions { public bool Priority { get; set; } }
