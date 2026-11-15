namespace Trace.Browser.Testing;

/// <summary>
/// The loopback page the acceptance and privacy tests click on.
///
/// It deliberately carries the things TRACE must never take out of a bank page:
/// a filled input, a password field, visible DOM text, a cookie and a localStorage
/// value (V10 section 23). Each is a distinctive marker, so the test can assert
/// that none of them appears anywhere in the capture result, the evidence view, the
/// status text or any request the browser made.
/// </summary>
internal static class SyntheticPage
{
    /// <summary>Exactly 64 lowercase hex characters, as the grammar requires.</summary>
    public const string TraceId = "4b8f2c1d9e7a604538bb1c0fae62d7315904cc8ab27e6f10d3a95b84e7c2610f";

    /// <summary>A well-formed id the page does not use, for the negative query test.</summary>
    public const string UnknownTraceId = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    /// <summary>Not 64 hex: must never be sent to the server.</summary>
    public const string MalformedTraceId = "NOT-A-TRACE-ID";

    public const string InputValue = "SECRET-INPUT-VALUE-8Q2M";
    public const string PasswordValue = "SECRET-PASSWORD-7XK4";
    public const string DomText = "SECRET-DOM-TEXT-5RJ9";
    public const string CookieValue = "SECRET-COOKIE-3TF6";
    public const string LocalStorageValue = "SECRET-LOCALSTORAGE-9WD1";

    /// <summary>Every marker that must not leave the page boundary.</summary>
    public static IReadOnlyList<string> Secrets =>
    [
        InputValue, PasswordValue, DomText, CookieValue, LocalStorageValue
    ];

    public static string Html => $$"""
        <!doctype html>
        <html lang="en">
        <head><meta charset="utf-8"><title>TRACE synthetic bank</title></head>
        <body>
          <h1>{{DomText}}</h1>
          <p id="account-note">{{DomText}} balance statement</p>

          <form id="payment" onsubmit="return false">
            <input id="iban" name="iban" type="text" value="{{InputValue}}">
            <input id="secret" name="secret" type="password" value="{{PasswordValue}}">
            <button id="pay" type="button" data-trace-id="{{TraceId}}">
              <span id="pay-label">Transfer {{DomText}}</span>
            </button>
          </form>

          <button id="plain" type="button">No trace id here</button>
          <button id="popup" type="button" onclick="window.open('/second.html','_blank')">Open SSO popup</button>
          <button id="badscheme" type="button" onclick="location.href='file:///C:/Windows/win.ini'">Bad scheme</button>

          <script>
            document.cookie = "trace_secret_cookie={{CookieValue}}; path=/";
            try { window.localStorage.setItem("trace_secret_storage", "{{LocalStorageValue}}"); } catch (e) {}
            window.__clickCount = 0;
            document.addEventListener('click', () => { window.__clickCount += 1; }, true);
          </script>
        </body>
        </html>
        """;

    // ------------------------------------------------------------ BANK HOTFIX 010
    // A server-rendered (Razor-like) page: no data-trace-id anywhere. It is bound
    // only through the server's runtime locators.

    public const string RazorTraceId = "7d1e9f3a2b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6";
    public const string RazorOnclickTraceId = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809";

    /// <summary>The wwwroot script the locator requires, byte for byte.</summary>
    public const string AccountScript = "$(function () { /* synthetic account binding */ });\nfunction loadHistory() { return 1; }\n";

    /// <summary>A different script served under the same path: a stale / drifted asset.</summary>
    public const string DriftedAccountScript = "function loadHistory() { return 2; }\n";

    /// <summary>Inline block text exactly as the view source carries it.</summary>
    public const string InlineScript = "\n  function loadLimits() { return 3; }\n";

    public static string AccountScriptSha256 => Sha256(AccountScript);
    public static string InlineScriptSha256 => Sha256(InlineScript);

    private static string Sha256(string text) =>
        Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    public static string RazorHtml(string scriptVersion = "abc", string historyType = "button", bool duplicate = false) => $$"""
        <!doctype html>
        <html lang="en">
        <head><meta charset="utf-8"><title>TRACE synthetic razor bank</title>
        <script src="/js/account.js?v={{scriptVersion}}"></script></head>
        <body>
          <h1>{{DomText}}</h1>
          <input id="iban2" name="iban2" type="text" value="{{InputValue}}">
          <input id="secret2" name="secret2" type="password" value="{{PasswordValue}}">
          <button id="btnHistory" type="{{historyType}}" class="btn"><span id="history-label">{{DomText}}</span></button>
          {{(duplicate ? "<button id=\"btnHistory\" type=\"button\">dup</button>" : "")}}
          <button type="button" onclick="loadLimits()">Limits</button>
          <button id="btnPlain" type="button">Plain</button>
          <script>{{InlineScript}}</script>
          <script>
            document.cookie = "trace_secret_cookie={{CookieValue}}; path=/";
            try { window.localStorage.setItem("trace_secret_storage", "{{LocalStorageValue}}"); } catch (e) {}
          </script>
        </body>
        </html>
        """;

