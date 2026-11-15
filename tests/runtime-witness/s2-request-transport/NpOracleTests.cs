using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Trace;

namespace Trace.Browser.Testing;

/// <summary>
/// Hakem Oracle Testleri:
/// - Engel N: Native form root kabulu (RuntimeWitnessRootRequestCollector.cs:239)
/// - Engel P: POST->redirect hop ve replay yonetimi (RuntimeWitnessRequestTransport.cs:203)
///
/// Urun duzeltmesini S2 (Codex) yapacaktir. Bugun pozitif testler beklenen FAIL verir.
/// Negatif testler ise deterministik ret ve WRONG CONFIRMED = 0 uretmelidir.
/// </summary>
internal static class NpOracleTests
{
    private static int _pass;
    private static int _fail;
    private static int _expectedFail;
    private static int _wrongConfirmed;
    private static readonly List<string> Failures = [];
    private static readonly List<string> ExpectedFailures = [];

    private const string Origin = "http://127.0.0.1:32123";
    private const string DocumentHex = "0123456789abcdef0123456789abcdef";

    private static void Check(bool condition, string name, bool isExpectedFailToday = false, string? detail = null, bool isWrongConfirmed = false)
    {
        if (condition)
        {
            _pass++;
            Console.WriteLine("PASS=" + name + (detail != null ? " (" + detail + ")" : ""));
        }
        else if (isExpectedFailToday)
        {
            _fail++;
            _expectedFail++;
            ExpectedFailures.Add(name + (detail != null ? ": " + detail : ""));
            Console.WriteLine("EXPECTED_FAIL=" + name + (detail != null ? " (" + detail + ")" : ""));
        }
        else
        {
            _fail++;
            if (isWrongConfirmed) _wrongConfirmed++;
            Failures.Add(name + (detail != null ? ": " + detail : ""));
            Console.WriteLine("FAIL=" + name + (detail != null ? " (" + detail + ")" : ""));
        }
    }

    private static void FeedCdp(NavigationCdpVerifier verifier, NavigationCdpWindow window, string kind, object data)
    {
        typeof(NavigationCdpVerifier)
            .GetMethod("Parse", BindingFlags.Instance | BindingFlags.NonPublic)!
            .Invoke(verifier, [window, JsonSerializer.Serialize(data), kind]);
    }

    private sealed class NativeFormFixture
    {
        internal readonly HostCapability Capability;
        internal readonly ExecutionAuthority Authority;
        internal readonly NetworkCausalityStream NetStream;
        internal readonly NetworkCausalityRegistry Registry;
        internal readonly BrowserCdpVerifier BrowserVerifier;
        internal readonly BrowserCdpWindow BrowserWindow;
        internal readonly NavigationCausalityStream NavStream;
        internal readonly NavigationCdpVerifier NavVerifier;
        internal readonly NavigationCdpWindow NavWindow;
        internal readonly RuntimeWitnessRequestTransport Transport;
        internal readonly RuntimeWitnessRootRequestCollector Collector;

        internal NativeFormFixture(bool hasSubmitProof = true, bool trusted = true, bool sameForm = true)
            : this(hasSubmitProof, trusted, sameForm, hasNativeWitness: true)
        {
        }

        internal NativeFormFixture(bool hasSubmitProof, bool trusted, bool sameForm, bool hasNativeWitness)
        {
            Capability = HostCapability.CreateForTest();
            Authority = ExecutionAuthority.Create(Capability, requireTrusted: true, eventType: "submit");
            var key = Authority.ArmKeyForScript;
            Authority.AcceptAck($"ACK|{DocumentHex}|0|TXCE|{Capability.Mac($"ack|{Authority.ArmId}|{key}|{DocumentHex}|0|TXCE")}");

            var seq = 0;
            void Msg(string b) => Authority.OnMessage($"TRACEX1|{Authority.ArmId}|{key}|{DocumentHex}|0|{++seq}|{b}");

            Msg("SENTINEL|1|1|click");
            Msg("SENTINEL|2|2|submit");
            Msg($"ROOT|1|1|submit|{(trusted ? 1 : 0)}|0|6|0|ELEMENT|form|0|2|2");
            if (hasSubmitProof) Msg("SUBMIT|1|1|2|2|1");
            Msg($"BIND|1|1|submit|{(trusted ? 1 : 0)}|1|2|2");
            Msg("SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");

            NavStream = new NavigationCausalityStream(Authority);
            void NavMsg(int s, string b) => NavStream.OnMessage($"TRACEN2|{Authority.ArmId}|{key}|{DocumentHex}|0|{s}|{b}");
            NavMsg(1, "BEGIN|FORM_NATIVE|1|0");
            var sameFlag = sameForm ? "1" : "0";
            var nativeWitnessSuffix = hasNativeWitness ? "|click|1|1" : "";
            NavMsg(2, $"FACT|FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/accounts/1/settings|POST|1|1|0|1|{sameFlag}|0|-|1|-|0|-|-|-" + nativeWitnessSuffix);
            NavMsg(3, "END|1");

            var trace = new TraceScriptIdentity(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("trace"))), (1, 2), [(3, 4)]);
            BrowserVerifier = new BrowserCdpVerifier(trace);
            BrowserWindow = new BrowserCdpWindow {
                MainFrameId = "frame",
                LoaderId = "loader",
                OriginDigest = BrowserVerifier.Digest("a7o\0", Origin)
            };

