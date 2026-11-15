// V12.7-A5 early fixture: a parser-inserted head script creates a node at its top
// level, before the body exists, and inserts it at DOMContentLoaded.
const earlyButton = document.createElement('button'); // @A5:early-create
earlyButton.id = 'early-head';
earlyButton.textContent = 'head';
document.addEventListener('DOMContentLoaded', () => {
  const host = document.getElementById('host');
  const inline = window.__a5Inline;
  host.appendChild(earlyButton); // @A5:early-insert
  host.appendChild(inline); // @A5:early-inline-insert
  const late = document.createElement('button'); // @A5:early-dcl-create
  late.id = 'early-dcl';
  late.textContent = 'dcl';
  host.appendChild(late); // @A5:early-dcl-insert
});
window.a5late = function () {
  const host = document.getElementById('late');
  const el = document.createElement('button'); // @A5:early-late-create
  el.id = 'early-late';
  el.textContent = 'late';
  host.appendChild(el); // @A5:early-late-insert
};
