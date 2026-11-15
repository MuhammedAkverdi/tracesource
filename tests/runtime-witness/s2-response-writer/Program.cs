using System.Buffers;
using System.IO.Pipelines;
using Trace.ReceivingRequestSpike;

int passed=0;
void Check(bool value,string code) {if(!value)throw new InvalidOperationException(code);passed++;}
// Fixed synthetic wire bytes, never logged. The real inner PipeWriter permits
// successive commits within its reserved memory, as used by Kestrel's writer.
byte[] expected="HTTP/1.1 200 OK\r\n\r\n5\r\nprobe\r\n0\r\n\r\n"u8.ToArray();
foreach(bool observed in new[]{false,true})foreach(bool emptyAdvance in new[]{false,true}) {
    var pipe=new Pipe();
    ReceivingResponseCompletion? observer=observed?new(pipe.Writer,()=>17):null;
    PipeWriter writer=observer??pipe.Writer;
    try {
        expected.CopyTo(writer.GetMemory(expected.Length));
        if(emptyAdvance)writer.Advance(0);
        writer.Advance(19);
        writer.Advance(expected.Length-19);
        Check(observer?.Read(17)==null,"NO_SEAL_BEFORE_FLUSH");
        var flushed=await writer.FlushAsync();
        Check(!flushed.IsCanceled&&!flushed.IsCompleted,"FLUSH_OK");
        var read=await pipe.Reader.ReadAsync();
        Check(read.Buffer.ToArray().AsSpan().SequenceEqual(expected),"WIRE_BYTES_PRESERVED");
        pipe.Reader.AdvanceTo(read.Buffer.End);
        if(observer!=null) {
            var seal=observer.Read(17);
            Check(seal is {Request:17,Revision:2,TerminalChunk:true},"EXACT_CHUNK_FLUSH_SEAL");
            Check(observer.Read(18)==null,"FOREIGN_REQUEST_NO_SEAL");
            writer.GetMemory(1).Span[0]=1;writer.Advance(1);
            Check(observer.Read(17)==null,"ADVANCE_REVOKES_SEAL");
        }
    } finally {await writer.CompleteAsync();await pipe.Reader.CompleteAsync();}
}
Console.WriteLine($"RESPONSE_WRITER: {passed} PASS /0 FAIL; WRONG_CONFIRMED=0; PRODUCT_CLAIMS=0");
