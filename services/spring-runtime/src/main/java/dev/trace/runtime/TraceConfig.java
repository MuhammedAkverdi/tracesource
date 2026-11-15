package dev.trace.runtime;

import org.springframework.beans.factory.ObjectProvider;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration(proxyBeanMethods = false)
public class TraceConfig implements WebMvcConfigurer {
    private final ObjectProvider<TraceInterceptor> traceInterceptorProvider;
    private final ObjectProvider<TraceAccessInterceptor> traceAccessInterceptorProvider;

    public TraceConfig(
            ObjectProvider<TraceInterceptor> traceInterceptorProvider,
            ObjectProvider<TraceAccessInterceptor> traceAccessInterceptorProvider) {
        this.traceInterceptorProvider = traceInterceptorProvider;
        this.traceAccessInterceptorProvider = traceAccessInterceptorProvider;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        traceAccessInterceptorProvider.ifAvailable(registry::addInterceptor);
        traceInterceptorProvider.ifAvailable(registry::addInterceptor);
    }
}
