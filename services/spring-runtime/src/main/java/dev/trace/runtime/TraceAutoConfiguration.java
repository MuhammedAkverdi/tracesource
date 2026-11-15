package dev.trace.runtime;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Import;

@AutoConfiguration
@Import({
    TraceAccessGuard.class,
    TraceAccessInterceptor.class,
    TraceConfig.class,
    TraceController.class,
    TraceEvidenceStore.class,
    TraceInterceptor.class,
    TraceRepositoryConfiguration.class,
    TraceServiceAspect.class
})
public class TraceAutoConfiguration {
}
