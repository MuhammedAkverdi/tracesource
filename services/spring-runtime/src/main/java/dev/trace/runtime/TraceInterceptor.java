package dev.trace.runtime;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.StringJoiner;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;

public class TraceInterceptor implements HandlerInterceptor {
    private final TraceEvidenceStore evidenceStore;
    private final boolean traceEnabled;

    public TraceInterceptor(TraceEvidenceStore evidenceStore, @Value("${TRACE_ENABLED:false}") boolean traceEnabled) {
        this.evidenceStore = evidenceStore;
        this.traceEnabled = traceEnabled;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!traceEnabled) return true;
        String path = request.getRequestURI();
        if (path.startsWith("/__trace")) return true;
        if (handler instanceof HandlerMethod handlerMethod) {
            Method method = handlerMethod.getMethod();
            String canonicalIdentity = buildCanonicalIdentity(method);
            String correlationId = UUID.randomUUID().toString();
            TraceContextHolder.setCorrelationId(correlationId);
            evidenceStore.addEvidence(new TraceEvidence(
                request.getMethod(), path, canonicalIdentity, sha256(canonicalIdentity), correlationId
            ));
        }
        return true;
    }

    @Override
    public void afterCompletion(HttpServletRequest request, HttpServletResponse response, Object handler, Exception error) {
        TraceContextHolder.clear();
    }

    private String buildCanonicalIdentity(Method method) {
        StringJoiner parameters = new StringJoiner(",", "(", ")");
        for (Class<?> parameterType : method.getParameterTypes()) parameters.add(parameterType.getName());
        return method.getDeclaringClass().getName() + "#" + method.getName() + parameters;
    }

    private String sha256(String input) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder();
            for (byte value : hash) {
                String hex = Integer.toHexString(0xff & value);
                if (hex.length() == 1) result.append('0');
                result.append(hex);
            }
            return result.toString();
        } catch (Exception error) {
            throw new IllegalStateException("Unable to create TRACE evidence identity.", error);
        }
    }
}
