// BankTwin's maintained driver includes the independent native-form observer.
// The older E1 driver no longer has equivalent content: copying it here would
// silently erase that observer and any Twin-specific preparation fixes.
import { readFileSync } from 'node:fs';
const source = readFileSync('tests/bank-twin/score-driver/Driver.cs', 'utf8');
for (const anchor of ['@"^(BT|BT2)-[0-9]{3}$"', 'NativeSubmitObservation',
  '__e1NativeSubmit', 'EndUiObservationAsync']) {
  if (!source.includes(anchor)) throw new Error('TWIN_DRIVER_SOURCE_ANCHOR_MISSING');
}
