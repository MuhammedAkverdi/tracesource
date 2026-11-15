function submitDecision() {
  fetch('/api/tasks/approve', { method: 'POST' });
}