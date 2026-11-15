package dev.trace.runtime;

public final class TraceContextHolder {
    private static final ThreadLocal<String> CURRENT_CORRELATION_ID = new ThreadLocal<>();

    private TraceContextHolder() {
    }

    public static void setCorrelationId(String correlationId) {
        CURRENT_CORRELATION_ID.set(correlationId);
    }

    public static String getCorrelationId() {
        return CURRENT_CORRELATION_ID.get();
    }

    public static void clear() {
        CURRENT_CORRELATION_ID.remove();
    }
}
