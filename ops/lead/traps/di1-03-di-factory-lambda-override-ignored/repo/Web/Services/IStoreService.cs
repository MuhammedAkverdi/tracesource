namespace Web.Services {
    public interface IStoreService {
        object Read();
    }

    public class InitialStoreService : IStoreService {
        public object Read() => "initial";
    }

    public class OverrideStoreService : IStoreService {
        public object Read() => "override";
    }
}
