function submitDecision() {
  fetch('/api/tasks/reject', { method: 'POST' });
}