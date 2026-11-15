// V12.7-A5 early fixture: a module script (deferred by default).
const host = document.getElementById('host');
const el = document.createElement('button'); // @A5:module-create
el.id = 'early-module';
el.textContent = 'module';
host.appendChild(el); // @A5:module-insert
