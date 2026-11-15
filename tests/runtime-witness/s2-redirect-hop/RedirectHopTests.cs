using System.Text.Json;
using System.Reflection;
using Trace.Browser.Trace;

static class RedirectHopTests
{
    const string Origin="http://127.0.0.1:32123";
    static int passed;
    static void Check(bool value,string code) {if(!value)throw new InvalidOperationException(code);passed++;}
    sealed class Rig
    {
        internal int Roots;
        internal readonly RuntimeWitnessRequestTransport Engine=new(new(Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),1,Guid.NewGuid(),"frame","old-loader"),new Uri(Origin+"/"));
        internal RuntimeWitnessTransportHandle Post=null!;
        internal Rig(){Engine.BeforeContinue=(_,_)=>Roots++;}
        static string Json(object value)=>JsonSerializer.Serialize(value);
        internal void Observe(string method,object value)=>Engine.Observe(method,Json(value));
        internal async Task Start()
        {
            Observe("Network.requestWillBeSent",new{requestId="n",frameId="frame",loaderId="new-loader",type="Document",request=new{url=Origin+"/accounts/1/settings",method="POST"}});
            Post=(await Engine.PauseAsync(Json(new{requestId="post-pause",networkId="n",frameId="frame",resourceType="Document",
                request=new{url=Origin+"/accounts/1/settings",method="POST",headers=new Dictionary<string,string>()}}),_=>Task.CompletedTask))!;
            Check(Post!=null,"POST_CAPTURED");
            Observe("Network.requestWillBeSentExtraInfo",new{requestId="n",headers=new{traceparent=Post!.TraceParent}});
        }
        internal Dictionary<string,object?> Hop()=>new(){["requestId"]="n",["frameId"]="frame",["loaderId"]="new-loader",["type"]="Document",
            ["request"]=new Dictionary<string,object?>{["url"]=Origin+"/accounts/1",["method"]="GET"},
            ["redirectResponse"]=new Dictionary<string,object?>{["url"]=Origin+"/accounts/1/settings",["status"]=302,["connectionId"]=17,
                ["headers"]=new Dictionary<string,object?>{["Location"]="/accounts/1"},["fromDiskCache"]=false,["fromServiceWorker"]=false,["fromPrefetchCache"]=false}};
        internal async Task<RuntimeWitnessTransportHandle?> Next(string previous="post-pause",string pause="get-pause")=>
            await Engine.PauseAsync(Json(new{requestId=pause,networkId="n",redirectedRequestId=previous,frameId="frame",resourceType="Document",
                request=new{url=Origin+"/accounts/1",method="GET",headers=new Dictionary<string,string>{{"traceparent",Post.TraceParent}}}}),_=>Task.CompletedTask);
        internal void Finish(RuntimeWitnessTransportHandle next,long connection=17)
        {
            Observe("Network.requestWillBeSentExtraInfo",new{requestId="n",headers=new{traceparent=next.TraceParent}});
            Observe("Network.responseReceived",new{requestId="n",frameId="frame",loaderId="new-loader",type="Document",
                response=new{connectionId=connection,fromDiskCache=false,fromServiceWorker=false,fromPrefetchCache=false}});
            Observe("Network.loadingFinished",new{requestId="n"});
        }
    }
    static async Task<int> Main(string[] args)
    {
        if(args.Contains("--browser"))return await RedirectBrowserTests.Run();
        if(args.Contains("--replay"))return await RedirectReplayTests.Run();
        if(args.Contains("--np-prerequisite")) {
            const BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
            var type=typeof(Trace.Browser.Testing.NpOracleTests).GetNestedType("NativeFormFixture",BindingFlags.NonPublic)!;
            var fixture=Activator.CreateInstance(type,flags,null,[true,true,true],null)!;
            var pair=await (Task<(RuntimeWitnessTransportHandle?,RuntimeWitnessRootRequestHandle?)>)type.GetMethod("CaptureFormPostAsync",flags)!.Invoke(fixture,["probe-native"] )!;
            type.GetMethod("CompleteBrowser",flags)!.Invoke(fixture,[pair.Item1,"probe-native"]);
            T Field<T>(string name)=>(T)type.GetField(name,flags)!.GetValue(fixture)!;
            var raw=Field<NavigationCausalityStream>("NavStream").Evaluate(Field<ExecutionAuthority>("Authority").Evaluate());
            var browser=Field<NavigationCdpVerifier>("NavVerifier").Evaluate(Field<NavigationCdpWindow>("NavWindow"),raw);
            Console.WriteLine(JsonSerializer.Serialize(new{scope="IMMUTABLE_NP_FIXTURE_PREREQUISITE",navigationState=raw.State,
                factCount=raw.Facts.Count,nativeRootCount=raw.Facts.Count(raw.HasNativeRoot),
                browserStatuses=browser.Verifications.Select(v=>v.Status).ToArray(),
                rootCode=Field<RuntimeWitnessRootRequestCollector>("Collector").Status(pair.Item2).Code,confirmedClaims=0,authority="NONE"}));
            return 0;
        }
        try {
            var positive=new Rig();await positive.Start();
            Check(!positive.Engine.BrowserLifetimeComplete(positive.Post),"POST_PENDING_BEFORE_RESPONSE");
            positive.Observe("Network.requestWillBeSent",positive.Hop());
            Check(positive.Engine.Status(positive.Post).State=="BROWSER_CAPTURE_COMPLETE","POST_COMPLETES_AT_PROVEN_REDIRECT");
            var next=await positive.Next();Check(next!=null,"GET_HAS_NEW_HANDLE");
            Check(next!.RequestInstance!=positive.Post.RequestInstance&&next.TraceId!=positive.Post.TraceId&&next.ClientSpanId!=positive.Post.ClientSpanId,"NO_COPIED_REQUEST_OR_PROPAGATION_IDENTITY");
            Check(positive.Roots==1,"GET_HAS_NO_TRUSTED_POST_ROOT");
            Check(ReferenceEquals(positive.Engine.HandleForNetworkRequest("n"),positive.Post),"NETWORK_ROOT_RETAINS_POST_HANDLE");
            Check(!positive.Engine.BrowserLifetimeComplete(next),"GET_NOT_COMPLETED_BY_POST_RESPONSE");
            positive.Finish(next);
            Check(positive.Engine.BrowserLifetimeComplete(next)&&positive.Engine.BrowserLifetimeComplete(positive.Post),"BOTH_HOPS_HAVE_SEPARATE_COMPLETION");
            Check(positive.Engine.Status(next).State=="BROWSER_CAPTURE_COMPLETE","GET_OWN_HEADER_AND_CONNECTION");
            positive.Observe("Network.requestWillBeSent",new{requestId="n",frameId="frame",loaderId="new-loader",type="Document",request=new{url=Origin+"/accounts/1",method="GET"}});
            Check(positive.Engine.Status(positive.Post).State=="TRACE_STOPPED"&&positive.Engine.Status(next).State=="TRACE_STOPPED","LATE_REAL_REPLAY_REVOKES_CHAIN");

            foreach(string mutation in new[]{"location","duplicate-location","foreign-origin","previous-url","missing-url","missing-connection","connection-zero","frame","loader","type","status","method","cache","service-worker","prefetch","malformed"}) {
                var rig=new Rig();await rig.Start();var hop=rig.Hop();
                var response=(Dictionary<string,object?>)hop["redirectResponse"]!;
                var request=(Dictionary<string,object?>)hop["request"]!;
                if(mutation=="location")response["headers"]=new Dictionary<string,string>{{"Location","/accounts/2"}};
                if(mutation=="duplicate-location")response["headers"]=new Dictionary<string,string>{{"Location","/accounts/1"},{"location","/accounts/1"}};
                if(mutation=="foreign-origin"){request["url"]="http://127.0.0.1:32124/accounts/1";response["headers"]=new Dictionary<string,string>{{"Location","http://127.0.0.1:32124/accounts/1"}};}
                if(mutation=="previous-url")response["url"]=Origin+"/accounts/2/settings";
                if(mutation=="missing-url")response.Remove("url");
                if(mutation=="missing-connection")response.Remove("connectionId");
                if(mutation=="connection-zero")response["connectionId"]=0;
                if(mutation is "frame" or "loader" or "type")hop[mutation=="frame"?"frameId":mutation=="loader"?"loaderId":"type"]="foreign";
                if(mutation=="status")response["status"]=200;
                if(mutation=="method")request["method"]="POST";
                if(mutation=="cache")response["fromDiskCache"]=true;
                if(mutation=="service-worker")response["fromServiceWorker"]=true;
                if(mutation=="prefetch")response["fromPrefetchCache"]=true;
                if(mutation=="malformed")response["url"]=new{invalid=true};
                rig.Observe("Network.requestWillBeSent",hop);
                Check(!rig.Engine.BrowserLifetimeComplete(rig.Post),"INVALID_HOP_NEVER_COMPLETES_POST_"+mutation);
                Check(rig.Engine.Status(rig.Post).State is "UNVERIFIED" or "TRACE_STOPPED","INVALID_HOP_FAILS_CLOSED_"+mutation);
            }
            foreach(string mode in new[]{"foreign-parent","same-pause","different-connection","copied-header"}) {
                var rig=new Rig();await rig.Start();rig.Observe("Network.requestWillBeSent",rig.Hop());
                var get=await rig.Next(mode=="foreign-parent"?"foreign":"post-pause",mode=="same-pause"?"post-pause":"get-pause");
                if(mode is "foreign-parent" or "same-pause")Check(get==null,"INVALID_PAUSE_CHAIN_"+mode);
                else {
                    if(mode=="copied-header")rig.Observe("Network.requestWillBeSentExtraInfo",new{requestId="n",headers=new{traceparent=rig.Post.TraceParent}});
                    else rig.Finish(get!,18);
                    Check(!rig.Engine.BrowserLifetimeComplete(get),"GET_NEVER_INHERITS_POST_OR_FOREIGN_CONNECTION_"+mode);
                }
                Check(rig.Roots==1&&rig.Engine.BrowserLifetimeComplete(rig.Post),"POST_SOURCE_REMAINS_OWN_INITIAL_REQUEST_"+mode);
            }
            var reordered=new Rig();await reordered.Start();var pending=reordered.Next();
            Check(!pending.IsCompleted,"HOP_PAUSE_AWAITS_ITS_OWN_NETWORK_EVENT");
            reordered.Observe("Network.requestWillBeSent",reordered.Hop());
            var reorderedGet=await pending;
            Check(reorderedGet!=null&&reordered.Roots==1,"REORDERED_NATIVE_CHANNELS_JOIN_WITHOUT_ROOT_REUSE");
            reordered.Finish(reorderedGet!);
            Check(reordered.Engine.BrowserLifetimeComplete(reordered.Post)&&reordered.Engine.BrowserLifetimeComplete(reorderedGet),"REORDERED_HOPS_HAVE_INDEPENDENT_COMPLETION");
            var expired=new Rig();await expired.Start();
            Check(await expired.Next()==null,"EXPIRED_HOP_PAUSE_CONTINUES_WITHOUT_HANDLE");
            expired.Observe("Network.requestWillBeSent",expired.Hop());
            Check(await expired.Next()==null&&expired.Roots==1,"LATE_HOP_CANNOT_RESURRECT_EXPIRED_PAUSE");
            Console.WriteLine(JsonSerializer.Serialize(new{state="PASS",passed,failed=0,wrongConfirmed=0,confirmedClaims=0}));
            return await RedirectReplayTests.Run();
        } catch(InvalidOperationException error){Console.WriteLine(JsonSerializer.Serialize(new{state="FAIL",passed,failed=1,code=error.Message,wrongConfirmed=0,confirmedClaims=0}));return 1;}
    }
}
