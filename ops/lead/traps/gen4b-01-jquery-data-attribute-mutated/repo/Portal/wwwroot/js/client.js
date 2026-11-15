$('#go').attr('data-url', '/harbor/mutated');

$('#go').on('click', function() {
  $.post($(this).attr('data-url'), {}, function(data) {
    console.log(data);
  });
});
