package dev.trace.runtime;

import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.StringJoiner;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.aspectj.lang.reflect.MethodSignature;
import org.springframework.beans.factory.annotation.Value;

@Aspect
public class TraceServiceAspect {
    private final TraceEvidenceStore evidenceStore;
    private final boolean traceEnabled;

    public TraceServiceAspect(TraceEvidenceStore evidenceStore, @Value("${TRACE_ENABLED:false}") boolean traceEnabled) {
        this.evidenceStore = evidenceStore;
        this.traceEnabled = traceEnabled;
    }

    @Around("@within(org.springframework.stereotype.Service)")
    public Object traceServiceMethod(ProceedingJoinPoint joinPoint) throws Throwable {
        if (!traceEnabled) return joinPoint.proceed();
        String correlationId = TraceContextHolder.getCorrelationId();
        if (correlationId == null) return joinPoint.proceed();

        Method method = ((MethodSignature) joinPoint.getSignature()).getMethod();
        Class<?> targetClass = joinPoint.getTarget().getClass();
        try {
            method = targetClass.getMethod(method.getName(), method.getParameterTypes());
        } catch (NoSuchMethodException ignored) {
            // The signature method remains deterministic when the implementation method is unavailable.
        }

        String canonicalIdentity = buildCanonicalIdentity(method);
        TraceServiceEvidence serviceEvidence = new TraceServiceEvidence(
            "SERVICE_EXECUTION", correlationId, canonicalIdentity, sha256(canonicalIdentity)
        );
        evidenceStore.addServiceEvidence(correlationId, serviceEvidence);
        return joinPoint.proceed();
    }

    private String buildCanonicalIdentity(Method method) {
        String className = method.getDeclaringClass().getName();
        int cglibIndex = className.indexOf("$$EnhancerBySpringCGLIB$$");
        if (cglibIndex != -1) className = className.substring(0, cglibIndex);
        StringJoiner parameters = new StringJoiner(",", "(", ")");
        for (Class<?> parameterType : method.getParameterTypes()) parameters.add(parameterType.getName());
        return className + "#" + method.getName() + parameters;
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
            throw new IllegalStateException("Unable to create TRACE service evidence identity.", error);
        }
    }
}
