// V12.7-A8: loaded only inside an iframe document; never the top frame's source.
function a8Frame() {
  fetch('/api/frame'); // @A8:frame
}
