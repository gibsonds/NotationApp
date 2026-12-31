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
export function watchRehearsalPeaks(stream:MediaStream, elapsed:()=>number|null,onSample?:(at:number,peaks?:[number,number])=>void) {
  const summary=createRehearsalPeaks();
  let context:AudioContext|undefined, source:MediaStreamAudioSourceNode|undefined, splitter:ChannelSplitterNode|undefined;
  let timer:ReturnType<typeof setInterval>|undefined;
  const stop=()=>{
    if(timer!==undefined){clearInterval(timer);timer=undefined;}
    try {source?.disconnect();splitter?.disconnect();} catch { /* optional */ }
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
    // Observe exactly the same input supplied to MediaRecorder without
    // routing it to speakers or modifying the original recording.
    let channels:AnalyserNode[]|undefined;
    try {
      // Missing getSettings().channelCount is common on iPad. Still probe
      // both channels rather than silently skipping the diagnostic.
      if(stream.getAudioTracks()[0]?.getSettings?.().channelCount!==1) {
        splitter=context.createChannelSplitter(2);source.connect(splitter);
        channels=Array.from({length:2},(_,index)=>{
          const meter=context!.createAnalyser();meter.fftSize=2048;
          splitter!.connect(meter,index);return meter;
        });
      }
    }catch{/* optional diagnostic; combined meter remains available */}
    const channelData=new Float32Array(2048);
    const sample=()=>{
      try {
        const at=elapsed();
        if(at===null||context?.state!=="running")return;
        analyser.getFloatTimeDomainData(data);
        let peak=0;
        for(const sample of data)peak=Math.max(peak,Math.abs(sample));
        summary.note(at,peak);
        const sides=channels?.map(meter=>{
          meter.getFloatTimeDomainData(channelData);
          let peak=0;for(const value of channelData)peak=Math.max(peak,Math.abs(value));
          return peak;
        });
        onSample?.(at,sides?.length===2?[sides[0],sides[1]]:undefined);
      }catch{stop();}
    };
    timer=setInterval(sample,250);
    if(context.state!=="running")void context.resume().catch(stop);
    sample();
    return {snapshot:summary.snapshot,stop};
  } catch {stop();return undefined;}
}
