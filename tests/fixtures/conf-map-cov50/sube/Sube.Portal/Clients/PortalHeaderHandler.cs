namespace Sube.Portal.Clients;
public class PortalHeaderHandler : DelegatingHandler
{
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        request.Headers.TryAddWithoutValidation("X-Gise-Channel", "office");
        return await base.SendAsync(request, ct);
    }
}
