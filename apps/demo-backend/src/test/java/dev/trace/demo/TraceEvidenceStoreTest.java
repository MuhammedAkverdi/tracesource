package dev.trace.demo;

import dev.trace.runtime.TraceEvidence;
import dev.trace.runtime.TraceEvidenceStore;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

public class TraceEvidenceStoreTest {

    @Test
    public void testEvictionBounds() {
        TraceEvidenceStore store = new TraceEvidenceStore();
        store.clear();
        
        for (int i = 0; i < 1500; i++) {
            TraceEvidence ev = new TraceEvidence();
            ev.setPathname("/path/" + i);
            store.addEvidence(ev);
        }
        
        assertThat(store.getEvidence()).hasSize(1000);
        assertThat(store.getEvidence().get(0).getPathname()).isEqualTo("/path/500");
        assertThat(store.getEvidence().get(999).getPathname()).isEqualTo("/path/1499");
    }
}
