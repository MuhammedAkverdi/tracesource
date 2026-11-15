$(function () {
  $('#btn-balance').on('click', function () {
    fetch('/Banking/Balance?accountId=101');
  });

  $('#btn-transfer').on('click', function () {
    $.ajax({
      url: '/Banking/Transfer',
      type: 'POST'
    });
  });

  $('#btn-audit').on('click', function () {
    fetch('/Banking/AuditCheck?mode=compliance&accountId=101', { method: 'POST' });
  });

  $('#btn-static-only').on('click', function () {
    fetch('/Banking/StaticReport');
  });
});
