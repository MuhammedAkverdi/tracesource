document.getElementById('go').addEventListener('click', function() {
    fetch('/harbor/send', { method: 'POST' });
});