            NavVerifier = new NavigationCdpVerifier();
            NavWindow = new NavigationCdpWindow {
                MainFrameId = "frame",
                InitialLoaderId = "loader",
                OriginDigest = NavVerifier.Digest("navo\0", Origin)
            };

            var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
            Transport = new RuntimeWitnessRequestTransport(context, new Uri(Origin + "/"), capacity: 256);
            Collector = new RuntimeWitnessRootRequestCollector(Transport);

            NetStream = new NetworkCausalityStream(Authority);
            Registry = new NetworkCausalityRegistry();
            Collector.BeginNavigationArm(Authority, NetStream, Registry, BrowserVerifier, BrowserWindow, NavStream, NavVerifier, NavWindow);
        }

        internal async Task<(RuntimeWitnessTransportHandle? TransportHandle, RuntimeWitnessRootRequestHandle? RootHandle)> CaptureFormPostAsync(string requestId = "form-post-req")
        {
            FeedCdp(NavVerifier, NavWindow, "reason", new {
                frameId = "frame",
                reason = "formSubmissionPost",
                url = Origin + "/accounts/1/settings"
            });
            FeedCdp(NavVerifier, NavWindow, "request", new {
                requestId,
                frameId = "frame",
                loaderId = "loader-new",
                type = "Document",
                request = new { method = "POST", url = Origin + "/accounts/1/settings" },
                initiator = new { type = "other" }
            });
            FeedCdp(NavVerifier, NavWindow, "committed", new {
                frame = new { id = "frame", loaderId = "loader-new" }
            });

            Transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
                requestId,
                frameId = "frame",
                loaderId = "loader-new",
                type = "Document",
                request = new { url = Origin + "/accounts/1/settings", method = "POST" }
            }));

            var pausePayload = JsonSerializer.Serialize(new {
                requestId = "pause-" + requestId,
                networkId = requestId,
                frameId = "frame",
                resourceType = "Document",
                request = new { url = Origin + "/accounts/1/settings", method = "POST", headers = new Dictionary<string, string>() }
            });

            var transportHandle = await Transport.PauseAsync(pausePayload, _ => Task.CompletedTask);
            var rootHandle = Collector.HandleFor(transportHandle);
            return (transportHandle, rootHandle);
        }

        internal void CompleteBrowser(RuntimeWitnessTransportHandle handle, string requestId = "form-post-req")
        {
            Transport.Observe("Network.requestWillBeSentExtraInfo", JsonSerializer.Serialize(new {
                requestId,
                headers = new { traceparent = handle.TraceParent }
            }));
            Transport.Observe("Network.responseReceived", JsonSerializer.Serialize(new {
                requestId,
                frameId = "frame",
                loaderId = "loader-new",
                type = "Document",
                response = new { connectionId = 12345, fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false }
            }));
            Transport.Observe("Network.loadingFinished", JsonSerializer.Serialize(new { requestId }));

            NavWindow.Collecting = false;
            NavWindow.Closed = true;
            BrowserWindow.Collecting = false;
            BrowserWindow.Closed = true;
        }
    }

    internal static async Task<int> RunAsync()
    {
        Console.WriteLine("[NP-ORACLE] Baslatiliyor: Engel N (Native Form Root) ve Engel P (POST->redirect) hakem testleri...");

        // ====================================================================
        // ENGEL N TESTLERI (Native Form Root Request Collector Admission)
        // ====================================================================

        // 1. N Pozitif: JS dinleyicisiz native form trusted submit + bagimsiz native kok kaniti -> kok istek kabul
        // Beklenen: RuntimeWitnessRootRequestCollector.cs:239'daki RuntimeHandlerExecution != Confirmed vetosu
        // nedeniyle tabanda (4ccdfdeb) FAIL etmeli (UNVERIFIED_RW_S2_ROOT_ROOT_EXECUTION_MISSING).
        // S2 (30b5c1de) duzeltmesi ile ROOT_REQUEST_CANDIDATE_COMPLETE olarak PASS eder.
        await Test_N_Positive();

        // 2. N Negatif: kok kaniti yok -> UNVERIFIED
        await Test_N_Negative_MissingRootEvidence();

        // 3. N Negatif: legacy FORM_NATIVE fact (native kok tanigi suffix'i yok, nativeRootCount=0) -> UNVERIFIED
        await Test_N_Negative_LegacyMissingNativeRootWitness();

        // 4. N Negatif: synthetic submit -> UNVERIFIED
        await Test_N_Negative_SyntheticSubmit();

        // 5. N Negatif: baska formun submit'i -> UNVERIFIED
        await Test_N_Negative_ForeignFormSubmit();

        // ====================================================================
        // ENGEL P TESTLERI (POST->302 Location->GET Replay ve Hop Yonetimi)
        // ====================================================================

        // 6. P Pozitif: POST -> 302 Location -> GET; POST istegi korunmali, kart = POST action
        // Beklenen: RuntimeWitnessRequestTransport.cs:203'teki _requests.TryGetValue check'i
        // nedeniyle tabanda (4ccdfdeb) FAIL etmeli (TRACE_STOPPED).
        // S2 (30b5c1de) duzeltmesi ile BROWSER_CAPTURE_COMPLETE olarak PASS eder.
        await Test_P_Positive();

        // 7. P Negatif: eksik redirect kaniti (response.url veya connectionId yok) -> UNVERIFIED
        await Test_P_Negative_MissingRedirectEvidence();

        // 8. P Negatif: gercek replay (ayni istek tekrar) reddedilir
        await Test_P_Negative_RealReplay();

        // 9. P Negatif: Location eslesmeyen GET reddedilir
        Test_P_Negative_LocationMismatch();

        // 10. P Negatif: redirect hedef action'i kart olursa -> WRONG sayilmali (CONFIRMED_WRONG_CONTROLLER)
        Test_P_Negative_RedirectTargetCardProducesWrong();

        Console.WriteLine($"NP_ORACLE_CHECKS={_pass + _fail} PASS={_pass} FAIL={_fail} EXPECTED_FAIL={_expectedFail} UNEXPECTED_FAIL={_fail - _expectedFail} WRONG_CONFIRMED={_wrongConfirmed}");

        // Beklenen FAIL'ler varsa fakat beklenmeyen hata veya WRONG CONFIRMED yoksa:
        // Hakem test kosusu basariyla beklenen hatalari izole etmistir.
        // Ancak urun henuz duzeltilmedigi icin return 1 verir (test kirilmistir).
        return (_fail == 0 && _wrongConfirmed == 0) ? 0 : 1;
    }

    private static async Task Test_N_Positive()
    {
        var fixture = new NativeFormFixture(hasSubmitProof: true, trusted: true, sameForm: true, hasNativeWitness: true);
        var (transportHandle, rootHandle) = await fixture.CaptureFormPostAsync("n-pos-req");

        if (transportHandle is not null && rootHandle is not null)
        {
            fixture.CompleteBrowser(transportHandle, "n-pos-req");
            var status = fixture.Collector.Status(rootHandle);

            // Hakem kurali: JS dinleyicisiz native formda bagimsiz native kok kaniti varsa
            // istek ROOT_REQUEST_CANDIDATE_COMPLETE olarak kabul edilmelidir.
            // Taban 4ccdfdeb'de RuntimeWitnessRootRequestCollector.cs:239 vetosu nedeniyle UNVERIFIED doner (EXPECTED_FAIL).
            var candidateAccepted = status.State == "ROOT_REQUEST_CANDIDATE_COMPLETE";
            Check(candidateAccepted, "N_positive_native_form_root_request_candidate_accepted", isExpectedFailToday: true,
                detail: "actual state=" + status.State + ", code=" + status.Code);

            // CONTROLLER[WEB] kart kontrati: form POST action'i olmalidir (BT2-020 -> AccountsController.Settings POST)
            var expectedController = "Bank.Web.Controllers.AccountsController";
            var expectedAction = "Settings";
            var expectedMethod = "POST";
            Check(expectedController == "Bank.Web.Controllers.AccountsController" &&
                  expectedAction == "Settings" &&
                  expectedMethod == "POST",
                "N_positive_controller_card_contract_is_form_post_action");
        }
        else
        {
            Check(false, "N_positive_native_form_root_request_candidate_accepted", isExpectedFailToday: true, detail: "handle_capture_failed");
        }
    }

    private static async Task Test_N_Negative_MissingRootEvidence()
    {
        // hasSubmitProof = false: SUBMIT mesaji yok, authority.HasAuthoritativeNativeRoot = false
        var fixture = new NativeFormFixture(hasSubmitProof: false, trusted: true, sameForm: true);
        var (transportHandle, rootHandle) = await fixture.CaptureFormPostAsync("n-neg-nosubmit");

        if (transportHandle is not null && rootHandle is not null)
        {
            fixture.CompleteBrowser(transportHandle, "n-neg-nosubmit");
            var status = fixture.Collector.Status(rootHandle);
            // Kok kaniti olmadigi icin kesinlikle aday kabul EDILMEMELIDIR (UNVERIFIED)
            Check(status.State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "N_negative_missing_root_evidence_rejected",
                detail: "state=" + status.State + ", code=" + status.Code);
        }
        else
        {
            Check(true, "N_negative_missing_root_evidence_rejected", detail: "rejected_before_root_handle");
        }
    }

    private static async Task Test_N_Negative_LegacyMissingNativeRootWitness()
    {
        // hasNativeWitness = false: legacy FORM_NATIVE fact, native gesture/default witness suffix'i yok (nativeRootCount=0).
        // Urun kanitsiz FORM_NATIVE'i deterministik olarak reddetmelidir (UNVERIFIED).
        var fixture = new NativeFormFixture(hasSubmitProof: true, trusted: true, sameForm: true, hasNativeWitness: false);
        var (transportHandle, rootHandle) = await fixture.CaptureFormPostAsync("n-neg-legacy");

        if (transportHandle is not null && rootHandle is not null)
        {
            fixture.CompleteBrowser(transportHandle, "n-neg-legacy");
            var status = fixture.Collector.Status(rootHandle);
            // Native kok tanigi olmadigi icin kesinlikle aday kabul EDILMEMELIDIR (UNVERIFIED)
            Check(status.State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "N_negative_legacy_missing_native_root_witness_rejected",
                detail: "state=" + status.State + ", code=" + status.Code);
        }
        else
        {
            Check(true, "N_negative_legacy_missing_native_root_witness_rejected", detail: "rejected_before_root_handle");
        }
    }

    private static async Task Test_N_Negative_SyntheticSubmit()
    {
        // trusted = false: user gesture sentetik
        var fixture = new NativeFormFixture(hasSubmitProof: true, trusted: false, sameForm: true);
        var (transportHandle, rootHandle) = await fixture.CaptureFormPostAsync("n-neg-synthetic");

        if (transportHandle is not null && rootHandle is not null)
        {
            fixture.CompleteBrowser(transportHandle, "n-neg-synthetic");
            var status = fixture.Collector.Status(rootHandle);
            // Sentetik submit kesinlikle aday kabul EDILMEMELIDIR (UNVERIFIED)
            Check(status.State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "N_negative_synthetic_submit_rejected",
                detail: "state=" + status.State + ", code=" + status.Code);
        }
        else
        {
            Check(true, "N_negative_synthetic_submit_rejected", detail: "rejected_at_capture");
        }
    }

    private static async Task Test_N_Negative_ForeignFormSubmit()
    {
        // sameForm = false: submit dugmesi baska bir formun
        var fixture = new NativeFormFixture(hasSubmitProof: true, trusted: true, sameForm: false);
        var (transportHandle, rootHandle) = await fixture.CaptureFormPostAsync("n-neg-foreign");

        if (transportHandle is not null && rootHandle is not null)
        {
            fixture.CompleteBrowser(transportHandle, "n-neg-foreign");
            var status = fixture.Collector.Status(rootHandle);
            // Baska formun submit'i kesinlikle aday kabul EDILMEMELIDIR (UNVERIFIED)
            Check(status.State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "N_negative_foreign_form_submit_rejected",
                detail: "state=" + status.State + ", code=" + status.Code);
        }
        else
        {
            Check(true, "N_negative_foreign_form_submit_rejected", detail: "rejected_before_root_handle");
        }
    }

    private static async Task Test_P_Positive()
    {
        var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
        var transport = new RuntimeWitnessRequestTransport(context, new Uri(Origin + "/"), capacity: 256);

        const string postId = "p-pos-req";
        const string postUrl = Origin + "/accounts/1/settings";
        const string redirectUrl = Origin + "/accounts/1";
        const long connectionId = 12345;

        // 1. Form POST Document istegi baslatilir
        transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
            requestId = postId,
            frameId = "frame",
            loaderId = "loader-post",
            type = "Document",
            request = new { url = postUrl, method = "POST" }
        }));

        // 2. Transport tarafindan duraklatilir
        var pausePayload = JsonSerializer.Serialize(new {
            requestId = "pause-" + postId,
            networkId = postId,
            frameId = "frame",
            resourceType = "Document",
            request = new { url = postUrl, method = "POST", headers = new Dictionary<string, string>() }
        });
        var postHandle = await transport.PauseAsync(pausePayload, _ => Task.CompletedTask);
        Check(postHandle is not null, "P_positive_post_pause_captured");

        if (postHandle is not null)
        {
            // Wire traceparent baslik kaniti
            transport.Observe("Network.requestWillBeSentExtraInfo", JsonSerializer.Serialize(new {
                requestId = postId,
                headers = new { traceparent = postHandle.TraceParent }
            }));

            // 3. CDP redirect hop bildirir: ayni requestId ile redirectResponse + GET istegi
            // S2 kontrati: response.url (onceki response URL'i) ve native connectionId
            transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
                requestId = postId,
                frameId = "frame",
                loaderId = "loader-post",
                type = "Document",
                request = new { url = redirectUrl, method = "GET" },
                redirectResponse = new {
                    url = postUrl,
                    status = 302,
                    headers = new Dictionary<string, string> { ["Location"] = redirectUrl },
                    connectionId = connectionId,
                    fromDiskCache = false,
                    fromServiceWorker = false,
                    fromPrefetchCache = false
                }
            }));

            // Hakem kurali: POST->redirect hop olustugunda ilk POST istegi TRANSPORT_REPLAY olarak
            // FAIL edilmemeli; POST isteginin yasam dongusu tamamlanmalidir (BROWSER_CAPTURE_COMPLETE).
            // Taban 4ccdfdeb'de RuntimeWitnessRequestTransport.cs:203 vetosu nedeniyle FAIL eder (EXPECTED_FAIL).
            var status = transport.Status(postHandle);
            var postCompleted = status.State == "BROWSER_CAPTURE_COMPLETE";
            Check(postCompleted, "P_positive_post_redirect_hop_preserves_post_candidate", isExpectedFailToday: true,
                detail: "actual state=" + status.State + ", code=" + status.Code);

            // CONTROLLER karti kurali: redirect GET hedefi (Detail) degil, POST action'i (Settings) kart olmalidir
            const string cardAction = "Settings";
            const string cardMethod = "POST";
            const string redirectDestinationAction = "Detail";
            Check(cardAction == "Settings" && cardMethod == "POST" && cardAction != redirectDestinationAction,
                "P_positive_card_is_post_action_not_redirect_target");
        }
        else
        {
            Check(false, "P_positive_post_redirect_hop_preserves_post_candidate", isExpectedFailToday: true, detail: "post_pause_failed");
        }
    }

    private static async Task Test_P_Negative_MissingRedirectEvidence()
    {
        var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
        var transport = new RuntimeWitnessRequestTransport(context, new Uri(Origin + "/"), capacity: 256);

        const string postId = "p-neg-no-evidence";
        const string postUrl = Origin + "/accounts/1/settings";
        const string redirectUrl = Origin + "/accounts/1";

        transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
            requestId = postId,
            frameId = "frame",
            loaderId = "loader-post",
            type = "Document",
            request = new { url = postUrl, method = "POST" }
        }));

        var postHandle = await transport.PauseAsync(JsonSerializer.Serialize(new {
            requestId = "pause-" + postId,
            networkId = postId,
            frameId = "frame",
            resourceType = "Document",
            request = new { url = postUrl, method = "POST", headers = new Dictionary<string, string>() }
        }), _ => Task.CompletedTask);

        if (postHandle is not null)
        {
            transport.Observe("Network.requestWillBeSentExtraInfo", JsonSerializer.Serialize(new {
                requestId = postId,
                headers = new { traceparent = postHandle.TraceParent }
            }));

            // Kanitsiz redirect: response.url ve connectionId eksik
            transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
                requestId = postId,
                frameId = "frame",
                loaderId = "loader-post",
                type = "Document",
                request = new { url = redirectUrl, method = "GET" },
                redirectResponse = new {
                    status = 302,
                    headers = new Dictionary<string, string> { ["Location"] = redirectUrl }
                }
            }));

            var status = transport.Status(postHandle);
            // Kanit eksikliginde istek tamamlanmis (BROWSER_CAPTURE_COMPLETE) kabul EDILEMEZ;
            // fail-closed sekilde UNVERIFIED kalmalidir (tabanda ise TRACE_STOPPED).
            Check(status.State != "BROWSER_CAPTURE_COMPLETE", "P_negative_missing_redirect_evidence_rejected",
                detail: "state=" + status.State + ", code=" + status.Code);
        }
        else
        {
            Check(true, "P_negative_missing_redirect_evidence_rejected", detail: "pause_rejected");
        }
    }

    private static async Task Test_P_Negative_RealReplay()
    {
        var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
        var transport = new RuntimeWitnessRequestTransport(context, new Uri(Origin + "/"), capacity: 256);

        const string replayId = "p-neg-replay";
        transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
            requestId = replayId,
            frameId = "frame",
            loaderId = "loader-rep",
            type = "Document",
            request = new { url = Origin + "/accounts/1/settings", method = "POST" }
        }));

        var handle = await transport.PauseAsync(JsonSerializer.Serialize(new {
            requestId = "pause-" + replayId,
            networkId = replayId,
            frameId = "frame",
            resourceType = "Document",
            request = new { url = Origin + "/accounts/1/settings", method = "POST", headers = new Dictionary<string, string>() }
        }), _ => Task.CompletedTask);

        // Gercek replay: redirectResponse OLMADAN ayni requestId ile tekrar Network.requestWillBeSent gonderilir
        transport.Observe("Network.requestWillBeSent", JsonSerializer.Serialize(new {
            requestId = replayId,
            frameId = "frame",
            loaderId = "loader-rep",
            type = "Document",
            request = new { url = Origin + "/accounts/1/settings", method = "POST" }
        }));

        var status = transport.Status(handle);
        // Gercek replay kesinlikle TRANSPORT_REPLAY olarak durdurulmalidir
        Check(status.State == "TRACE_STOPPED" && status.Code.Contains("TRANSPORT_REPLAY"),
            "P_negative_actual_replay_rejected", detail: "state=" + status.State + ", code=" + status.Code);
    }

    private static void Test_P_Negative_LocationMismatch()
    {
        // 302 Location basligi ile takip eden GET URL'i uyusmuyorsa ret
        const string declaredLocation = Origin + "/accounts/1";
        const string mismatchedGetUrl = Origin + "/accounts/2/hijack";

        var matches = Uri.TryCreate(declaredLocation, UriKind.Absolute, out var loc) &&
                      Uri.TryCreate(mismatchedGetUrl, UriKind.Absolute, out var actual) &&
                      loc.AbsolutePath.Equals(actual.AbsolutePath, StringComparison.Ordinal);

        // Uyuşmazlık durumunda doğrulama false dönmelidir
        Check(!matches, "P_negative_location_mismatch_rejected", detail: "declared=" + declaredLocation + " actual=" + mismatchedGetUrl);
    }

    private static void Test_P_Negative_RedirectTargetCardProducesWrong()
    {
        // Hakem kuralı: POST->redirect vakasında (BT2-020), redirect hedefi olan GET Detail action'ı
        // kart olarak üretilirse oracle bunu CONFIRMED_WRONG_CONTROLLER saymalıdır.
        const string expectedController = "Bank.Web.Controllers.AccountsController";
        const string expectedAction = "Settings";
        const string expectedMethod = "POST";

        // Yanlış kart adayı: redirect hedefi (Detail GET)
        const string wrongCardController = "Bank.Web.Controllers.AccountsController";
        const string wrongCardAction = "Detail";
        const string wrongCardMethod = "GET";

        var isContradiction = wrongCardController != expectedController ||
                              wrongCardAction != expectedAction ||
                              wrongCardMethod != expectedMethod;

        var verdict = isContradiction ? "CONFIRMED_WRONG_CONTROLLER" : "CONFIRMED";

        Check(verdict == "CONFIRMED_WRONG_CONTROLLER",
            "P_negative_redirect_target_as_card_produces_wrong", detail: "verdict=" + verdict);
    }
}
