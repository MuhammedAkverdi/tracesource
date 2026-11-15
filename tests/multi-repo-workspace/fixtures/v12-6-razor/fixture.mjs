// BANK V12.6 synthetic ASP.NET MVC / Razor fixture (no customer data). Each case
// has a hand-written expected outcome in tests/multi-repo-workspace/
// bank-v12-6-static-locators.test.js and in the TRACE Browser self-test oracle.
// Visible labels are distinctive markers: they must never appear in any locator,
// response, diagnostics or browser output.
export const VISIBLE_TEXT = ['VISIBLE-APPROVE-4QX7', 'VISIBLE-DETAILS-8RM2', 'VISIBLE-TWIN-6KP1', 'VISIBLE-EXPORT-2HD9'];
export const INPUT_VALUE = 'FORM-VALUE-SECRET-3NV5';

export const FILES = {
  'Web/Views/Approvals/Index.cshtml': `@model ApprovalsModel
@* CASE A: <strong> inside a static-id submit button *@
<form id="approveForm" asp-action="Approve" method="post">
  <button id="approveButton" type="submit" class="btn">
    <strong>${VISIBLE_TEXT[0]}</strong>
  </button>
  <input type="submit" name="rejectAction" value="${INPUT_VALUE}" />
  <input type="text" name="comment" value="${INPUT_VALUE}" />
</form>
@* CASE B: <span> inside a static-id link *@
<a id="detailsLink" href="/Approvals/Details">
  <span>${VISIBLE_TEXT[1]}</span>
</a>
<a id="historyLink" asp-action="History"><span>history</span></a>
@* ancestry: no id / name on the button, nearest literal-id ancestor *@
<div id="toolbar"><span><button type="button">tool</button></span></div>
@* not discriminating: no id, name, onclick or literal-id ancestor *@
<section><button type="button">bare</button></section>
@* CASE D: dynamic Razor attributes *@
<button id="@Model.DynamicId" type="button">dyn</button>
<button id="saveButton" type="@Model.Kind">save</button>
<button id="shareButton" @Model.ExtraAttributes>share</button>
@* inline onclick with exact static handler evidence *@
<button id="limitsButton" type="button" onclick="loadLimits()">limits</button>
<button type="button" onclick="loadLimits(@Model.Id)">dynamic onclick</button>
@* CASE E: jQuery direct binding by exact id *@
<div id="refreshPanel">refresh</div>
@* CASE F: delegated binding by exact id selector *@
<span id="exportTrigger">${VISIBLE_TEXT[3]}</span>
@* two bindings on one id: ambiguous *@
<div id="ambiguousPanel">ambiguous</div>
@* rendered many times *@
@foreach (var item in Model.Items) {
  <button id="rowButton" type="button">row</button>
}
@* anchor without href or tag helper: not actionable *@
<a name="bookmark">bookmark</a>
@* nested actionable elements *@
<a href="/x"><button id="nestedButton" type="button">nested</button></a>
@* sensitive name never used as an identity *@
<div id="secureBox"><input type="submit" name="passwordConfirm" /></div>
`,
  // CASE C: the same structure authored in two partial views.
  'Web/Views/Shared/_TwinA.cshtml': `<button id="confirmTwin" type="button">${VISIBLE_TEXT[2]}</button>\n`,
  'Web/Views/Shared/_TwinB.cshtml': `<button id="confirmTwin" type="button">${VISIBLE_TEXT[2]}</button>\n`,
  // Static HTML page.
  'Web/wwwroot/help.html': '<!doctype html><html><body><a id="helpHome" href="/">home</a></body></html>\n',
  'Web/wwwroot/js/site.js': `$(function () {
  $('#refreshPanel').on('click', refresh);
  $(document).on('click', '#exportTrigger', exportAll);
  $('#ambiguousPanel').on('click', refresh);
  $('#ambiguousPanel').click(exportAll);
});
function refresh() { return 1; }
function exportAll() { return 2; }
function loadLimits() { return 3; }
`
};
