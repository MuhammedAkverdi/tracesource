namespace Web.Services {
    public interface IStoreService {
        object Read();
    }

    public class InvalidStoreService : IStoreService {
        // Parameterless constructor only - lacks HttpClient!
        // Runtime activation via AddHttpClient<IStoreService, InvalidStoreService> throws InvalidOperationException.
        public InvalidStoreService() {}
        public object Read() => "invalid";
    }
}
