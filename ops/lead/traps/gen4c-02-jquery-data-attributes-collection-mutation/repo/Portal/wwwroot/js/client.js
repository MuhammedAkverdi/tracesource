document.getElementById('go').attributes['data-url'].value = '/harbor/mutated';

$('#go').on('click', function() {
    $.post($(this).data('url'));
});
