/* An in-memory, report-page-only audio adapter. Never stores tokens or audio. */
const CHUNK=4*1024*1024;
const current=new Map();
const scope=new URL(self.registration.scope);
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
function validApi(s){
  const a=new URL(s,scope);
  if(a.username||a.password||a.search||a.hash||
     (a.origin!==scope.origin&&!(a.protocol==="https:"&&/^[-a-z0-9]+\.execute-api\.us-east-1\.amazonaws\.com$/.test(a.hostname)))||
     !a.pathname.endsWith("/rehearsals/shared-listen/backup"))throw new Error("Invalid report API.");
  return a.href;
}
self.addEventListener("message",event=>{
  // A settings message establishes access to a private audio capability.
  // Validate the browser-provided origin before consulting its payload.
  if(event.origin!==self.location.origin)return;
  if(!event.source?.id||!event.source.url)return;
  const sender=new URL(event.source.url);
  if(sender.origin!==scope.origin||sender.pathname!==scope.pathname)return;
  const d=event.data;
  if(d?.type==="close"){current.delete(event.source.id);return;}
  if(d?.type!=="open"||!event.ports[0])return;
  try{
    const api=validApi(d.api);
    if(!/^[A-Za-z0-9_-]{43}$/.test(d.token)||!Array.isArray(d.takes)||!d.takes.length||d.takes.length>8||
       !Number.isFinite(d.expiresAt)||d.expiresAt<=Date.now()||
       d.takes.some(t=>!Number.isSafeInteger(t.bytes)||t.bytes<1||t.bytes>536870912||
        !/^audio\/(mp4|webm|ogg|wav|mpeg|aac|x-m4a)$/.test(t.mimeType)))throw new Error("Invalid report.");
    for(const [key,val] of current)if(val.expiresAt<=Date.now())current.delete(key);
    if(current.size>=12&&!current.has(event.source.id))current.delete(current.keys().next().value);
    current.set(event.source.id,{api,token:d.token,takes:d.takes,expiresAt:d.expiresAt});
    event.ports[0].postMessage(true);
  }catch{event.ports[0].postMessage(false);}
});
function requestedRange(value,bytes){
  if(!value)return [0,bytes-1,200];
  const match=/^bytes=(\d*)-(\d*)$/.exec(value);
  if(!match||(!match[1]&&!match[2]))return null;
  const start=match[1]?Number(match[1]):Math.max(bytes-Number(match[2]),0);
  const end=match[1]&&match[2]?Math.min(Number(match[2]),bytes-1):bytes-1;
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&end<bytes?[start,end,206]:null;
}
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url),relative=url.pathname.slice(scope.pathname.length);
  const take=/^media\/(\d+)$/.exec(relative);
  if(url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname)||!take||url.search)return;
  event.respondWith((async()=>{
    const report=current.get(event.clientId),i=Number(take[1]),info=report?.takes[i];
    if(!report||!info||report.expiresAt<=Date.now())return new Response(null,{status:404,headers:{"cache-control":"no-store"}});
    const bytes=info.bytes;
    const range=requestedRange(event.request.headers.get("range"),bytes);
    if(!range)return new Response(null,{status:416,headers:{"content-range":"bytes */"+bytes,"cache-control":"no-store"}});
    const [start,end,status]=range;
    const headers={"content-type":info.mimeType,"content-length":String(end-start+1),"accept-ranges":"bytes",
      "cache-control":"private, no-store","x-content-type-options":"nosniff",
      ...(status===206?{"content-range":`bytes ${start}-${end}/${bytes}`}:{})};
    if(event.request.method==="HEAD")return new Response(null,{status,headers});
    if(event.request.method!=="GET")return new Response(null,{status:405});
    let next=start;
    const cancel=new AbortController();
    const signal=AbortSignal.any([cancel.signal,event.request.signal]);
    const read=async(at)=>{
      if(report.expiresAt<=Date.now())throw new Error("Shared report expired.");
      const to=Math.min(end,at+CHUNK-1);
      const res=await fetch(report.api,{
        method:"POST",headers:{"content-type":"application/json","x-notation-request":"1"},credentials:"omit",
        cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal,
        body:JSON.stringify({share:"audio",token:report.token,take:i,start:at,end:to}),
      });
      if(res.status!==206||res.headers.get("content-type")?.toLowerCase()!==info.mimeType){
        await res.body?.cancel();
        throw new Error("Shared audio unavailable.");
      }
      const body=new Uint8Array(await res.arrayBuffer());
      if(body.length!==to-at+1)throw new Error("Invalid shared audio response.");
      return [body,to+1];
    };
    // Verify the first bounded chunk before emitting metadata/206, so bad
    // grants never present an apparently valid playable response.
    let first;
    try {first=await read(next);next=first[1];}
    catch{return new Response(null,{status:404,headers:{"cache-control":"no-store"}});}
    const stream=new ReadableStream({
      start(controller){controller.enqueue(first[0]);if(next>end)controller.close();},
      async pull(controller){
        try{
          const [body,after]=await read(next);next=after;controller.enqueue(body);
          if(next>end)controller.close();
        }catch(e){controller.error(e);}
      },
      cancel(){cancel.abort();}
    },{highWaterMark:0});
    return new Response(stream,{status,headers});
  })());
});
