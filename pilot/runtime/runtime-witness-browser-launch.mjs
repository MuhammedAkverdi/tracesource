// Receiver stdout is the only producer. HTTP exports selectors, never authority.
export class RuntimeWitnessBrowserLaunches {
  #records = new Map();
  #closed = false;
  constructor(session, receiver, s2) { this.session = session; this.receiver = receiver; this.s2 = s2; }
  register(event) {
    if (this.#closed || event.sessionId !== this.session || !/^[a-f0-9-]{36}$/u.test(event.processInstanceId ?? '') ||
        !['WEB', 'API'].includes(event.role) || !Number.isSafeInteger(event.pid) || event.pid <= 0 ||
        !/^\d{18}$/u.test(event.startTimeUtcTicks ?? '') || !/^[a-f0-9-]{36}$/u.test(event.entryMvid ?? '') ||
        this.#records.has(event.processInstanceId) || [...this.#records.values()].some(r => r.pid === event.pid)) {
      this.close(); return false;
    }
    this.#records.set(event.processInstanceId, Object.freeze({ session: this.session, process: event.processInstanceId, browserBootstrap: event.browserBootstrap === true,
      role: event.role, pid: event.pid, ticks: event.startTimeUtcTicks, entryMvid: event.entryMvid, ...this.receiver, ...this.s2 }));
    return true;
  }
  stop(id) { this.#records.delete(id); }
  close() { this.#closed = true; this.#records.clear(); }
  read() {
    if (this.#closed || !this.s2) return null;
    const web = [...this.#records.values()].filter(r => r.role === 'WEB');
    return web.length === 1 && web[0].browserBootstrap && web[0].entryMvid === this.s2.bootstrapMvid ? web[0] : null;
  }
}
