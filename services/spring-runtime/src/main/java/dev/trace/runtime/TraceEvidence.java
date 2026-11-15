package dev.trace.runtime;

import java.util.ArrayList;
import java.util.List;

public class TraceEvidence {
    private String httpMethod;
    private String pathname;
    private String canonicalHandlerIdentity;
    private String handlerEvidenceId;
    private String correlationId;
    private List<TraceServiceEvidence> serviceEvidences = new ArrayList<>();
    private List<TraceRepositoryEvidence> repositoryEvidences = new ArrayList<>();

    public TraceEvidence() {
    }

    public TraceEvidence(
            String httpMethod,
            String pathname,
            String canonicalHandlerIdentity,
            String handlerEvidenceId,
            String correlationId) {
        this.httpMethod = httpMethod;
        this.pathname = pathname;
        this.canonicalHandlerIdentity = canonicalHandlerIdentity;
        this.handlerEvidenceId = handlerEvidenceId;
        this.correlationId = correlationId;
    }

    public String getHttpMethod() { return httpMethod; }
    public void setHttpMethod(String httpMethod) { this.httpMethod = httpMethod; }
    public String getPathname() { return pathname; }
    public void setPathname(String pathname) { this.pathname = pathname; }
    public String getCanonicalHandlerIdentity() { return canonicalHandlerIdentity; }
    public void setCanonicalHandlerIdentity(String canonicalHandlerIdentity) { this.canonicalHandlerIdentity = canonicalHandlerIdentity; }
    public String getHandlerEvidenceId() { return handlerEvidenceId; }
    public void setHandlerEvidenceId(String handlerEvidenceId) { this.handlerEvidenceId = handlerEvidenceId; }
    public String getCorrelationId() { return correlationId; }
    public void setCorrelationId(String correlationId) { this.correlationId = correlationId; }
    public List<TraceServiceEvidence> getServiceEvidences() { return serviceEvidences; }
    public void setServiceEvidences(List<TraceServiceEvidence> serviceEvidences) { this.serviceEvidences = serviceEvidences; }
    public List<TraceRepositoryEvidence> getRepositoryEvidences() { return repositoryEvidences; }
    public void setRepositoryEvidences(List<TraceRepositoryEvidence> repositoryEvidences) { this.repositoryEvidences = repositoryEvidences; }
}
