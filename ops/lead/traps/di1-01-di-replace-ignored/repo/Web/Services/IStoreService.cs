namespace Web.Services {
    public interface IStoreService {
        object Read();
    }

    public class DatabaseStoreService : IStoreService {
        public object Read() => "database";
    }

    public class MockStoreService : IStoreService {
        public object Read() => "mock";
    }
}
