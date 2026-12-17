export type RehearsalInput={id:string;label:string};
/** Only a user-tapped setup step calls this. The temporary permission stream is
 * neither recorded nor kept open, including when enumeration fails. */
export async function discoverRehearsalInputs(media:Pick<MediaDevices,"getUserMedia"|"enumerateDevices">):Promise<RehearsalInput[]>{
  const probe=await media.getUserMedia({audio:true});
  try {
    const ids=new Set<string>();
    return (await media.enumerateDevices()).flatMap((d)=>{
      if(d.kind!=="audioinput"||!d.deviceId||d.deviceId==="default"||d.deviceId==="communications"||ids.has(d.deviceId))return [];
      ids.add(d.deviceId);
      return [{id:d.deviceId,label:d.label||"Microphone "+ids.size}];
    });
  } finally {probe.getTracks().forEach(track=>track.stop());}
}
/** A requested physical input is exact, never a silent default fallback. */
export function rehearsalAudioConstraints(deviceId:string):MediaStreamConstraints {
  return {audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false,channelCount:{ideal:2},
    ...(deviceId?{deviceId:{exact:deviceId}}:{})}};
}
export function missingRehearsalInput(error:unknown){
  const name=error instanceof Error?error.name:"";
  return name==="NotFoundError"||name==="OverconstrainedError"||name==="DevicesNotFoundError";
}
