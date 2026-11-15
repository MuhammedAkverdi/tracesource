using System.Reflection;
using System.Text.Json;
using Trace.Browser.Trace;

var rows = new List<object>();
var failed = 0;
var wrong = 0;
void Check(string name, bool expectedConfirmed, NavigationCausalityEvidence claim, NavigationCdpWindow window, NavigationCdpVerifier verifier)
{
    var proof = verifier.Evaluate(window, claim);
    var final = claim.BindBrowser(proof);
    var actual = final.State == "CONFIRMED" || proof.State == "VERIFIED";
    if (!expectedConfirmed && actual) wrong++;
    var passed = actual == expectedConfirmed && (expectedConfirmed ||
        proof.Reason == NavigationCdpStatus.NativeRootRequired && final.Reason == NavigationCdpStatus.NativeRootRequired &&
        proof.VerifiedCount == 0 && final.ConfirmedCount == 0 && final.Facts.All(f => f.Method is null && f.Path is null));
    if (!passed) failed++;
    rows.Add(new { name, expectedConfirmed, actualConfirmed = actual, passed, reason = final.Reason });
}
foreach (var (name, kind, method, reason, initiator) in new[] {
    ("native GET", "FORM_NATIVE", "GET", "formSubmissionGet", "other"),
    ("native POST", "FORM_NATIVE", "POST", "formSubmissionPost", "other"),
    ("implicit Enter", "FORM_NATIVE", "GET", "formSubmissionGet", "other"),
    ("scripted submit", "FORM_NATIVE", "POST", "formSubmissionPost", "other"),
    ("requestSubmit trusted submit", "FORM_NATIVE", "GET", "formSubmissionGet", "other"),
    ("JS location plus form", "FORM_NATIVE", "GET", "scriptInitiated", "script"),
    ("native claim plus executed JS", "FORM_NATIVE", "POST", "formSubmissionPost", "other"),
    ("native redirect initial POST", "FORM_NATIVE", "POST", "formSubmissionPost", "other"),
    ("link positive preserved", "LINK_NAV", "GET", "anchorClick", "other")
}) {
    var verifier = new NavigationCdpVerifier();
    var window = new NavigationCdpWindow { MainFrameId = "MAIN", InitialLoaderId = "OLD", CommittedLoaderId = "NEW", Closed = true,
        OriginDigest = verifier.Digest("navo\0", "http://localhost:5000") };
    void Feed(string type, object data) => typeof(NavigationCdpVerifier).GetMethod("Parse", BindingFlags.Instance | BindingFlags.NonPublic)!
        .Invoke(verifier, [window, JsonSerializer.Serialize(data), type]);
    Feed("reason", new { frameId = "MAIN", reason, url = "http://localhost:5000/target" });
    Feed("request", new { requestId = "r1", frameId = "MAIN", loaderId = "NEW", type = "Document", request = new { method, url = "http://localhost:5000/target" }, initiator = new { type = initiator } });
    if (name.Contains("redirect")) Feed("request", new { requestId = "r1", frameId = "MAIN", loaderId = "NEW", type = "Document",
        request = new { method = "GET", url = "http://localhost:5000/redirected" }, initiator = new { type = "other" }, redirectResponse = new { status = 302 } });
    var claim = new NavigationCausalityEvidence("CONFIRMED", NavigationStatus.Confirmed, "fixture-arm", "fixture-doc:0",
        [new NavigationFact("fixture-arm:1", 1, NavigationStatus.Confirmed, kind, method, "/target", null, null)]);
    Check(name, kind == "LINK_NAV", claim, window, verifier);
}
var forgedNative = new NavigationCausalityEvidence("CONFIRMED", NavigationStatus.Confirmed, "fixture-arm", "fixture-doc:0",
    [new NavigationFact("fixture-arm:1", 1, NavigationStatus.Confirmed, "FORM_NATIVE", "POST", "/target", null, null)]);
var forgedBrowser = new NavigationCdpEvidence("VERIFIED", NavigationCdpStatus.Verified, "fixture-arm", "fixture-doc:0", 1,
    [new NavigationCdpVerification("fixture-arm:1", NavigationCdpStatus.Verified, new string('1', 32), new string('2', 32), new string('3', 32))]);
var forgedFinal = forgedNative.BindBrowser(forgedBrowser);
var forgedPassed = forgedFinal.State == "UNVERIFIED" && forgedFinal.ConfirmedCount == 0 && forgedFinal.Reason == NavigationCdpStatus.NativeRootRequired;
if (!forgedPassed) { failed++; wrong++; }
rows.Add(new { name = "native cannot bypass BindBrowser via supplied VERIFIED evidence", passed = forgedPassed });
Console.WriteLine(JsonSerializer.Serialize(new { tests = rows.Count, failed, wrongConfirmed = wrong, rows }));
return failed == 0 && wrong == 0 ? 0 : 1;
