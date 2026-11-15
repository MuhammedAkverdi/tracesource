$(document).on('click', '#btn-act', function() {
    alert('Are you sure?') ? $.post('/account/reset') : null;
});
