package dev.trace.demo;

import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

public class DemoApplicationInvalidTokenTest {

    @Test
    public void contextFailsToLoadWithMissingToken() {
        SpringApplication app = new SpringApplication(DemoApplication.class);
        assertThatThrownBy(() -> app.run("--TRACE_ENABLED=true", "--TRACE_ACCESS_TOKEN=", "--server.port=0"))
            .hasStackTraceContaining("TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN");
    }

    @Test
    public void contextFailsToLoadWithShortToken() {
        SpringApplication app = new SpringApplication(DemoApplication.class);
        assertThatThrownBy(() -> app.run("--TRACE_ENABLED=true", "--TRACE_ACCESS_TOKEN=short", "--server.port=0"))
            .hasStackTraceContaining("TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN");
    }
}
