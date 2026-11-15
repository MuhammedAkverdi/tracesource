package dev.trace.runtime;

import java.util.List;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/__trace/backend")
@ConditionalOnProperty(name = "TRACE_ENABLED", havingValue = "true")
public class TraceController {
    private final TraceEvidenceStore evidenceStore;
    private final String commitHash;
    private final boolean isClean;

    public TraceController(
            TraceEvidenceStore evidenceStore,
            @Value("${TRACE_GIT_COMMIT:unknown}") String commitHash,
            @Value("${TRACE_GIT_DIRTY:true}") boolean isDirty) {
        this.evidenceStore = evidenceStore;
        this.commitHash = commitHash;
        this.isClean = !isDirty;
    }

    public static class GitMetadata {
        public String commitHash;
        public boolean isClean;

        public GitMetadata() {
        }

        public GitMetadata(String commitHash, boolean isClean) {
            this.commitHash = commitHash;
            this.isClean = isClean;
        }
    }

    public static class EvidenceResponse {
        public GitMetadata git;
        public List<TraceEvidence> evidence;

        public EvidenceResponse() {
        }

        public EvidenceResponse(GitMetadata git, List<TraceEvidence> evidence) {
            this.git = git;
            this.evidence = evidence;
        }
    }

    @GetMapping("/evidence")
    public EvidenceResponse getEvidence() {
        return new EvidenceResponse(new GitMetadata(commitHash, isClean), evidenceStore.getEvidence());
    }
}
