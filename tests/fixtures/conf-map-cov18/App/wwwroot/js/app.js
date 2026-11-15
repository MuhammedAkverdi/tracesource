var btn = document.getElementById('btn-x');
if (btn) {
    btn.addEventListener('click', function () { fetch('/probe/read/401'); });
}
$(document).on('click', '#btn-y', function () {
    var id = $(this).data('kart-id') || 101;
    $.post('/probe/send', { kartId: id });
});
