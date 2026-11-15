package dev.trace.runtime;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.servlet.HandlerInterceptor;

@ConditionalOnProperty(name = "TRACE_ENABLED", havingValue = "true")
public class TraceAccessInterceptor implements HandlerInterceptor {
    private final TraceAccessGuard guard;

    public TraceAccessInterceptor(TraceAccessGuard guard) {
        this.guard = guard;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        if (!request.getRequestURI().startsWith("/__trace/backend")) return true;
        if (!request.getMethod().equals("GET")) {
            response.setStatus(404);
            return false;
        }
        if (!guard.isAuthorized(request.getHeader("X-Trace-Token"))) {
            response.setStatus(404);
            return false;
        }
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("X-Content-Type-Options", "nosniff");
        return true;
    }
}
