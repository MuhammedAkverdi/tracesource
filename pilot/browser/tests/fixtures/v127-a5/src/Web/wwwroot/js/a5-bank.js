// V12.7-A5 bank-shape fixture: a JavaScript-created history action with a
// delegated jQuery click handler. A5 may prove the exact create/insert callsites;
// it never claims where the account id came from, and A2 decides the handler.
(function ($) {
  'use strict';
  function addHistoryAction(accountId) {
    const container = document.getElementById('history');
    const button = document.createElement('button'); // @A5:bank-create
    button.className = 'history-action';
    button.type = 'button';
    button.dataset.accountId = accountId;
    button.textContent = 'Islem Gecmisini Goster';
    container.appendChild(button); // @A5:bank-insert
  }
  function appHandler() {
    window.__a5BankClicks = (window.__a5BankClicks || 0) + 1;
  }
  $(document).on('click', '.history-action', appHandler);
  window.a5bank = { add: addHistoryAction };
})(window.jQuery);
