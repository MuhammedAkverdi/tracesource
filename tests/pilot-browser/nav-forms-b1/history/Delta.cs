using System.Text.Json;
using Trace.Browser.Trace;
namespace Audit;
internal static partial class Program
{
    static void Delta()
    {
        var v=new NavigationCdpVerifier();
        NavigationCdpWindow Empty() => new() {MainFrameId="MAIN",InitialLoaderId="OLD",CommittedLoaderId="NEW",Closed=true,OriginDigest=v.Digest("navo\0","http://localhost:5000")};
        void Reason(NavigationCdpWindow w,string reason="anchorClick",string path="/target",string frame="MAIN") => Parse(v,w,"reason",new {frameId=frame,reason,url="http://localhost:5000"+path});
        void Check(string name,Action<NavigationCdpWindow> build,string expected="UNVERIFIED") {var w=Empty();build(w);var c=v.Evaluate(w,Claim());var bound=Claim().BindBrowser(c);Result(name,expected,bound.State);}
        Check("D01 request precedes native reason",w=>{Request(v,w,"r1","NEW","other");Reason(w);});
        Check("D02 native then script reason before request",w=>{Reason(w);Reason(w,"scriptInitiated");Request(v,w,"r1","NEW","other");});
        Check("D03 native reason consumed by nonmatching request",w=>{Reason(w);Request(v,w,"noise","NOISE","other","/other");Request(v,w,"r1","NEW","other");});
        Check("D04 conflict before redirect cannot be erased",w=>{Reason(w);Request(v,w,"r1","NEW","other");Request(v,w,"r1","NEW","script");Request(v,w,"r1","NEW","other","/final",redirect:true);});
        Check("D05 conflicting XHR after native request",w=>{Reason(w);Request(v,w,"r1","NEW","other");Parse(v,w,"request",new{requestId="r1",type="XHR"});});
        Check("D06 identical duplicate reason is ambiguous",w=>{Reason(w);Reason(w);Request(v,w,"r1","NEW","other");});
        Check("D07 redirect cannot become initial native request",w=>{Reason(w);Request(v,w,"r1","NEW","other",redirect:true);});
        Check("D08 redirect final path is not claim authority",w=>{Reason(w);Request(v,w,"r1","NEW","other","/first");Request(v,w,"r1","NEW","other","/target",redirect:true);});
        Check("D09 child reason cannot authorize top request",w=>{Reason(w,frame:"CHILD");Request(v,w,"r1","NEW","other");});
        Check("D10 missing loader with committed frame",w=>{Reason(w);Request(v,w,"r1",null!,"other");});
        Check("D11 script redirect keeps proven initial request only",w=>{Reason(w);Request(v,w,"r1","NEW","other");Request(v,w,"r1","NEW","script","/final",redirect:true);},"CONFIRMED");
        Check("D12 identical request duplicate is idempotent",w=>{Reason(w);Request(v,w,"r1","NEW","other");Request(v,w,"r1","NEW","other");},"CONFIRMED");
        Check("D13 same path wrong origin consumes pending reason",w=>{Reason(w);Parse(v,w,"request",new{requestId="r1",type="Document",frameId="MAIN",loaderId="NEW",request=new{method="GET",url="http://other.invalid/target"},initiator=new{type="other"}});});
        Check("D14 new loader without frame commit fails",w=>{Reason(w);Request(v,w,"r1","NEW","other");w.CommittedLoaderId=null;});
        var good=v.Evaluate(Window(v),Claim());
        foreach(var (name,proof) in new (string,NavigationCdpEvidence)[]{
            ("D15 mismatched interaction",good with {InteractionId="other"}),
            ("D16 mismatched document",good with {DocumentGeneration="other:0"}),
            ("D17 missing browser frame",good with {Verifications=good.Verifications.Select(x=>x with {BrowserFrame=null}).ToArray()}),
            ("D18 duplicate browser proof",good with {Verifications=good.Verifications.Concat(good.Verifications).ToArray()}),
            ("D19 unavailable browser proof",NavigationCdpEvidence.Unavailable(NavigationCdpStatus.Unavailable))}){
            var b=Claim().BindBrowser(proof);Result(name,"UNVERIFIED",b.State);
            Result(name+" clears method/path","True",b.Facts.All(f=>f.Method is null&&f.Path is null).ToString());
        }
    }
}
