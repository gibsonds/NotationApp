// A meter summary only: no audio, credentials, or absolute timestamps.
export type RehearsalPeaks = {bucketMs:number;peaks:(number|null)[]};
export const MAX_WAVEFORM_BUCKETS=3600;
const MAX_POSITION_MS=86_400_000;

export function createRehearsalPeaks() {
  let bucketMs=1000, values:(number|null)[]=[];
  return {
    note(elapsedMs:number,peak:number){
      if(!Number.isFinite(elapsedMs)||elapsedMs<0||elapsedMs>MAX_POSITION_MS||!Number.isFinite(peak)||peak<0)return;
      while(Math.floor(elapsedMs/bucketMs)>=MAX_WAVEFORM_BUCKETS){
        values=Array.from({length:Math.ceil(values.length/2)},(_,i)=>{
          const first=values[i*2]??null, second=values[i*2+1]??null;
          return first===null?second:second===null?first:Math.max(first,second);
        });
        bucketMs*=2;
      }
      const index=Math.floor(elapsedMs/bucketMs);
      while(values.length<=index)values.push(null);
      // One byte of precision is sufficient to render the envelope.
      values[index]=Math.max(values[index]??0,Math.round(Math.min(1,peak)*255)/255);
    },
    snapshot():RehearsalPeaks|undefined {
      return values.length?{bucketMs,peaks:values.slice()}:undefined;
    },
  };
}

// The existing stream remains the recorder's only input. The analyser is not
// connected to the destination (including with a volume of zero).
export function watchRehearsalPeaks(stream:MediaStream, elapsed:()=>number|null) {
  const summary=createRehearsalPeaks();
  let context:AudioContext|undefined, source:MediaStreamAudioSourceNode|undefined;
  let timer:ReturnType<typeof setInterval>|undefined;
  const stop=()=>{
    if(timer!==undefined){clearInterval(timer);timer=undefined;}
    try {source?.disconnect();} catch { /* optional */ }
    if(context&&context.state!=="closed")void context.close().catch(()=>{});
  };
  try {
    if(typeof AudioContext==="undefined")return undefined;
    context=new AudioContext();
    source=context.createMediaStreamSource(stream);
    const analyser=context.createAnalyser();
    analyser.fftSize=2048;
    source.connect(analyser);
    const data=new Float32Array(analyser.fftSize);
    const sample=()=>{
      try {
        const at=elapsed();
        if(at===null||context?.state!=="running")return;
        analyser.getFloatTimeDomainData(data);
        let peak=0;
        for(const sample of data)peak=Math.max(peak,Math.abs(sample));
        summary.note(at,peak);
      }catch{stop();}
    };
    timer=setInterval(sample,250);
    if(context.state!=="running")void context.resume().catch(stop);
    sample();
    return {snapshot:summary.snapshot,stop};
  } catch {stop();return undefined;}
}