    /// <summary>A page carrying neither build attributes nor any bound element.</summary>
    public const string UninstrumentedHtml = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>plain</title></head>
        <body><button id="somethingElse" type="button">x</button></body></html>
        """;

    public const string FormHtml = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>form</title></head>
        <body><form action="/second.html" method="get"><button id="submit" type="submit">go</button></form></body></html>
        """;

    public const string FrameHtml = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>frame</title></head>
        <body><iframe src="/second.html"></iframe></body></html>
        """;

    // --------------------------------------------------------------- BANK V12.6
    // A server-rendered page with no data-trace-id and no HTTP-proven locator. It is
    // matched only structurally, against the server's static locator set. Labels are
    // privacy markers (DomText) and must never leave the page.

    public const string LocatorApprove = "a0000000000000000000000000000000000000000000000000000000000000a1";
    public const string LocatorDetails = "b0000000000000000000000000000000000000000000000000000000000000b2";
    public const string LocatorTwinA = "c0000000000000000000000000000000000000000000000000000000000000c3";
    public const string LocatorTwinB = "c0000000000000000000000000000000000000000000000000000000000000c4";
    public const string LocatorRefresh = "d0000000000000000000000000000000000000000000000000000000000000d5";
    public const string LocatorExport = "e0000000000000000000000000000000000000000000000000000000000000e6";
    public const string LocatorToolbar = "f0000000000000000000000000000000000000000000000000000000000000f7";
    public const string LocatorLimits = "a1000000000000000000000000000000000000000000000000000000000000a8";
    public const string LocatorDuplicate = "b1000000000000000000000000000000000000000000000000000000000000b9";
    public const string LocatorNested = "c1000000000000000000000000000000000000000000000000000000000000ca";

    public const string LimitsOnclick = "loadQuota()";

    private static string Static(string locatorId, string tag, string action, string attributes, string? binding = null,
        string? onclickSha256 = null, string ancestry = "null") =>
        $$"""{"locator":{"action":"{{action}}","ancestry":{{ancestry}},"attributes":{{{attributes}}},"binding":{{(binding is null ? "null" : "\"" + binding + "\"")}},"href":{{(action == "LINK" ? "true" : "false")}},"onclickSha256":{{(onclickSha256 is null ? "null" : "\"" + onclickSha256 + "\"")}},"tag":"{{tag}}"},"locatorId":"{{locatorId}}"}""";

    /// <summary>The wire shape of pilot-interaction-index.mjs buildStaticLocatorIndex (sorted by locatorId).</summary>
    public static string StaticLocatorsJson => "[" + string.Join(",", new[]
    {
        Static(LocatorApprove, "button", "BUTTON", "\"id\":\"approveButton\",\"type\":\"submit\""),
        Static(LocatorLimits, "button", "BUTTON", "\"id\":\"limitsButton\",\"type\":\"button\"", "INLINE_ONCLICK", Sha256(LimitsOnclick)),
        Static(LocatorDetails, "a", "LINK", "\"id\":\"detailsLink\""),
        Static(LocatorDuplicate, "button", "BUTTON", "\"id\":\"dupButton\",\"type\":\"button\""),
        Static(LocatorTwinA, "button", "BUTTON", "\"id\":\"confirmTwin\",\"type\":\"button\""),
        Static(LocatorTwinB, "button", "BUTTON", "\"id\":\"confirmTwin\",\"type\":\"button\""),
        Static(LocatorNested, "button", "BUTTON", "\"id\":\"innerButton\",\"type\":\"button\""),
        Static(LocatorRefresh, "div", "BOUND_ELEMENT", "\"id\":\"refreshPanel\"", "JQUERY_DIRECT"),
        Static(LocatorExport, "span", "BOUND_ELEMENT", "\"id\":\"exportTrigger\"", "JQUERY_DELEGATED"),
        Static(LocatorToolbar, "button", "BUTTON", "\"type\":\"button\"", ancestry: """{"anchorId":"toolbar","anchorTag":"div","tags":["span"]}""")
    }) + "]";

    public static string StaticLocatorsSha256 => Sha256(StaticLocatorsJson);

    /// <summary>
    /// The V12.6 cases, with the hand-written oracle in SelfTestMode:
    /// A strong-in-button, B span-in-link, C two identical static structures,
    /// D dynamic id (no locator), E jQuery direct, F delegated, plus ancestry,
    /// inline onclick, no actionable ancestor, nested actionable ancestors and a
    /// live duplicate of a unique static locator.
    /// </summary>
    public static string V126Html => $$"""
        <!doctype html>
        <html lang="en">
        <head><meta charset="utf-8"><title>TRACE synthetic razor v12.6</title></head>
        <body>
          <input id="iban3" name="iban3" type="text" value="{{InputValue}}">
          <input id="secret3" name="secret3" type="password" value="{{PasswordValue}}">
          <form id="approveForm" onsubmit="return false">
            <button id="approveButton" type="submit" class="btn"><strong id="approve-label">{{DomText}}</strong></button>
          </form>
          <a id="detailsLink" href="/second.html"><span id="details-label">{{DomText}}</span></a>
          <button id="confirmTwin" type="button">{{DomText}}</button>
          <button id="dynamic-7" type="button"><i id="dynamic-label">{{DomText}}</i></button>
          <div id="refreshPanel"><em id="refresh-label">{{DomText}}</em></div>
          <span id="exportTrigger">{{DomText}}</span>
          <div id="toolbar"><span><button type="button"><b id="tool-label">{{DomText}}</b></button></span></div>
          <button id="limitsButton" type="button" onclick="{{LimitsOnclick}}">{{DomText}}</button>
          <p id="note"><em id="note-label">{{DomText}}</em></p>
          <a id="outerLink" href="/second.html"><button id="innerButton" type="button"><strong id="inner-label">{{DomText}}</strong></button></a>
          <button id="dupButton" type="button">{{DomText}}</button>
          <button id="dupButton" type="button">{{DomText}}</button>
          <script>
            function loadQuota() { return 4; }
            // The page itself keeps links from navigating, so the test stays on one document.
            document.addEventListener('click', (event) => { if (event.target.closest && event.target.closest('a')) event.preventDefault(); });
            document.cookie = "trace_secret_cookie={{CookieValue}}; path=/";
          </script>
        </body>
        </html>
        """;

    /// <summary>A second page, used to prove a navigation cancels an armed capture.</summary>
    public const string V127Html = """
        <!doctype html><html lang="en"><head><meta charset="utf-8"><title>A1 registration fixture</title></head>
        <body>
          <a class="history-action" href="#"><strong id="history-strong">History</strong></a>
          <button id="native-a1" type="button">Native</button>
          <iframe src="/v127-frame.html"></iframe>
          <script src="/js/v127.js"></script>
        </body></html>
        """;

    // Small jQuery-compatible registration path for the WebView2 timing check.
    // The full jQuery library is not bundled with TRACE; this fixture exercises
    // event.add through .on/.one/.click without running any click handler.
    public const string V127Script = """
        (() => {
          const jq = function(root) { const value = Object.create(jq.fn); value.root = root; return value; };
          jq.fn = {
            on(types, selector, handler) {
              if (typeof selector === 'function') { handler = selector; selector = undefined; }
              jq.event.add(this.root, types, handler, undefined, selector);
              return this;
            },
            one(types, selector, handler) { return this.on(types, selector, handler); },
            click(handler) { return this.on('click', handler); }
          };
          jq.event = {
            add(root, types, handler) { root.addEventListener(types.split('.')[0], handler); },
            remove(root, types, handler) { root.removeEventListener(types.split('.')[0], handler); }
          };
          window.jQuery = window.$ = jq;
          window.__a1Executed = 0;
          $(document).on('click.trace', '.history-action', function () { window.__a1Executed++; });
          document.getElementById('native-a1').addEventListener('click', function () { window.__a1Executed++; });
        })();
        """;

    public const string V127FrameHtml = """
        <!doctype html><html><body><button>Frame</button>
        <script>document.addEventListener('change', function () {});</script></body></html>
        """;

    public const string V127RealJqueryHtml = """
        <!doctype html><html><head><meta charset="utf-8"><title>A1 real jQuery</title>
        <script src="/js/jquery-3.7.1.min.js"></script></head><body>
        <a class="history-action" href="#"><strong>History</strong></a>
        <div id="container"><button class="x" type="button">Button</button></div>
        <script src="/js/v127-real.js"></script></body></html>
        """;

    public const string V127RealJqueryScript = """
        window.__a1RealExecuted = 0;
        $(document).on('click.trace', '.history-action', function () { window.__a1RealExecuted++; });
        $('#container').on('click', '.x', function () { window.__a1RealExecuted++; });
        $('.x').on('click', function () { window.__a1RealExecuted++; });
        $('.x').one('change', function () { window.__a1RealExecuted++; });
        $('.x').click(function () { window.__a1RealExecuted++; });
        $('.x').on('keyup', function () { window.__a1RealExecuted++; });
        $('.x').off('keyup');
        """;

    public const string SecondPageHtml = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>second</title></head>
        <body><h1>second page</h1><button id="pay" type="button">no trace id</button></body></html>
        """;
}
