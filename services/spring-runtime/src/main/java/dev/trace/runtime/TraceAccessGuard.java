package dev.trace.runtime;

import jakarta.annotation.PostConstruct;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;

@ConditionalOnProperty(name = "TRACE_ENABLED", havingValue = "true")
public class TraceAccessGuard {
    private final String expectedToken;

    public TraceAccessGuard(@Value("${TRACE_ACCESS_TOKEN:}") String expectedToken) {
        this.expectedToken = expectedToken;
    }

    @PostConstruct
    public void validateStartup() {
        if (expectedToken == null || !expectedToken.matches("^[a-f0-9]{64}$")) {
            throw new IllegalStateException("TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN");
        }
    }

    public boolean isAuthorized(String tokenHeader) {
        if (tokenHeader == null || !tokenHeader.matches("^[a-f0-9]{64}$")) return false;
        byte[] expected = expectedToken.getBytes(StandardCharsets.UTF_8);
        byte[] actual = tokenHeader.getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, actual);
    }
}
