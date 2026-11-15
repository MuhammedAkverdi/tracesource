namespace Web.Services {
    public interface IStoreService {
        object Read();
    }

    public class DefaultStoreService : IStoreService {
        public object Read() => "default";
    }

    public class KeyedAuditStoreService : IStoreService {
        public object Read() => "keyed_audit";
    }
}
