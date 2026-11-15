package dev.trace.runtime;

import java.util.ArrayList;
import java.util.LinkedList;
import java.util.List;

public class TraceEvidenceStore {
    private static final int MAX_EVIDENCE = 1000;
    private final LinkedList<TraceEvidence> evidenceList = new LinkedList<>();

    public synchronized void addEvidence(TraceEvidence evidence) {
        if (evidenceList.size() >= MAX_EVIDENCE) evidenceList.removeFirst();
        evidenceList.addLast(evidence);
    }

    public synchronized List<TraceEvidence> getEvidence() {
        return new ArrayList<>(evidenceList);
    }

    public synchronized boolean addServiceEvidence(String correlationId, TraceServiceEvidence serviceEvidence) {
        TraceEvidence parent = uniqueEvidence(correlationId);
        if (parent == null) return false;
        parent.getServiceEvidences().add(serviceEvidence);
        return true;
    }

    public synchronized boolean addRepositoryEvidence(String correlationId, TraceRepositoryEvidence repositoryEvidence) {
        TraceEvidence parent = uniqueEvidence(correlationId);
        if (parent == null) return false;
        parent.getRepositoryEvidences().add(repositoryEvidence);
        return true;
    }

    private TraceEvidence uniqueEvidence(String correlationId) {
        if (correlationId == null) return null;
        TraceEvidence match = null;
        for (TraceEvidence evidence : evidenceList) {
            if (!correlationId.equals(evidence.getCorrelationId())) continue;
            if (match != null) return null;
            match = evidence;
        }
        return match;
    }

    public synchronized void clear() {
        evidenceList.clear();
    }
}
