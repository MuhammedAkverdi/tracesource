import {closingTagOffset} from '../../frontend-instrumenter/src/server-rendered.js';

// Consume interpolation expressions separately from the surrounding string:
// their comments, nested strings and braces never supply Razor scope tokens.
function csharpLiteralEnd(text,start) {
  let quoteAt=start;
  while(text[quoteAt]==='$'||text[quoteAt]==='@')quoteAt++;
  const quote=text[quoteAt];
  if(quote!=='"'&&quote!=="'")return null;
  const prefix=text.slice(start,quoteAt),interpolated=prefix.includes('$'),verbatim=prefix.includes('@');
  let count=1;while(quote==='"'&&text[quoteAt+count]===quote)count++;
  const raw=count>=3,delimiter=quote.repeat(raw?count:1);
  // Raw interpolation uses a variable number of braces; leave it unproved.
  if(raw&&interpolated)return null;
  let i=quoteAt+delimiter.length;
  while(i<text.length){
    if(raw){if(text.startsWith(delimiter,i))return i+delimiter.length;i++;continue;}
    if(text[i]===quote){if(verbatim&&text[i+1]===quote){i+=2;continue;}return i+1;}
    if(!verbatim&&text[i]==='\\'){i+=2;continue;}
    if(interpolated&&text[i]==='{'){
      if(text[i+1]==='{'){i+=2;continue;}
      let depth=1;i++;
      while(i<text.length&&depth){
        if(text.startsWith('//',i)||text.startsWith('/*',i)){
          const line=text[i+1]==='/',end=text.indexOf(line?'\n':'*/',i+2);
          if(end<0)return null;i=end+(line?1:2);continue;
        }
        if(/["'@$]/.test(text[i])){
          const end=csharpLiteralEnd(text,i);
          if(end!==null){i=end;continue;}
          if(text[i]==='"'||text[i]==="'")return null;
        }
        if(text[i]==='{')depth++;else if(text[i]==='}')depth--;
        i++;
      }
      if(depth)return null;
      continue;
    }
    i++;
  }
  return null;
}

// A restricted Razor/C# lexer. Offsets always refer to the original template.
// Comments, C# strings and markup attributes cannot supply C# scope tokens.
export function razorCodeTokens(text) {
  const tokens = [], stack = [];
  let i = 0, code = false, markupDepth=0;
  const word = ch => !!ch && /[A-Za-z0-9_]/.test(ch);
  const emit = (value, start, end) => tokens.push({value,start,end});
  while (i < text.length) {
    const start = i;
    if (text.startsWith('@*', i) || text.startsWith('<!--', i)) {
      const razor = text[i] === '@', close = razor ? '*@' : '-->';
      const end = text.indexOf(close, i + (razor ? 2 : 4));
      i = end < 0 ? text.length : end + close.length; continue;
    }
    // Text inside an emitted element is HTML, including quotes, URLs and
    // braces. Only its tags change the mode back to the enclosing C# body.
    if(code&&markupDepth>0&&text[i]!=='<'){i++;continue;}
    if (code && (text.startsWith('//', i) || text.startsWith('/*', i))) {
      const line = text[i+1] === '/', end = text.indexOf(line ? '\n' : '*/', i+2);
      i = end < 0 ? text.length : end + (line ? 1 : 2); emit('comment',start,i);continue;
    }
    // Consume a complete markup tag, including quoted attribute values. A
    // C# comment was consumed above, so fake tags in comments never enter here.
    let previous=tokens.length-1;while(tokens[previous]?.value==='comment')previous--;
    const markupBoundary=!code||markupDepth>0||['{','}',';',':','markup'].includes(tokens[previous]?.value)||
      !stack.length&&tokens[previous]?.value===')'||text[i+1]==='/';
    if (markupBoundary && text[i] === '<' && /[A-Za-z/!]/.test(text[i+1] || '')) {
      let quote = null; i++;
      for (; i < text.length; i++) {
        const ch = text[i];
        if (quote) { if (ch === quote) quote = null; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') { i++; break; }
      }
      const tag = /^<\s*(script|style)\b/i.exec(text.slice(start,i));
      if (tag) {
        const close = closingTagOffset(text,tag[1],i);
        i = close < 0 ? text.length : text.indexOf('>',close)+1;
        if (!i) i = text.length;
      }
      else if(code){
        const name=/^<\/?\s*([\w:-]+)/.exec(text.slice(start,i))?.[1]?.toLowerCase();
        if(text[start+1]==='/')markupDepth=Math.max(0,markupDepth-1);
        else if(name&&!text.slice(start,i).endsWith('/>')&&!['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'].includes(name))markupDepth++;
      }
      if(code)emit('markup',start,i);
      continue;
    }
    if (!code) {
      if (text.startsWith('@@',i)) { i+=2; continue; }
      if (text[i] !== '@') { i++; continue; }
      let end=i+1; while(word(text[end]))end++;
      const keyword=text.slice(i+1,end);
      let after=end;while(text[after]===' '||text[after]==='\t')after++;
      if(['model','inject','inherits','namespace','addTagHelper','removeTagHelper','tagHelperPrefix','page'].includes(keyword)||keyword==='using'&&text[after]!=='('){
        const line=text.indexOf('\n',end);i=line<0?text.length:line+1;continue;
      }
      if (text[end] !== '{' && !['if','switch','foreach','for','while','do','using'].includes(keyword)) { i=end; continue; }
      code=true; i++; continue;
    }
    // Normal, character, verbatim, interpolated and raw C# literals are single
    // opaque tokens. Interpolation is deliberately not a source of declarations.
    let quoteAt=i;
    while(text[quoteAt]==='$'||text[quoteAt]==='@')quoteAt++;
    if (text[quoteAt] === '"' || text[i] === "'") {
      if(text.slice(i,quoteAt).includes('$')){
        const end=csharpLiteralEnd(text,i);
        if(end===null){emit('literal',start,text.length);return tokens;}
        i=end;emit('literal',start,i);continue;
      }
      const quote=text[quoteAt], verbatim=text.slice(i,quoteAt).includes('@');
      let count=1; while(quote==='"'&&text[quoteAt+count]===quote)count++;
      const raw=count>=3, delimiter=quote.repeat(raw?count:1);
      i=quoteAt+delimiter.length;
      while(i<text.length) {
        if(raw) { if(text.startsWith(delimiter,i)){i+=delimiter.length;break;} i++; }
        else if(text[i]===quote) { if(verbatim&&text[i+1]===quote)i+=2;else{i++;break;} }
        else i+=!verbatim&&text[i]==='\\'?2:1;
      }
      emit('literal',start,i);continue;
    }
    const ch=text[i];
    if(word(ch)) { i++;while(word(text[i]))i++;emit(text.slice(start,i),start,i);continue; }
    i++;
    if (/\s/.test(ch))continue;
    emit(ch,start,i);
    if(ch==='{')stack.push(tokens.length-1);
    else if(ch==='}') {
      const open=stack.pop();
      if(open!==undefined){tokens[open].close=tokens.length-1;tokens.at(-1).open=open;}
      if(!stack.length)code=false;
    }
  }
  return tokens;
}

export function razorForeachBindings(text,file) {
  const tokens=razorCodeTokens(text).filter(t=>t.value!=='comment'), bindings=[];
  // Recompute brace pairs after removing trivia tokens.
  const stack=[];
  for(let i=0;i<tokens.length;i++){delete tokens[i].close;if(tokens[i].value==='{')stack.push(i);else if(tokens[i].value==='}'){const open=stack.pop();if(open!==undefined)tokens[open].close=i;}}
  for(let i=0;i<tokens.length;i++) {
    if(tokens[i].value!=='foreach')continue;
    if(text[tokens[i].start-1]!=='@'&&tokens[i-1]?.value!=='{')continue;
    let j=i+1;
    const take=value=>tokens[j]?.value===value?(j++,true):false;
    if(!take('(')||!take('var'))continue;
    const name=tokens[j++]?.value;
    if(!/^[A-Za-z_]\w*$/.test(name||'')||!take('in')||!take('Model'))continue;
    let collection='Model';
    while(take('.')) {const member=tokens[j++]?.value;if(!/^[A-Za-z_]\w*$/.test(member||'')){collection=null;break;}collection+='.'+member;}
    if(!collection||!take(')')||tokens[j]?.value!=='{'||tokens[j].close===undefined)continue;
    const body=tokens[j],end=tokens[body.close].start;
    // Keep the supported direct-body rule. Lexical braces in comments,
    // strings and attributes do not shorten or extend that body.
    const nested=tokens.slice(j+1,body.close).find(t=>t.value==='{');
    bindings.push({file,name,collection,start:body.end,end:nested?Math.min(end,nested.start):end});
  }
  return bindings;
}

export function maskRazorCodeLiterals(text) {
  let cursor=0,masked='';
  for(const token of razorCodeTokens(text).filter(t=>t.value==='literal'||t.value==='comment')) {
    masked+=text.slice(cursor,token.start)+text.slice(token.start,token.end).replace(/[^\r\n]/g,' ');cursor=token.end;
  }
  return masked+text.slice(cursor);
}
