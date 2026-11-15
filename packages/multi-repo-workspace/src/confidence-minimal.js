// A literal Minimal API registration proves an endpoint identity. Its body is a
// separate, explicitly stopped continuation until a body resolver is available.
import { apiVersionModel } from './confidence-api-version.js';
export function minimalActions(catalog){
 return (catalog.minimalRoutes||[]).filter(r=>r.route.startsWith('/')&&!r.route.includes('//')&&!/[?#]/.test(r.route.replace(/\{[^{}]+\}/g,''))&&!/%2f|%5c/i.test(r.route)&&
  !catalog.types.some(t=>t.methods.some(m=>m.name===r.kind||r.groups.length&&m.name==='MapGroup'))&&
  !(r.semantic?.status==='RESOLVED'&&!r.semantic.framework)&&
  !(r.groupSemantics||[]).some(s=>s?.status==='RESOLVED'&&!s.framework)).map(r=>{
   const root=(r.groupSemantics||[])[0]||r.semantic;
   const semantic=(root?.receiverType==='Microsoft.AspNetCore.Builder.WebApplication'||r.activationMethod&&root?.receiverType==='Microsoft.AspNetCore.Routing.IEndpointRouteBuilder')&&r.semantic?.status==='RESOLVED'&&r.semantic.framework&&(r.groupSemantics||[]).every(s=>s?.status==='RESOLVED'&&s.framework)?{status:'RESOLVED'}:{status:'UNAVAILABLE'};
   const method={name:r.kind,signature:r.kind+'(handler)',line:r.handlerLine,column:r.handlerColumn,attributes:[],calls:[],accesses:[],parameterNames:[],parameterTypes:[],parameterCount:0,semantic};
   const type={name:'MinimalEndpoint',qualifiedName:'MinimalEndpoint',file:r.file,line:r.line,bases:[],attributes:[],methods:[method],syntaxErrors:r.syntaxErrors,fields:{},usings:[],aliases:[]};
   const versions=r.versionAttributes||[];
   const apiVersion=apiVersionModel(versions.filter(a=>a.name!=='MapToApiVersion'),versions.filter(a=>a.name==='MapToApiVersion'));
   if(versions.length && (!r.versionMetadataTrusted || catalog.types.some(t=>t.methods.some(m=>['HasApiVersion','MapToApiVersion','IsApiVersionNeutral','WithApiVersionSet'].includes(m.name)))))apiVersion.invalid=true;
   const target=r.handlerTarget;
   const owners=target?catalog.types.filter(t=>t.file===target.file&&t.qualifiedName===target.type):[];
   const methods=owners.length===1?owners[0].methods.filter(m=>m.column===target.column&&m.isStatic):[];
   // R54 requires Roslyn's unique member binding; syntax alone cannot promote a delegate.
   if(r.methodGroup&&semantic.status==='RESOLVED'&&methods.length===1) return {type:owners[0],owner:owners[0],method:methods[0],verb:r.kind.slice(3).toUpperCase(),route:r.route,apiVersion,minimal:true,minimalMethodGroup:true,minimalRegistration:r,uncertain:r.uncertain,fallback:false};
   return {type,owner:type,method,verb:r.kind.slice(3).toUpperCase(),route:r.route,apiVersion,minimal:true,minimalRegistration:r,uncertain:r.uncertain,fallback:semantic.status!=='RESOLVED'||r.methodGroup};
  });
}
