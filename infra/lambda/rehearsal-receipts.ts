import {GetCommand,PutCommand,QueryCommand,TransactWriteCommand} from "@aws-sdk/lib-dynamodb";
import {ddb,TABLE} from "./ddb";
import {listeningReadUrl,recordingOwner,rehearsalBackup,verifiedActivitySize} from "./rehearsal-backup";
import {confirmCapture,enabledOwner,jobKey,jobsTable,readJob,reportDetails,reportKey,reportPartition,takeId as groupPattern} from "./rehearsal-capture";
import {RequestError} from "./security";

const pkFor=(sub:string)=>reportPartition(recordingOwner(sub));
export async function saveRehearsalReceipt(sub:string,id:string,body:Record<string,unknown>) {
  if(body.reportReceipt!==true||Object.keys(body).some(k=>!["reportReceipt","bytes","mimeType","startedAt","endedAt","rehearsalId"].includes(k)))
    throw new RequestError(400,"Unexpected report receipt field.");
  const details=reportDetails(id,body),owner=recordingOwner(sub);
  const job=await readJob(owner,details.id);
  if(job)return confirmCapture(job,details);
  const audio={kind:"audio",bytes:body.bytes,mimeType:body.mimeType,verifyOnly:true};
  const [,eventsBytes]=await Promise.all([rehearsalBackup(sub,id,audio),verifiedActivitySize(sub,id)]);
  const report={...details,eventsBytes};
  // One idempotent row per authenticated owner and take. Never read another
  // partition, store presigned URLs, or enumerate objects in S3.
  // Retries must not move a verified take to a different rehearsal or
  // silently replace its original timestamps. The equality branch accepts
  // a repeated backup or a receipt restored from the same archived metadata.
  const fields=["startedAt","endedAt","bytes","mimeType","eventsBytes"] as const;
  const names:Record<string,string>={"#pk":"pk","#group":"rehearsalId"};
  const values:Record<string,string|number>={};
  const same=fields.map((field,i)=>{
    names["#f"+i]=field; values[":v"+i]=report[field];
    return "#f"+i+" = :v"+i;
  });
  if("rehearsalId" in report&&report.rehearsalId) {
    values[":group"]=report.rehearsalId; same.push("#group = :group");
  } else same.push("attribute_not_exists(#group)");
  try {
    const write={TableName:TABLE,Item:{...reportKey(owner,report.id),...report},
      ConditionExpression:"attribute_not_exists(#pk) OR (attribute_not_exists(#origin) AND "+same.join(" AND ")+")",
      ExpressionAttributeNames:{...names,"#origin":"origin"},ExpressionAttributeValues:values};
    // A legacy client racing registration cannot steal a pending take.
    if(enabledOwner(owner)){
      await ddb.send(new TransactWriteCommand({TransactItems:[
        {ConditionCheck:{TableName:jobsTable(),Key:jobKey(owner,report.id),ConditionExpression:"attribute_not_exists(pk)"}},
        {Put:write},
      ]}));
    }else await ddb.send(new PutCommand(write));
  } catch(error) {
    if(["ConditionalCheckFailedException","TransactionCanceledException"].includes((error as Error).name))
      throw new RequestError(409,"This take is already indexed with different report details.");
    throw error;
  }
  return {ready:true};
}
export async function listRehearsalReceipts(sub:string, cursor?:string) {
  if(cursor&&!groupPattern.test(cursor))throw new RequestError(400,"Invalid report cursor.");
  const pk=pkFor(sub);
  const result=await ddb.send(new QueryCommand({TableName:TABLE,
    KeyConditionExpression:"pk = :owner",ExpressionAttributeValues:{":owner":pk},Limit:100,
    ...(cursor?{ExclusiveStartKey:{pk,sk:cursor.toLowerCase()}}:{})}));
  return {
    ...(enabledOwner(recordingOwner(sub))?{automaticReports:true}:{}),
    reports:(result.Items??[]).map(({id,startedAt,endedAt,bytes,mimeType,eventsBytes,rehearsalId,origin,processing})=>({
      id,startedAt,endedAt,bytes,mimeType,eventsBytes,...(rehearsalId?{rehearsalId}:{}),
      ...(origin==="capture-v1"&&processing?{processing}:{}),
    })),
    ...(result.LastEvaluatedKey?{cursor:result.LastEvaluatedKey.sk}:{}),
  };
}

export async function readListeningCopy(sub:string,id:string,body:Record<string,unknown>){
  if(body.listeningCopy!==true||Object.keys(body).length!==1)throw new RequestError(400,"Unexpected listening copy field.");
  const receipt=await readOwnedRehearsalReceipt(sub,id);
  if(receipt.origin!=="capture-v1"||receipt.processing?.status!=="ready")
    throw new RequestError(404,"This listening copy is not ready.");
  return listeningReadUrl(sub,id);
}

export async function readOwnedRehearsalReceipt(sub:string,id:string){
  if(!groupPattern.test(id))throw new RequestError(400,"Invalid take identifier.");
  const result=await ddb.send(new GetCommand({TableName:TABLE,Key:{pk:pkFor(sub),sk:id.toLowerCase()},ConsistentRead:true}));
  if(!result.Item)throw new RequestError(404,"That take is not available in your private reports.");
  return result.Item;
}
