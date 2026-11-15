package example;

public final class UserEntity {
    private final String privacySentinel;

    public UserEntity(String privacySentinel) {
        this.privacySentinel = privacySentinel;
    }

    public String getPrivacySentinel() {
        return privacySentinel;
    }

    @Override
    public String toString() {
        throw new AssertionError("Repository instrumentation inspected the returned entity.");
    }
}
