document.getElementById('go').getAttributeNode('data-url').value = '/harbor/mutated';
$('#go').on('click', function() {
    $.post($(this).data('url'));
});
