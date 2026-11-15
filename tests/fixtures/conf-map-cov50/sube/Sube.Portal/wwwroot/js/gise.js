$(document).on('click', '.gise-filter', function () {
    $('#gise-filter').prop('hidden', function (_, value) { return !value; });
});
function showGiseHelp() {
    document.getElementById('gise-help').showModal();
}
$('#sube-expand').on('click', function () {
    $('#gise-counts').prop('hidden', false);
});
$('#sube-reset').on('click', function () {
    $('#gise-query').val('');
});
$(document).on('click', '.gise-list', function () {
    location.href = '/Kumbara/Gise/list';
});
$(document).on('click', '.gise-history', function () {
    location.href = '/Kumbara/Gise/history';
});
$(document).on('click', '.gise-detail', function () {
    location.href = '/Kumbara/Inquiries/Detail/7';
});
$(document).on('click', '.gise-create', function () {
    $.ajax({ url: '/Kumbara/Gise/create', method: 'POST', contentType: 'application/json', data: JSON.stringify({ reference: 'SYNTHETIC-REF', amount: 125 }) });
});
$(document).on('click', '.gise-release', function () {
    $.ajax({ url: '/Kumbara/Gise/release/7', method: 'POST', contentType: 'application/json', data: JSON.stringify({ status: 'Cancelled' }) });
});
$(document).on('click', '.gise-status', function () {
    $.ajax({ url: '/Kumbara/Gise/status/7', method: 'PUT', contentType: 'application/json', data: JSON.stringify({ status: 'Cancelled' }) });
});
$(document).on('click', '.gise-procedure', function () {
    $.ajax({ url: '/Kumbara/Gise/procedure/7', method: 'POST', contentType: 'application/json', data: JSON.stringify({ status: 'Cancelled' }) });
});
