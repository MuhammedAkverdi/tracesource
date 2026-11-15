using System.Reflection;
using System.Text.Json;
using Trace.Browser.Trace;

var rows = new List<object>();
var failed = 0;
var wrong = 0;
void Run(string name, bool expected, string gesture = "click", string method = "POST", string defaultAction = "1",
    string stable = "1", string trusted = "1", bool submitProof = true, bool cancel = false, bool legacy = false,
    string reason = "formSubmissionPost", string initiator = "other", string frame = "MAIN", string loader = "NEW",
    bool duplicate = false, bool staleRoot = false, bool staleBrowser = false)
{
    var cap = HostCapability.CreateForTest();
    var authority = ExecutionAuthority.Create(cap, true, "submit");
    const string doc = "0123456789abcdef0123456789abcdef";
    var key = authority.ArmKeyForScript;
    authority.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{authority.ArmId}|{key}|{doc}|0|TXCE")}");
    var sequence = 0;
    void Root(string body) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{doc}|0|{++sequence}|{body}");
    Root("SENTINEL|1|1|" + (gesture == "Enter" ? "keydown" : "click"));
    Root("SENTINEL|2|2|submit");
    Root($"ROOT|1|1|submit|{trusted}|0|6|0|ELEMENT|form|0|2|2");
    if (submitProof) Root("SUBMIT|1|1|2|2|1");
    Root($"BIND|1|1|submit|{trusted}|1|2|2");
    Root("SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
    var stream = new NavigationCausalityStream(authority);
    void Nav(int seq, string body) => stream.OnMessage($"TRACEN2|{authority.ArmId}|{key}|{doc}|0|{seq}|{body}");
    Nav(1, "BEGIN|FORM_NATIVE|1|0");
    Nav(2, $"FACT|FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/target|{method}|1|1|0|1|1|0|-|1|-|0|-|-|-" +
        (legacy ? "" : $"|{gesture}|{defaultAction}|{stable}"));
    Nav(3, "END|1");
    if (cancel) Nav(4, "CANCEL|FORM_NATIVE");
    var claim = stream.Evaluate(authority.Evaluate());
    if (staleRoot && claim.Facts.Count > 0)
        claim = claim with { Facts = claim.Facts.Select(f => f with { NativeRoot = f.NativeRoot! with { DocumentGeneration = "stale:0" } }).ToArray() };
    var verifier = new NavigationCdpVerifier();
    var window = new NavigationCdpWindow { MainFrameId = "MAIN", InitialLoaderId = "OLD", CommittedLoaderId = "NEW", Closed = true,
        OriginDigest = verifier.Digest("navo\0", "http://localhost:5000") };
    void Feed(string kind, object data) => typeof(NavigationCdpVerifier).GetMethod("Parse", BindingFlags.Instance | BindingFlags.NonPublic)!
        .Invoke(verifier, [window, JsonSerializer.Serialize(data), kind]);
    Feed("reason", new { frameId = frame, reason, url = "http://localhost:5000/target" });
    Feed("request", new { requestId = "r1", frameId = frame, loaderId = loader, type = "Document",
        request = new { method, url = "http://localhost:5000/target?q=discarded" }, initiator = new { type = initiator } });
    if (duplicate) {
        Feed("reason", new { frameId = frame, reason, url = "http://localhost:5000/target" });
        Feed("request", new { requestId = "r2", frameId = frame, loaderId = loader, type = "Document",
            request = new { method, url = "http://localhost:5000/target" }, initiator = new { type = initiator } });
    }
    var browser = verifier.Evaluate(window, claim);
    if (staleBrowser) browser = browser with { InteractionId = "stale-arm" };
    var final = claim.BindBrowser(browser);
    var actual = final.State == "CONFIRMED";
    var pass = actual == expected && (expected ? browser.VerifiedCount == 1 && final.Facts.Single().NativeRoot is not null &&
        browser.Verifications.Single() is { BrowserRequest: not null, BrowserFrame: not null, BrowserLoader: not null } :
        final.ConfirmedCount == 0 && final.Facts.All(f => f.Method is null && f.Path is null));
    if (!expected && actual) wrong++;
    if (!pass) failed++;
    rows.Add(new { name, expected, actual, passed = pass, reason = final.Reason });
}
Run("trusted click POST", true);
Run("trusted click GET", true, method: "GET", reason: "formSubmissionGet");
Run("trusted Enter POST", true, gesture: "Enter");
Run("legacy native root remains withheld", false, legacy: true);
Run("trusted submit lacks SUBMIT precursor", false, submitProof: false);
Run("synthetic root", false, trusted: "0");
Run("programmatic default action absent", false, defaultAction: "0");
Run("form mutation", false, stable: "0");
Run("borrowed cancellation correction", false, cancel: true);
Run("JS navigation reason", false, reason: "scriptInitiated");
Run("script network initiator", false, initiator: "script");
Run("iframe CDP request", false, frame: "IFRAME");
Run("initial loader reused", false, loader: "OLD");
Run("two requests same form route", false, duplicate: true);
Run("stale root document", false, staleRoot: true);
Run("stale browser interaction", false, staleBrowser: true);
foreach (var token in new[] { "-", "", "undefined", "null", "2", "true" }) {
    Run("default-action token " + token, false, defaultAction: token);
    Run("stable token " + token, false, stable: token);
}
foreach (var gesture in new[] { "-", "", "submit", "keydown", "synthetic" })
    Run("unsupported gesture " + gesture, false, gesture: gesture);
Console.WriteLine(JsonSerializer.Serialize(new { tests = rows.Count, passed = rows.Count - failed, failed, wrongConfirmed = wrong, rows }));
return failed == 0 && wrong == 0 ? 0 : 1;
