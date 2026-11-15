$('#go').on('click', function() {
    $.ajax({ url: '/api/Ledger', method: 'GET' });
});
