package dev.trace.runtime;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
@ConditionalOnClass(name = "org.springframework.data.repository.Repository")
public class TraceRepositoryConfiguration {
    @Bean
    public TraceRepositoryAspect traceRepositoryAspect(
            TraceEvidenceStore evidenceStore,
            @Value("${TRACE_ENABLED:false}") boolean traceEnabled) {
        return new TraceRepositoryAspect(evidenceStore, traceEnabled);
    }
}
