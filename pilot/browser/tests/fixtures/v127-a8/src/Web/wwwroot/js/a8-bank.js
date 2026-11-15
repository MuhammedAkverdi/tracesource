// V12.7-A8 bank-shape fixture: Hesap Detayı -> İşlem Geçmişini Göster.
// JavaScript creates the history action (A5), its listener starts the history
// request (A6/A7) and A8 checks that the live script is exactly this file. The
// literals below are private fixture values: none may leave the live source.
(function () {
  'use strict';
  const a8Private = 'TRACE_SOURCE_PRIVATE_SENTINEL_123456';
  const a8ApiKey = 'a8-apikey-FAKE-0123456789abcdef';
  const a8Host = 'core-banking.internal.example';
  const a8Customer = 'TR330006100519786457841326';
  function loadHistory() {
    fetch('/api/history'); // @A8:get
  }
  function addHistoryAction() {
    const container = document.getElementById('history');
    const button = document.createElement('button'); // @A8:create
    button.id = 'historyAction';
    button.type = 'button';
    button.textContent = 'İşlem Geçmişini Göster';
    button.addEventListener('click', loadHistory);
    container.appendChild(button); // @A8:insert
  }
  document.getElementById('post').addEventListener('click', function postInstruction() {
    fetch('/api/history', { method: 'POST' }); // @A8:post
  });
  document.documentElement.dataset.a8Fixture = String([a8Private, a8ApiKey, a8Host, a8Customer].length);
  addHistoryAction();
})();
