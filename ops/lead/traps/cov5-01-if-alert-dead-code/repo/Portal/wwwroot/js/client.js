$(document).on('click', '#btn-act', function() {
    if (alert('Are you sure?')) {
        $.post('/account/reset');
    }
});
